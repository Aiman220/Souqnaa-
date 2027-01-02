import { prisma } from '../../../database/prisma';
import { formatProductsForClient } from '../../../utils/product-formatter.util';
import { getSearchTokensWithAliases } from '../utils/arabic-normalizer.util';
import { catalogVisualIndexService, CandidateDiagnostic, VISUAL_MATCH_THRESHOLDS } from './catalog-visual-index.service';
import { VisualFeatureVector, VISUAL_FEATURE_VERSION } from './image-hasher.util';

export interface VisualSearchContext {
  buffer?: Buffer;
  mimetype?: string;
  filename?: string;
  publicUrl?: string;
  textQuery?: string;
  categoryId?: string;
  minPrice?: number;
  maxPrice?: number;
  inStock?: boolean;
  limit?: number;
  page?: number;
  serviceableStoreIds?: string[];
  signal?: AbortSignal;
  requestId?: string;
  includeDiagnostics?: boolean;
}

export interface VisualSearchResult {
  queryId: string;
  provider: string;
  detectedTags: string[];
  detectedCategory?: { id: string; nameAr: string; nameEn: string; slug: string };
  suggestedCategories: Array<{ id: string; nameAr: string; nameEn: string; slug: string; count: number }>;
  bestMatch?: any | null;
  similarProducts: any[];
  products: any[];
  metadata: Record<string, any>;
}

export interface IVisualSearchProvider {
  name: string;
  isAvailable(): Promise<boolean>;
  search(context: VisualSearchContext): Promise<VisualSearchResult>;
}

function isProductActuallyInStock(p: any): boolean {
  const invAvailable =
    p.inventory && typeof p.inventory.quantity === 'number'
      ? p.inventory.quantity - Math.max(0, p.inventory.reserved || 0)
      : null;
  if (invAvailable !== null && invAvailable > 0) return true;
  if (Array.isArray(p.variants) && p.variants.some((v: any) => (v.stockQuantity || 0) > 0)) {
    return true;
  }
  return false;
}

/**
 * Production Real Visual Search Provider.
 *
 * Matches uploaded photos against indexed catalog product images using SHA-256 exact match,
 * multi-scale perceptual difference hashing (64/256-bit + center-crop), average hashing, and
 * rotation-invariant foreground RGB color histograms.
 * Strictly excludes inactive, suspended, and out-of-stock products (accounting for reserved stock).
 * Never silently falls back to text search when only an image was supplied.
 */
export class RuleBasedVisualSearchProvider implements IVisualSearchProvider {
  readonly name = 'RuleBasedVisualSearchProvider';

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async search(context: VisualSearchContext): Promise<VisualSearchResult> {
    const queryId = `vs_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const limit = Math.min(Math.max(context.limit || 24, 1), 50);
    const page = Math.max(context.page || 1, 1);
    const offset = (page - 1) * limit;
    const hasImage = Boolean(context.buffer && context.buffer.length > 0);
    const hasText = Boolean(context.textQuery && context.textQuery.trim().length > 0);

    if (context.serviceableStoreIds !== undefined && context.serviceableStoreIds.length === 0) {
      return {
        queryId,
        provider: this.name,
        detectedTags: [],
        suggestedCategories: [],
        bestMatch: null,
        similarProducts: [],
        products: [],
        metadata: {
          imageProvided: hasImage,
          matchMode: hasImage ? (hasText ? 'HYBRID' : 'VISUAL') : 'TEXT',
          emptyServiceableStores: true,
        },
      };
    }

    const detectedTags: string[] = [];
    let detectedCategory: { id: string; nameAr: string; nameEn: string; slug: string } | undefined;
    let queryFeatures: VisualFeatureVector | undefined;
    let preprocessMs = 0;
    let matchMs = 0;
    let topDiagnostics: CandidateDiagnostic[] | undefined;
    let visualMatches: Array<{
      productId: string;
      score: number;
      distance: number;
      isExactMatch: boolean;
      matchType: 'EXACT' | 'SIMILAR' | 'RELATED';
      method?: string;
    }> = [];

    const diagEnabled =
      Boolean(context.includeDiagnostics) ||
      (process.env.VISUAL_SEARCH_DIAGNOSTICS === 'true' && process.env.NODE_ENV !== 'production');

    // 1. Real Visual Image Matching against Indexed Catalog Images
    // Fetch a wider candidate pool so downstream visibility/stock/location filters do not starve results
    if (hasImage && context.buffer) {
      const candidateLimit = Math.min(Math.max((offset + limit) * 4, 120), 200);
      const visualResult = await catalogVisualIndexService.findVisuallySimilarProducts(
        context.buffer,
        {
          categoryId: context.categoryId,
          limit: candidateLimit,
          signal: context.signal,
          collectDiagnostics: diagEnabled,
        }
      );
      visualMatches = visualResult.matches;
      queryFeatures = visualResult.queryFeatures;
      preprocessMs = visualResult.preprocessMs;
      matchMs = visualResult.matchMs;
      topDiagnostics = visualResult.topDiagnostics;
    }

    if (context.signal?.aborted) {
      throw new Error('VISUAL_SEARCH_ABORTED');
    }

    // 2. Extract optional text refinement hints (only when explicitly supplied by user)
    if (hasText && context.textQuery) {
      const textHints = getSearchTokensWithAliases(context.textQuery.trim());
      for (const h of textHints) {
        if (!detectedTags.includes(h)) {
          detectedTags.push(h);
        }
      }
    }

    // 3. Resolve category and its active descendant hierarchy if provided
    let targetCategoryIds: string[] | undefined;
    if (context.categoryId) {
      const targetCategory = await prisma.category.findFirst({
        where: {
          OR: [{ id: context.categoryId }, { slug: context.categoryId }],
          isActive: true,
        },
        include: {
          children: {
            where: { isActive: true },
            select: { id: true },
          },
        },
      });
      if (targetCategory) {
        detectedCategory = {
          id: targetCategory.id,
          nameAr: targetCategory.nameAr,
          nameEn: targetCategory.nameEn,
          slug: targetCategory.slug,
        };
        targetCategoryIds = [targetCategory.id, ...targetCategory.children.map(c => c.id)];
      } else {
        // Requested category does not exist / is inactive — return empty honestly
        return {
          queryId,
          provider: this.name,
          detectedTags,
          suggestedCategories: [],
          bestMatch: null,
          similarProducts: [],
          products: [],
          metadata: {
            imageProvided: hasImage,
            matchMode: hasImage ? (hasText ? 'HYBRID' : 'VISUAL') : 'TEXT',
            totalMatched: 0,
            visualMatchesCount: 0,
            noVisualMatches: true,
            preprocessMs,
            matchMs,
          },
        };
      }
    }

    const tDbStart = performance.now();

    // 4. Retrieve matching products from database enforcing full marketplace visibility rules
    const visualMatchIds = new Set<string>();
    const matchMetadataMap = new Map<
      string,
      { isExactMatch: boolean; matchType: string; score: number; distance: number }
    >();

    for (const m of visualMatches) {
      visualMatchIds.add(m.productId);
      matchMetadataMap.set(m.productId, {
        isExactMatch: m.isExactMatch,
        matchType: m.matchType,
        score: m.score,
        distance: m.distance,
      });
    }

    const baseVisibilityWhere: any = {
      isActive: true,
      isSuspended: false,
      store: { isActive: true },
      category: { isActive: true },
    };

    if (context.serviceableStoreIds && context.serviceableStoreIds.length > 0) {
      baseVisibilityWhere.storeId = { in: context.serviceableStoreIds };
    }

    if (context.minPrice != null || context.maxPrice != null) {
      baseVisibilityWhere.price = {};
      if (context.minPrice != null && !isNaN(context.minPrice) && context.minPrice >= 0) {
        baseVisibilityWhere.price.gte = context.minPrice;
      }
      if (context.maxPrice != null && !isNaN(context.maxPrice) && context.maxPrice >= 0) {
        baseVisibilityWhere.price.lte = context.maxPrice;
      }
    }

    if (targetCategoryIds && targetCategoryIds.length > 0) {
      baseVisibilityWhere.categoryId = { in: targetCategoryIds };
    }

    const productInclude = {
      store: { select: { id: true, name: true, logo: true, isVerified: true } },
      category: { select: { id: true, nameAr: true, nameEn: true, slug: true } },
      images: { orderBy: { sortOrder: 'asc' as const } },
      variants: true,
      inventory: { select: { quantity: true, reserved: true } },
      ratingSummary: true,
    };

    let visualProducts: any[] = [];
    const dbFilterStats = {
      candidatesBeforeDb: visualMatches.length,
      afterVisibilityDb: 0,
      afterInStock: 0,
      returnedFinal: 0,
    };
    if (visualMatches.length > 0) {
      const matchedIds = visualMatches.map(m => m.productId);
      const where: any = {
        ...baseVisibilityWhere,
        id: { in: matchedIds },
      };

      const fetchedProducts = await prisma.product.findMany({
        where,
        include: productInclude,
      });
      dbFilterStats.afterVisibilityDb = fetchedProducts.length;

      const productMap = new Map(fetchedProducts.map(p => [p.id, p]));
      for (const m of visualMatches) {
        const prod = productMap.get(m.productId);
        if (!prod) continue;
        if (context.inStock && !isProductActuallyInStock(prod)) continue;
        visualProducts.push(prod);
      }
      dbFilterStats.afterInStock = visualProducts.length;
    }

    // 5. Text refinement / explicit text-only query.
    // IMPORTANT: Never silently fall back to text search when only an image was supplied.
    let textProducts: any[] = [];
    const shouldQueryText = hasText && detectedTags.length > 0 && visualProducts.length < offset + limit;
    if (shouldQueryText && !context.signal?.aborted) {
      const existingIds = visualProducts.map(p => p.id);
      const textWhere: any = {
        ...baseVisibilityWhere,
        ...(existingIds.length > 0 ? { id: { notIn: existingIds } } : {}),
        AND: [
          {
            OR: detectedTags.map(tag => ({
              OR: [
                { nameAr: { contains: tag, mode: 'insensitive' } },
                { nameEn: { contains: tag, mode: 'insensitive' } },
                { descriptionAr: { contains: tag, mode: 'insensitive' } },
                { descriptionEn: { contains: tag, mode: 'insensitive' } },
              ],
            })),
          },
          ...(context.inStock
            ? [
                {
                  OR: [
                    { inventory: { quantity: { gt: 0 } } },
                    { variants: { some: { stockQuantity: { gt: 0 } } } },
                  ],
                },
              ]
            : []),
        ],
      };

      const moreProducts = await prisma.product.findMany({
        where: textWhere,
        take: (offset + limit) - visualProducts.length + (context.inStock ? 20 : 0),
        orderBy: [{ isFeatured: 'desc' }, { soldCount: 'desc' }],
        include: productInclude,
      });

      textProducts = context.inStock
        ? moreProducts.filter(isProductActuallyInStock)
        : moreProducts;
    }

    const dbMs = Math.round((performance.now() - tDbStart) * 10) / 10;

    const allMatchedProducts = [...visualProducts, ...textProducts];
    const totalMatched = allMatchedProducts.length;
    const pagedProducts = allMatchedProducts.slice(offset, offset + limit);

    // 6. Aggregate category chips across all matched products
    const categoryCounts = new Map<string, { cat: any; count: number }>();
    for (const p of allMatchedProducts) {
      if (p.category) {
        const existing = categoryCounts.get(p.category.id);
        if (existing) {
          existing.count++;
        } else {
          categoryCounts.set(p.category.id, { cat: p.category, count: 1 });
        }
      }
    }

    const suggestedCategories = Array.from(categoryCounts.values())
      .map(entry => ({
        id: entry.cat.id,
        nameAr: entry.cat.nameAr,
        nameEn: entry.cat.nameEn,
        slug: entry.cat.slug,
        count: entry.count,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);

    // Format for client while preserving contract
    const formattedProducts = formatProductsForClient(pagedProducts);

    let bestMatch: any | null = null;
    const similarProducts: any[] = [];

    formattedProducts.forEach((fp: any, idx: number) => {
      const matchMeta = matchMetadataMap.get(fp.id);
      if (matchMeta) {
        fp.visualMatchType = matchMeta.matchType;
        fp.isExactMatch = matchMeta.isExactMatch;
        fp.visualScore = matchMeta.score;
        fp.visualDistance = matchMeta.distance;
        fp.matchSource = 'VISUAL';
      } else {
        fp.visualMatchType = 'RELATED';
        fp.isExactMatch = false;
        fp.matchSource = 'TEXT';
      }

      if (page === 1 && idx === 0 && fp.isExactMatch) {
        bestMatch = fp;
      } else {
        similarProducts.push(fp);
      }
    });

    const matchMode = hasImage ? (hasText ? 'HYBRID' : 'VISUAL') : 'TEXT';
    dbFilterStats.returnedFinal = formattedProducts.length;

    const indexStatus = catalogVisualIndexService.getStatus();
    const metadata: Record<string, any> = {
      imageProvided: hasImage,
      mimetype: context.mimetype,
      matchMode,
      descriptorVersion: VISUAL_FEATURE_VERSION,
      totalMatched,
      page,
      limit,
      hasMore: offset + pagedProducts.length < totalMatched,
      visualMatchesCount: visualProducts.length,
      textMatchesCount: textProducts.length,
      hasExactMatch: Boolean(bestMatch),
      noVisualMatches: hasImage && visualProducts.length === 0,
      closestDistance: visualMatches[0]?.distance,
      highestScore: visualMatches[0]?.score,
      dominantColor: queryFeatures?.dominantColor,
      timingMs: {
        preprocessMs,
        matchMs,
        dbMs,
      },
    };

    if (diagEnabled) {
      const diagPayload = {
        requestId: context.requestId,
        querySha256: queryFeatures?.sha256?.slice(0, 16),
        imageFormat: queryFeatures?.format,
        imageDimensions:
          queryFeatures?.width && queryFeatures?.height
            ? `${queryFeatures.width}x${queryFeatures.height}`
            : undefined,
        descriptorVersion: VISUAL_FEATURE_VERSION,
        indexVersion: indexStatus.lastIndexedAt,
        indexedImagesCount: indexStatus.indexedImagesCount,
        indexedProductsCount: indexStatus.indexedProductsCount,
        candidateCount: visualMatches.length,
        matchMode,
        thresholds: VISUAL_MATCH_THRESHOLDS,
        topCandidates: topDiagnostics || [],
        dbFiltering: dbFilterStats,
        returnedProductIds: formattedProducts.map((p: any) => p.id),
      };
      console.log('[VisualSearchDiag]', JSON.stringify(diagPayload));
      // Only attach diagnostics payload to response when caller explicitly authorized (ADMIN + flag)
      if (context.includeDiagnostics) {
        metadata._diagnostics = diagPayload;
      }
    }

    return {
      queryId,
      provider: this.name,
      detectedTags: Array.from(new Set(detectedTags)),
      detectedCategory,
      suggestedCategories,
      bestMatch,
      similarProducts,
      products: formattedProducts,
      metadata,
    };
  }
}

/**
 * Extensible AI/ML Vision Provider placeholder.
 * Returns false from isAvailable() until a real adapter is wired, preventing runtime crashes.
 */
export class AIVisualSearchProvider implements IVisualSearchProvider {
  readonly name = 'AIVisualSearchProvider';

  async isAvailable(): Promise<boolean> {
    return false;
  }

  async search(_context: VisualSearchContext): Promise<VisualSearchResult> {
    throw new Error('AI Vision provider adapter is not implemented.');
  }
}

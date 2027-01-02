import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { formatProductsWithCampaigns } from '../../utils/product-formatter.util';
import { remoteConfigService } from '../remote-config/remote-config.service';
import { deliveryServiceabilityService, CustomerDestination } from '../../services/delivery/delivery-serviceability.service';
import { AppError } from '../../middleware/error.middleware';
import {
  normalizeArabic,
  getSearchTokensWithAliases,
  findTypoCorrections,
  isTypoMatch,
  getArabicSearchVariants,
  isGarbageSearchQuery,
  CANONICAL_VOCABULARY,
  SMART_KEYWORD_EXPANSIONS,
} from './utils/arabic-normalizer.util';

export interface SearchParams {
  q?: string;
  categoryId?: string;
  brandId?: string;
  minPrice?: number;
  maxPrice?: number;
  inStock?: boolean;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  page?: number;
  limit?: number;
  cursor?: string;
  userId?: string;
  locale?: string;
  destination?: CustomerDestination | null;
}

export interface SuggestionItem {
  text: string;
  type: 'RECENT' | 'POPULAR' | 'TRENDING' | 'PRODUCT' | 'CATEGORY' | 'BRAND' | 'KEYWORD';
  id?: string;
  metadata?: Record<string, any>;
}

export interface SearchResponse {
  products: any[];
  total: number;
  page: number;
  limit: number;
  nextCursor: string | null;
  queryCorrection?: {
    originalQuery: string;
    correctedQuery: string;
    hasCorrection: boolean;
  };
}

export class SearchService {
  /**
   * Fetches active catalog vocabulary (brands and categories) for dynamic typo-correction.
   * Cached in Redis for 1 hour.
   */
  private async getCatalogVocabulary(): Promise<string[]> {
    const cacheKey = 'search:catalog:vocab';
    const cached = await redis.getJson<string[]>(cacheKey);
    if (cached && Array.isArray(cached) && cached.length > 0) {
      return cached;
    }

    try {
      const [brands, categories] = await Promise.all([
        prisma.brand.findMany({
          where: { isActive: true },
          select: { nameAr: true, nameEn: true },
          take: 200,
        }),
        prisma.category.findMany({
          where: { isActive: true },
          select: { nameAr: true, nameEn: true },
          take: 100,
        }),
      ]);

      const vocabSet = new Set<string>();
      for (const b of brands) {
        if (b.nameAr) vocabSet.add(b.nameAr);
        if (b.nameEn) vocabSet.add(b.nameEn);
      }
      for (const c of categories) {
        if (c.nameAr) vocabSet.add(c.nameAr);
        if (c.nameEn) vocabSet.add(c.nameEn);
      }

      const vocab = Array.from(vocabSet);
      await redis.setJson(cacheKey, vocab, 3600);
      return vocab;
    } catch {
      return [];
    }
  }

  /**
   * Calculates a multi-tier relevance score for a product given a query and its tokens.
   * Hierarchy:
   * 1. Exact SKU/barcode match (+10000)
   * 2. Exact product title match (+5000)
   * 3. Brand exact match (+3000)
   * 4. Title phrase match (+2000)
   * 5. Title token matches (+500 per token)
   * 6. Typo-corrected token match (+300 per token)
   * 7. Category match (+300)
   * 8. Description token matches (+100 per token)
   */
  private calculateRelevanceScore(
    product: any,
    rawQuery: string,
    normalizedQuery: string,
    tokens: string[],
    correctedQuery: string
  ): { score: number; relevanceGrade: 'EXACT' | 'CLOSE' | 'RELATED' } {
    let score = 0;
    const normNameAr = normalizeArabic(product.nameAr || '');
    const normNameEn = normalizeArabic(product.nameEn || '');
    const normDescAr = normalizeArabic(product.descriptionAr || '');
    const normDescEn = normalizeArabic(product.descriptionEn || '');
    const brandNameAr = normalizeArabic(product.brand?.nameAr || '');
    const brandNameEn = normalizeArabic(product.brand?.nameEn || '');
    const categoryNameAr = normalizeArabic(product.category?.nameAr || '');
    const categoryNameEn = normalizeArabic(product.category?.nameEn || '');
    const cleanSku = (product.sku || '').toLowerCase().trim();
    const cleanBarcode = (product.barcode || '').toLowerCase().trim();
    const cleanQuery = rawQuery.toLowerCase().trim();

    // 1. Exact SKU / Barcode match
    if (cleanSku && (cleanSku === cleanQuery || cleanSku === normalizedQuery)) {
      score += 10000;
      return { score, relevanceGrade: 'EXACT' };
    }
    if (cleanBarcode && (cleanBarcode === cleanQuery || cleanBarcode === normalizedQuery)) {
      score += 10000;
      return { score, relevanceGrade: 'EXACT' };
    }

    // 2. Exact Product Title match
    if (normNameAr === normalizedQuery || normNameEn === normalizedQuery) {
      score += 5000;
      return { score, relevanceGrade: 'EXACT' };
    }

    // 3. Exact Brand match
    if (
      brandNameAr &&
      (brandNameAr === normalizedQuery || normalizedQuery.includes(brandNameAr))
    ) {
      score += 2500;
    }
    if (
      brandNameEn &&
      (brandNameEn === normalizedQuery || normalizedQuery.includes(brandNameEn))
    ) {
      score += 2500;
    }

    // 4. Exact Phrase match in title
    if (normNameAr.includes(normalizedQuery) || normNameEn.includes(normalizedQuery)) {
      score += 2000;
    } else if (
      correctedQuery &&
      (normNameAr.includes(correctedQuery) || normNameEn.includes(correctedQuery))
    ) {
      score += 1500;
    }

    // 5. Title Token matches
    for (const token of tokens) {
      if (token.length < 2) continue;
      if (normNameAr.includes(token) || normNameEn.includes(token)) {
        score += 500;
      } else if (isTypoMatch(token, normNameAr) || isTypoMatch(token, normNameEn)) {
        score += 250;
      }
    }

    // 6. Category match
    if (categoryNameAr.includes(normalizedQuery) || categoryNameEn.includes(normalizedQuery)) {
      score += 400;
    }

    // 7. Description Token matches
    for (const token of tokens) {
      if (token.length < 2) continue;
      if (normDescAr.includes(token) || normDescEn.includes(token)) {
        score += 100;
      }
    }

    // Small popularity & rating tie-breaker
    const popularityBonus = Math.min(product.soldCount || 0, 50) + Math.round((product.rating || 0) * 10);
    score += popularityBonus;

    let relevanceGrade: 'EXACT' | 'CLOSE' | 'RELATED' = 'RELATED';
    if (score >= 4000) {
      relevanceGrade = 'EXACT';
    } else if (score >= 1500) {
      relevanceGrade = 'CLOSE';
    }

    return { score, relevanceGrade };
  }

  /**
   * Main catalog text search with dynamic filters, typo-tolerance, weighted relevance ranking,
   * cursor/page pagination, and query logging.
   */
  async search(params: SearchParams): Promise<SearchResponse> {
    const page = Math.max(1, params.page || 1);
    const limit = Math.max(1, Math.min(30, params.limit || 20));
    const skip = (page - 1) * limit;

    const rawQuery = params.q ? String(params.q).trim() : '';
    const normalizedQuery = normalizeArabic(rawQuery);

    // Dynamic catalog vocabulary for typo correction
    let catalogVocab: string[] = [];
    let typoInfo = { hasCorrection: false, correctedQuery: normalizedQuery };
    if (rawQuery.length > 0) {
      catalogVocab = await this.getCatalogVocabulary();
      typoInfo = findTypoCorrections(rawQuery, catalogVocab);
    }

    const where: any = {
      isActive: true,
      isSuspended: false,
    };

    const isCityDiscoveryActive = await remoteConfigService.isFeatureActive('city_based_product_discovery', {
      userId: params.userId,
    });

    if (isCityDiscoveryActive && params.destination) {
      if (!params.destination.isSupported) {
        return {
          products: [],
          total: 0,
          page,
          limit,
          nextCursor: null,
        };
      }
      const serviceableStoreIds = await deliveryServiceabilityService.getServiceableStoreIds(params.destination);
      if (serviceableStoreIds.size === 0) {
        return {
          products: [],
          total: 0,
          page,
          limit,
          nextCursor: null,
        };
      }
      where.storeId = { in: Array.from(serviceableStoreIds) };
    }

    if (params.categoryId) {
      const cleanCategoryId = String(params.categoryId).trim();
      const category = await prisma.category.findFirst({
        where: {
          OR: [{ id: cleanCategoryId }, { slug: cleanCategoryId }],
          isActive: true,
        },
        include: {
          children: {
            where: { isActive: true },
            select: { id: true },
          },
        },
      });

      if (!category) {
        throw new AppError('Invalid category identifier', 400);
      }

      const categoryIds = [category.id, ...category.children.map(c => c.id)];
      where.categoryId = { in: categoryIds };
    }

    if (params.brandId) where.brandId = params.brandId;

    if (params.minPrice != null || params.maxPrice != null) {
      if (params.minPrice != null && (isNaN(params.minPrice) || params.minPrice < 0)) {
        throw new AppError('Minimum price must be a valid non-negative number', 400);
      }
      if (params.maxPrice != null && (isNaN(params.maxPrice) || params.maxPrice < 0)) {
        throw new AppError('Maximum price must be a valid non-negative number', 400);
      }
      if (params.minPrice != null && params.maxPrice != null && params.minPrice > params.maxPrice) {
        throw new AppError('Minimum price cannot exceed maximum price', 400);
      }
      where.price = {};
      if (params.minPrice != null) where.price.gte = params.minPrice;
      if (params.maxPrice != null) where.price.lte = params.maxPrice;
    }

    if (params.inStock) {
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { inventory: { quantity: { gt: 0 } } },
            { variants: { some: { stockQuantity: { gt: 0 } } } },
          ],
        },
      ];
    }

    // Build text query with Arabic normalization, aliases, and typo-corrections
    let searchTokens: string[] = [];
    if (rawQuery.length > 0) {
      searchTokens = getSearchTokensWithAliases(rawQuery, catalogVocab);

      const orConditions: any[] = [
        // Exact SKU / Barcode lookup
        { sku: { equals: rawQuery, mode: 'insensitive' } },
        { barcode: { equals: rawQuery } },
        // Direct title and description matches
        { nameAr: { contains: rawQuery, mode: 'insensitive' } },
        { nameEn: { contains: rawQuery, mode: 'insensitive' } },
        { descriptionAr: { contains: rawQuery, mode: 'insensitive' } },
        { descriptionEn: { contains: rawQuery, mode: 'insensitive' } },
        // Brand name matches
        { brand: { nameAr: { contains: rawQuery, mode: 'insensitive' } } },
        { brand: { nameEn: { contains: rawQuery, mode: 'insensitive' } } },
        // Category name matches
        { category: { nameAr: { contains: rawQuery, mode: 'insensitive' } } },
        { category: { nameEn: { contains: rawQuery, mode: 'insensitive' } } },
      ];

      // Add typo-corrected query condition if available
      if (typoInfo.hasCorrection && typoInfo.correctedQuery !== normalizedQuery) {
        orConditions.push(
          { nameAr: { contains: typoInfo.correctedQuery, mode: 'insensitive' } },
          { nameEn: { contains: typoInfo.correctedQuery, mode: 'insensitive' } },
          { brand: { nameAr: { contains: typoInfo.correctedQuery, mode: 'insensitive' } } },
          { brand: { nameEn: { contains: typoInfo.correctedQuery, mode: 'insensitive' } } },
        );
      }

      // Add alias and individual token expansions
      for (const token of searchTokens) {
        if (token !== rawQuery && token.length > 1) {
          orConditions.push(
            { nameAr: { contains: token, mode: 'insensitive' } },
            { nameEn: { contains: token, mode: 'insensitive' } },
            { brand: { nameAr: { contains: token, mode: 'insensitive' } } },
            { brand: { nameEn: { contains: token, mode: 'insensitive' } } },
          );
        }
      }

      where.OR = orConditions;
    }

    // Order mapping
    let orderBy: any = { createdAt: 'desc' };
    const sort = params.sortBy || 'relevance';
    if (sort === 'top_sales' || sort === 'soldCount') {
      orderBy = { soldCount: 'desc' };
    } else if (sort === 'price_asc') {
      orderBy = { price: 'asc' };
    } else if (sort === 'price_desc') {
      orderBy = { price: 'desc' };
    } else if (sort === 'rating') {
      orderBy = { rating: 'desc' };
    } else if (sort === 'latest') {
      orderBy = { createdAt: 'desc' };
    } else if (sort === 'price') {
      orderBy = { price: params.sortOrder || 'asc' };
    }

    const findArgs: any = {
      where,
      take: sort === 'relevance' && rawQuery.length > 0 ? limit * 3 : limit, // Fetch candidate pool for relevance reranking
      orderBy,
      include: {
        store: { select: { id: true, name: true, logo: true, isVerified: true } },
        category: { select: { id: true, nameAr: true, nameEn: true, slug: true } },
        brand: { select: { id: true, nameAr: true, nameEn: true, slug: true } },
        images: { orderBy: { sortOrder: 'asc' } },
        variants: true,
        inventory: { select: { quantity: true } },
        ratingSummary: true,
      },
    };

    if (params.cursor && sort !== 'relevance') {
      findArgs.cursor = { id: params.cursor };
      findArgs.skip = 1;
    } else if (sort !== 'relevance') {
      findArgs.skip = skip;
    }

    const [total, products] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany(findArgs),
    ]);

    // Asynchronously log search activity for analytics & trending calculation
    if (rawQuery.length > 0 && page === 1 && !params.cursor) {
      prisma.searchQueryLog.create({
        data: {
          query: rawQuery,
          normalizedQuery,
          userId: params.userId || null,
          resultCount: total,
          isVisual: false,
          hasResults: total > 0,
        },
      }).catch(err => {
        console.warn('[SearchService] Error logging search query:', err);
      });
    }

    // Relevance Reranking when sort is 'relevance' and query is provided
    let rankedProducts = products;
    if (sort === 'relevance' && rawQuery.length > 0) {
      const scoredList = products.map(p => {
        const { score, relevanceGrade } = this.calculateRelevanceScore(
          p,
          rawQuery,
          normalizedQuery,
          searchTokens,
          typoInfo.correctedQuery
        );
        return { product: p, score, relevanceGrade };
      });

      scoredList.sort((a, b) => b.score - a.score);

      const startIndex = (page - 1) * limit;
      const paginatedList = scoredList.slice(startIndex, startIndex + limit);

      rankedProducts = paginatedList.map(item => {
        const prod = item.product;
        (prod as any)._relevanceScore = item.score;
        (prod as any)._relevanceGrade = item.relevanceGrade;
        return prod;
      });
    }

    const nextCursor =
      rankedProducts.length >= limit ? rankedProducts[rankedProducts.length - 1].id : null;

    let clientProducts = await formatProductsWithCampaigns(rankedProducts, params.locale || 'ar');
    if (params.inStock) {
      clientProducts = clientProducts.filter((p: any) => (p.stock || 0) > 0);
    }

    return {
      products: clientProducts,
      total: params.inStock ? clientProducts.length : total,
      page,
      limit,
      nextCursor,
      queryCorrection: typoInfo.hasCorrection
        ? {
            originalQuery: rawQuery,
            correctedQuery: typoInfo.correctedQuery,
            hasCorrection: true,
          }
        : undefined,
    };
  }

  /**
   * Computes a deterministic relevance rank for an autocomplete suggestion candidate.
   * Priority:
   * 1. Exact match (+1000)
   * 2. Normalized prefix match (+600) or word-boundary prefix match (+380)
   * 3. Substring match (+180) / typo match (+100)
   * 4. Search frequency boost (up to +150)
   * 5. Product availability (+120 in stock / -80 out of stock)
   * 6. Popularity (soldCount, rating, featured)
   * 7. Smart keyword / type clarity tie-breaker
   */
  private scoreSuggestionCandidate(
    candidateText: string,
    normalizedQuery: string,
    type: SuggestionItem['type'],
    opts?: {
      searchCount?: number;
      soldCount?: number;
      rating?: number;
      isFeatured?: boolean;
      inStock?: boolean;
      isTypoCorrection?: boolean;
      isExpansion?: boolean;
    }
  ): number {
    const normCandidate = normalizeArabic(candidateText);
    let score = 0;

    if (normCandidate === normalizedQuery) {
      score += 1000;
    } else if (normCandidate.startsWith(normalizedQuery)) {
      score += 600;
      // Slightly prefer concise completions closest to the prefix
      score += Math.max(0, 60 - Math.max(0, normCandidate.length - normalizedQuery.length));
    } else if (normCandidate.split(/\s+/).some(w => w.startsWith(normalizedQuery))) {
      score += 380;
    } else if (normCandidate.includes(normalizedQuery)) {
      score += 180;
    } else if (opts?.isTypoCorrection) {
      score += 220;
    } else if (opts?.isExpansion) {
      score += 210;
    } else if (isTypoMatch(normalizedQuery, normCandidate)) {
      score += 100;
    }

    // Search frequency boost (real marketplace demand)
    if (opts?.searchCount && opts.searchCount > 0) {
      score += Math.min(opts.searchCount * 8, 150);
    }

    // Availability & popularity signals for products
    if (type === 'PRODUCT') {
      if (opts?.inStock === true) {
        score += 120;
      } else if (opts?.inStock === false) {
        score -= 80;
      }
      score += Math.min(opts?.soldCount || 0, 100) * 1.2;
      score += Math.round((opts?.rating || 0) * 12);
      if (opts?.isFeatured) score += 40;
    } else if (type === 'BRAND' || type === 'CATEGORY') {
      score += 70;
    } else if (type === 'KEYWORD') {
      score += opts?.isExpansion ? 95 : 55;
    } else if (type === 'POPULAR' || type === 'TRENDING') {
      score += 85;
    } else if (type === 'RECENT') {
      score += 140;
    }

    return score;
  }

  /**
   * Collects smart bilingual keyword expansions matching the normalized query prefix or stem.
   */
  private getKeywordExpansions(normalizedQuery: string, locale: 'ar' | 'en'): string[] {
    if (!normalizedQuery || normalizedQuery.length < 1) return [];
    const results: string[] = [];
    const isLatinQuery = /^[a-z0-9\s]+$/i.test(normalizedQuery);

    for (const [seed, expansions] of Object.entries(SMART_KEYWORD_EXPANSIONS)) {
      const seedMatches =
        seed === normalizedQuery ||
        seed.startsWith(normalizedQuery) ||
        (normalizedQuery.length >= 2 && normalizedQuery.startsWith(seed));

      if (!seedMatches) continue;

      for (const phrase of expansions) {
        const isPhraseLatin = /^[a-z0-9\s'’-]+$/i.test(phrase);
        // Prefer phrases matching user's typed script when query has letters, else locale
        if (isLatinQuery && !isPhraseLatin) continue;
        if (!isLatinQuery && isPhraseLatin && locale !== 'en') continue;

        const normPhrase = normalizeArabic(phrase);
        if (
          normPhrase.startsWith(normalizedQuery) ||
          normPhrase.includes(normalizedQuery) ||
          seed === normalizedQuery
        ) {
          results.push(phrase);
        }
      }
    }

    return results;
  }

  /**
   * Fast, multi-source autocomplete suggestions with parallel DB queries,
   * Arabic normalization, smart keyword expansion, deterministic ranking,
   * and safe per-user separation (user RECENT history is NEVER stored in shared Redis).
   */
  async getSuggestions(
    query: string,
    userId?: string,
    destination?: CustomerDestination | null,
    options?: { limit?: number; locale?: 'ar' | 'en' }
  ): Promise<SuggestionItem[]> {
    const raw = (query || '').trim();
    if (raw.length === 0) return [];

    const maxLimit = Math.min(Math.max(options?.limit ?? 10, 1), 10);
    const locale: 'ar' | 'en' = options?.locale === 'en' ? 'en' : 'ar';
    const normalized = normalizeArabic(raw);
    if (!normalized || /^[^\p{L}\p{N}]+$/u.test(normalized)) return [];
    if (normalized.length >= 3 && isGarbageSearchQuery(normalized)) return [];

    const cityKey = destination?.cityId
      ? `:city:${destination.canonicalCityId || destination.cityId}`
      : '';
    const cacheKey = `search:suggestions:v2:${locale}:${normalized}${cityKey}`;

    const variants = getArabicSearchVariants(raw);
    const nameOrConditions = (fields: ('nameAr' | 'nameEn')[]) =>
      variants.flatMap(v =>
        fields.map(field => ({ [field]: { contains: v, mode: 'insensitive' as const } }))
      );

    // Fetch authenticated user's recent searches SEPARATELY (never cached in shared key)
    const userHistoryPromise = userId
      ? prisma.searchHistory
          .findMany({
            where: {
              userId,
              OR: variants.map(v => ({ query: { contains: v, mode: 'insensitive' } })),
            },
            orderBy: { updatedAt: 'desc' },
            take: 3,
            select: { query: true },
          })
          .catch(() => [] as { query: string }[])
      : Promise.resolve([] as { query: string }[]);

    // Try shared Redis cache first (catalog/keyword suggestions only)
    const cachedSharedPromise = redis.getJson<SuggestionItem[]>(cacheKey);

    const [userHistory, cachedShared] = await Promise.all([
      userHistoryPromise,
      cachedSharedPromise,
    ]);

    let sharedSuggestions: SuggestionItem[];

    if (cachedShared && Array.isArray(cachedShared) && cachedShared.length > 0) {
      sharedSuggestions = cachedShared;
    } else {
      const productWhere: any = {
        isActive: true,
        isSuspended: false,
        store: { isActive: true },
        OR: nameOrConditions(['nameAr', 'nameEn']),
      };

      const isCityDiscoveryActive = await remoteConfigService.isFeatureActive(
        'city_based_product_discovery',
        { userId }
      );
      let skipProductSuggestions = false;
      if (isCityDiscoveryActive && destination) {
        if (!destination.isSupported) {
          skipProductSuggestions = true;
        } else {
          const serviceableStoreIds = await deliveryServiceabilityService.getServiceableStoreIds(destination);
          if (serviceableStoreIds.size === 0) {
            skipProductSuggestions = true;
          } else {
            productWhere.storeId = { in: Array.from(serviceableStoreIds) };
          }
        }
      }

      const since30Days = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      // Run all catalog & frequency queries in parallel for sub-300ms latency
      const [catalogVocab, brands, categories, products, frequentLogs] = await Promise.all([
        this.getCatalogVocabulary(),
        prisma.brand
          .findMany({
            where: {
              isActive: true,
              OR: nameOrConditions(['nameAr', 'nameEn']),
            },
            select: { id: true, nameAr: true, nameEn: true, slug: true },
            take: 6,
          })
          .catch(() => []),
        prisma.category
          .findMany({
            where: {
              isActive: true,
              OR: nameOrConditions(['nameAr', 'nameEn']),
            },
            select: { id: true, nameAr: true, nameEn: true, slug: true },
            take: 6,
          })
          .catch(() => []),
        skipProductSuggestions
          ? Promise.resolve([])
          : prisma.product
              .findMany({
                where: productWhere,
                select: {
                  id: true,
                  nameAr: true,
                  nameEn: true,
                  price: true,
                  slug: true,
                  soldCount: true,
                  rating: true,
                  isFeatured: true,
                  inventory: { select: { quantity: true } },
                  variants: { select: { stockQuantity: true }, take: 5 },
                },
                orderBy: [{ soldCount: 'desc' }, { rating: 'desc' }, { isFeatured: 'desc' }],
                take: 12,
              })
              .catch(() => []),
        prisma.searchQueryLog
          .groupBy({
            by: ['normalizedQuery'],
            where: {
              createdAt: { gte: since30Days },
              hasResults: true,
              isVisual: false,
              OR: [
                { normalizedQuery: { startsWith: normalized, mode: 'insensitive' } },
                { normalizedQuery: { contains: normalized, mode: 'insensitive' } },
              ],
            },
            _count: { id: true },
            orderBy: { _count: { id: 'desc' } },
            take: 8,
          })
          .catch(() => []),
      ]);

      const frequencyMap = new Map<string, number>();
      for (const log of frequentLogs) {
        const key = normalizeArabic(log.normalizedQuery || '');
        if (key && !isGarbageSearchQuery(key)) {
          frequencyMap.set(key, (frequencyMap.get(key) || 0) + (log._count?.id || 0));
        }
      }

      const scoredCandidates: { item: SuggestionItem; score: number }[] = [];
      const seenNormTexts = new Set<string>();

      const pushCandidate = (
        item: SuggestionItem,
        opts?: Parameters<SearchService['scoreSuggestionCandidate']>[3]
      ) => {
        const cleanText = (item.text || '').trim();
        if (!cleanText || isGarbageSearchQuery(cleanText)) return;
        const normKey = normalizeArabic(cleanText);
        if (!normKey || seenNormTexts.has(normKey)) return;
        seenNormTexts.add(normKey);

        const freqCount = opts?.searchCount ?? frequencyMap.get(normKey) ?? 0;
        const score = this.scoreSuggestionCandidate(cleanText, normalized, item.type, {
          ...opts,
          searchCount: freqCount,
        });
        scoredCandidates.push({
          item: { ...item, text: cleanText },
          score,
        });
      };

      // A. Typo correction candidate
      const typoInfo = findTypoCorrections(raw, catalogVocab);
      if (typoInfo.hasCorrection && typoInfo.correctedQuery !== normalized) {
        pushCandidate(
          {
            text: typoInfo.correctedQuery,
            type: 'KEYWORD',
            metadata: { isTypoCorrection: true, original: raw },
          },
          { isTypoCorrection: true }
        );
      }

      // B. Smart bilingual keyword expansions (e.g. هاتف -> هاتف سامسونج، هاتف آيفون...)
      const expansions = this.getKeywordExpansions(normalized, locale);
      for (const phrase of expansions) {
        pushCandidate(
          {
            text: phrase,
            type: 'KEYWORD',
            metadata: { isExpansion: true },
          },
          { isExpansion: true }
        );
      }

      // C. Frequent historical marketplace search queries matching prefix/query
      for (const log of frequentLogs) {
        const qText = (log.normalizedQuery || '').trim();
        if (!qText || isGarbageSearchQuery(qText)) continue;
        pushCandidate(
          {
            text: qText,
            type: 'POPULAR',
            metadata: { searchCount: log._count?.id || 0 },
          },
          { searchCount: log._count?.id || 0 }
        );
      }

      // D. Matching Brands
      for (const b of brands) {
        const brandText = locale === 'en' ? (b.nameEn || b.nameAr) : (b.nameAr || b.nameEn);
        pushCandidate({
          text: brandText,
          type: 'BRAND',
          id: b.id,
          metadata: { slug: b.slug },
        });
      }

      // E. Matching Categories
      for (const c of categories) {
        const catText = locale === 'en' ? (c.nameEn || c.nameAr) : (c.nameAr || c.nameEn);
        pushCandidate({
          text: catText,
          type: 'CATEGORY',
          id: c.id,
          metadata: { slug: c.slug },
        });
      }

      // F. Matching Active & Authorized Products (scored by prefix, availability, popularity)
      for (const p of products) {
        const pText = locale === 'en' ? (p.nameEn || p.nameAr) : (p.nameAr || p.nameEn);
        const variantInStock = Array.isArray(p.variants) && p.variants.some((v: any) => (v.stockQuantity || 0) > 0);
        const invInStock = (p.inventory?.quantity || 0) > 0;
        const inStock = variantInStock || invInStock;
        pushCandidate(
          {
            text: pText,
            type: 'PRODUCT',
            id: p.id,
            metadata: { price: p.price, slug: p.slug, inStock },
          },
          {
            soldCount: p.soldCount || 0,
            rating: p.rating || 0,
            isFeatured: Boolean(p.isFeatured),
            inStock,
          }
        );
      }

      // G. Vocabulary prefix & alias matching (fallback & breadth)
      const combinedVocab = [...CANONICAL_VOCABULARY, ...catalogVocab];
      const isLatinQuery = /^[a-z0-9\s]+$/i.test(normalized);
      for (const word of combinedVocab) {
        const normWord = normalizeArabic(word);
        if (!normWord || seenNormTexts.has(normWord)) continue;
        const isWordLatin = /^[a-z0-9\s'’-]+$/i.test(word);
        if (normWord.startsWith(normalized) || (normalized.length >= 3 && isTypoMatch(normalized, normWord))) {
          if (isLatinQuery === isWordLatin || scoredCandidates.length < 6) {
            pushCandidate({ text: word, type: 'KEYWORD' });
          }
        }
        if (scoredCandidates.length >= 30) break;
      }

      // Sort strictly by computed rank score descending
      scoredCandidates.sort((a, b) => b.score - a.score);

      sharedSuggestions = scoredCandidates.slice(0, 10).map(c => c.item);

      // Cache ONLY shared non-personal suggestions in Redis for 10 minutes
      if (sharedSuggestions.length > 0) {
        await redis.setJson(cacheKey, sharedSuggestions, 600);
      }
    }

    // Merge authenticated user's RECENT searches cleanly at the front (deduplicated)
    const merged: SuggestionItem[] = [];
    const finalSeen = new Set<string>();

    for (const h of userHistory) {
      const clean = (h.query || '').trim();
      const norm = normalizeArabic(clean);
      if (!norm || finalSeen.has(norm) || isGarbageSearchQuery(clean)) continue;
      finalSeen.add(norm);
      merged.push({ text: clean, type: 'RECENT' });
      if (merged.length >= 3) break;
    }

    for (const item of sharedSuggestions) {
      const norm = normalizeArabic(item.text);
      if (!norm || finalSeen.has(norm)) continue;
      finalSeen.add(norm);
      merged.push(item);
      if (merged.length >= maxLimit) break;
    }

    return merged.slice(0, maxLimit);
  }

  /**
   * Computes marketplace-wide trending searches from SearchQueryLog.
   * Window: 24h default, configurable up to 7 days.
   */
  async getTrendingSearches(windowHours = 24): Promise<string[]> {
    const cacheKey = `search:trending:${windowHours}`;
    const cached = await redis.getJson<string[]>(cacheKey);
    if (cached && cached.length > 0) {
      return cached;
    }

    const sinceDate = new Date(Date.now() - windowHours * 60 * 60 * 1000);

    const logs = await prisma.searchQueryLog.groupBy({
      by: ['normalizedQuery'],
      where: {
        createdAt: { gte: sinceDate },
        hasResults: true,
        isVisual: false,
        query: { not: '' },
        NOT: [
          { query: { contains: '.png', mode: 'insensitive' } },
          { query: { contains: '.jpg', mode: 'insensitive' } },
          { query: { contains: '.jpeg', mode: 'insensitive' } },
          { query: { contains: '.webp', mode: 'insensitive' } },
          { query: { contains: 'scaled_', mode: 'insensitive' } },
          { query: { contains: 'media_', mode: 'insensitive' } },
          { query: { contains: 'img_', mode: 'insensitive' } },
        ],
      },
      _count: {
        id: true,
        userId: true,
      },
      orderBy: {
        _count: {
          id: 'desc',
        },
      },
      take: 15,
    });

    let trending = logs
      .map(l => l.normalizedQuery)
      .filter(q => q && !isGarbageSearchQuery(q) && q.length > 2);

    // Fallback to top bestselling product names if search logs are sparse
    if (trending.length < 5) {
      const topProducts = await prisma.product.findMany({
        where: { isActive: true, isSuspended: false, store: { isActive: true } },
        orderBy: [{ soldCount: 'desc' }, { rating: 'desc' }],
        select: { nameAr: true, nameEn: true },
        take: 10,
      });

      for (const p of topProducts) {
        const title = p.nameAr || p.nameEn;
        if (title && !trending.includes(title) && !isGarbageSearchQuery(title)) {
          trending.push(title);
        }
      }
    }

    trending = trending.slice(0, 10);

    // Cache for 15 minutes
    await redis.setJson(cacheKey, trending, 900);

    return trending;
  }

  /**
   * Popular long-term keywords prioritized from real search logs, categories,
   * brands, and featured/bestselling catalog items. Concise & rotating-hint friendly.
   */
  async getPopularKeywords(locale: 'ar' | 'en' = 'ar'): Promise<string[]> {
    const safeLocale: 'ar' | 'en' = locale === 'en' ? 'en' : 'ar';
    const cacheKey = `search:popular:keywords:v2:${safeLocale}`;
    const cached = await redis.getJson<string[]>(cacheKey);
    if (cached && cached.length > 0) {
      return cached;
    }

    const since30Days = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const [topLogs, categories, brands, products] = await Promise.all([
      prisma.searchQueryLog
        .groupBy({
          by: ['normalizedQuery'],
          where: {
            createdAt: { gte: since30Days },
            hasResults: true,
            isVisual: false,
          },
          _count: { id: true },
          orderBy: { _count: { id: 'desc' } },
          take: 10,
        })
        .catch(() => []),
      prisma.category
        .findMany({
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
          select: { nameAr: true, nameEn: true },
          take: 6,
        })
        .catch(() => []),
      prisma.brand
        .findMany({
          where: { isActive: true },
          select: { nameAr: true, nameEn: true },
          take: 4,
        })
        .catch(() => []),
      prisma.product
        .findMany({
          where: { isActive: true, isSuspended: false, store: { isActive: true } },
          orderBy: [{ isFeatured: 'desc' }, { soldCount: 'desc' }, { createdAt: 'desc' }],
          select: { nameAr: true, nameEn: true },
          take: 8,
        })
        .catch(() => []),
    ]);

    const seen = new Set<string>();
    const popular: string[] = [];

    const addKeyword = (term?: string | null) => {
      if (!term) return;
      const clean = term.trim().replace(/\s+/g, ' ');
      if (!clean || clean.length < 2 || clean.length > 36 || isGarbageSearchQuery(clean)) return;
      const norm = normalizeArabic(clean);
      if (!norm || seen.has(norm)) return;
      seen.add(norm);
      popular.push(clean);
    };

    // 1. Real frequent searches (matching script preference lightly)
    for (const log of topLogs) {
      const q = (log.normalizedQuery || '').trim();
      const isLatin = /^[a-z0-9\s]+$/i.test(q);
      if ((safeLocale === 'en' && isLatin) || (safeLocale === 'ar' && !isLatin)) {
        addKeyword(q);
      }
      if (popular.length >= 4) break;
    }

    // 2. Concise active categories
    for (const c of categories) {
      addKeyword(safeLocale === 'en' ? (c.nameEn || c.nameAr) : (c.nameAr || c.nameEn));
      if (popular.length >= 7) break;
    }

    // 3. Popular brands
    for (const b of brands) {
      addKeyword(safeLocale === 'en' ? (b.nameEn || b.nameAr) : (b.nameAr || b.nameEn));
      if (popular.length >= 9) break;
    }

    // 4. Featured/bestselling products (fallback if sparse)
    for (const p of products) {
      const rawTitle = safeLocale === 'en' ? (p.nameEn || p.nameAr) : (p.nameAr || p.nameEn);
      // Keep hint-sized phrasing
      const concise = rawTitle && rawTitle.length > 32
        ? rawTitle.split(/\s+/).slice(0, 4).join(' ')
        : rawTitle;
      addKeyword(concise);
      if (popular.length >= 10) break;
    }

    const result = popular.slice(0, 10);
    if (result.length > 0) {
      await redis.setJson(cacheKey, result, 1800); // 30 minutes
    }
    return result;
  }

  /**
   * Get search history for authenticated user.
   */
  async getRecentSearches(userId: string): Promise<string[]> {
    const records = await prisma.searchHistory.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      select: { query: true },
    });

    return records.map(r => r.query);
  }

  /**
   * Add search history entry (idempotent, caps at 50 entries).
   */
  async addRecentSearch(userId: string, query: string): Promise<void> {
    const clean = query.trim();
    if (clean.length === 0) return;

    await prisma.searchHistory.upsert({
      where: {
        userId_query: { userId, query: clean },
      },
      update: {
        updatedAt: new Date(),
      },
      create: {
        userId,
        query: clean,
      },
    });

    // Enforce 50 limit: if more than 50, delete oldest
    const count = await prisma.searchHistory.count({ where: { userId } });
    if (count > 50) {
      const oldest = await prisma.searchHistory.findMany({
        where: { userId },
        orderBy: { updatedAt: 'asc' },
        take: count - 50,
        select: { id: true },
      });

      if (oldest.length > 0) {
        await prisma.searchHistory.deleteMany({
          where: { id: { in: oldest.map(o => o.id) } },
        });
      }
    }
  }

  /**
   * Delete an individual search history entry for a user.
   */
  async deleteRecentSearch(userId: string, query: string): Promise<void> {
    await prisma.searchHistory.deleteMany({
      where: { userId, query: query.trim() },
    });
  }

  /**
   * Clear all search history for a user.
   */
  async clearRecentSearches(userId: string): Promise<void> {
    await prisma.searchHistory.deleteMany({
      where: { userId },
    });
  }

  /**
   * Administrative report of top searches resulting in zero results.
   */
  async getZeroResultSearches(limit = 20) {
    const zeroResults = await prisma.searchQueryLog.groupBy({
      by: ['normalizedQuery'],
      where: { hasResults: false, query: { not: '' } },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: limit,
    });

    return zeroResults.map(zr => ({
      query: zr.normalizedQuery,
      count: zr._count.id,
    }));
  }
}

export const searchService = new SearchService();

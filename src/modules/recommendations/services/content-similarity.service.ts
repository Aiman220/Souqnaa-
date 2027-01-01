import { prisma } from '../../../database/prisma';
import { redisService } from '../../../database/redis';
import { TaxMath } from '../../tax/tax.math';
import {
  buildActiveProductWhere,
  isProductAvailable,
  RECOMMENDATION_PRODUCT_INCLUDE,
} from '../utils/product-availability.util';

export class ContentSimilarityService {
  /**
   * Tokenize text into normalized lowercase tokens for TF-IDF / bag of words comparison.
   */
  private tokenize(text: string): string[] {
    if (!text) return [];
    return text
      .toLowerCase()
      .replace(/[^\w\s\u0600-\u06FF]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 1);
  }

  /**
   * Calculate cosine similarity between two word frequency maps.
   */
  private calculateCosineSimilarity(vecA: Map<string, number>, vecB: Map<string, number>): number {
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (const [term, freqA] of vecA.entries()) {
      normA += freqA * freqA;
      const freqB = vecB.get(term) || 0;
      dotProduct += freqA * freqB;
    }

    for (const freqB of vecB.values()) {
      normB += freqB * freqB;
    }

    if (normA === 0 || normB === 0) return 0;
    return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  /**
   * Calculate content-based similarity score between two products.
   * Multi-signal:
   * - Category match (0.35)
   * - Brand match (0.20)
   * - Price similarity (0.15)
   * - Text similarity (title/description) (0.20)
   * - Attribute overlap (0.10)
   */
  computeProductSimilarityScore(p1: any, p2: any): {
    totalScore: number;
    categoryScore: number;
    brandScore: number;
    priceScore: number;
    textScore: number;
  } {
    // 1. Category & Parent Category Similarity
    let categoryScore = 0;
    if (p1.categoryId && p2.categoryId && p1.categoryId === p2.categoryId) {
      categoryScore = 1.0;
    } else if (
      p1.category?.parentId &&
      p2.category?.parentId &&
      p1.category.parentId === p2.category.parentId
    ) {
      categoryScore = 0.55; // Sibling subcategory
    }

    // 2. Brand Similarity (0.20)
    let brandScore = 0;
    if (p1.brandId && p2.brandId && p1.brandId === p2.brandId) {
      brandScore = 1.0;
    }

    // 3. Price Similarity (0.15) - Safely convert Prisma Decimals to numbers
    const price1 = TaxMath.toNumber(p1.price);
    const price2 = TaxMath.toNumber(p2.price);
    const maxPrice = Math.max(price1, price2);
    const priceDiff = Math.abs(price1 - price2);
    const priceScore = maxPrice > 0 ? Math.max(0, 1 - priceDiff / maxPrice) : 1;

    // 4. Text Similarity (0.20)
    const text1 = `${p1.nameEn || ''} ${p1.nameAr || ''} ${p1.descriptionEn || ''} ${p1.descriptionAr || ''}`;
    const text2 = `${p2.nameEn || ''} ${p2.nameAr || ''} ${p2.descriptionEn || ''} ${p2.descriptionAr || ''}`;
    const tokens1 = this.tokenize(text1);
    const tokens2 = this.tokenize(text2);

    const freq1 = new Map<string, number>();
    tokens1.forEach((t) => freq1.set(t, (freq1.get(t) || 0) + 1));
    const freq2 = new Map<string, number>();
    tokens2.forEach((t) => freq2.set(t, (freq2.get(t) || 0) + 1));

    const textScore = this.calculateCosineSimilarity(freq1, freq2);

    // Weighted composite score
    const totalScore =
      categoryScore * 0.38 +
      brandScore * 0.17 +
      priceScore * 0.15 +
      textScore * 0.25 +
      (p1.storeId && p2.storeId && p1.storeId === p2.storeId ? 0.05 : 0.0);

    return {
      totalScore: Math.min(1.0, totalScore),
      categoryScore,
      brandScore,
      priceScore,
      textScore,
    };
  }

  /**
   * Find similar products for a given productId.
   * Excludes: current product, out of stock, suspended, inactive stores.
   * Never pads with unrelated cross-category items.
   */
  async getSimilarProducts(productId: string, limit = 20): Promise<any[]> {
    const recVer = await redisService.getCacheVersion('recommendations');
    const cacheKey = `recommendations:product:similar:v${recVer}:${productId}:${limit}`;
    const cached = await redisService.getJson<any[]>(cacheKey);
    if (cached && Array.isArray(cached) && cached.length > 0) {
      return cached;
    }

    const targetProduct = await prisma.product.findUnique({
      where: { id: productId },
      include: { attributes: true, category: true },
    });

    if (!targetProduct) return [];

    const activeWhere = buildActiveProductWhere();

    // First check precomputed ProductSimilarity table with extra headroom
    // so unavailable / fully-reserved items do not starve valid hits.
    const precomputed = await prisma.productSimilarity.findMany({
      where: {
        productId,
        similarProduct: activeWhere,
      },
      include: {
        similarProduct: {
          include: RECOMMENDATION_PRODUCT_INCLUDE,
        },
      },
      orderBy: { similarityScore: 'desc' },
      take: Math.max(limit * 3, 40),
    });

    const seenPrecomputed = new Set<string>();
    const validPrecomputed = precomputed.filter((p) => {
      const sp = p.similarProduct;
      if (!sp?.id || sp.id === productId || seenPrecomputed.has(sp.id)) return false;
      if (
        sp.categoryId !== targetProduct.categoryId ||
        !isProductAvailable(sp) ||
        !this.hasMeaningfulSimilarity(targetProduct, sp)
      ) {
        return false;
      }
      seenPrecomputed.add(sp.id);
      return true;
    });
    if (validPrecomputed.length >= Math.min(limit, 5)) {
      const results = validPrecomputed.slice(0, limit).map((p) => ({
        ...p.similarProduct,
        similarityScore: p.similarityScore,
        explanation: {
          reason: 'Similar to item you viewed',
          reasonAr: 'منتج مشابه لما شاهدته',
          sourceType: 'CONTENT_SIMILARITY',
        },
      }));
      await redisService.setJson(cacheKey, results, 3600); // 1 hour
      return results;
    }

    // Dynamic on-demand calculation from catalog
    // Similar products must belong to the same leaf category. A shared parent
    // category (for example, apparel) is too broad to guarantee relevance.
    const candidates = await prisma.product.findMany({
      where: {
        ...activeWhere,
        id: { not: productId },
        categoryId: targetProduct.categoryId,
      },
      include: RECOMMENDATION_PRODUCT_INCLUDE,
      orderBy: [{ soldCount: 'desc' }, { rating: 'desc' }],
      take: Math.max(limit * 8, 120),
    });

    const results = this.rankSameCategorySimilarProducts(targetProduct, candidates, limit);
    await redisService.setJson(cacheKey, results, 1800); // 30 min
    return results;
  }

  /**
   * Ranks available same-leaf-category candidates by similarity.
   * Prioritizes strong brand/text matches first, and only includes remaining
   * same-leaf-category products (different brand / low text similarity) when
   * fewer than minPreferred strict matches exist. Never crosses categories.
   */
  rankSameCategorySimilarProducts(targetProduct: any, candidates: any[], limit = 20): any[] {
    const seenIds = new Set<string>();
    const allScored = candidates
      .filter((c) => {
        if (!c?.id || c.id === targetProduct.id || seenIds.has(c.id)) return false;
        if (c.categoryId !== targetProduct.categoryId || !isProductAvailable(c)) return false;
        seenIds.add(c.id);
        return true;
      })
      .map((cand) => {
        const sim = this.computeProductSimilarityScore(targetProduct, cand);
        return {
          ...cand,
          similarityScore: sim.totalScore,
          _categoryScore: sim.categoryScore,
          _brandScore: sim.brandScore,
          _textScore: sim.textScore,
          explanation: {
            reason: 'Similar to item you viewed',
            reasonAr: 'منتج مشابه لما شاهدته',
            sourceType: 'CONTENT_SIMILARITY',
          },
        };
      });

    const strictMatches = allScored
      .filter((c) => c._categoryScore === 1 && (c._brandScore === 1 || c._textScore >= 0.12))
      .sort((a, b) => b.similarityScore - a.similarityScore);

    const minPreferred = Math.min(limit, 6);
    if (strictMatches.length >= minPreferred) {
      return strictMatches.slice(0, limit);
    }

    const strictIds = new Set(strictMatches.map((c) => c.id));
    const sameCategoryRemainder = allScored
      .filter((c) => !strictIds.has(c.id) && c._categoryScore === 1)
      .sort((a, b) => b.similarityScore - a.similarityScore);

    return [...strictMatches, ...sameCategoryRemainder].slice(0, limit);
  }

  private hasMeaningfulSimilarity(p1: any, p2: any): boolean {
    const score = this.computeProductSimilarityScore(p1, p2);
    return score.categoryScore === 1 && (score.brandScore === 1 || score.textScore >= 0.12);
  }
}

export const contentSimilarityService = new ContentSimilarityService();

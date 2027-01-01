import { prisma } from '../../../database/prisma';
import { CandidateProduct, ScoredCandidate, RecommendationContext, RecommendationExplanation } from '../types/recommendation.types';
import {
  HomeSectionRankingProfile,
  normalizeRankingWeights,
  recommendationConfigManager,
} from '../config/recommendation.config';

/**
 * Smooth log-hyperbolic normalization bounded strictly in [0, 1).
 * Avoids premature saturation so low < medium < high < extreme remain distinct,
 * while returning strictly 0 for missing, zero, negative, or non-finite inputs.
 */
export function normalizeMomentumSignal(value: number, halfScaleLog: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const logged = Math.log1p(value);
  return logged / (logged + halfScaleLog);
}

export function normalizeTrendingScore(
  featureTrending: number,
  eventMomentum: number
): number {
  const featureNorm = normalizeMomentumSignal(featureTrending, 2.2);
  const eventNorm = normalizeMomentumSignal(eventMomentum, 3.5);
  return Math.max(featureNorm, eventNorm);
}
import { featureStoreService } from './feature-store.service';
import { TaxMath } from '../../tax/tax.math';
import {
  buildActiveProductWhere,
  isProductAvailable,
  RECOMMENDATION_PRODUCT_INCLUDE,
} from '../utils/product-availability.util';

export class RecommendationRankerV2 {
  /**
   * Stage 2: Multi-Signal Ranking with Min-Max Score Normalization
   */
  async rankCandidates(
    candidates: CandidateProduct[],
    context: RecommendationContext,
    prefetchedProductsMap?: Map<string, any>,
    options?: { profile?: HomeSectionRankingProfile }
  ): Promise<ScoredCandidate[]> {
    if (!candidates || candidates.length === 0) return [];
    if (context.serviceableStoreIds !== undefined && context.serviceableStoreIds.length === 0) {
      return [];
    }

    const productIds = Array.from(new Set(candidates.map((c) => c.productId)));
    const storeIdSet = context.serviceableStoreIds ? new Set(context.serviceableStoreIds) : null;
    const excludedStoreIdSet =
      context.excludeStoreIds && context.excludeStoreIds.length > 0
        ? new Set(context.excludeStoreIds)
        : null;

    let products: any[];
    if (prefetchedProductsMap) {
      products = productIds
        .map((id) => prefetchedProductsMap.get(id))
        .filter((p) => isProductAvailable(p, storeIdSet, excludedStoreIdSet));
    } else {
      const fetched = await prisma.product.findMany({
        where: {
          ...buildActiveProductWhere(context.serviceableStoreIds, context.excludeStoreIds),
          id: { in: productIds },
        },
        include: {
          ...RECOMMENDATION_PRODUCT_INCLUDE,
          productFeature: true,
        },
      });
      products = fetched.filter((p) => isProductAvailable(p, storeIdSet, excludedStoreIdSet));
    }

    // Retrieve user recommendation profile once (use preloaded profile if present)
    const profile =
      context.userProfile !== undefined
        ? context.userProfile
        : await featureStoreService.buildUserProfile(context.userId, context.sessionId);
    let userFavCategories: Array<{ categoryId: string; score: number }> = [];
    let userFavSellers: Array<{ sellerId: string; score: number }> = [];
    let recentProductIds: string[] = [];

    if (profile) {
      try {
        if (profile.favoriteCategories) userFavCategories = JSON.parse(profile.favoriteCategories);
        if (profile.favoriteSellers) userFavSellers = JSON.parse(profile.favoriteSellers);
        if (profile.recentProductIds) recentProductIds = JSON.parse(profile.recentProductIds);
      } catch (_) {}
    }

    // Incorporate live context views immediately before event batch persistence finishes
    if (context.recentViewedIds && context.recentViewedIds.length > 0) {
      recentProductIds = Array.from(new Set([...context.recentViewedIds, ...recentProductIds]));
    }

    const config = recommendationConfigManager.getConfig();
    const profileName = options?.profile;
    const weights = profileName
      ? normalizeRankingWeights(config.sectionRankingWeights[profileName], config.rankingWeights)
      : config.rankingWeights;

    // Group candidate sources & real metadata per product (no positional rawScore blending)
    const behavioralSources = new Set([
      'LIGHTFM',
      'SIMILAR',
      'FBT',
      'PERSONAL_HISTORY',
      'CATEGORY',
      'SELLER',
    ]);
    const productSourcesMap = new Map<
      string,
      {
        sources: Set<string>;
        maxRawScore: number;
        maxBehavioralRawScore: number;
        recentMomentumScore: number;
        featureTrendingOverride: number;
      }
    >();
    for (const c of candidates) {
      if (!productSourcesMap.has(c.productId)) {
        productSourcesMap.set(c.productId, {
          sources: new Set(),
          maxRawScore: 0,
          maxBehavioralRawScore: 0,
          recentMomentumScore: 0,
          featureTrendingOverride: 0,
        });
      }
      const item = productSourcesMap.get(c.productId)!;
      item.sources.add(c.source);
      if (Array.isArray(c.sources)) {
        for (const s of c.sources) item.sources.add(s);
      }
      if (c.rawScore > item.maxRawScore) item.maxRawScore = c.rawScore;
      if (behavioralSources.has(c.source) && c.rawScore > item.maxBehavioralRawScore) {
        item.maxBehavioralRawScore = c.rawScore;
      }
      const metaMomentum = Number(c.sourceMetadata?.recentMomentumScore ?? 0);
      if (Number.isFinite(metaMomentum) && metaMomentum > item.recentMomentumScore) {
        item.recentMomentumScore = metaMomentum;
      }
      const metaTrending = Number(c.sourceMetadata?.trendingScore ?? 0);
      if (Number.isFinite(metaTrending) && metaTrending > item.featureTrendingOverride) {
        item.featureTrendingOverride = metaTrending;
      }
    }

    const cartSet = new Set(context.cartProductIds || []);
    const scoredList: ScoredCandidate[] = [];

    for (const product of products) {
      const sourceInfo = productSourcesMap.get(product.id) || {
        sources: new Set(['POPULAR']),
        maxRawScore: 0,
        maxBehavioralRawScore: 0,
        recentMomentumScore: 0,
        featureTrendingOverride: 0,
      };
      const sources = Array.from(sourceInfo.sources);

      // 1. Personalization Score [0, 1]
      let personalizationScore = 0;
      const catMatch = userFavCategories.find((c) => c.categoryId === product.categoryId);
      if (catMatch) {
        personalizationScore += 0.5 * Math.min(1.0, catMatch.score / 10);
      }
      const sellerMatch = userFavSellers.find((s) => s.sellerId === product.store?.sellerId);
      if (sellerMatch) {
        personalizationScore += 0.3 * Math.min(1.0, sellerMatch.score / 10);
      }
      if (recentProductIds.includes(product.id)) {
        personalizationScore += 0.15;
      }
      if (sources.includes('SIMILAR') || sources.includes('FBT')) {
        personalizationScore += 0.35;
      }
      if (sources.includes('LIGHTFM')) {
        personalizationScore += 0.30;
      }
      personalizationScore = Math.min(1.0, personalizationScore);

      // 2. Behavior Similarity Score [0, 1]
      // For section-specific profiles, exclude positional non-behavioral rawScores
      // so FOR_YOU, TRENDING, and POPULAR do not collapse to identical index rankings.
      const behaviorSimilarityScore = profileName
        ? Math.min(1.0, Math.max(0, sourceInfo.maxBehavioralRawScore))
        : Math.min(1.0, Math.max(0, sourceInfo.maxRawScore));

      // 3. Popularity Score [0, 1] (real historical sales & reviews only)
      const feature = product.productFeature;
      const soldCount = product.soldCount || 0;
      const reviewCount = product.reviewCount || 0;
      const featurePop = Number(feature?.popularityScore ?? 0);
      const rawPop =
        Number.isFinite(featurePop) && featurePop > 0
          ? featurePop
          : soldCount * 2 + reviewCount;
      const popularityScore = rawPop > 0 ? Math.min(1.0, Math.log10(rawPop + 1) / 4) : 0;

      // 4. Trending Score [0, 1] (NEVER fabricate default trending signal)
      const rawFeatureTrending = Number(feature?.trendingScore ?? 0);
      const featureTrending =
        Number.isFinite(rawFeatureTrending) && rawFeatureTrending > 0
          ? rawFeatureTrending
          : sourceInfo.featureTrendingOverride > 0
            ? sourceInfo.featureTrendingOverride
            : 0;
      const eventMomentum = sourceInfo.recentMomentumScore;
      const trendingScore = normalizeTrendingScore(featureTrending, eventMomentum);

      // TRENDING strictly requires real positive momentum; exclude missing/zero entries.
      if (profileName === 'TRENDING' && trendingScore <= 0) {
        continue;
      }

      // 5. Purchase Association (FBT) Score [0, 1]
      const purchaseAssociationScore = sources.includes('FBT') ? 0.9 : 0.0;

      // 6. Freshness Score [0, 1]
      const freshnessScore =
        feature?.freshnessScore ?? featureStoreService.calculateFreshnessScore(product.createdAt);

      // 7. Product Quality Score (Bayesian rating + review confidence) [0, 1]
      const bayesianRating = featureStoreService.calculateBayesianRating(
        product.rating || 0,
        product.reviewCount || 0
      );
      const productQualityScore = bayesianRating / 5.0;

      // 8. Seller Quality Score [0, 1]
      const storeRating = product.store?.rating ?? 4.0;
      const sellerQualityScore = Math.min(1.0, storeRating / 5.0);

      // 9. Campaign Relevance Score [0, 1]
      const campaignRelevanceScore =
        sources.includes('CAMPAIGN') || product.isFeatured ? 0.95 : 0.0;

      // 10. Price Relevance Score [0, 1]
      let priceRelevanceScore = 0.5;
      if (profile?.preferredPriceMin !== undefined && profile?.preferredPriceMax !== undefined) {
        const productPrice = TaxMath.toNumber(product.price);
        if (productPrice >= profile.preferredPriceMin && productPrice <= profile.preferredPriceMax) {
          priceRelevanceScore = 1.0;
        } else {
          const dist = Math.min(
            Math.abs(productPrice - profile.preferredPriceMin),
            Math.abs(productPrice - profile.preferredPriceMax)
          );
          priceRelevanceScore = Math.max(0.1, 1.0 - dist / 5000);
        }
      }

      // Final Score Calculation with profile-specific normalized weights
      let finalScore =
        personalizationScore * weights.personalization +
        behaviorSimilarityScore * weights.behaviorSimilarity +
        popularityScore * weights.popularity +
        trendingScore * weights.trending +
        purchaseAssociationScore * weights.purchaseAssociation +
        freshnessScore * weights.freshness +
        productQualityScore * weights.productQuality +
        sellerQualityScore * weights.sellerQuality +
        campaignRelevanceScore * weights.campaignRelevance +
        priceRelevanceScore * weights.priceRelevance;

      if (cartSet.has(product.id)) {
        finalScore *= 0.6;
      }

      // Recommendation Explanation
      const explanation = this.generateExplanation(sources, product, catMatch, profileName);

      scoredList.push({
        productId: product.id,
        product,
        candidateSources: sources,
        personalizationScore,
        behaviorSimilarityScore,
        popularityScore,
        trendingScore,
        purchaseAssociationScore,
        freshnessScore,
        productQualityScore,
        sellerQualityScore,
        campaignRelevanceScore,
        priceRelevanceScore,
        finalScore,
        isExploration: false,
        explanation,
      });
    }

    // Sort descending by finalScore with profile-specific deterministic tie-breakers
    scoredList.sort((a, b) => {
      if (Math.abs(b.finalScore - a.finalScore) > 1e-6) {
        return b.finalScore - a.finalScore;
      }
      if (profileName === 'TRENDING') {
        const trendDiff = b.trendingScore - a.trendingScore;
        if (Math.abs(trendDiff) > 1e-6) return trendDiff;
      } else if (profileName === 'POPULAR') {
        const soldDiff = (b.product.soldCount ?? 0) - (a.product.soldCount ?? 0);
        if (soldDiff !== 0) return soldDiff;
        const revDiff = (b.product.reviewCount ?? 0) - (a.product.reviewCount ?? 0);
        if (revDiff !== 0) return revDiff;
        const qualDiff = b.productQualityScore - a.productQualityScore;
        if (Math.abs(qualDiff) > 1e-6) return qualDiff;
      } else {
        const persDiff = b.personalizationScore - a.personalizationScore;
        if (Math.abs(persDiff) > 1e-6) return persDiff;
      }
      const soldDiff = (b.product.soldCount ?? 0) - (a.product.soldCount ?? 0);
      if (soldDiff !== 0) return soldDiff;
      return a.productId.localeCompare(b.productId);
    });
    return scoredList;
  }

  /**
   * Deterministic human-readable explanation builder with bilingual support.
   */
  private generateExplanation(
    sources: string[],
    product: any,
    categoryMatch?: any,
    profileName?: HomeSectionRankingProfile
  ): RecommendationExplanation {
    if (profileName === 'TRENDING') {
      return {
        reason: 'Trending now based on recent activity',
        reasonAr: 'رائج الآن بناءً على التفاعل الحديث',
        sourceType: 'TRENDING',
      };
    }
    if (profileName === 'POPULAR') {
      return {
        reason: 'Top seller & highly rated',
        reasonAr: 'من الأكثر مبيعاً والأعلى تقييماً',
        sourceType: 'POPULAR',
      };
    }
    if (sources.includes('FBT')) {
      return {
        reason: 'Frequently bought together',
        reasonAr: 'غالباً ما يُشترى معاً',
        sourceType: 'FREQUENTLY_BOUGHT_TOGETHER',
      };
    }
    if (sources.includes('SIMILAR')) {
      return {
        reason: 'Because you viewed similar items',
        reasonAr: 'لأنك شاهدت منتجات مشابهة',
        sourceType: 'BECAUSE_YOU_VIEWED',
      };
    }
    if (sources.includes('TRENDING')) {
      return {
        reason: 'Trending now in marketplace',
        reasonAr: 'رائج الآن في سوقناا',
        sourceType: 'TRENDING',
      };
    }
    if (sources.includes('CAMPAIGN')) {
      return {
        reason: 'Special promotional campaign pick',
        reasonAr: 'عرض مميز وحصري',
        sourceType: 'CAMPAIGN',
      };
    }
    if (categoryMatch) {
      const catName = product.category?.nameEn || 'your favorites';
      const catNameAr = product.category?.nameAr || 'المفضلة لديك';
      return {
        reason: `Popular in ${catName}`,
        reasonAr: `الأكثر طلباً في ${catNameAr}`,
        sourceType: 'CATEGORY_POPULAR',
        sourceName: catName,
        sourceNameAr: catNameAr,
      };
    }
    if (sources.includes('LIGHTFM')) {
      return {
        reason: 'Picked for your interests',
        reasonAr: 'مختار وفق اهتماماتك',
        sourceType: 'ML_PERSONALIZED',
      };
    }
    return {
      reason: 'Recommended for you',
      reasonAr: 'موصى به لك',
      sourceType: 'RECOMMENDED',
    };
  }
}

export const recommendationRankerV2 = new RecommendationRankerV2();

import { prisma } from '../../../database/prisma';
import { redisService } from '../../../database/redis';
import { CandidateProduct, MlCallMeta, RecommendationContext } from '../types/recommendation.types';
import { featureStoreService } from './feature-store.service';
import { contentSimilarityService } from './content-similarity.service';
import { associationRulesService } from './association-rules.service';
import { pythonBridgeService } from './python-bridge.service';
import { recommendationConfigManager } from '../config/recommendation.config';
import { buildActiveProductWhere } from '../utils/product-availability.util';

export class CandidateGeneratorService {
  /**
   * Stage 1: Multi-Source Candidate Retrieval
   * Gathers up to ~500 candidate products across multiple independent channels.
   */
  async generateCandidates(
    context: RecommendationContext,
    targetPoolSize = 500,
    preloaded?: {
      trendingCandidates?: CandidateProduct[] | Promise<CandidateProduct[]>;
      popularCandidates?: CandidateProduct[] | Promise<CandidateProduct[]>;
      newArrivalCandidates?: CandidateProduct[] | Promise<CandidateProduct[]>;
      mlMetaOut?: MlCallMeta;
    }
  ): Promise<CandidateProduct[]> {
    if (context.serviceableStoreIds !== undefined && context.serviceableStoreIds.length === 0) {
      return [];
    }

    // Fetch userProfile ONCE if not already attached
    let enrichedContext = context;
    if (context.userProfile === undefined && (context.userId || context.sessionId)) {
      const profile = await featureStoreService.buildUserProfile(
        context.userId,
        context.sessionId,
        { forceRefresh: context.forceRefresh }
      );
      enrichedContext = { ...context, userProfile: profile };
    }

    const candidateMap = new Map<string, CandidateProduct>();

    // Preserve ALL contributing channel sources across dedupe (without changing rawScore or ranking math)
    const addCandidate = (cand: CandidateProduct) => {
      const existing = candidateMap.get(cand.productId);
      if (!existing) {
        candidateMap.set(cand.productId, {
          ...cand,
          sources: cand.sources ? Array.from(new Set([cand.source, ...cand.sources])) : [cand.source],
        });
        return;
      }
      const mergedSources = Array.from(
        new Set([
          ...(existing.sources || [existing.source]),
          ...(cand.sources || [cand.source]),
        ])
      );
      if (cand.rawScore > existing.rawScore) {
        candidateMap.set(cand.productId, {
          ...cand,
          sources: mergedSources,
        });
      } else {
        existing.sources = mergedSources;
      }
    };

    const remoteSettings = await recommendationConfigManager.getRemoteSettings({
      userId: context.userId,
      forceRefresh: context.forceRefresh,
    });
    if (!remoteSettings.recommendations_enabled) {
      return [];
    }

    // Parallel fetch from all candidate sources (reusing caller-supplied shared promises when provided)
    const [
      personalCandidates,
      lightFmCandidates,
      trendingCandidates,
      popularCandidates,
      categoryCandidates,
      sellerCandidates,
      campaignCandidates,
      freshnessCandidates,
      cartFbtCandidates,
    ] = await Promise.all([
      remoteSettings.personalized_recommendations_enabled
        ? this.getPersonalHistoryCandidates(enrichedContext)
        : Promise.resolve([]),
      remoteSettings.personalized_recommendations_enabled
        ? this.getLightFmCandidates(
            enrichedContext,
            40,
            remoteSettings.recommendation_timeout_ms,
            preloaded?.mlMetaOut,
            remoteSettings.recommendation_model_version
          )
        : Promise.resolve([]),
      remoteSettings.trending_products_enabled
        ? (preloaded?.trendingCandidates
            ? Promise.resolve(preloaded.trendingCandidates)
            : this.getTrendingCandidates(60, {
                forceRefresh: context.forceRefresh,
                serviceableStoreIds: context.serviceableStoreIds,
                cityId: context.cityId,
              }))
        : Promise.resolve([]),
      preloaded?.popularCandidates
        ? Promise.resolve(preloaded.popularCandidates)
        : this.getPopularCandidates(80, {
            forceRefresh: context.forceRefresh,
            serviceableStoreIds: context.serviceableStoreIds,
            cityId: context.cityId,
          }),
      remoteSettings.personalized_recommendations_enabled
        ? this.getCategoryAffinityCandidates(enrichedContext, 80)
        : Promise.resolve([]),
      remoteSettings.personalized_recommendations_enabled
        ? this.getSellerAffinityCandidates(enrichedContext, 50)
        : Promise.resolve([]),
      this.getCampaignCandidates(40, context.serviceableStoreIds, context.excludeStoreIds),
      preloaded?.newArrivalCandidates
        ? Promise.resolve(preloaded.newArrivalCandidates)
        : this.getNewArrivalCandidates(50, context.serviceableStoreIds, context.excludeStoreIds),
      remoteSettings.personalized_recommendations_enabled
        ? this.getCartAndWishlistComplementaryCandidates(enrichedContext, 40)
        : Promise.resolve([]),
    ]);

    personalCandidates.forEach(addCandidate);
    lightFmCandidates.forEach(addCandidate);
    trendingCandidates.forEach(addCandidate);
    popularCandidates.forEach(addCandidate);
    categoryCandidates.forEach(addCandidate);
    sellerCandidates.forEach(addCandidate);
    campaignCandidates.forEach(addCandidate);
    freshnessCandidates.forEach(addCandidate);
    cartFbtCandidates.forEach(addCandidate);

    return Array.from(candidateMap.values()).slice(0, targetPoolSize);
  }

  /**
   * Candidate Channel: Optional Python LightFM Hybrid ML Model
   * Runs only for authenticated users when REC_ML_ENABLED=true and config flags are active.
   * Node.js still enforces all real catalog eligibility, stock, and diversity rules downstream.
   */
  private async getLightFmCandidates(
    context: RecommendationContext,
    limit = 40,
    timeoutMs?: number,
    mlMetaOut?: MlCallMeta,
    configuredModelVersion?: string
  ): Promise<CandidateProduct[]> {
    if (
      !context.userId ||
      !pythonBridgeService.isEnabled() ||
      !recommendationConfigManager.getFlag('mlRecommendations.enabled') ||
      !recommendationConfigManager.getFlag('lightfm.enabled')
    ) {
      if (mlMetaOut) {
        mlMetaOut.attempted = false;
        mlMetaOut.succeeded = false;
        mlMetaOut.modelVersion = null;
        mlMetaOut.candidateCount = 0;
        mlMetaOut.fallbackReason = !context.userId
          ? 'cold_start'
          : !pythonBridgeService.isEnabled()
            ? 'ml_disabled'
            : null;
      }
      return [];
    }

    const expectedModelVersion =
      configuredModelVersion && configuredModelVersion !== 'auto'
        ? configuredModelVersion
        : undefined;

    try {
      const detailed = await pythonBridgeService.getPythonRecommendationsDetailed(context.userId, limit, {
        timeoutMs,
        expectedModelVersion,
      });
      if (mlMetaOut) {
        mlMetaOut.attempted = detailed.attempted;
        mlMetaOut.succeeded = detailed.succeeded;
        mlMetaOut.modelVersion = detailed.modelVersion;
        mlMetaOut.candidateCount = detailed.recs.length;
        mlMetaOut.fallbackReason = detailed.fallbackReason;
      }
      if (!detailed.recs || detailed.recs.length === 0) return [];

      // Normalize raw scores to [0.4, 0.95] preserving rank order
      // Note: these are uncalibrated rank-preserving scores, NOT probabilities.
      const maxScore = Math.max(...detailed.recs.map((r) => r.score));
      const minScore = Math.min(...detailed.recs.map((r) => r.score));
      const span = maxScore - minScore;

      return detailed.recs.map((r) => ({
        productId: r.productId,
        source: 'LIGHTFM' as const,
        sources: ['LIGHTFM'],
        rawScore: span > 1e-6 ? 0.4 + ((r.score - minScore) / span) * 0.55 : 0.75,
        sourceMetadata: { modelScore: r.score, modelVersion: detailed.modelVersion },
      }));
    } catch {
      if (mlMetaOut) {
        mlMetaOut.attempted = true;
        mlMetaOut.succeeded = false;
        mlMetaOut.candidateCount = 0;
        mlMetaOut.fallbackReason = 'ml_error';
      }
      return [];
    }
  }

  /**
   * Candidate Channel: Personal History (Recently viewed, wishlist, cart)
   */
  private async getPersonalHistoryCandidates(context: RecommendationContext): Promise<CandidateProduct[]> {
    const candidates: CandidateProduct[] = [];
    const { userId, sessionId } = context;

    let recentProductIds: string[] = [];
    if (context.recentViewedIds && context.recentViewedIds.length > 0) {
      recentProductIds = context.recentViewedIds;
    } else {
      const profile =
        context.userProfile !== undefined
          ? context.userProfile
          : await featureStoreService.buildUserProfile(userId, sessionId);
      if (profile && profile.recentProductIds) {
        try {
          recentProductIds = JSON.parse(profile.recentProductIds);
        } catch (_) {}
      }
    }

    if (recentProductIds.length === 0) return [];

    // Fetch similar candidates in parallel for top 4 viewed items
    const seedIds = recentProductIds.slice(0, 4);
    const storeIdSet = context.serviceableStoreIds ? new Set(context.serviceableStoreIds) : null;
    const excludedStoreIdSet =
      context.excludeStoreIds && context.excludeStoreIds.length > 0
        ? new Set(context.excludeStoreIds)
        : null;
    const similarBatches = await Promise.all(
      seedIds.map((pid) => contentSimilarityService.getSimilarProducts(pid, 8).catch(() => []))
    );

    similarBatches.forEach((similar, seedIdx) => {
      const pid = seedIds[seedIdx];
      similar.forEach((p: any, idx: number) => {
        const sId = p.storeId || p.store?.id;
        if (excludedStoreIdSet && sId && excludedStoreIdSet.has(sId)) return;
        if (storeIdSet) {
          if (!sId || !storeIdSet.has(sId)) return;
        }
        candidates.push({
          productId: p.id,
          source: 'SIMILAR',
          rawScore: Math.max(0.2, 0.9 - idx * 0.05),
          sourceMetadata: { sourceProductId: pid },
        });
      });
    });

    return candidates;
  }

  /**
   * Candidate Channel: Trending Products (Recent acceleration)
   */
  async getTrendingCandidates(
    limit = 60,
    options?: { forceRefresh?: boolean; serviceableStoreIds?: string[]; cityId?: string }
  ): Promise<CandidateProduct[]> {
    if (options?.serviceableStoreIds !== undefined && options.serviceableStoreIds.length === 0) {
      return [];
    }

    const recVer = await redisService.getCacheVersion('recommendations');
    const cityKey = options?.cityId || (options?.serviceableStoreIds ? 'filtered' : 'all');
    const cacheKey = `recommendations:trending:v${recVer}:candidates:${limit}:${cityKey}`;
    if (!options?.forceRefresh && !options?.serviceableStoreIds) {
      const cached = await redisService.getJson<CandidateProduct[]>(cacheKey);
      if (cached) return cached;
    }

    const activeProductWhere = buildActiveProductWhere(options?.serviceableStoreIds);

    // Fetch from ProductFeature trendingScore joined to active/in-stock products
    const features = await prisma.productFeature.findMany({
      where: {
        isActive: true,
        stock: { gt: 0 },
        product: activeProductWhere,
      },
      orderBy: [{ trendingScore: 'desc' }, { freshnessScore: 'desc' }],
      take: limit,
      select: { productId: true, trendingScore: true },
    });

    let candidates: CandidateProduct[] = features.map((f, idx) => ({
      productId: f.productId,
      source: 'TRENDING' as const,
      rawScore: Math.max(0.5, 1.0 - idx * 0.01),
    }));

    // Top-up with active sold/fresh products if ProductFeature hasn't populated enough items
    if (candidates.length < Math.min(limit, 16)) {
      const existingIds = candidates.map((c) => c.productId);
      const fallback = await prisma.product.findMany({
        where: {
          ...activeProductWhere,
          ...(existingIds.length > 0 ? { id: { notIn: existingIds } } : {}),
        },
        orderBy: [{ soldCount: 'desc' }, { createdAt: 'desc' }],
        take: limit - candidates.length,
        select: { id: true },
      });
      candidates.push(
        ...fallback.map((p, idx) => ({
          productId: p.id,
          source: 'TRENDING' as const,
          rawScore: Math.max(0.3, 0.8 - (candidates.length + idx) * 0.01),
        }))
      );
    }

    if (!options?.serviceableStoreIds) {
      await redisService.setJson(cacheKey, candidates, 900); // 15 min
    }
    return candidates;
  }

  /**
   * Candidate Channel: Popular Products (Long-term weighted engagement)
   */
  async getPopularCandidates(
    limit = 80,
    options?: { forceRefresh?: boolean; serviceableStoreIds?: string[]; cityId?: string }
  ): Promise<CandidateProduct[]> {
    if (options?.serviceableStoreIds !== undefined && options.serviceableStoreIds.length === 0) {
      return [];
    }

    const recVer = await redisService.getCacheVersion('recommendations');
    const cityKey = options?.cityId || (options?.serviceableStoreIds ? 'filtered' : 'all');
    const cacheKey = `recommendations:popular:v${recVer}:candidates:${limit}:${cityKey}`;
    if (!options?.forceRefresh && !options?.serviceableStoreIds) {
      const cached = await redisService.getJson<CandidateProduct[]>(cacheKey);
      if (cached) return cached;
    }

    const activeWhere = buildActiveProductWhere(options?.serviceableStoreIds);

    const products = await prisma.product.findMany({
      where: activeWhere,
      orderBy: [
        { soldCount: 'desc' },
        { rating: 'desc' },
        { reviewCount: 'desc' },
        { createdAt: 'desc' },
      ],
      take: limit,
      select: { id: true, soldCount: true, rating: true },
    });

    const candidates = products.map((p, idx) => ({
      productId: p.id,
      source: 'POPULAR' as const,
      rawScore: Math.max(0.3, 1.0 - idx * 0.01),
    }));

    if (!options?.serviceableStoreIds) {
      await redisService.setJson(cacheKey, candidates, 1800); // 30 min
    }
    return candidates;
  }

  /**
   * Candidate Channel: Category Affinity
   */
  private async getCategoryAffinityCandidates(context: RecommendationContext, limit = 80): Promise<CandidateProduct[]> {
    const { userId, sessionId } = context;
    const profile =
      context.userProfile !== undefined
        ? context.userProfile
        : await featureStoreService.buildUserProfile(userId, sessionId);
    if (!profile || !profile.favoriteCategories) return [];

    let favoriteCategories: Array<{ categoryId: string; score: number }> = [];
    try {
      favoriteCategories = JSON.parse(profile.favoriteCategories);
    } catch (_) {
      return [];
    }

    if (favoriteCategories.length === 0) return [];

    const topCategoryIds = favoriteCategories.slice(0, 3).map((c) => c.categoryId);
    const activeWhere = buildActiveProductWhere(context.serviceableStoreIds, context.excludeStoreIds);

    const products = await prisma.product.findMany({
      where: {
        ...activeWhere,
        categoryId: { in: topCategoryIds },
      },
      orderBy: [{ soldCount: 'desc' }, { createdAt: 'desc' }],
      take: limit,
      select: { id: true, categoryId: true },
    });

    return products.map((p, idx) => ({
      productId: p.id,
      source: 'CATEGORY' as const,
      rawScore: Math.max(0.3, 0.88 - idx * 0.005),
      sourceMetadata: { categoryId: p.categoryId },
    }));
  }

  /**
   * Candidate Channel: Seller Affinity
   */
  private async getSellerAffinityCandidates(context: RecommendationContext, limit = 50): Promise<CandidateProduct[]> {
    const { userId, sessionId } = context;
    const profile =
      context.userProfile !== undefined
        ? context.userProfile
        : await featureStoreService.buildUserProfile(userId, sessionId);
    if (!profile || !profile.favoriteSellers) return [];

    let favoriteSellers: Array<{ sellerId: string; score: number }> = [];
    try {
      favoriteSellers = JSON.parse(profile.favoriteSellers);
    } catch (_) {
      return [];
    }

    if (favoriteSellers.length === 0) return [];

    const topSellerIds = favoriteSellers.slice(0, 3).map((s) => s.sellerId);
    const activeWhere = buildActiveProductWhere(context.serviceableStoreIds, context.excludeStoreIds);

    const products = await prisma.product.findMany({
      where: {
        ...activeWhere,
        store: {
          ...activeWhere.store,
          sellerId: { in: topSellerIds },
        },
      },
      orderBy: [{ soldCount: 'desc' }, { createdAt: 'desc' }],
      take: limit,
      select: { id: true, store: { select: { sellerId: true } } },
    });

    return products.map((p, idx) => ({
      productId: p.id,
      source: 'SELLER' as const,
      rawScore: Math.max(0.3, 0.8 - idx * 0.01),
      sourceMetadata: { sellerId: p.store.sellerId },
    }));
  }

  /**
   * Candidate Channel: Active Campaigns & Flash Sales
   */
  private async getCampaignCandidates(
    limit = 40,
    serviceableStoreIds?: string[],
    excludeStoreIds?: string[]
  ): Promise<CandidateProduct[]> {
    const now = new Date();
    const activeProductWhere = buildActiveProductWhere(serviceableStoreIds, excludeStoreIds);

    const flashItems = await prisma.flashSaleItem.findMany({
      where: {
        status: 'ACTIVE',
        campaign: {
          status: 'ACTIVE',
          startAt: { lte: now },
          endAt: { gte: now },
        },
        product: activeProductWhere,
      },
      take: limit,
      select: { productId: true, flashSalePrice: true, discountValue: true },
    });

    return flashItems.map((fi, idx) => ({
      productId: fi.productId,
      source: 'CAMPAIGN' as const,
      rawScore: Math.max(0.4, 0.95 - idx * 0.01),
      sourceMetadata: { isFlashSale: true },
    }));
  }

  /**
   * Candidate Channel: New Arrivals
   */
  private async getNewArrivalCandidates(
    limit = 50,
    serviceableStoreIds?: string[],
    excludeStoreIds?: string[]
  ): Promise<CandidateProduct[]> {
    const activeWhere = buildActiveProductWhere(serviceableStoreIds, excludeStoreIds);

    const products = await prisma.product.findMany({
      where: activeWhere,
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true },
    });

    return products.map((p, idx) => ({
      productId: p.id,
      source: 'NEW_ARRIVALS' as const,
      rawScore: Math.max(0.3, 0.78 - idx * 0.01),
    }));
  }

  /**
   * Candidate Channel: Cart and Wishlist Complementary / FBT
   */
  private async getCartAndWishlistComplementaryCandidates(
    context: RecommendationContext,
    limit = 40
  ): Promise<CandidateProduct[]> {
    const candidates: CandidateProduct[] = [];
    const sourceIds: string[] = [];

    if (context.cartProductIds && context.cartProductIds.length > 0) {
      sourceIds.push(...context.cartProductIds);
    }
    if (context.wishlistProductIds && context.wishlistProductIds.length > 0) {
      sourceIds.push(...context.wishlistProductIds.slice(0, 3));
    }

    if (sourceIds.length === 0) return [];

    const seedIds = sourceIds.slice(0, 4);
    const cartSet = new Set(context.cartProductIds || []);
    const storeIdSet = context.serviceableStoreIds ? new Set(context.serviceableStoreIds) : null;
    const excludedStoreIdSet =
      context.excludeStoreIds && context.excludeStoreIds.length > 0
        ? new Set(context.excludeStoreIds)
        : null;

    const batches = await Promise.all(
      seedIds.map((pid) => associationRulesService.getFrequentlyBoughtTogether(pid, 5).catch(() => []))
    );

    batches.forEach((fbt, seedIdx) => {
      const pid = seedIds[seedIdx];
      fbt.forEach((p: any, idx: number) => {
        if (cartSet.has(p.id)) return;
        const sId = p.storeId || p.store?.id;
        if (excludedStoreIdSet && sId && excludedStoreIdSet.has(sId)) return;
        if (storeIdSet) {
          if (!sId || !storeIdSet.has(sId)) return;
        }
        candidates.push({
          productId: p.id,
          source: 'FBT' as const,
          rawScore: Math.max(0.3, 0.85 - idx * 0.05),
          sourceMetadata: { sourceProductId: pid },
        });
      });
    });

    return candidates.slice(0, limit);
  }
}

export const candidateGeneratorService = new CandidateGeneratorService();

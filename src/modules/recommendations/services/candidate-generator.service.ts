import { prisma } from '../../../database/prisma';
import { redisService } from '../../../database/redis';
import { CandidateProduct, MlCallMeta, RecommendationContext } from '../types/recommendation.types';
import { featureStoreService } from './feature-store.service';
import { contentSimilarityService } from './content-similarity.service';
import { associationRulesService } from './association-rules.service';
import { pythonBridgeService } from './python-bridge.service';
import { recommendationConfigManager } from '../config/recommendation.config';
import { buildActiveProductWhere } from '../utils/product-availability.util';
import { normalizeMomentumSignal } from './ranking-engine.service';

export interface TrendingEventRow {
  productId: string | null;
  userId?: string | null;
  sessionId?: string | null;
  eventType: string;
  timestamp: Date;
}

const GENERIC_SESSION_IDS = new Set([
  '',
  'guest',
  'anonymous',
  'anonymous_session',
  'customer_session',
]);

const DAMPENED_SINGLE_ACTION_EVENTS = new Set([
  'PRODUCT_VIEW',
  'PRODUCT_CLICK',
  'PRODUCT_IMAGE_VIEW',
  'PRODUCT_SHARE',
  'FLASH_SALE_CLICK',
  'CAMPAIGN_CLICK',
  'SEARCH_RESULT_CLICK',
]);

const TRENDING_EVENT_TYPES = [
  'PURCHASE',
  'ORDER_COMPLETED',
  'ADD_TO_CART',
  'REMOVE_FROM_CART',
  'ADD_TO_WISHLIST',
  'REMOVE_FROM_WISHLIST',
  'PRODUCT_SHARE',
  'PRODUCT_CLICK',
  'FLASH_SALE_CLICK',
  'CAMPAIGN_CLICK',
  'PRODUCT_VIEW',
] as const;

function resolveEventActorKey(ev: TrendingEventRow): string | null {
  const uid = typeof ev.userId === 'string' ? ev.userId.trim() : '';
  if (uid) return `u:${uid}`;
  const sid = typeof ev.sessionId === 'string' ? ev.sessionId.trim() : '';
  if (sid && !GENERIC_SESSION_IDS.has(sid.toLowerCase())) return `s:${sid}`;
  return null;
}

/**
 * Pure time-decayed momentum aggregator with actor-level dampening.
 * - Ignores future-dated events (timestamp > nowMs).
 * - Caps repeated views/clicks per (actor, product, eventType) to prevent bot/refresh inflation.
 * - Balances ADD/REMOVE cart & wishlist events per actor so rapid add/remove/add cannot inflate scores.
 * - Applies conservative weight (0.25x) to events missing valid userId & sessionId.
 * - Uses caller-supplied config eventWeights (no duplicated hardcoded table).
 */
export function computeEventTrendingMomentum(
  events: TrendingEventRow[],
  nowMs: number,
  eventWeights: Record<string, number>
): Array<{ productId: string; recentMomentumScore: number }> {
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const twoDaysMs = 48 * 60 * 60 * 1000;
  const stats = new Map<string, { decayed: number; recent48h: number; prev120h: number }>();

  // Per-(actor, product) tracking to dampen spam & net out cart/wishlist toggles
  const actorEventCounts = new Map<string, number>();
  const actorCartNet = new Map<string, { value: number; latestTs: number }>();
  const actorWishlistNet = new Map<string, { value: number; latestTs: number }>();
  const unattributedCounts = new Map<string, number>();

  // Process oldest -> newest so add/remove toggles resolve cleanly
  const ordered = [...events].sort(
    (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
  );

  for (const ev of ordered) {
    const pid = ev.productId;
    if (!pid) continue;
    const ts = ev.timestamp.getTime();
    if (!Number.isFinite(ts) || ts > nowMs || nowMs - ts > sevenDaysMs) continue;

    const eventType = String(ev.eventType);
    const weight = Number(eventWeights[eventType] ?? 0);
    if (!Number.isFinite(weight) || weight === 0) continue;

    const ageMs = nowMs - ts;
    const decay = Math.pow(0.5, ageMs / (60 * 60 * 1000) / 48); // 48h half-life
    const actorKey = resolveEventActorKey(ev);

    // Track net cart / wishlist state for identified actors
    if (actorKey && (eventType === 'ADD_TO_CART' || eventType === 'REMOVE_FROM_CART')) {
      const k = `${actorKey}|${pid}`;
      const prev = actorCartNet.get(k) || { value: 0, latestTs: ts };
      const next =
        eventType === 'ADD_TO_CART'
          ? Math.min(1, prev.value + 1)
          : Math.max(0, prev.value - 1);
      actorCartNet.set(k, { value: next, latestTs: ts });
      continue;
    }
    if (actorKey && (eventType === 'ADD_TO_WISHLIST' || eventType === 'REMOVE_FROM_WISHLIST')) {
      const k = `${actorKey}|${pid}`;
      const prev = actorWishlistNet.get(k) || { value: 0, latestTs: ts };
      const next =
        eventType === 'ADD_TO_WISHLIST'
          ? Math.min(1, prev.value + 1)
          : Math.max(0, prev.value - 1);
      actorWishlistNet.set(k, { value: next, latestTs: ts });
      continue;
    }

    let effectiveWeight = weight;
    if (actorKey) {
      const key = `${actorKey}|${pid}|${eventType}`;
      const count = (actorEventCounts.get(key) || 0) + 1;
      actorEventCounts.set(key, count);

      if (DAMPENED_SINGLE_ACTION_EVENTS.has(eventType)) {
        // Count at most one full browse/click event per actor per product per window
        if (count > 1) continue;
      } else if (count > 1) {
        // Repeat legitimate purchases/orders get gentle diminishing weight
        effectiveWeight = weight / Math.sqrt(count);
      }
    } else {
      // Unattributed guest event (no userId or usable sessionId): conservative dampening
      if (weight < 0) continue; // Cannot safely pair negative toggle without actor ID
      const uKey = `${pid}|${eventType}`;
      const count = (unattributedCounts.get(uKey) || 0) + 1;
      unattributedCounts.set(uKey, count);
      effectiveWeight = (weight * 0.25) / Math.sqrt(count);
    }

    let s = stats.get(pid);
    if (!s) {
      s = { decayed: 0, recent48h: 0, prev120h: 0 };
      stats.set(pid, s);
    }
    s.decayed += effectiveWeight * decay;
    if (ageMs <= twoDaysMs) {
      s.recent48h += effectiveWeight;
    } else {
      s.prev120h += effectiveWeight;
    }
  }

  // Apply netted cart / wishlist contributions per identified actor
  const addNetToggle = (
    map: Map<string, { value: number; latestTs: number }>,
    positiveWeight: number
  ) => {
    if (!Number.isFinite(positiveWeight) || positiveWeight <= 0) return;
    for (const [k, entry] of map.entries()) {
      if (entry.value <= 0) continue;
      const sep = k.lastIndexOf('|');
      const pid = k.slice(sep + 1);
      const ageMs = Math.max(0, nowMs - entry.latestTs);
      const decay = Math.pow(0.5, ageMs / (60 * 60 * 1000) / 48);
      let s = stats.get(pid);
      if (!s) {
        s = { decayed: 0, recent48h: 0, prev120h: 0 };
        stats.set(pid, s);
      }
      const contrib = positiveWeight * entry.value;
      s.decayed += contrib * decay;
      if (ageMs <= twoDaysMs) {
        s.recent48h += contrib;
      } else {
        s.prev120h += contrib;
      }
    }
  };

  addNetToggle(actorCartNet, Number(eventWeights['ADD_TO_CART'] ?? 0));
  addNetToggle(actorWishlistNet, Number(eventWeights['ADD_TO_WISHLIST'] ?? 0));

  return Array.from(stats.entries())
    .map(([productId, s]) => {
      const clampedDecayed = Math.max(0, s.decayed);
      if (clampedDecayed <= 0) return { productId, recentMomentumScore: 0 };
      const recent = Math.max(0, s.recent48h);
      const prevRate = Math.max(0, s.prev120h) / 2.5; // normalize 5d window to 48h equivalent
      const accel = Math.min(3.0, (recent + 0.5) / (prevRate + 0.5));
      const recentMomentumScore = clampedDecayed * (0.6 + 0.4 * Math.min(accel, 2.5));
      return { productId, recentMomentumScore };
    })
    .filter((e) => e.recentMomentumScore > 0)
    .sort((a, b) => b.recentMomentumScore - a.recentMomentumScore);
}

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
   * Candidate Channel: Trending Products (Genuine recent momentum & acceleration ONLY).
   * Uses ProductFeature.trendingScore > 0 first, then recent time-decayed RecommendationEvent
   * velocity/acceleration. Never substitutes historical soldCount or createdAt.
   */
  async getTrendingCandidates(
    limit = 60,
    options?: {
      forceRefresh?: boolean;
      serviceableStoreIds?: string[];
      excludeStoreIds?: string[];
      cityId?: string;
    }
  ): Promise<CandidateProduct[]> {
    if (options?.serviceableStoreIds !== undefined && options.serviceableStoreIds.length === 0) {
      return [];
    }

    const hasStoreFilter = Boolean(
      options?.serviceableStoreIds ||
        (options?.excludeStoreIds && options.excludeStoreIds.length > 0)
    );
    const recVer = await redisService.getCacheVersion('recommendations');
    const cityKey = options?.cityId || (hasStoreFilter ? 'filtered' : 'all');
    const cacheKey = `recommendations:trending:v${recVer}:candidates:${limit}:${cityKey}`;
    if (!options?.forceRefresh && !hasStoreFilter) {
      const cached = await redisService.getJson<CandidateProduct[]>(cacheKey);
      if (cached) return cached;
    }

    const activeProductWhere = buildActiveProductWhere(
      options?.serviceableStoreIds,
      options?.excludeStoreIds
    );

    // 1. Precomputed genuine trending signals (strictly trendingScore > 0)
    const features = await prisma.productFeature.findMany({
      where: {
        isActive: true,
        stock: { gt: 0 },
        trendingScore: { gt: 0 },
        product: activeProductWhere,
      },
      orderBy: [{ trendingScore: 'desc' }, { updatedAt: 'desc' }],
      take: Math.max(limit * 2, limit),
      select: { productId: true, trendingScore: true },
    });

    const candidateMap = new Map<string, CandidateProduct>();
    for (const f of features) {
      const ts = Number(f.trendingScore);
      if (!Number.isFinite(ts) || ts <= 0) continue;
      candidateMap.set(f.productId, {
        productId: f.productId,
        source: 'TRENDING' as const,
        rawScore: normalizeMomentumSignal(ts, 2.2),
        sourceMetadata: {
          trendingScore: ts,
          momentumSource: 'PRODUCT_FEATURE',
        },
      });
    }

    // 2. Supplement with real time-decayed recent RecommendationEvent velocity/acceleration
    //    (single indexed range query; zero per-product DB calls).
    if (candidateMap.size < limit) {
      const now = new Date();
      const nowMs = now.getTime();
      const sevenDaysAgo = new Date(nowMs - 7 * 24 * 60 * 60 * 1000);
      const configWeights = recommendationConfigManager.getConfig().eventWeights;

      const recentEvents = await prisma.recommendationEvent.findMany({
        where: {
          timestamp: { gte: sevenDaysAgo, lte: now },
          productId: { not: null },
          eventType: { in: [...TRENDING_EVENT_TYPES] as any[] },
        },
        orderBy: { timestamp: 'desc' },
        take: 2500,
        select: {
          productId: true,
          userId: true,
          sessionId: true,
          eventType: true,
          timestamp: true,
        },
      });

      const eventScored = computeEventTrendingMomentum(
        recentEvents as TrendingEventRow[],
        nowMs,
        configWeights
      ).slice(0, Math.max(limit * 2, 60));

      const missingIds = eventScored
        .map((e) => e.productId)
        .filter((id) => !candidateMap.has(id));

      if (missingIds.length > 0) {
        const activeMatches = await prisma.product.findMany({
          where: {
            ...activeProductWhere,
            id: { in: missingIds },
          },
          select: { id: true },
        });
        const activeSet = new Set(activeMatches.map((p) => p.id));
        for (const entry of eventScored) {
          if (!activeSet.has(entry.productId) || candidateMap.has(entry.productId)) continue;
          candidateMap.set(entry.productId, {
            productId: entry.productId,
            source: 'TRENDING' as const,
            rawScore: normalizeMomentumSignal(entry.recentMomentumScore, 3.5),
            sourceMetadata: {
              recentMomentumScore: entry.recentMomentumScore,
              momentumSource: 'RECENT_EVENTS',
            },
          });
        }
      }
    }

    const candidates = Array.from(candidateMap.values())
      .sort((a, b) => b.rawScore - a.rawScore)
      .slice(0, limit);

    if (!hasStoreFilter) {
      await redisService.setJson(cacheKey, candidates, 900); // 15 min
    }
    return candidates;
  }

  /**
   * Candidate Channel: Popular Products (Long-term historical sales & rating confidence).
   */
  async getPopularCandidates(
    limit = 80,
    options?: {
      forceRefresh?: boolean;
      serviceableStoreIds?: string[];
      excludeStoreIds?: string[];
      cityId?: string;
    }
  ): Promise<CandidateProduct[]> {
    if (options?.serviceableStoreIds !== undefined && options.serviceableStoreIds.length === 0) {
      return [];
    }

    const hasStoreFilter = Boolean(
      options?.serviceableStoreIds ||
        (options?.excludeStoreIds && options.excludeStoreIds.length > 0)
    );
    const recVer = await redisService.getCacheVersion('recommendations');
    const cityKey = options?.cityId || (hasStoreFilter ? 'filtered' : 'all');
    const cacheKey = `recommendations:popular:v${recVer}:candidates:${limit}:${cityKey}`;
    if (!options?.forceRefresh && !hasStoreFilter) {
      const cached = await redisService.getJson<CandidateProduct[]>(cacheKey);
      if (cached) return cached;
    }

    const activeWhere = buildActiveProductWhere(
      options?.serviceableStoreIds,
      options?.excludeStoreIds
    );

    const products = await prisma.product.findMany({
      where: activeWhere,
      orderBy: [
        { soldCount: 'desc' },
        { reviewCount: 'desc' },
        { rating: 'desc' },
      ],
      take: Math.max(limit * 2, limit),
      select: { id: true, soldCount: true, rating: true, reviewCount: true },
    });

    // Use real normalized historical popularity rather than positional index scores.
    const candidates = products
      .filter((p) => (p.soldCount || 0) > 0 || (p.reviewCount || 0) > 0 || (p.rating || 0) > 0)
      .slice(0, limit)
      .map((p) => {
        const rawPop = (p.soldCount || 0) * 2 + (p.reviewCount || 0);
        const normPop = rawPop > 0 ? Math.min(1.0, Math.log10(rawPop + 1) / 4) : 0;
        return {
          productId: p.id,
          source: 'POPULAR' as const,
          rawScore: normPop,
          sourceMetadata: {
            soldCount: p.soldCount || 0,
            reviewCount: p.reviewCount || 0,
            rating: p.rating || 0,
          },
        };
      });

    if (!hasStoreFilter) {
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

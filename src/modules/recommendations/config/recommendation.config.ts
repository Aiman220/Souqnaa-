import { RecommendationEventType } from '../types/recommendation.types';

export interface RankingWeightVector {
  personalization: number;
  behaviorSimilarity: number;
  popularity: number;
  trending: number;
  purchaseAssociation: number;
  freshness: number;
  productQuality: number;
  sellerQuality: number;
  campaignRelevance: number;
  priceRelevance: number;
}

export type HomeSectionRankingProfile = 'FOR_YOU' | 'TRENDING' | 'POPULAR';

/**
 * Safely clamps invalid/negative weights to 0 and normalizes to sum to 1.0.
 */
export function normalizeRankingWeights(
  weights: RankingWeightVector,
  fallback?: RankingWeightVector
): RankingWeightVector {
  const keys: Array<keyof RankingWeightVector> = [
    'personalization',
    'behaviorSimilarity',
    'popularity',
    'trending',
    'purchaseAssociation',
    'freshness',
    'productQuality',
    'sellerQuality',
    'campaignRelevance',
    'priceRelevance',
  ];
  const cleaned = {} as RankingWeightVector;
  let total = 0;
  for (const k of keys) {
    const raw = Number(weights?.[k]);
    const val = Number.isFinite(raw) && raw > 0 ? raw : 0;
    cleaned[k] = val;
    total += val;
  }
  if (total <= 0) {
    return fallback ? normalizeRankingWeights(fallback) : cleaned;
  }
  for (const k of keys) {
    cleaned[k] = cleaned[k] / total;
  }
  return cleaned;
}

export interface RecommendationConfig {
  eventWeights: Record<RecommendationEventType, number>;
  halfLifeDays: {
    views: number;
    clicks: number;
    cart: number;
    wishlist: number;
    purchases: number;
    defaultDays: number;
  };
  rankingWeights: RankingWeightVector;
  sectionRankingWeights: Record<HomeSectionRankingProfile, RankingWeightVector>;
  sectionExplorationRatios: Record<HomeSectionRankingProfile, number>;
  explorationRatio: number;
  diversity: {
    maxConsecutiveSameSeller: number;
    maxPerSellerTotal: number;
    maxConsecutiveSameCategory: number;
  };
  cacheTtl: {
    trendingSeconds: number;
    popularSeconds: number;
    userSeconds: number;
    productSimilaritySeconds: number;
    associationsSeconds: number;
    homeSectionsSeconds: number;
  };
  bayesianPrior: {
    averageRating: number;
    confidenceReviews: number;
  };
  featureFlags: {
    'recommendations.enabled': boolean;
    'mlRecommendations.enabled': boolean;
    'lightfm.enabled': boolean;
    'collaborativeFiltering.enabled': boolean;
    'similarProducts.enabled': boolean;
    'frequentlyBought.enabled': boolean;
    'trending.enabled': boolean;
    'personalization.enabled': boolean;
    'exploration.enabled': boolean;
  };
}

export const defaultRecommendationConfig: RecommendationConfig = {
  eventWeights: {
    [RecommendationEventType.PURCHASE]: 10,
    [RecommendationEventType.ORDER_COMPLETED]: 10,
    [RecommendationEventType.ADD_TO_CART]: 7,
    [RecommendationEventType.REMOVE_FROM_CART]: -2,
    [RecommendationEventType.ADD_TO_WISHLIST]: 6,
    [RecommendationEventType.REMOVE_FROM_WISHLIST]: -1,
    [RecommendationEventType.PRODUCT_CLICK]: 3,
    [RecommendationEventType.PRODUCT_VIEW]: 2,
    [RecommendationEventType.SEARCH]: 1,
    [RecommendationEventType.SEARCH_RESULT_CLICK]: 2,
    [RecommendationEventType.PRODUCT_SHARE]: 2,
    [RecommendationEventType.PRODUCT_IMAGE_VIEW]: 1,
    [RecommendationEventType.PRODUCT_REVIEW]: 2,
    [RecommendationEventType.PRODUCT_RATING]: 2,
    [RecommendationEventType.CATEGORY_VIEW]: 1,
    [RecommendationEventType.SELLER_VIEW]: 1,
    [RecommendationEventType.FOLLOW_SELLER]: 3,
    [RecommendationEventType.UNFOLLOW_SELLER]: -1,
    [RecommendationEventType.COUPON_USED]: 4,
    [RecommendationEventType.FLASH_SALE_CLICK]: 3,
    [RecommendationEventType.CAMPAIGN_CLICK]: 3,
  },
  halfLifeDays: {
    views: 7,
    clicks: 7,
    cart: 14,
    wishlist: 14,
    purchases: 30,
    defaultDays: 14,
  },
  rankingWeights: {
    personalization: 0.30,
    behaviorSimilarity: 0.15,
    popularity: 0.10,
    trending: 0.10,
    purchaseAssociation: 0.10,
    freshness: 0.05,
    productQuality: 0.05,
    sellerQuality: 0.05,
    campaignRelevance: 0.05,
    priceRelevance: 0.05,
  },
  sectionRankingWeights: {
    FOR_YOU: {
      personalization: 0.34,
      behaviorSimilarity: 0.22,
      purchaseAssociation: 0.12,
      priceRelevance: 0.08,
      productQuality: 0.07,
      freshness: 0.06,
      sellerQuality: 0.05,
      campaignRelevance: 0.04,
      popularity: 0.01,
      trending: 0.01,
    },
    TRENDING: {
      trending: 0.80,
      productQuality: 0.06,
      sellerQuality: 0.04,
      campaignRelevance: 0.04,
      behaviorSimilarity: 0.04,
      personalization: 0.02,
      popularity: 0.00,
      purchaseAssociation: 0.00,
      freshness: 0.00,
      priceRelevance: 0.00,
    },
    POPULAR: {
      popularity: 0.62,
      productQuality: 0.24,
      sellerQuality: 0.10,
      campaignRelevance: 0.02,
      personalization: 0.02,
      trending: 0.00,
      behaviorSimilarity: 0.00,
      purchaseAssociation: 0.00,
      freshness: 0.00,
      priceRelevance: 0.00,
    },
  },
  sectionExplorationRatios: {
    FOR_YOU: 0.15,
    TRENDING: 0.0,
    POPULAR: 0.0,
  },
  explorationRatio: 0.20,
  diversity: {
    maxConsecutiveSameSeller: 3,
    maxPerSellerTotal: 5,
    maxConsecutiveSameCategory: 4,
  },
  cacheTtl: {
    trendingSeconds: 1800,
    popularSeconds: 7200,
    userSeconds: 3600,
    productSimilaritySeconds: 86400,
    associationsSeconds: 86400,
    homeSectionsSeconds: 900,
  },
  bayesianPrior: {
    averageRating: 4.2,
    confidenceReviews: 5,
  },
  featureFlags: {
    'recommendations.enabled': true,
    'mlRecommendations.enabled': true,
    'lightfm.enabled': true,
    'collaborativeFiltering.enabled': true,
    'similarProducts.enabled': true,
    'frequentlyBought.enabled': true,
    'trending.enabled': true,
    'personalization.enabled': true,
    'exploration.enabled': true,
  },
};

export interface RemoteRecommendationSettings {
  recommendations_enabled: boolean;
  personalized_recommendations_enabled: boolean;
  related_products_enabled: boolean;
  trending_products_enabled: boolean;
  recommendation_cache_ttl: number;
  recommendation_timeout_ms: number;
  recommendation_fallback_enabled: boolean;
  recommendation_model_version: string;
}

export const DEFAULT_REMOTE_RECOMMENDATION_SETTINGS: RemoteRecommendationSettings = {
  recommendations_enabled: true,
  personalized_recommendations_enabled: true,
  related_products_enabled: true,
  trending_products_enabled: true,
  recommendation_cache_ttl: 300,
  recommendation_timeout_ms: 800,
  recommendation_fallback_enabled: true,
  recommendation_model_version: 'auto',
};

class RecommendationConfigManager {
  private config: RecommendationConfig = { ...defaultRecommendationConfig };
  private cachedRemoteSettings = new Map<string, { value: RemoteRecommendationSettings; fetchedAt: number }>();
  private static readonly REMOTE_CACHE_TTL_MS = 15_000;
  private static readonly MAX_REMOTE_CACHE_ENTRIES = 200;

  getConfig(): RecommendationConfig {
    return this.config;
  }

  /**
   * Reads authoritative recommendation settings from the existing Remote Config
   * `recommendations` FeatureFlag metadata (reuses draft/publish, audit logs, and configVersion).
   * Memoized briefly (15s) per userId (or global) and fails safe to defaults if DB/Remote Config is unreachable.
   */
  async getRemoteSettings(options?: { userId?: string; forceRefresh?: boolean }): Promise<RemoteRecommendationSettings> {
    const cacheKey = options?.userId || '__global__';
    const cached = this.cachedRemoteSettings.get(cacheKey);
    if (
      !options?.forceRefresh &&
      cached &&
      Date.now() - cached.fetchedAt < RecommendationConfigManager.REMOTE_CACHE_TTL_MS
    ) {
      return cached.value;
    }

    try {
      const { remoteConfigService } = await import('../../remote-config/remote-config.service');
      const resolved = await remoteConfigService.getResolvedConfig({ userId: options?.userId });
      const flagEnabled = resolved.features?.['recommendations'] !== false;
      const meta = (resolved.details?.['recommendations']?.metadata || {}) as Record<string, any>;

      const rawTtl = Number(meta.recommendation_cache_ttl);
      const rawTimeout = Number(meta.recommendation_timeout_ms);

      const settings: RemoteRecommendationSettings = {
        recommendations_enabled:
          flagEnabled && meta.recommendations_enabled !== false,
        personalized_recommendations_enabled:
          meta.personalized_recommendations_enabled !== false &&
          this.getFlag('personalization.enabled'),
        related_products_enabled:
          meta.related_products_enabled !== false &&
          this.getFlag('similarProducts.enabled'),
        trending_products_enabled:
          meta.trending_products_enabled !== false &&
          this.getFlag('trending.enabled'),
        recommendation_cache_ttl:
          Number.isFinite(rawTtl) && rawTtl >= 10 && rawTtl <= 86400 ? Math.floor(rawTtl) : 300,
        recommendation_timeout_ms:
          Number.isFinite(rawTimeout) && rawTimeout >= 150 && rawTimeout <= 5000 ? Math.floor(rawTimeout) : 800,
        recommendation_fallback_enabled: meta.recommendation_fallback_enabled !== false,
        recommendation_model_version:
          typeof meta.recommendation_model_version === 'string' && meta.recommendation_model_version.trim()
            ? meta.recommendation_model_version.trim()
            : 'auto',
      };

      if (
        this.cachedRemoteSettings.size >= RecommendationConfigManager.MAX_REMOTE_CACHE_ENTRIES &&
        !this.cachedRemoteSettings.has(cacheKey)
      ) {
        const oldestKey = this.cachedRemoteSettings.keys().next().value;
        if (oldestKey !== undefined) this.cachedRemoteSettings.delete(oldestKey);
      }
      this.cachedRemoteSettings.set(cacheKey, { value: settings, fetchedAt: Date.now() });
      return settings;
    } catch {
      return cached?.value ?? { ...DEFAULT_REMOTE_RECOMMENDATION_SETTINGS };
    }
  }

  clearRemoteSettingsCache(): void {
    this.cachedRemoteSettings.clear();
  }

  updateConfig(partial: Partial<RecommendationConfig>): RecommendationConfig {
    this.config = {
      ...this.config,
      ...partial,
      eventWeights: { ...this.config.eventWeights, ...(partial.eventWeights || {}) },
      halfLifeDays: { ...this.config.halfLifeDays, ...(partial.halfLifeDays || {}) },
      rankingWeights: { ...this.config.rankingWeights, ...(partial.rankingWeights || {}) },
      diversity: { ...this.config.diversity, ...(partial.diversity || {}) },
      cacheTtl: { ...this.config.cacheTtl, ...(partial.cacheTtl || {}) },
      bayesianPrior: { ...this.config.bayesianPrior, ...(partial.bayesianPrior || {}) },
      featureFlags: { ...this.config.featureFlags, ...(partial.featureFlags || {}) },
    };
    return this.config;
  }

  getFlag(flagName: keyof RecommendationConfig['featureFlags']): boolean {
    return this.config.featureFlags[flagName] ?? true;
  }

  setFlag(flagName: keyof RecommendationConfig['featureFlags'], value: boolean): void {
    this.config.featureFlags[flagName] = value;
  }
}

export const recommendationConfigManager = new RecommendationConfigManager();

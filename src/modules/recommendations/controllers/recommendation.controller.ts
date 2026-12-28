import { Request, Response } from 'express';
import { prisma } from '../../../database/prisma';
import { RemoteConfigService } from '../../remote-config/remote-config.service';
import { deliveryServiceabilityService } from '../../../services/delivery/delivery-serviceability.service';
import { recommendationService } from '../services/recommendation.service';
import { eventCollectorService } from '../services/event-collector.service';
import { RecommendationContext, EventIngestionDto } from '../types/recommendation.types';
import { backendTelemetry } from '../../../services/telemetry/backend-telemetry.service';
import { recommendationMonitoringService } from '../services/recommendation-monitoring.service';

const ALLOWED_ROLES = new Set(['CUSTOMER', 'SELLER', 'ADMIN']);

function parseIdListParam(raw: unknown, maxItems = 20): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  let items: unknown[] = [];
  try {
    const parsed = JSON.parse(raw);
    items = Array.isArray(parsed) ? parsed : [];
  } catch {
    items = raw.split(',');
  }
  return Array.from(
    new Set(
      items
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 128)
        .map((v) => v.trim())
    )
  ).slice(0, maxItems);
}

function sanitizeSessionId(raw: unknown, isAuthenticated: boolean, fallback: string): string {
  const s = typeof raw === 'string' ? raw.trim().slice(0, 128) : '';
  if (!s) return fallback;
  // Prevent unauthenticated callers from impersonating server-generated `user_<id>` sessions
  if (!isAuthenticated && s.startsWith('user_')) return fallback;
  return s;
}

async function resolveOwnStoreIds(userId?: string, userRole?: string): Promise<string[] | undefined> {
  if (!userId || userRole !== 'SELLER') return undefined;
  try {
    const stores = await prisma.store.findMany({
      where: { seller: { userId } },
      select: { id: true },
    });
    return stores.length > 0 ? stores.map((s) => s.id) : undefined;
  } catch {
    return undefined;
  }
}

export class RecommendationController {
  /**
   * GET /recommendations/home
   */
  async getHomeRecommendations(req: Request, res: Response): Promise<void> {
    const startMs = Date.now();
    try {
      // Derive userId and authoritative role exclusively from verified auth context (never trust query params).
      const userId =
        (req as any).user?.userId ||
        (req as any).user?.id ||
        undefined;
      const rawRole = userId ? String((req as any).user?.role || '').toUpperCase() : undefined;
      const userRole = rawRole && ALLOWED_ROLES.has(rawRole) ? rawRole : userId ? 'CUSTOMER' : 'GUEST';
      const sessionId = sanitizeSessionId(
        req.headers['x-session-id'] || req.query.sessionId,
        Boolean(userId),
        'anonymous_session'
      );

      const parsedLimit = parseInt((req.query.limit as string) || '10', 10);
      const limit = Number.isFinite(parsedLimit)
        ? Math.max(1, Math.min(50, parsedLimit))
        : 10;
      const cursor = (req.query.cursor as string) || undefined;
      const forceRefresh =
        req.query.forceRefresh === 'true' ||
        req.query.nocache === 'true';

      const recentViewedIds = parseIdListParam(req.query.recentViewedIds, 20);
      const cartProductIds = parseIdListParam(req.query.cartProductIds, 20);

      const [isCityDiscoveryActive, excludeStoreIds] = await Promise.all([
        RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
          userId,
        }),
        resolveOwnStoreIds(userId, userRole),
      ]);
      const destination = isCityDiscoveryActive ? await deliveryServiceabilityService.resolveCustomerDestination(req) : null;
      let serviceableStoreIds: string[] | undefined;
      if (isCityDiscoveryActive && destination) {
        if (!destination.isSupported) {
          res.json({ success: true, data: { sections: [], cursor: null } });
          return;
        }
        const ids = await deliveryServiceabilityService.getServiceableStoreIds(destination);
        serviceableStoreIds = Array.from(ids);
      }

      const context: RecommendationContext = {
        userId,
        userRole,
        sessionId,
        recentViewedIds,
        cartProductIds,
        limit,
        cursor,
        cityId: destination?.canonicalCityId || destination?.cityId,
        serviceableStoreIds,
        excludeStoreIds,
        platform: (req.headers['x-platform'] as string) || 'flutter_customer',
        appVersion: (req.headers['x-app-version'] as string) || '1.0.0',
        forceRefresh,
      };

      const { sections, meta } = await recommendationService.getHomeSectionsWithMeta(context);
      const engineSource = meta.mlContributed
        ? 'ml_hybrid'
        : meta.primarySource === 'COLD_START' || meta.primarySource === 'POPULARITY'
          ? 'popular_fallback'
          : 'rule_based';
      const monitoringSource = meta.mlContributed
        ? 'python_ml'
        : meta.primarySource === 'COLD_START' || meta.primarySource === 'POPULARITY'
          ? 'popularity_trending'
          : 'rule_based';
      const durationMs = Date.now() - startMs;
      backendTelemetry.recordRecommendationRequest({
        surface: 'home',
        engineSource,
        durationMs,
        isEmpty: sections.length === 0,
        fallbackReason: meta.fallbackReason || undefined,
      });
      const personalizedItemsCount = sections
        .filter((s) => s.id === 'rec_sec_for_you' && s.algorithm !== 'cold_start_curation')
        .reduce((sum, s) => sum + (s.products?.length || 0), 0);
      const trendingItemsCount = sections
        .filter((s) => s.type === 'TRENDING')
        .reduce((sum, s) => sum + (s.products?.length || 0), 0);
      const popularityFallbackCount =
        meta.primarySource === 'COLD_START' || meta.primarySource === 'POPULARITY' ? 1 : 0;
      recommendationMonitoringService.recordRecommendationResponse({
        surface: 'home',
        engineSource: monitoringSource,
        primarySource: meta.primarySource,
        isAuthenticated: meta.isAuthenticated,
        userRole,
        mlAttempted: meta.mlAttempted,
        mlSucceeded: meta.mlSucceeded,
        mlContributed: meta.mlContributed,
        mlContributedCount: meta.mlContributedCount,
        personalizedCount: personalizedItemsCount,
        trendingCount: trendingItemsCount,
        popularityFallbackCount,
        candidateCounts: meta.candidateCounts || null,
        modelVersion: meta.modelVersion,
        fallbackUsed: meta.fallbackUsed,
        fallbackReason: meta.fallbackReason,
        latencyMs: durationMs,
        isEmpty: sections.length === 0,
        isError: false,
      });

      res.json({
        success: true,
        data: {
          sections,
          cursor: null,
        },
      });
    } catch (err: any) {
      const durationMs = Date.now() - startMs;
      backendTelemetry.recordRecommendationRequest({
        surface: 'home',
        engineSource: 'error',
        durationMs,
        isEmpty: true,
        isError: true,
      });
      recommendationMonitoringService.recordRecommendationResponse({
        surface: 'home',
        engineSource: 'error',
        mlAttempted: false,
        mlSucceeded: false,
        fallbackUsed: false,
        latencyMs: durationMs,
        isEmpty: true,
        isError: true,
        errorCode: 'HOME_REC_ERROR',
      });
      console.error('[RecommendationController] getHomeRecommendations error:', err);
      res.status(500).json({
        success: false,
        message: 'Failed to retrieve recommendations',
        error: err.message,
      });
    }
  }

  /**
   * GET /products/:id/recommendations
   */
  async getProductRecommendations(req: Request, res: Response): Promise<void> {
    const startMs = Date.now();
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : String(req.params.id);
      if (!id || id === 'undefined') {
        res.status(400).json({ success: false, message: 'Product ID required' });
        return;
      }

      const userId = (req as any).user?.userId || (req as any).user?.id || undefined;
      const rawRole = userId ? String((req as any).user?.role || '').toUpperCase() : undefined;
      const userRole = rawRole && ALLOWED_ROLES.has(rawRole) ? rawRole : userId ? 'CUSTOMER' : 'GUEST';

      const isCityDiscoveryActive = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
        userId,
      });
      const destination = isCityDiscoveryActive ? await deliveryServiceabilityService.resolveCustomerDestination(req) : null;
      let serviceableStoreIds: string[] | undefined;
      if (isCityDiscoveryActive && destination) {
        if (!destination.isSupported) {
          res.json({ success: true, data: { similar: [], frequentlyBoughtTogether: [], alsoViewed: [] } });
          return;
        }
        const ids = await deliveryServiceabilityService.getServiceableStoreIds(destination);
        serviceableStoreIds = Array.from(ids);
        if (serviceableStoreIds.length === 0) {
          res.json({ success: true, data: { similar: [], frequentlyBoughtTogether: [], alsoViewed: [] } });
          return;
        }
      }

      const cityId = destination?.canonicalCityId || destination?.cityId;
      const forceRefresh =
        req.query.forceRefresh === 'true' ||
        req.query.nocache === 'true';
      const recommendations = await recommendationService.getProductRecommendations(
        id,
        serviceableStoreIds,
        cityId,
        forceRefresh,
        userId
      );
      const isEmpty =
        (!recommendations.similar || recommendations.similar.length === 0) &&
        (!recommendations.frequentlyBoughtTogether || recommendations.frequentlyBoughtTogether.length === 0) &&
        (!recommendations.alsoViewed || recommendations.alsoViewed.length === 0);
      const durationMs = Date.now() - startMs;
      backendTelemetry.recordRecommendationRequest({
        surface: 'product',
        engineSource: 'rule_based',
        durationMs,
        isEmpty,
      });
      recommendationMonitoringService.recordRecommendationResponse({
        surface: 'product',
        engineSource: 'rule_based',
        isAuthenticated: Boolean(userId),
        userRole,
        mlAttempted: false,
        mlSucceeded: false,
        fallbackUsed: false,
        latencyMs: durationMs,
        isEmpty,
        isError: false,
      });
      res.json({
        success: true,
        data: recommendations,
      });
    } catch (err: any) {
      const durationMs = Date.now() - startMs;
      backendTelemetry.recordRecommendationRequest({
        surface: 'product',
        engineSource: 'error',
        durationMs,
        isEmpty: true,
        isError: true,
      });
      recommendationMonitoringService.recordRecommendationResponse({
        surface: 'product',
        engineSource: 'error',
        mlAttempted: false,
        mlSucceeded: false,
        fallbackUsed: false,
        latencyMs: durationMs,
        isEmpty: true,
        isError: true,
        errorCode: 'PRODUCT_REC_ERROR',
      });
      console.error('[RecommendationController] getProductRecommendations error:', err);
      res.status(500).json({
        success: false,
        message: 'Failed to retrieve product recommendations',
        error: err.message,
      });
    }
  }

  /**
   * GET /users/me/recommendations
   */
  async getUserRecommendations(req: Request, res: Response): Promise<void> {
    const startMs = Date.now();
    try {
      const userId = (req as any).user?.userId || (req as any).user?.id;
      if (!userId) {
        res.status(401).json({ success: false, message: 'Authentication required' });
        return;
      }
      const userRole = String((req as any).user?.role || '').toUpperCase();
      if (!ALLOWED_ROLES.has(userRole)) {
        res.status(403).json({ success: false, message: 'Forbidden: Invalid or missing account role' });
        return;
      }

      const sessionId = sanitizeSessionId(
        req.headers['x-session-id'],
        true,
        'authenticated_session'
      );
      const forceRefresh =
        req.query.forceRefresh === 'true' ||
        req.query.nocache === 'true';

      const [isCityDiscoveryActive, excludeStoreIds] = await Promise.all([
        RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
          userId,
        }),
        resolveOwnStoreIds(userId, userRole),
      ]);
      const destination = isCityDiscoveryActive ? await deliveryServiceabilityService.resolveCustomerDestination(req) : null;
      let serviceableStoreIds: string[] | undefined;
      if (isCityDiscoveryActive && destination) {
        if (!destination.isSupported) {
          res.json({ success: true, data: { personalized: [], wishlist: [], recentlyViewed: [], becauseYouBought: [] } });
          return;
        }
        const ids = await deliveryServiceabilityService.getServiceableStoreIds(destination);
        serviceableStoreIds = Array.from(ids);
        if (serviceableStoreIds.length === 0) {
          res.json({ success: true, data: { personalized: [], wishlist: [], recentlyViewed: [], becauseYouBought: [] } });
          return;
        }
      }

      const cityId = destination?.canonicalCityId || destination?.cityId;
      const context: RecommendationContext = {
        userId,
        userRole,
        sessionId,
        cityId,
        serviceableStoreIds,
        excludeStoreIds,
        forceRefresh,
      };

      const { data: recommendations, meta } = await recommendationService.getUserRecommendationsWithMeta(userId, context);
      const isEmpty =
        (!recommendations.personalized || recommendations.personalized.length === 0) &&
        (!recommendations.wishlist || recommendations.wishlist.length === 0) &&
        (!recommendations.recentlyViewed || recommendations.recentlyViewed.length === 0) &&
        (!recommendations.becauseYouBought || recommendations.becauseYouBought.length === 0);
      const durationMs = Date.now() - startMs;
      backendTelemetry.recordRecommendationRequest({
        surface: 'user',
        engineSource: meta.mlContributed ? 'ml_hybrid' : 'rule_based',
        durationMs,
        isEmpty,
        fallbackReason: meta.fallbackReason || undefined,
      });
      recommendationMonitoringService.recordRecommendationResponse({
        surface: 'user',
        engineSource: meta.mlContributed ? 'mixed_hybrid' : 'rule_based',
        primarySource: meta.primarySource,
        isAuthenticated: true,
        userRole,
        mlAttempted: meta.mlAttempted,
        mlSucceeded: meta.mlSucceeded,
        mlContributed: meta.mlContributed,
        mlContributedCount: meta.mlContributedCount,
        personalizedCount: recommendations.personalized?.length || 0,
        trendingCount: 0,
        popularityFallbackCount: meta.primarySource === 'POPULARITY' ? 1 : 0,
        candidateCounts: meta.candidateCounts || null,
        modelVersion: meta.modelVersion,
        fallbackUsed: meta.fallbackUsed,
        fallbackReason: meta.fallbackReason,
        latencyMs: durationMs,
        isEmpty,
        isError: false,
      });
      res.json({
        success: true,
        data: recommendations,
      });
    } catch (err: any) {
      const durationMs = Date.now() - startMs;
      backendTelemetry.recordRecommendationRequest({
        surface: 'user',
        engineSource: 'error',
        durationMs,
        isEmpty: true,
        isError: true,
      });
      recommendationMonitoringService.recordRecommendationResponse({
        surface: 'user',
        engineSource: 'error',
        mlAttempted: false,
        mlSucceeded: false,
        fallbackUsed: false,
        latencyMs: durationMs,
        isEmpty: true,
        isError: true,
        errorCode: 'USER_REC_ERROR',
      });
      console.error('[RecommendationController] getUserRecommendations error:', err);
      res.status(500).json({
        success: false,
        message: 'Failed to retrieve personalized recommendations',
        error: err.message,
      });
    }
  }

  /**
   * POST /recommendations/events
   * Accepts batched events from Flutter or web.
   */
  async trackEvents(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body;
      const clientIp = req.ip || req.socket.remoteAddress;

      let events: EventIngestionDto[] = [];
      if (Array.isArray(body)) {
        events = body;
      } else if (body && Array.isArray(body.events)) {
        events = body.events;
      } else if (body && body.eventType) {
        events = [body];
      }

      // Always bind events to verified authenticated userId; prevent spoofing another user or user_* session.
      const userId = (req as any).user?.userId || (req as any).user?.id || undefined;
      events = events.map((e) => ({
        ...e,
        userId,
        sessionId: sanitizeSessionId(e?.sessionId, Boolean(userId), 'anonymous_session'),
      }));

      const result = await eventCollectorService.ingestBatch(events, clientIp);
      res.status(202).json({
        success: true,
        data: result,
      });
    } catch (err: any) {
      console.error('[RecommendationController] trackEvents error:', err);
      res.status(500).json({
        success: false,
        message: 'Failed to ingest recommendation events',
        error: err.message,
      });
    }
  }

  /**
   * POST /recommendations/impressions
   * Records recommendation impressions separately in AnalyticsEvent.
   */
  async trackImpressions(req: Request, res: Response): Promise<void> {
    try {
      const userId = (req as any).user?.userId || (req as any).user?.id || undefined;
      const body = req.body || {};
      const sessionId = sanitizeSessionId(
        req.headers['x-session-id'] || (typeof body.sessionId === 'string' ? body.sessionId : ''),
        Boolean(userId),
        userId ? `user_${userId}` : 'anonymous_session'
      );
      const productIds = Array.isArray(body.productIds) ? body.productIds : [];

      const result = await eventCollectorService.recordImpressions({
        userId,
        sessionId,
        sectionType: typeof body.sectionType === 'string' ? body.sectionType : undefined,
        sectionId: typeof body.sectionId === 'string' ? body.sectionId : undefined,
        algorithm: typeof body.algorithm === 'string' ? body.algorithm : undefined,
        productIds,
      });

      res.status(202).json({
        success: true,
        data: result,
      });
    } catch (err: any) {
      console.error('[RecommendationController] trackImpressions error:', err);
      res.status(500).json({
        success: false,
        message: 'Failed to record recommendation impressions',
        error: err.message,
      });
    }
  }
}

export const recommendationController = new RecommendationController();

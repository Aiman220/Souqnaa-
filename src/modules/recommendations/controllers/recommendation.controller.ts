import { RemoteConfigService } from '../../remote-config/remote-config.service';
import { deliveryServiceabilityService } from '../../../services/delivery/delivery-serviceability.service';
import { Request, Response } from 'express';
import { recommendationService } from '../services/recommendation.service';
import { eventCollectorService } from '../services/event-collector.service';
import { RecommendationContext, EventIngestionDto } from '../types/recommendation.types';
import { backendTelemetry } from '../../../services/telemetry/backend-telemetry.service';
import { pythonBridgeService } from '../services/python-bridge.service';
import { recommendationMonitoringService } from '../services/recommendation-monitoring.service';

export class RecommendationController {
  /**
   * GET /recommendations/home
   */
  async getHomeRecommendations(req: Request, res: Response): Promise<void> {
    const startMs = Date.now();
    try {
      // Derive userId exclusively from verified auth context (never trust query params).
      const userId =
        (req as any).user?.userId ||
        (req as any).user?.id ||
        undefined;
      const sessionId =
        (req.headers['x-session-id'] as string) ||
        (req.query.sessionId as string) ||
        'anonymous_session';

      const parsedLimit = parseInt((req.query.limit as string) || '10', 10);
      const limit = Number.isFinite(parsedLimit)
        ? Math.max(1, Math.min(50, parsedLimit))
        : 10;
      const cursor = (req.query.cursor as string) || undefined;
      const forceRefresh =
        req.query.forceRefresh === 'true' ||
        req.query.nocache === 'true';

      let recentViewedIds: string[] = [];
      if (req.query.recentViewedIds) {
        try {
          recentViewedIds = JSON.parse(req.query.recentViewedIds as string);
        } catch (_) {
          recentViewedIds = (req.query.recentViewedIds as string).split(',');
        }
      }

      let cartProductIds: string[] = [];
      if (req.query.cartProductIds) {
        try {
          cartProductIds = JSON.parse(req.query.cartProductIds as string);
        } catch (_) {
          cartProductIds = (req.query.cartProductIds as string).split(',');
        }
      }

      const isCityDiscoveryActive = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
        userId,
      });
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
        sessionId,
        recentViewedIds,
        cartProductIds,
        limit,
        cursor,
        cityId: destination?.canonicalCityId || destination?.cityId,
        serviceableStoreIds,
        platform: (req.headers['x-platform'] as string) || 'flutter_customer',
        appVersion: (req.headers['x-app-version'] as string) || '1.0.0',
        forceRefresh,
      };

      const sections = await recommendationService.getHomeSections(context);
      const hasMl = sections.some((s) =>
        typeof s.algorithm === 'string' && /lightfm|ml_hybrid/i.test(s.algorithm)
      );
      const hasColdStartFallback = sections.some(
        (s) => s.algorithm === 'cold_start_curation' || s.algorithm === 'catalog_fallback'
      );
      const engineSource = hasMl
        ? 'ml_hybrid'
        : hasColdStartFallback
          ? 'popular_fallback'
          : 'rule_based';
      const fallbackReason = hasMl
        ? undefined
        : pythonBridgeService.getLastFallbackReason() !== 'none'
          ? pythonBridgeService.getLastFallbackReason()
          : (hasColdStartFallback ? 'cold_start' : undefined);
      const durationMs = Date.now() - startMs;
      backendTelemetry.recordRecommendationRequest({
        surface: 'home',
        engineSource,
        durationMs,
        isEmpty: sections.length === 0,
        fallbackReason,
      });
      recommendationMonitoringService.recordRecommendationResponse({
        surface: 'home',
        engineSource: hasMl ? 'python_ml' : hasColdStartFallback ? 'popularity_trending' : 'rule_based',
        mlAttempted: Boolean(userId && pythonBridgeService.isEnabled()),
        mlSucceeded: hasMl,
        fallbackUsed: !hasMl,
        fallbackReason,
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

      const isCityDiscoveryActive = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
        userId: (req as any).user?.userId || (req as any).user?.id,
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
        forceRefresh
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

      const sessionId = (req.headers['x-session-id'] as string) || 'authenticated_session';

      const isCityDiscoveryActive = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
        userId,
      });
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
        sessionId,
        cityId,
        serviceableStoreIds,
      };

      const recommendations = await recommendationService.getUserRecommendations(userId, context);
      const isEmpty =
        (!recommendations.personalized || recommendations.personalized.length === 0) &&
        (!recommendations.wishlist || recommendations.wishlist.length === 0) &&
        (!recommendations.recentlyViewed || recommendations.recentlyViewed.length === 0) &&
        (!recommendations.becauseYouBought || recommendations.becauseYouBought.length === 0);
      const fbReason = pythonBridgeService.getLastFallbackReason();
      const durationMs = Date.now() - startMs;
      const mlAttempted = Boolean(pythonBridgeService.isEnabled());
      const mlSucceeded = mlAttempted && fbReason === 'none';
      backendTelemetry.recordRecommendationRequest({
        surface: 'user',
        engineSource: mlSucceeded ? 'ml_hybrid' : 'rule_based',
        durationMs,
        isEmpty,
        fallbackReason: fbReason !== 'none' ? fbReason : undefined,
      });
      recommendationMonitoringService.recordRecommendationResponse({
        surface: 'user',
        engineSource: mlSucceeded ? 'mixed_hybrid' : 'rule_based',
        mlAttempted,
        mlSucceeded,
        fallbackUsed: !mlSucceeded,
        fallbackReason: fbReason !== 'none' ? fbReason : undefined,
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

      // Always bind events to verified authenticated userId; prevent spoofing another user.
      const userId = (req as any).user?.userId || (req as any).user?.id || undefined;
      events = events.map((e) => ({
        ...e,
        userId,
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
      const sessionId =
        (req.headers['x-session-id'] as string) ||
        (typeof body.sessionId === 'string' ? body.sessionId : '') ||
        (userId ? `user_${userId}` : 'anonymous_session');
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

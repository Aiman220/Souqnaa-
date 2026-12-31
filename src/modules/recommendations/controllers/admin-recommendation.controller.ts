import { Request, Response } from 'express';
import { prisma } from '../../../database/prisma';
import { recommendationConfigManager } from '../config/recommendation.config';
import { modelRegistryService } from '../services/model-registry.service';
import { RecommendationJobs } from '../jobs/recommendation.jobs';
import { recommendationMonitoringService } from '../services/recommendation-monitoring.service';
import { mlArtifactStoreService } from '../services/ml-artifact-store.service';

const R2_DIAGNOSTIC_COOLDOWN_MS = 10_000;
let r2DiagnosticInFlight = false;
let r2DiagnosticLastRunAt = 0;

export class AdminRecommendationController {
  /**
   * GET /admin/recommendations/analytics (§71)
   */
  async getAnalytics(req: Request, res: Response): Promise<void> {
    try {
      const [
        totalEvents,
        totalImpressions,
        activeModels,
        recentMetrics,
        topEvents,
        totalProfiles,
      ] = await Promise.all([
        prisma.recommendationEvent.count(),
        prisma.analyticsEvent.count({
          where: { eventType: 'RECOMMENDATION_IMPRESSION' },
        }),
        prisma.recommendationModel.findMany({
          orderBy: { trainedAt: 'desc' },
          take: 5,
        }),
        prisma.recommendationMetric.findMany({
          orderBy: { date: 'desc' },
          take: 7,
        }),
        prisma.recommendationEvent.groupBy({
          by: ['eventType'],
          _count: { id: true },
          orderBy: { _count: { id: 'desc' } },
        }),
        prisma.userRecommendationProfile.count(),
      ]);

      const activeModel = activeModels.find((m) => m.isProduction) || activeModels[0] || null;
      const latestMetric = recentMetrics[0];

      // Calculate real event-derived baseline rates when no aggregated daily metric exists yet
      const clicksCount = topEvents.find((t) => t.eventType === 'PRODUCT_CLICK')?._count.id || 0;
      const purchasesCount = topEvents.find((t) => t.eventType === 'PURCHASE' || t.eventType === 'ORDER_COMPLETED')?._count.id || 0;

      // Only compute CTR against real RECOMMENDATION_IMPRESSION rows (never conflate PRODUCT_VIEW with impressions).
      // Never fabricate unmeasured daily metric percentages (return null when unavailable).
      const hasDailyMetrics = Boolean(latestMetric);
      const ctr = latestMetric?.ctr ?? (totalImpressions > 0 ? Number(((clicksCount / totalImpressions) * 100).toFixed(2)) : null);
      const conversionRate = latestMetric?.conversionRate ?? (clicksCount > 0 ? Number(((purchasesCount / clicksCount) * 100).toFixed(2)) : null);
      const coverage = latestMetric?.coverage ?? null;
      const coldStartPercentage = latestMetric?.coldStartPercentage ?? null;
      const fallbackPercentage = latestMetric?.fallbackPercentage ?? null;

      res.json({
        success: true,
        data: {
          totalEvents,
          totalImpressions,
          totalProfiles,
          activeModelVersion: activeModel?.modelVersion || null,
          lastTrainedAt: activeModel?.trainedAt || null,
          algorithm: activeModel?.algorithm || null,
          topEventTypes: topEvents.map((t) => ({ eventType: t.eventType, count: t._count.id })),
          recentMetrics,
          coldStartPercentage,
          fallbackPercentage,
          ctr,
          conversionRate,
          coverage,
          metricsAvailability: {
            hasDailyMetrics,
            coverage: latestMetric?.coverage != null ? 'measured' : 'unavailable',
            coldStartPercentage: latestMetric?.coldStartPercentage != null ? 'measured' : 'unavailable',
            fallbackPercentage: latestMetric?.fallbackPercentage != null ? 'measured' : 'unavailable',
            ctr: latestMetric?.ctr != null ? 'daily_metric' : totalImpressions > 0 ? 'event_derived' : 'unavailable',
            conversionRate: latestMetric?.conversionRate != null ? 'daily_metric' : clicksCount > 0 ? 'event_derived' : 'unavailable',
          },
        },
      });
    } catch (err: any) {
      console.error('[AdminRecommendationController] getAnalytics error:', err);
      res.status(500).json({ success: false, message: 'Failed to load analytics', error: err.message });
    }
  }

  /**
   * GET /admin/recommendations/config (§72)
   */
  async getConfig(req: Request, res: Response): Promise<void> {
    res.json({
      success: true,
      data: recommendationConfigManager.getConfig(),
    });
  }

  /**
   * PUT /admin/recommendations/config (§72)
   */
  async updateConfig(req: Request, res: Response): Promise<void> {
    try {
      const updated = recommendationConfigManager.updateConfig(req.body);
      res.json({
        success: true,
        message: 'Recommendation configuration updated successfully',
        data: updated,
      });
    } catch (err: any) {
      res.status(400).json({ success: false, message: 'Invalid configuration data', error: err.message });
    }
  }

  /**
   * POST /admin/recommendations/train (§20)
   */
  async triggerTraining(req: Request, res: Response): Promise<void> {
    try {
      const triggered = await RecommendationJobs.triggerLightFmTraining();
      res.json({
        success: true,
        message: triggered ? 'Offline model training launched' : 'Failed to launch training process',
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: 'Failed to trigger training', error: err.message });
    }
  }

  /**
   * POST /admin/recommendations/rollback (§21)
   */
  async rollbackModel(req: Request, res: Response): Promise<void> {
    try {
      const { modelVersion } = req.body;
      if (!modelVersion) {
        res.status(400).json({ success: false, message: 'Target modelVersion required' });
        return;
      }
      const model = await modelRegistryService.rollbackModel(modelVersion);
      res.json({
        success: true,
        message: `Successfully rolled back to ${modelVersion}`,
        data: model,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, message: 'Rollback failed', error: err.message });
    }
  }

  /**
   * GET /admin/recommendations/monitoring/overview?range=15m|1h|24h|7d|30d
   */
  async getMonitoringOverview(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      const data = await recommendationMonitoringService.getOverview(req.query.range);
      res.json({ success: true, data });
    } catch (err: any) {
      console.error('[AdminRecommendationController] getMonitoringOverview error:', err);
      res.status(500).json({ success: false, message: 'Failed to load monitoring overview' });
    }
  }

  /**
   * GET /admin/recommendations/monitoring/performance?range=15m|1h|24h|7d|30d
   */
  async getMonitoringPerformance(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      const data = await recommendationMonitoringService.getPerformanceHistory(req.query.range);
      res.json({ success: true, data });
    } catch (err: any) {
      console.error('[AdminRecommendationController] getMonitoringPerformance error:', err);
      res.status(500).json({ success: false, message: 'Failed to load performance history' });
    }
  }

  /**
   * GET /admin/recommendations/monitoring/model
   */
  async getMonitoringModel(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      const data = await recommendationMonitoringService.getModelInfo();
      res.json({ success: true, data });
    } catch (err: any) {
      console.error('[AdminRecommendationController] getMonitoringModel error:', err);
      res.status(500).json({ success: false, message: 'Failed to load model information' });
    }
  }

  /**
   * GET /admin/recommendations/monitoring/events?range=...&page=1&limit=25&filter=all|error|fallback|empty
   */
  async getMonitoringEvents(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      const data = recommendationMonitoringService.getRecentEvents({
        range: req.query.range,
        page: req.query.page,
        limit: req.query.limit,
        filter: req.query.filter || req.query.type,
      });
      res.json({ success: true, data });
    } catch (err: any) {
      console.error('[AdminRecommendationController] getMonitoringEvents error:', err);
      res.status(500).json({ success: false, message: 'Failed to load monitoring events' });
    }
  }

  /**
   * GET /admin/recommendations/monitoring/business?range=15m|1h|24h|7d|30d
   */
  async getMonitoringBusiness(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      const data = await recommendationMonitoringService.getBusinessMetrics(req.query.range);
      res.json({ success: true, data });
    } catch (err: any) {
      console.error('[AdminRecommendationController] getMonitoringBusiness error:', err);
      res.status(500).json({ success: false, message: 'Failed to load business metrics' });
    }
  }

  /**
   * GET /admin/recommendations/monitoring/alerts?range=15m|1h|24h|7d|30d
   */
  async getMonitoringAlerts(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      const data = await recommendationMonitoringService.getAlertsSnapshot(req.query.range);
      res.json({ success: true, data });
    } catch (err: any) {
      console.error('[AdminRecommendationController] getMonitoringAlerts error:', err);
      res.status(500).json({ success: false, message: 'Failed to load monitoring alerts' });
    }
  }

  /**
   * POST /admin/recommendations/diagnostics/r2-connectivity
   * TEMPORARY authenticated ADMIN-only Cloudflare R2 connectivity diagnostic.
   * Performs PutObject -> GetObject -> SHA-256 -> DeleteObject -> HeadObject check
   * strictly under `private/ml-connectivity-probes/`. Zero DB writes, zero ML side effects.
   */
  async testR2Connectivity(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store, private');
    const now = Date.now();
    if (r2DiagnosticInFlight || (r2DiagnosticLastRunAt > 0 && now - r2DiagnosticLastRunAt < R2_DIAGNOSTIC_COOLDOWN_MS)) {
      res.status(429).json({
        success: false,
        message: 'R2 connectivity diagnostic is rate-limited or already running. Please retry shortly.',
      });
      return;
    }

    r2DiagnosticInFlight = true;
    r2DiagnosticLastRunAt = now;
    try {
      const result = await mlArtifactStoreService.runConnectivityDiagnostic({ timeoutMs: 10_000 });
      console.info(
        `[AdminRecommendationController] R2 connectivity diagnostic: status=${result.status} bucket=${result.configuration.bucket || 'none'} reason=${result.failureReason || 'none'} durationMs=${result.durationMs}`
      );
      if (result.ok) {
        res.status(200).json({ success: true, data: result });
        return;
      }
      const httpStatus = result.configuration.ok ? 502 : 503;
      res.status(httpStatus).json({
        success: false,
        message: `R2 connectivity diagnostic failed (${result.failureReason || 'unknown'})`,
        data: result,
      });
    } catch {
      console.error('[AdminRecommendationController] R2 connectivity diagnostic encountered an unexpected error');
      res.status(500).json({
        success: false,
        message: 'R2 connectivity diagnostic failed unexpectedly',
      });
    } finally {
      r2DiagnosticInFlight = false;
    }
  }
}

export const adminRecommendationController = new AdminRecommendationController();

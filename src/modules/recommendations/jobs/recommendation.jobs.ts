import { QueueService } from '../../../services/jobs/queue.service';
import { featureStoreService } from '../services/feature-store.service';
import { associationRulesService } from '../services/association-rules.service';
import { pythonBridgeService } from '../services/python-bridge.service';
import { mlArtifactStoreService } from '../services/ml-artifact-store.service';
import { prisma } from '../../../database/prisma';

export class RecommendationJobs {
  private static readonly QUEUE_NAME = 'recommendation-tasks';
  private static workerRegistered = false;
  private static timers: NodeJS.Timeout[] = [];

  /**
   * Registers the durable PostgreSQL worker for recommendation tasks.
   * Removes the prior standalone BullMQ Redis worker (and its insecure TLS override).
   */
  static initWorker(): void {
    if (this.workerRegistered) return;
    this.workerRegistered = true;

    QueueService.registerWorker(
      RecommendationJobs.QUEUE_NAME,
      async (job) => {
        if (job.name === 'recompute-trending') {
          await RecommendationJobs.recomputeTrendingAndPopularity();
        } else if (job.name === 'recompute-fbt') {
          await associationRulesService.computeMarketplaceAssociations();
        } else if (job.name === 'sync-product-features' && job.data?.productId) {
          await featureStoreService.syncProductFeatures(job.data.productId);
        }
      },
      {
        concurrency: 2,
        lockTtlSeconds: 300,
        pollIntervalMs: 10_000,
      }
    );
  }

  /**
   * Enqueues job durably in PostgreSQL (deduplicated for periodic tasks).
   */
  static async dispatchJob(jobName: string, data: any = {}): Promise<void> {
    this.initWorker();
    const dedupId =
      jobName === 'sync-product-features' && data?.productId
        ? `sync:${data.productId}:${Math.floor(Date.now() / 60_000)}`
        : undefined;
    await QueueService.addJob(RecommendationJobs.QUEUE_NAME, jobName, data, {
      jobId: dedupId,
      attempts: 3,
      backoffMs: 5000,
      priority: 15,
    });
  }

  /**
   * Registers worker and schedules recurring recommendation aggregation tasks.
   */
  static initJobs(): void {
    console.log('[RecommendationJobs] Initializing PostgreSQL-backed recommendation background jobs...');
    this.initWorker();

    // 1. Hourly Popularity & Trending aggregation (lease-guarded for multi-instance safety)
    this.timers.push(
      setInterval(async () => {
        try {
          const lease = await QueueService.acquireSchedulerLease('rec:recompute-trending', 3000);
          if (!lease.acquired) return;
          await RecommendationJobs.dispatchJob('recompute-trending');
        } catch (err) {
          console.error('[RecommendationJobs] Trending sync error:', err);
        }
      }, 60 * 60 * 1000)
    );

    // 2. Daily Frequently Bought Together (FBT) co-occurrence recomputation
    this.timers.push(
      setInterval(async () => {
        try {
          const lease = await QueueService.acquireSchedulerLease('rec:recompute-fbt', 20 * 3600);
          if (!lease.acquired) return;
          await RecommendationJobs.dispatchJob('recompute-fbt');
        } catch (err) {
          console.error('[RecommendationJobs] FBT calculation error:', err);
        }
      }, 24 * 60 * 60 * 1000)
    );

    // Run initial sync after a short delay on server boot
    const bootTimer = setTimeout(async () => {
      try {
        const lease = await QueueService.acquireSchedulerLease('rec:boot-trending', 600);
        if (!lease.acquired) return;
        await RecommendationJobs.dispatchJob('recompute-trending');
      } catch (e) {
        console.warn('[RecommendationJobs] Initial trending sync error:', e);
      }
    }, 10_000);
    bootTimer.unref?.();
    this.timers.push(bootTimer);

    // Ensure FBT associations are refreshed on boot as well (lease-guarded),
    // preventing empty ProductAssociation tables when containers restart within 24h.
    const bootFbtTimer = setTimeout(async () => {
      try {
        const lease = await QueueService.acquireSchedulerLease('rec:boot-fbt', 3600);
        if (!lease.acquired) return;
        await RecommendationJobs.dispatchJob('recompute-fbt');
      } catch (e) {
        console.warn('[RecommendationJobs] Initial FBT sync error:', e);
      }
    }, 30_000);
    bootFbtTimer.unref?.();
    this.timers.push(bootFbtTimer);

    // 3. Automatic gated ML training readiness check (fires once durable R2 storage
    // is configured and real user/event thresholds are met — zero manual step needed at 200 users).
    const checkHours = Math.max(1, Number(process.env.REC_ML_AUTO_TRAIN_CHECK_HOURS || '6') || 6);
    const bootMlCheckTimer = setTimeout(async () => {
      try {
        await RecommendationJobs.maybeTriggerAutoTraining();
      } catch (e) {
        console.warn('[RecommendationJobs] Initial ML readiness check error:', e);
      }
    }, 90_000);
    bootMlCheckTimer.unref?.();
    this.timers.push(bootMlCheckTimer);

    this.timers.push(
      setInterval(async () => {
        try {
          await RecommendationJobs.maybeTriggerAutoTraining();
        } catch (err) {
          console.error('[RecommendationJobs] ML auto-train check error:', err);
        }
      }, checkHours * 60 * 60 * 1000)
    );
  }

  static stop(): void {
    for (const t of this.timers) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.timers = [];
  }

  /**
   * Recomputes trending and popularity scores across active products,
   * yielding to the event loop every 25 products to prevent blocking Node.js.
   */
  static async recomputeTrendingAndPopularity(): Promise<void> {
    const products = await prisma.product.findMany({
      where: { isActive: true, isSuspended: false },
      select: { id: true },
      take: 500,
    });

    for (let i = 0; i < products.length; i++) {
      await featureStoreService.syncProductFeatures(products[i].id);
      if (i % 25 === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
    console.log(`[RecommendationJobs] Synced features for ${products.length} products.`);
  }

  /**
   * Automatically triggers gated Python ML training once:
   *  1. REC_ML_ENABLED=true and durable private R2/S3 storage is configured.
   *  2. Real RecommendationEvent counts meet minimum eval user & interaction thresholds.
   *  3. No active production model exists yet, or the active model is older than REC_ML_RETRAIN_INTERVAL_HOURS (default 24h).
   * Safe across multiple instances via PostgreSQL scheduler lease.
   */
  static async maybeTriggerAutoTraining(): Promise<{ triggered: boolean; reason: string }> {
    if (process.env.REC_ML_AUTO_TRAIN_ON_READY === 'false') {
      return { triggered: false, reason: 'auto_train_disabled' };
    }
    if (!pythonBridgeService.isEnabled()) {
      return { triggered: false, reason: 'ml_disabled' };
    }
    if (!mlArtifactStoreService.isDurableStoreConfigured()) {
      return { triggered: false, reason: 'durable_store_not_configured' };
    }

    const minUsers = Math.max(1, parseInt(process.env.REC_EVAL_MIN_USERS || '50', 10) || 50);
    const minEvents = Math.max(1, parseInt(process.env.REC_EVAL_MIN_TEST_PAIRS || '200', 10) || 200);
    const retrainIntervalHours = Math.max(1, Number(process.env.REC_ML_RETRAIN_INTERVAL_HOURS || '24') || 24);

    const [activeModel, userGroups, totalProductEvents] = await Promise.all([
      prisma.recommendationModel.findFirst({
        where: { isProduction: true, status: 'ACTIVE' },
        orderBy: { trainedAt: 'desc' },
        select: { modelVersion: true, trainedAt: true },
      }),
      prisma.recommendationEvent.groupBy({
        by: ['userId'],
        where: { userId: { not: null }, productId: { not: null } },
      }),
      prisma.recommendationEvent.count({
        where: { userId: { not: null }, productId: { not: null } },
      }),
    ]);

    const distinctUsers = userGroups.length;
    if (distinctUsers < minUsers || totalProductEvents < minEvents) {
      return {
        triggered: false,
        reason: `below_threshold:users=${distinctUsers}/${minUsers},events=${totalProductEvents}/${minEvents}`,
      };
    }

    if (activeModel?.trainedAt) {
      const ageMs = Date.now() - new Date(activeModel.trainedAt).getTime();
      if (ageMs < retrainIntervalHours * 3600 * 1000) {
        return { triggered: false, reason: 'active_model_fresh' };
      }
    }

    const leaseTtlSec = Math.max(3600, Math.floor((retrainIntervalHours / 4) * 3600));
    const lease = await QueueService.acquireSchedulerLease('rec:ml-auto-train', leaseTtlSec);
    if (!lease.acquired) {
      return { triggered: false, reason: 'lease_held' };
    }

    const ok = await pythonBridgeService.runOfflineTrainingScript('train_and_promote.py');
    console.log(
      `[RecommendationJobs] Auto-train readiness met (users=${distinctUsers}, events=${totalProductEvents}); triggered=${ok}`
    );
    return { triggered: ok, reason: ok ? 'triggered' : 'trigger_failed' };
  }

  /**
   * Triggers offline model training pipeline.
   */
  static async triggerLightFmTraining(): Promise<boolean> {
    return await pythonBridgeService.runOfflineTrainingScript('train_and_promote.py');
  }
}

import { QueueService } from '../../../services/jobs/queue.service';
import { featureStoreService } from '../services/feature-store.service';
import { associationRulesService } from '../services/association-rules.service';
import { pythonBridgeService } from '../services/python-bridge.service';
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
   * Triggers offline model training pipeline.
   */
  static async triggerLightFmTraining(): Promise<boolean> {
    return await pythonBridgeService.runOfflineTrainingScript('train_and_promote.py');
  }
}

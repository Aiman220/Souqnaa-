import { cartAbandonmentService } from '../../modules/cart/abandonment/cart-abandonment.service';
import { QueueService } from './queue.service';

export class CartAbandonmentJob {
  private static readonly QUEUE_NAME = 'cart-abandonment';
  private static timer: NodeJS.Timeout | null = null;
  private static isRunning = false;
  private static workerRegistered = false;

  static initWorker() {
    if (this.workerRegistered) return;
    this.workerRegistered = true;
    QueueService.registerWorker(
      this.QUEUE_NAME,
      async (job) => {
        if (job.name === 'cart-updated' && job.data?.cartId && job.data?.userId) {
          await cartAbandonmentService.onCartUpdated(job.data.cartId, job.data.userId);
        } else if (job.name === 'checkout-completed' && job.data?.userId && job.data?.orderId) {
          await cartAbandonmentService.onCheckoutCompleted(job.data.userId, job.data.orderId);
        }
      },
      { concurrency: 4, pollIntervalMs: 5000 }
    );
  }

  /**
   * Initialize background job worker / periodic scheduler
   */
  static start(intervalMinutes = 5) {
    if (this.timer) {
      clearInterval(this.timer);
    }

    this.initWorker();
    console.log(`[CartAbandonmentJob] Started durable cart recovery worker & evaluator (every ${intervalMinutes} minutes).`);

    // Run first evaluation after 15 seconds
    setTimeout(() => {
      this.runEvaluations().catch((err) => {
        console.error('[CartAbandonmentJob] Initial evaluation error:', err);
      });
    }, 15000);

    // Schedule periodic job
    this.timer = setInterval(() => {
      this.runEvaluations().catch((err) => {
        console.error('[CartAbandonmentJob] Periodic evaluation error:', err);
      });
    }, intervalMinutes * 60 * 1000);
  }

  static stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      console.log('[CartAbandonmentJob] Stopped periodic cart recovery evaluator.');
    }
  }

  /**
   * Execute batch evaluations for due abandoned carts
   */
  static async runEvaluations() {
    if (this.isRunning) return;
    this.isRunning = true;

    try {
      const result = await cartAbandonmentService.processDueAbandonedCarts(50);
      if (result.sent > 0 || result.suppressed > 0) {
        console.log(
          `[CartAbandonmentJob] Evaluated ${result.evaluated} carts: ${result.sent} reminders sent, ${result.suppressed} suppressed, ${result.deferred} deferred.`
        );
      }
    } catch (error) {
      console.error('[CartAbandonmentJob] Error running evaluations:', error);
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * Event hook when a cart is created or modified
   */
  static async onCartUpdated(cartId: string, userId: string) {
    this.initWorker();
    try {
      await QueueService.addJob(this.QUEUE_NAME, 'cart-updated', { cartId, userId }, {
        priority: 20,
        attempts: 3,
      });
    } catch (err) {
      console.warn('[CartAbandonmentJob] Failed to enqueue cart-updated job:', err);
    }
  }

  /**
   * Event hook when an order completes checkout
   */
  static async onCheckoutCompleted(userId: string, orderId: string) {
    this.initWorker();
    try {
      await QueueService.addJob(this.QUEUE_NAME, 'checkout-completed', { userId, orderId }, {
        jobId: `checkout-completed:${orderId}`,
        priority: 10,
        attempts: 4,
      });
    } catch (err) {
      console.warn('[CartAbandonmentJob] Failed to enqueue checkout-completed job:', err);
    }
  }
}

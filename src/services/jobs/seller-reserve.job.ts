import { SellerReserveService } from '../../modules/commission/seller-reserve.service';
import { SellerReconciliationService } from '../../modules/commission/seller-reconciliation.service';
import { prisma } from '../../database/prisma';
import { QueueService } from './queue.service';

export interface SellerReserveCycleResult {
  executed: boolean;
  skippedReason?: 'ALREADY_RUNNING' | 'LEASE_UNAVAILABLE' | 'LEASE_ERROR' | 'CYCLE_ERROR';
  processedCount: number;
  releasedAmount: number;
  appliedToDebtAmount: number;
  failedCount: number;
  reconciliationRan: boolean;
  error?: string;
}

/**
 * SOUQNAA Marketplace — Seller Reserve Lifecycle & Financial Reconciliation Worker
 * Automatically releases mature reserves into seller available balances,
 * executes automated debt recovery, and runs daily invariant checks (restart-safe).
 */
export class SellerReserveScheduler {
  private static timer: NodeJS.Timeout | null = null;
  private static isCycleRunning = false;
  private static lastSuccessfulCycleAt: Date | null = null;
  private static lastError: string | null = null;
  private static readonly LEASE_KEY = 'seller:reserve:job:cycle';
  private static readonly LEASE_TTL_SECONDS = 300;
  private static readonly RECONCILIATION_INTERVAL_MS = 24 * 60 * 60 * 1000;

  static getStatus() {
    return {
      running: Boolean(this.timer),
      isCycleRunning: this.isCycleRunning,
      lastSuccessfulCycleAt: this.lastSuccessfulCycleAt,
      lastError: this.lastError,
    };
  }

  static start(intervalMs = 60 * 60 * 1000): void { // Hourly check
    if (this.timer) return;

    console.log('[SellerReserveScheduler] Starting background Seller Reserve & Reconciliation worker...');
    void this.runCycle();

    this.timer = setInterval(() => {
      void this.runCycle();
    }, intervalMs);
  }

  static stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      console.log('[SellerReserveScheduler] Stopped background Seller Reserve worker.');
    }
  }

  static async runCycle(): Promise<SellerReserveCycleResult> {
    if (this.isCycleRunning) {
      console.warn('[SellerReserveScheduler] Previous cycle is still running. Skipping to prevent race conditions.');
      return {
        executed: false,
        skippedReason: 'ALREADY_RUNNING',
        processedCount: 0,
        releasedAmount: 0,
        appliedToDebtAmount: 0,
        failedCount: 0,
        reconciliationRan: false,
      };
    }

    // RESV-003: Durable PostgreSQL lease across multi-instance worker processes (zero Redis dependency)
    let leaseOwnerId: string | null = null;
    try {
      const lease = await QueueService.acquireSchedulerLease(this.LEASE_KEY, this.LEASE_TTL_SECONDS);
      if (!lease.acquired) {
        console.warn('[SellerReserveScheduler] Cycle is already active on another node. Skipping.');
        return {
          executed: false,
          skippedReason: 'LEASE_UNAVAILABLE',
          processedCount: 0,
          releasedAmount: 0,
          appliedToDebtAmount: 0,
          failedCount: 0,
          reconciliationRan: false,
        };
      }
      leaseOwnerId = lease.ownerId;
    } catch (lockErr: any) {
      const msg = lockErr?.message || String(lockErr);
      this.lastError = msg;
      console.error('[SellerReserveScheduler] PostgreSQL scheduler lease failed; aborting cycle safely:', lockErr);
      return {
        executed: false,
        skippedReason: 'LEASE_ERROR',
        processedCount: 0,
        releasedAmount: 0,
        appliedToDebtAmount: 0,
        failedCount: 0,
        reconciliationRan: false,
        error: msg,
      };
    }

    this.isCycleRunning = true;
    try {
      // 1. Process mature reserve releases (holding period elapsed)
      const releaseResult = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
      if (releaseResult.processedCount > 0 || releaseResult.failedCount > 0) {
        console.log(
          `[SellerReserveScheduler] Processed ${releaseResult.processedCount} mature reserve allocation(s) (${releaseResult.failedCount} failed). Released: ${releaseResult.releasedAmount} YER, Applied to debt: ${releaseResult.appliedToDebtAmount} YER.`
        );
      }

      // 2. Restart-safe daily financial invariant reconciliation
      let reconciliationRan = false;
      const lastRun = await prisma.reconciliationRun.findFirst({
        orderBy: { startedAt: 'desc' },
        select: { startedAt: true },
      });
      const shouldReconcile =
        !lastRun || Date.now() - lastRun.startedAt.getTime() >= this.RECONCILIATION_INTERVAL_MS;

      if (shouldReconcile) {
        console.log('[SellerReserveScheduler] Running automated daily financial invariant reconciliation...');
        const reconciliation = await SellerReconciliationService.runReconciliation('SYSTEM_DAILY_AUDIT');
        reconciliationRan = true;
        if (reconciliation.totalDiscrepancies > 0) {
          console.warn(
            `[SellerReserveScheduler] Reconciliation detected ${reconciliation.totalDiscrepancies} invariant discrepancy(s)! Status: ${reconciliation.status}`
          );
        } else {
          console.log(`[SellerReserveScheduler] Daily reconciliation passed with 0 discrepancies (Status: ${reconciliation.status}).`);
        }
      }

      this.lastSuccessfulCycleAt = new Date();
      this.lastError = null;
      return {
        executed: true,
        processedCount: releaseResult.processedCount,
        releasedAmount: releaseResult.releasedAmount,
        appliedToDebtAmount: releaseResult.appliedToDebtAmount,
        failedCount: releaseResult.failedCount,
        reconciliationRan,
      };
    } catch (err: any) {
      const msg = err?.message || String(err);
      this.lastError = msg;
      console.error('[SellerReserveScheduler] Error during scheduled reserve cycle:', err);
      return {
        executed: false,
        skippedReason: 'CYCLE_ERROR',
        processedCount: 0,
        releasedAmount: 0,
        appliedToDebtAmount: 0,
        failedCount: 0,
        reconciliationRan: false,
        error: msg,
      };
    } finally {
      this.isCycleRunning = false;
      if (leaseOwnerId) {
        try {
          await QueueService.releaseSchedulerLease(this.LEASE_KEY, leaseOwnerId);
        } catch (_) {}
      }
    }
  }
}

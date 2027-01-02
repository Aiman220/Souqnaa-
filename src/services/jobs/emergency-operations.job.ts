import { emergencyOperationsService } from '../../modules/emergency-operations/emergency-operations.service';

export class EmergencyOperationsScheduler {
  private static timer: NodeJS.Timeout | null = null;
  private static isRunning = false;

  static async init() {
    try {
      await emergencyOperationsService.ensureInitialized();
      await this.runReconciliation();
    } catch (err: any) {
      console.warn('[EmergencyOperationsScheduler] Init warning:', err?.message || err);
    }
  }

  static start(intervalMs = 30 * 1000) {
    this.stop();
    this.timer = setInterval(() => {
      void this.runReconciliation();
    }, intervalMs);
    this.timer.unref?.();
  }

  static stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  static async runReconciliation() {
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      await emergencyOperationsService.reconcileSchedules(new Date());
    } catch (err: any) {
      console.warn('[EmergencyOperationsScheduler] Reconciliation warning:', err?.message || err);
    } finally {
      this.isRunning = false;
    }
  }
}

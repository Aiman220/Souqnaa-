import { LegalService } from '../../modules/legal/legal.service';

/**
 * Periodically promotes SCHEDULED legal document versions whose publish timestamp has passed.
 * Follows the same pattern as LauncherCampaignScheduler.
 */
export class LegalPublishScheduler {
  private static timer: NodeJS.Timeout | null = null;
  private static isRunning = false;

  static start(intervalMs = 60 * 1000) {
    this.stop();
    this.timer = setInterval(async () => {
      await this.runOnce();
    }, intervalMs);
  }

  static stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  static async runOnce() {
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      const result = await LegalService.reconcileScheduledPublications(new Date());
      if (result.publishedCount > 0) {
        console.log(
          `[LegalPublishScheduler] Published ${result.publishedCount} scheduled legal version(s): ${result.publishedIds.join(', ')}`
        );
      }
    } catch (err: any) {
      console.warn('[LegalPublishScheduler] Reconciliation warning:', err?.message);
    } finally {
      this.isRunning = false;
    }
  }
}

import { launcherCampaignService } from '../../modules/remote-config/launcher-campaign.service';
import { remoteConfigService } from '../../modules/remote-config/remote-config.service';

export class LauncherCampaignScheduler {
  private static timer: NodeJS.Timeout | null = null;
  private static isRunning = false;
  private static lastResolvedIcons = new Map<string, string>();
  private static baselineInitialized = false;

  static async init() {
    try {
      await this.runReconciliation();
      console.log('[LauncherCampaignScheduler] Initialized and performed boot reconciliation.');
    } catch (err: any) {
      console.error('[LauncherCampaignScheduler] Init error:', err.message);
    }
  }

  static start(intervalMs = 60 * 1000) {
    this.stop();
    this.timer = setInterval(async () => {
      await this.runReconciliation();
    }, intervalMs);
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
      const now = new Date();
      const result = await launcherCampaignService.reconcileAllCampaignSchedules(now);
      const transitionedApps = new Set<'CUSTOMER' | 'SELLER'>();

      if (result.reconciledCount > 0) {
        console.log(
          `[LauncherCampaignScheduler] Reconciled ${result.reconciledCount} expired campaign(s): ${result.changed.join(', ')}`
        );
        for (const item of result.changed) {
          if (item.startsWith('SELLER')) transitionedApps.add('SELLER');
          if (item.startsWith('CUSTOMER')) transitionedApps.add('CUSTOMER');
        }
      }

      // Detect active window transitions (scheduled campaign startDate reached or active icon changed)
      const allConfigs = await launcherCampaignService.getAllConfigs();
      for (const [key, cfg] of Object.entries(allConfigs)) {
        const res = launcherCampaignService.resolveLauncherIcon(cfg, now);
        const prev = this.lastResolvedIcons.get(key);
        this.lastResolvedIcons.set(key, res.activeIconId);
        if (this.baselineInitialized && prev !== undefined && prev !== res.activeIconId) {
          transitionedApps.add(cfg.applicationType);
          console.log(
            `[LauncherCampaignScheduler] Schedule transition detected [${key}]: ${prev} -> ${res.activeIconId}`
          );
        }
      }
      this.baselineInitialized = true;

      if (result.reconciledCount > 0 || transitionedApps.size > 0) {
        const newVersion = await remoteConfigService.bumpConfigVersion();
        remoteConfigService.invalidateCache();
        remoteConfigService.broadcastConfigUpdate({
          action: result.reconciledCount > 0 ? 'RECONCILE_EXPIRED_CAMPAIGNS' : 'CAMPAIGN_SCHEDULE_TRANSITION',
          version: newVersion,
          reconciled: result.changed,
          apps: Array.from(transitionedApps),
        });
        for (const appType of transitionedApps) {
          void remoteConfigService.broadcastLauncherIconPush(appType, newVersion).catch(() => {});
        }
      }
    } catch (err: any) {
      console.warn('[LauncherCampaignScheduler] Reconciliation warning:', err.message);
    } finally {
      this.isRunning = false;
    }
  }
}

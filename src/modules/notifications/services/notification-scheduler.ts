import { prisma } from '../../../database/prisma';
import {
  DomainNotificationEvent,
  NotificationCategory,
  NotificationChannel,
  NotificationPriority,
  AppType,
} from '../notification.types';
import { notificationDispatcher, OutboxProcessingOptions } from './notification-dispatcher';
import { notificationPreferenceService } from './notification-preference.service';
import { randomUUID } from 'crypto';

import { notificationDigestService } from './notification-digest.service';
import { resolveEmailConfig } from '../../../config';
import { campaignNotificationService } from '../../promotions/services/campaign-notification.service';

export class NotificationScheduler {
  private static instance: NotificationScheduler;
  private intervalTimer: NodeJS.Timeout | null = null;
  private isProcessing = false;
  private isOutboxProcessing = false;

  static get(): NotificationScheduler {
    if (!NotificationScheduler.instance) {
      NotificationScheduler.instance = new NotificationScheduler();
    }
    return NotificationScheduler.instance;
  }

  private lastRetentionCheck = 0;
  private RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

  start(intervalMs = 30000): void {
    if (this.intervalTimer) return;
    this.intervalTimer = setInterval(() => {
      this.processScheduledCampaigns().catch((err) => {
        console.error('[NotificationScheduler] Worker execution error:', err);
      });
      // Durable transactional outbox processor for queued notifications (§4)
      this.processOutboxQueue().catch((err) => {
        console.error('[NotificationScheduler] Outbox queue processing error:', err);
      });
      campaignNotificationService.processDueEvents().catch((err) => {
        console.error('[NotificationScheduler] Campaign notification outbox processing error:', err);
      });
      // Routine P2 admin digest aggregation (§3, §5, §6)
      notificationDigestService.processRoutineDigests().catch((err) => {
        console.error('[NotificationScheduler] Digest processing error:', err);
      });
      // Routine dispute SLA deadline monitor (36h warning & 48h auto-escalate) (§Phase 5)
      import('../../disputes/dispute.service').then(({ DisputeService }) => {
        DisputeService.checkDisputeDeadlines().catch((err) => {
          console.error('[NotificationScheduler] Dispute deadline check error:', err);
        });
      }).catch(() => {});
      // Safe configurable retention cleaner (§10)
      const now = Date.now();
      if (now - this.lastRetentionCheck > this.RETENTION_INTERVAL_MS) {
        this.lastRetentionCheck = now;
        this.applyRetentionPolicy().catch((err) => {
          console.error('[NotificationScheduler] Retention cleaner error:', err);
        });
      }
    }, intervalMs);
    console.log('[NotificationScheduler] Started scheduled notification worker cycle.');
  }

  stop(): void {
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
  }

  /**
   * Process outbox queue safely with single-instance overlap guard.
   * Concurrent external scheduler instances remain serialized via atomic PostgreSQL fencing tokens.
   */
  async processOutboxQueue(limit = 25, options?: OutboxProcessingOptions): Promise<number> {
    if (this.isOutboxProcessing) return 0;
    this.isOutboxProcessing = true;
    try {
      return await notificationDispatcher.processAllQueued(limit, options);
    } finally {
      this.isOutboxProcessing = false;
    }
  }

  /**
   * Process due scheduled campaigns in batches.
   */
  async processScheduledCampaigns(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      const now = new Date();
      const dueCampaigns = await prisma.broadcastCampaign.findMany({
        where: {
          status: 'SCHEDULED',
          scheduledAt: { lte: now },
        },
        take: 5,
      });

      for (const campaign of dueCampaigns) {
        await this.executeBroadcastCampaign(campaign);
      }
    } finally {
      this.isProcessing = false;
    }
  }

  public static readonly BROADCAST_META_PREFIX = 'broadcast.meta.';

  public async getBroadcastMetadata(campaignId: string): Promise<{
    channels?: NotificationChannel[];
    deepLink?: string | null;
    respectQuietHours?: boolean;
    deliverySummary?: Record<string, any>;
  }> {
    try {
      const setting = await prisma.systemSetting.findUnique({
        where: { key: `${NotificationScheduler.BROADCAST_META_PREFIX}${campaignId}` },
      });
      if (setting?.value) {
        return JSON.parse(setting.value);
      }
    } catch (_) {}
    return {};
  }

  public async saveBroadcastMetadata(campaignId: string, meta: Record<string, any>): Promise<void> {
    try {
      const existing = await this.getBroadcastMetadata(campaignId);
      const merged = { ...existing, ...meta };
      await prisma.systemSetting.upsert({
        where: { key: `${NotificationScheduler.BROADCAST_META_PREFIX}${campaignId}` },
        update: { value: JSON.stringify(merged), type: 'json', group: 'notifications' },
        create: {
          key: `${NotificationScheduler.BROADCAST_META_PREFIX}${campaignId}`,
          value: JSON.stringify(merged),
          type: 'json',
          group: 'notifications',
        },
      });
    } catch (_) {}
  }

  private normalizeBroadcastChannels(rawChannels?: string[] | null): NotificationChannel[] {
    const validSet = new Set<string>(Object.values(NotificationChannel));
    const list = Array.isArray(rawChannels)
      ? rawChannels
          .map((c) => String(c || '').toUpperCase().trim())
          .filter((c) => validSet.has(c)) as NotificationChannel[]
      : [];

    if (list.length === 0) {
      return [
        NotificationChannel.PUSH,
        NotificationChannel.WEB_PUSH,
        NotificationChannel.IN_APP,
      ];
    }
    return Array.from(new Set(list));
  }

  /**
   * Executes audience broadcast in manageable chunks with full multi-channel and deep-link support.
   */
  async executeBroadcastCampaign(campaign: {
    id: string;
    titleAr: string;
    titleEn?: string | null;
    bodyAr: string;
    bodyEn?: string | null;
    target: string;
    channels?: string[] | null;
    deepLink?: string | null;
    respectQuietHours?: boolean;
  }): Promise<number> {
    console.log(`[NotificationScheduler] Executing broadcast campaign: ${campaign.id} (${campaign.titleAr})`);

    const storedMeta = await this.getBroadcastMetadata(campaign.id);
    const requestedChannels = this.normalizeBroadcastChannels(
      campaign.channels && campaign.channels.length > 0 ? campaign.channels : storedMeta.channels
    );
    const customDeepLink = (campaign.deepLink ?? storedMeta.deepLink ?? '').toString().trim();
    const respectQuietHours = Boolean(
      campaign.respectQuietHours !== undefined ? campaign.respectQuietHours : storedMeta.respectQuietHours
    );

    try {
      await notificationDispatcher.syncEmergencyKillSwitchFromStore();
      if (notificationDispatcher.getEmergencyKillSwitch()) {
        console.warn(`[NotificationScheduler] Kill switch is active; cancelling marketing broadcast ${campaign.id}.`);
        await prisma.broadcastCampaign.update({
          where: { id: campaign.id },
          data: { status: 'CANCELLED', sentCount: 0, updatedAt: new Date() },
        });
        await this.saveBroadcastMetadata(campaign.id, {
          channels: requestedChannels,
          deepLink: customDeepLink || null,
          respectQuietHours,
          deliverySummary: {
            totalTargets: 0,
            deliveredCount: 0,
            failedCount: 0,
            suppressedCount: 0,
            reason: 'Emergency kill switch active',
            completedAt: new Date().toISOString(),
          },
        });
        return 0;
      }

      const emailCfg = resolveEmailConfig();
      if (
        emailCfg.queue.nonessentialPaused &&
        requestedChannels.length === 1 &&
        requestedChannels[0] === NotificationChannel.EMAIL
      ) {
        console.log(`[NotificationScheduler] Nonessential email/campaign processing is PAUSED; deferring campaign ${campaign.id}.`);
        await prisma.broadcastCampaign.update({
          where: { id: campaign.id },
          data: { status: 'SCHEDULED', updatedAt: new Date() },
        });
        return 0;
      }

      let roleFilter: any = {};
      if (campaign.target === 'CUSTOMERS') {
        roleFilter = { role: 'CUSTOMER', isActive: true };
      } else if (campaign.target === 'SELLERS') {
        roleFilter = { role: 'SELLER', isActive: true };
      } else {
        // 'ALL' broadcast targets active customers and sellers. Admins are excluded from consumer/store promotions.
        roleFilter = { role: { in: ['CUSTOMER', 'SELLER'] }, isActive: true };
      }

      const users = await prisma.user.findMany({
        where: roleFilter,
        select: { id: true, role: true, email: true, phone: true },
      });

      // Load explicit PROMOTION preferences in bulk so we honor user opt-outs & quiet hours without N+1 queries
      const userIds = users.map((u) => u.id);
      const prefRows = userIds.length > 0
        ? await prisma.notificationPreference.findMany({
            where: {
              userId: { in: userIds },
              category: NotificationCategory.PROMOTION,
            },
          })
        : [];
      const prefByUser = new Map(prefRows.map((p) => [p.userId, p]));

      const BATCH_SIZE = Math.max(10, Math.min(200, emailCfg.queue.campaignBatchSize || 50));
      const BATCH_DELAY_MS = Math.max(0, emailCfg.queue.campaignDelayMs || 0);

      const customerDeepLink = customDeepLink || 'souqnaa://home';
      const sellerDeepLink = customDeepLink || 'souqnaa://seller/marketing';

      let deliveredCount = 0;
      let failedCount = 0;
      let suppressedCount = 0;
      const channelStats: Record<string, { sent: number; failed: number }> = {};

      for (let i = 0; i < users.length; i += BATCH_SIZE) {
        const batch = users.slice(i, i + BATCH_SIZE);
        const batchResults = await Promise.allSettled(
          batch.map((u) => {
            const isSellerUser = u.role === 'SELLER';
            const targetDeepLink = isSellerUser ? sellerDeepLink : customerDeepLink;
            const userPref = prefByUser.get(u.id);
            const inQuietHours = Boolean(
              respectQuietHours &&
              userPref?.quietHoursEnabled &&
              notificationPreferenceService.isQuietHoursActive(userPref)
            );

            const effectiveChannels: NotificationChannel[] = [];
            for (const ch of requestedChannels) {
              if (ch === NotificationChannel.IN_APP) {
                if (userPref?.inAppEnabled === false) continue;
                effectiveChannels.push(NotificationChannel.IN_APP);
                if (!effectiveChannels.includes(NotificationChannel.REAL_TIME)) {
                  effectiveChannels.push(NotificationChannel.REAL_TIME);
                }
                continue;
              }
              if (inQuietHours) {
                continue;
              }
              if (ch === NotificationChannel.PUSH || ch === NotificationChannel.WEB_PUSH) {
                if (userPref?.pushEnabled === false) continue;
                effectiveChannels.push(ch);
              } else if (ch === NotificationChannel.EMAIL) {
                if (userPref?.emailEnabled === false) continue;
                effectiveChannels.push(ch);
              } else if (ch === NotificationChannel.SMS) {
                if (userPref?.smsEnabled === false) continue;
                effectiveChannels.push(ch);
              } else if (ch === NotificationChannel.DESKTOP) {
                effectiveChannels.push(ch);
              }
            }

            if (effectiveChannels.length === 0) {
              return Promise.resolve({
                status: 'SUPPRESSED' as const,
                channelsSent: [],
                channelsSuppressed: requestedChannels,
                reason: inQuietHours ? 'Quiet hours active' : 'User opted out',
                deliveries: [],
              });
            }

            const event: DomainNotificationEvent = {
              eventId: randomUUID(),
              idempotencyKey: `broadcast_${campaign.id}_${u.id}`,
              eventType: 'BROADCAST_CAMPAIGN',
              category: NotificationCategory.PROMOTION,
              priority: NotificationPriority.P3_INFO,
              recipientId: u.id,
              recipientEmail: u.email,
              recipientPhone: u.phone || undefined,
              recipientType: isSellerUser ? AppType.SELLER : AppType.CUSTOMER,
              entityType: 'BROADCAST_CAMPAIGN',
              entityId: campaign.id,
              deepLink: targetDeepLink,
              channelsOverride: effectiveChannels,
              data: {
                titleAr: campaign.titleAr,
                titleEn: campaign.titleEn || campaign.titleAr,
                bodyAr: campaign.bodyAr,
                bodyEn: campaign.bodyEn || campaign.bodyAr,
                campaignId: campaign.id,
                deepLink: targetDeepLink,
                explicitChannelSelection: true,
                soundEnabled: true,
              },
              bypassQuietHours: true,
              bypassRateLimit: true, // Admin mass broadcasts bypass individual rate limit
              createdAt: new Date(),
            };
            return notificationDispatcher.dispatch(event);
          })
        );

        for (const r of batchResults) {
          if (r.status === 'fulfilled') {
            const res = r.value;
            if (res.status === 'DELIVERED') deliveredCount++;
            else if (res.status === 'SUPPRESSED') suppressedCount++;
            else failedCount++;

            for (const d of res.deliveries || []) {
              const bucket = channelStats[d.channel] || { sent: 0, failed: 0 };
              if (d.success) bucket.sent++;
              else bucket.failed++;
              channelStats[d.channel] = bucket;
            }
          } else {
            failedCount++;
          }
        }

        if (BATCH_DELAY_MS > 0 && i + BATCH_SIZE < users.length) {
          await new Promise((r) => setTimeout(r, BATCH_DELAY_MS));
        }
      }

      const finalStatus =
        users.length === 0 || deliveredCount > 0 || suppressedCount > 0 ? 'SENT' : 'FAILED';

      await prisma.broadcastCampaign.update({
        where: { id: campaign.id },
        data: {
          status: finalStatus,
          sentCount: deliveredCount,
          updatedAt: new Date(),
        },
      });

      await this.saveBroadcastMetadata(campaign.id, {
        channels: requestedChannels,
        deepLink: customDeepLink || null,
        respectQuietHours,
        deliverySummary: {
          totalTargets: users.length,
          deliveredCount,
          failedCount,
          suppressedCount,
          channelStats,
          completedAt: new Date().toISOString(),
        },
      });

      console.log(
        `[NotificationScheduler] Broadcast campaign ${campaign.id} completed. Targets=${users.length}, Delivered=${deliveredCount}, Suppressed=${suppressedCount}, Failed=${failedCount}`
      );
      return deliveredCount;
    } catch (err: any) {
      console.error(`[NotificationScheduler] Fatal broadcast failure for ${campaign.id}:`, err);
      try {
        await prisma.broadcastCampaign.update({
          where: { id: campaign.id },
          data: { status: 'FAILED', updatedAt: new Date() },
        });
        await this.saveBroadcastMetadata(campaign.id, {
          channels: requestedChannels,
          deepLink: customDeepLink || null,
          respectQuietHours,
          deliverySummary: {
            error: err?.message || 'Unknown broadcast execution error',
            completedAt: new Date().toISOString(),
          },
        });
      } catch (_) {}
      return 0;
    }
  }

  /**
   * Applies configurable retention policy (§10).
   * Safe cleanup of ephemeral marketing and system notifications older than retentionDays.
   * STRICT GUARANTEE: Never automatically deletes ORDER, PAYMENT, REFUND, DISPUTE, WALLET, or SECURITY history!
   */
  async applyRetentionPolicy(retentionDays = parseInt(process.env.NOTIFICATION_RETENTION_DAYS || '90', 10)): Promise<number> {
    const days = Math.max(7, retentionDays);
    const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const ephemeralCategories = [
      'PROMOTION',
      'FLASH_SALE',
      'MEGA_CAMPAIGN',
      'PRICE_ALERT',
      'STOCK_ALERT',
      'SYSTEM',
      'BROADCAST_CAMPAIGN',
    ];

    const protectedCategories = [
      'ORDER',
      'PAYMENT',
      'REFUND',
      'DISPUTE',
      'WALLET',
      'SECURITY',
    ];

    try {
      const deleted = await prisma.notification.deleteMany({
        where: {
          createdAt: { lt: cutoffDate },
          isRead: true, // Only purge already read notifications
          category: { in: ephemeralCategories, notIn: protectedCategories },
        },
      });

      if (deleted.count > 0) {
        console.log(`[NotificationScheduler] [retention_pruned] Pruned ${deleted.count} read ephemeral notifications older than ${days} days.`);
      }
      return deleted.count;
    } catch (err) {
      console.error('[NotificationScheduler] Retention policy cleanup error:', err);
      return 0;
    }
  }
}

export const notificationScheduler = NotificationScheduler.get();

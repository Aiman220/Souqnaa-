import { prisma } from '../../../database/prisma';
import { NotificationType } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  DomainNotificationEvent,
  DispatchResult,
  NotificationChannel,
} from '../notification.types';
import { notificationEventBus } from './event-bus';
import { notificationTemplateService } from './notification-template.service';
import { notificationPreferenceService } from './notification-preference.service';
import { notificationDeduplicationService } from './notification-deduplication.service';
import { notificationRateLimiterService } from './notification-rate-limiter.service';
import { notificationDeliveryService } from './notification-delivery.service';

import { resolveEmailConfig } from '../../../config';

export interface OutboxProcessingOptions {
  leaseDurationMs?: number;
  heartbeatIntervalMs?: number;
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  concurrency?: number;
  deliverFn?: (
    notif: any,
    allowedChannels: NotificationChannel[]
  ) => Promise<
    Array<{
      channel: NotificationChannel;
      provider: string;
      success: boolean;
      error?: string;
      errorCode?: string;
      ambiguous?: boolean;
      permanentError?: boolean;
      suppressed?: boolean;
    }>
  >;
}

export class NotificationDispatcher {
  public static readonly DEFAULT_LEASE_DURATION_MS = 5 * 60 * 1000; // 5 minutes
  public static readonly DEFAULT_HEARTBEAT_INTERVAL_MS = 60 * 1000; // 1 minute
  public static readonly DEFAULT_MAX_ATTEMPTS = 5;
  public static readonly DEFAULT_BASE_BACKOFF_MS = 30 * 1000; // 30 seconds
  public static readonly DEFAULT_MAX_BACKOFF_MS = 30 * 60 * 1000; // 30 minutes

  private static instance: NotificationDispatcher;
  private static readonly KILL_SWITCH_SETTING_KEY = 'notification.emergency_kill_switch';
  private static readonly KILL_SWITCH_REDIS_KEY = 'notification:emergency_kill_switch';
  private isEmergencyKillSwitchActive = false;
  private killSwitchLoaded = false;

  private constructor() {
    // Automatically wire dispatcher to event bus
    notificationEventBus.subscribe((event) => {
      this.dispatch(event).catch((err) => {
        console.error('[NotificationDispatcher] Background event dispatch error:', err);
      });
    });
  }

  static get(): NotificationDispatcher {
    if (!NotificationDispatcher.instance) {
      NotificationDispatcher.instance = new NotificationDispatcher();
    }
    return NotificationDispatcher.instance;
  }

  /**
   * Emergency Kill Switch controls (Admin RBAC only, persisted durably in SystemSetting + Redis)
   */
  async syncEmergencyKillSwitchFromStore(): Promise<boolean> {
    try {
      const { redis } = await import('../../../database/redis');
      const cached = await redis.get(NotificationDispatcher.KILL_SWITCH_REDIS_KEY);
      if (cached === 'true' || cached === 'false') {
        this.isEmergencyKillSwitchActive = cached === 'true';
        this.killSwitchLoaded = true;
        return this.isEmergencyKillSwitchActive;
      }
    } catch (_) {}

    try {
      const row = await prisma.systemSetting.findUnique({
        where: { key: NotificationDispatcher.KILL_SWITCH_SETTING_KEY },
      });
      if (row) {
        this.isEmergencyKillSwitchActive = row.value === 'true';
        this.killSwitchLoaded = true;
        return this.isEmergencyKillSwitchActive;
      }
    } catch (_) {}

    this.killSwitchLoaded = true;
    return this.isEmergencyKillSwitchActive;
  }

  async setEmergencyKillSwitch(active: boolean, adminId?: string): Promise<boolean> {
    this.isEmergencyKillSwitchActive = Boolean(active);
    this.killSwitchLoaded = true;
    console.warn(`[NotificationDispatcher] Emergency kill switch set to: ${this.isEmergencyKillSwitchActive}`);

    try {
      const { redis } = await import('../../../database/redis');
      await redis.set(NotificationDispatcher.KILL_SWITCH_REDIS_KEY, String(this.isEmergencyKillSwitchActive), 86400);
    } catch (_) {}

    try {
      await prisma.systemSetting.upsert({
        where: { key: NotificationDispatcher.KILL_SWITCH_SETTING_KEY },
        update: { value: String(this.isEmergencyKillSwitchActive), type: 'boolean', group: 'notifications' },
        create: { key: NotificationDispatcher.KILL_SWITCH_SETTING_KEY, value: String(this.isEmergencyKillSwitchActive), type: 'boolean', group: 'notifications' },
      });
    } catch (_) {}

    try {
      await prisma.notificationAuditLog.create({
        data: {
          adminId: adminId || null,
          action: 'KILL_SWITCH_TOGGLED',
          targetType: 'SYSTEM',
          details: JSON.stringify({ active: this.isEmergencyKillSwitchActive }),
        },
      });
    } catch (_) {}

    return this.isEmergencyKillSwitchActive;
  }

  getEmergencyKillSwitch(): boolean {
    return this.isEmergencyKillSwitchActive;
  }

  private isMarketingOrNonCritical(event: DomainNotificationEvent): boolean {
    if (event.data?.isTestSend === true) return false;
    const cat = String(event.category || '').toUpperCase();
    const evt = String(event.eventType || '').toUpperCase();
    if (evt === 'BROADCAST_CAMPAIGN') return true;
    return [
      'PROMOTION',
      'FLASH_SALE',
      'MEGA_CAMPAIGN',
      'COUPON',
      'CART_ABANDONMENT',
      'PRICE_ALERT',
      'STOCK_ALERT',
      'REWARDS',
    ].includes(cat);
  }

  /**
   * Main Dispatch Pipeline
   */
  async dispatch(event: DomainNotificationEvent): Promise<DispatchResult> {
    console.log(
      `[NotificationDispatcher] [notification_dispatch_started] eventId=${event.eventId} eventType=${event.eventType} category=${event.category} recipientId=${event.recipientId} priority=${event.priority}`
    );

    if (!this.killSwitchLoaded) {
      await this.syncEmergencyKillSwitchFromStore();
    }

    // 1. Emergency Kill Switch check (Stops marketing & promotional broadcasts while keeping security, orders, and vital ops active)
    if (this.isEmergencyKillSwitchActive && this.isMarketingOrNonCritical(event)) {
      return {
        status: 'SUPPRESSED',
        channelsSent: [],
        channelsSuppressed: [],
        reason: 'Emergency kill switch active',
        deliveries: [],
      };
    }

    // 2. Deduplication Check
    const isDuplicate = await notificationDeduplicationService.isDuplicate(event);
    if (isDuplicate) {
      const effectiveKey = event.idempotencyKey || `${event.recipientId}_${event.eventType}_${event.entityId || ''}`;
      let existingId: string | undefined;
      try {
        const existing = await prisma.notification.findFirst({
          where: {
            userId: event.recipientId,
            idempotencyKey: effectiveKey,
          },
          select: { id: true },
        });
        existingId = existing?.id;
      } catch (_) {}

      return {
        notificationId: existingId,
        status: 'SUPPRESSED',
        channelsSent: [],
        channelsSuppressed: [],
        reason: 'Duplicate notification suppressed by idempotency policy',
        deliveries: [],
      };
    }

    // 3. Rate Limit Check
    const isRateLimited = await notificationRateLimiterService.isRateLimited(event);
    if (isRateLimited) {
      return {
        status: 'SUPPRESSED',
        channelsSent: [],
        channelsSuppressed: [],
        reason: 'Recipient exceeded hourly rate limit for category',
        deliveries: [],
      };
    }

    // 4. Render Template Content (Bilingual + Deep Links)
    const content = await notificationTemplateService.render(event);

    // 5. User Preferences & Quiet Hours Evaluation
    const { allowedChannels, suppressedChannels, isQuietHoursSuppressed } =
      await notificationPreferenceService.evaluateAllowedChannels(event);

    if (allowedChannels.length === 0) {
      return {
        status: 'SUPPRESSED',
        channelsSent: [],
        channelsSuppressed: suppressedChannels,
        reason: isQuietHoursSuppressed
          ? 'Quiet hours active for non-critical notification'
          : 'User opted out of all channels for this category',
        deliveries: [],
      };
    }

    // 6. Map to Prisma NotificationType enum for legacy compatibility
    let prismaType: NotificationType = NotificationType.SYSTEM;
    if (event.category === 'ORDER') prismaType = NotificationType.ORDER_STATUS;
    else if (event.category === 'PAYMENT') prismaType = NotificationType.PAYMENT;
    else if (event.category === 'CHAT') prismaType = NotificationType.CHAT_MESSAGE;
    else if (event.category === 'PROMOTION' || event.category === 'FLASH_SALE' || event.category === 'MEGA_CAMPAIGN') prismaType = NotificationType.PROMOTION;
    else if (event.category === 'PRICE_ALERT') prismaType = NotificationType.WISHLIST_PRICE_DROP;
    else if (event.category === 'STOCK_ALERT') prismaType = NotificationType.WISHLIST_BACK_IN_STOCK;
    else if (event.category === 'REWARDS') prismaType = NotificationType.REWARD_COINS_EARNED;
    else if (event.category === 'REFUND') {
      if (
        event.eventType === 'DISPUTE_CREATED' ||
        event.eventType === 'DISPUTE_SELLER_NOTIFIED' ||
        event.eventType === 'DISPUTE_ESCALATED' ||
        event.eventType === 'REFUND_DISPUTED' ||
        event.eventType === 'REFUND_ESCALATED'
      ) {
        prismaType = NotificationType.REFUND_DISPUTED;
      } else if (
        event.eventType === 'DISPUTE_RESOLVED' ||
        event.eventType === 'REFUND_ADMIN_APPROVED'
      ) {
        prismaType = NotificationType.REFUND_ADMIN_APPROVED;
      } else if (event.eventType === 'REFUND_ADMIN_REJECTED') {
        prismaType = NotificationType.REFUND_ADMIN_REJECTED;
      } else if (event.eventType === 'REFUND_ACCEPTED') {
        prismaType = NotificationType.REFUND_SELLER_APPROVED;
      } else if (event.eventType === 'REFUND_REJECTED') {
        prismaType = NotificationType.REFUND_SELLER_REJECTED;
      } else if (event.eventType === 'REFUND_COMPLETED') {
        prismaType = NotificationType.REFUND_COMPLETED;
      } else {
        prismaType = NotificationType.REFUND_REQUESTED;
      }
    }

    // 7. Persist Canonical Notification in Database
    let savedNotificationId: string | undefined = undefined;
    const effectiveIdempotencyKey = event.idempotencyKey || `${event.recipientId}_${event.eventType}_${event.entityId || ''}`;

    try {
      const saved = await prisma.notification.create({
        data: {
          userId: event.recipientId,
          recipientType: event.recipientType,
          category: event.category,
          priority: event.priority,
          titleAr: content.titleAr,
          titleEn: content.titleEn,
          bodyAr: content.bodyAr,
          bodyEn: content.bodyEn,
          type: prismaType,
          imageUrl: content.imageUrl,
          data: event.data ? JSON.stringify(event.data) : null,
          deepLink: content.deepLink,
          entityType: event.entityType,
          entityId: event.entityId,
          channels: JSON.stringify(allowedChannels),
          status: 'SENT',
          isRead: false,
          eventId: event.eventId,
          idempotencyKey: effectiveIdempotencyKey,
        },
      });
      savedNotificationId = saved.id;
      console.log(
        `[NotificationDispatcher] [notification_persisted] notificationId=${saved.id} eventId=${event.eventId} channels=${JSON.stringify(allowedChannels)}`
      );
    } catch (err: any) {
      if (err.code === 'P2002') {
        console.warn(`[NotificationDispatcher] Duplicate notification suppressed by unique constraint: ${effectiveIdempotencyKey}`);
        const existing = await prisma.notification.findFirst({
          where: {
            userId: event.recipientId,
            idempotencyKey: effectiveIdempotencyKey,
          },
          select: { id: true },
        });
        return {
          notificationId: existing?.id,
          status: 'SUPPRESSED',
          channelsSent: [],
          channelsSuppressed: allowedChannels,
          reason: 'Duplicate notification suppressed by unique constraint',
          deliveries: [],
        };
      }
      console.error('[NotificationDispatcher] Failed to persist canonical notification:', err);
    }

    // 8. Deliver across Allowed Channels
    const deliveries = await notificationDeliveryService.deliverChannels({
      notificationId: savedNotificationId,
      recipientId: event.recipientId,
      recipientType: event.recipientType,
      idempotencyKey: effectiveIdempotencyKey,
      correlationId: event.eventId,
      channels: allowedChannels,
      content,
      category: event.category,
      priority: event.priority,
      entityType: event.entityType,
      entityId: event.entityId,
      data: {
        ...(event.data || {}),
        eventType: event.eventType,
        category: event.category,
        recipientType: event.recipientType,
        idempotencyKey: effectiveIdempotencyKey,
      },
    });

    const channelsSent = deliveries.filter((d) => d.success).map((d) => d.channel);
    const retryableFailed = deliveries.filter(
      (d) => !d.success && !d.suppressed && !d.permanentError
    );

    if (savedNotificationId && retryableFailed.length > 0) {
      const backoffMs = NotificationDispatcher.DEFAULT_BASE_BACKOFF_MS;
      const nextRetryAt = new Date(Date.now() + backoffMs);
      const errSummary = retryableFailed
        .map((d) => `${d.channel}: ${d.error || 'Delivery failed'}`)
        .join('; ')
        .slice(0, 500);
      try {
        await prisma.notification.update({
          where: { id: savedNotificationId },
          data: {
            status: 'FAILED',
            scheduledAt: nextRetryAt,
            metadata: JSON.stringify({
              outbox: {
                attemptCount: 1,
                maxAttempts: NotificationDispatcher.DEFAULT_MAX_ATTEMPTS,
                deliveredChannels: channelsSent,
                lastError: errSummary,
                lastFailedAt: new Date().toISOString(),
                nextRetryAt: nextRetryAt.toISOString(),
              },
            }),
          },
        });
      } catch (_) {}
    }

    const status = channelsSent.length > 0 ? 'DELIVERED' : 'FAILED';

    return {
      notificationId: savedNotificationId,
      status,
      channelsSent,
      channelsSuppressed: suppressedChannels,
      deliveries,
    };
  }

  /**
   * Maps a DomainNotificationEvent category/eventType to Prisma NotificationType enum.
   */
  private mapPrismaNotificationType(event: DomainNotificationEvent): NotificationType {
    if (event.category === 'ORDER') return NotificationType.ORDER_STATUS;
    if (event.category === 'PAYMENT') return NotificationType.PAYMENT;
    if (event.category === 'CHAT') return NotificationType.CHAT_MESSAGE;
    if (
      event.category === 'PROMOTION' ||
      event.category === 'FLASH_SALE' ||
      event.category === 'MEGA_CAMPAIGN'
    ) {
      return NotificationType.PROMOTION;
    }
    if (event.category === 'PRICE_ALERT') return NotificationType.WISHLIST_PRICE_DROP;
    if (event.category === 'STOCK_ALERT') return NotificationType.WISHLIST_BACK_IN_STOCK;
    if (event.category === 'REWARDS') return NotificationType.REWARD_COINS_EARNED;
    if (event.category === 'REFUND') {
      if (
        event.eventType === 'DISPUTE_CREATED' ||
        event.eventType === 'DISPUTE_SELLER_NOTIFIED' ||
        event.eventType === 'DISPUTE_ESCALATED' ||
        event.eventType === 'REFUND_DISPUTED' ||
        event.eventType === 'REFUND_ESCALATED'
      ) {
        return NotificationType.REFUND_DISPUTED;
      }
      if (event.eventType === 'DISPUTE_RESOLVED' || event.eventType === 'REFUND_ADMIN_APPROVED') {
        return NotificationType.REFUND_ADMIN_APPROVED;
      }
      if (event.eventType === 'REFUND_ADMIN_REJECTED') return NotificationType.REFUND_ADMIN_REJECTED;
      if (event.eventType === 'REFUND_ACCEPTED') return NotificationType.REFUND_SELLER_APPROVED;
      if (event.eventType === 'REFUND_REJECTED') return NotificationType.REFUND_SELLER_REJECTED;
      if (event.eventType === 'REFUND_COMPLETED') return NotificationType.REFUND_COMPLETED;
      return NotificationType.REFUND_REQUESTED;
    }
    return NotificationType.SYSTEM;
  }

  /**
   * Durably persists a notification inside the caller's Prisma DB transaction (`tx`)
   * in QUEUED state so IN_APP availability & idempotency commit atomically with domain state,
   * while external push delivery executes post-commit via the outbox without ever rolling back
   * committed verification decisions.
   */
  async enqueueInTransaction(
    tx: any,
    event: DomainNotificationEvent,
    channelAllowlist?: NotificationChannel[]
  ): Promise<{
    notificationId?: string;
    deduplicated: boolean;
    allowedChannels: NotificationChannel[];
  }> {
    if (!event.recipientId) {
      return { deduplicated: false, allowedChannels: [] };
    }

    const effectiveKey =
      event.idempotencyKey || `${event.recipientId}_${event.eventType}_${event.entityId || ''}`;

    const existing = await tx.notification.findFirst({
      where: {
        userId: event.recipientId,
        idempotencyKey: effectiveKey,
      },
      select: { id: true },
    });
    if (existing) {
      return {
        notificationId: existing.id,
        deduplicated: true,
        allowedChannels: [],
      };
    }

    const content = await notificationTemplateService.render(event);
    const preferenceResult = await notificationPreferenceService.evaluateAllowedChannels(event);
    const allowedChannels = channelAllowlist
      ? preferenceResult.allowedChannels.filter((channel) => channelAllowlist.includes(channel))
      : preferenceResult.allowedChannels;
    const fallbackChannels = channelAllowlist
      ? channelAllowlist.filter((channel) => channel === NotificationChannel.IN_APP)
      : [NotificationChannel.IN_APP, NotificationChannel.PUSH];
    const effectiveChannels = allowedChannels.length > 0 ? allowedChannels : fallbackChannels;

    const hasInApp = effectiveChannels.includes(NotificationChannel.IN_APP);
    const hasExternalChannels = effectiveChannels.some(
      (c) => c !== NotificationChannel.IN_APP
    );

    const initialOutboxMeta = {
      outbox: {
        attemptCount: 0,
        maxAttempts: NotificationDispatcher.DEFAULT_MAX_ATTEMPTS,
        deliveredChannels: hasInApp ? [NotificationChannel.IN_APP] : [],
      },
    };

    try {
      await tx.$executeRawUnsafe('SAVEPOINT notif_enqueue_sp');
      const created = await tx.notification.create({
        data: {
          userId: event.recipientId,
          recipientType: event.recipientType,
          category: event.category,
          priority: event.priority,
          titleAr: content.titleAr,
          titleEn: content.titleEn,
          bodyAr: content.bodyAr,
          bodyEn: content.bodyEn,
          type: this.mapPrismaNotificationType(event),
          imageUrl: content.imageUrl,
          data: event.data
            ? JSON.stringify({
                ...event.data,
                eventType: event.eventType,
                category: event.category,
                recipientType: event.recipientType,
                idempotencyKey: effectiveKey,
              })
            : null,
          deepLink: content.deepLink,
          entityType: event.entityType,
          entityId: event.entityId,
          channels: JSON.stringify(effectiveChannels),
          status: hasExternalChannels ? 'QUEUED' : 'SENT',
          isRead: false,
          eventId: event.eventId,
          idempotencyKey: effectiveKey,
          metadata: JSON.stringify(initialOutboxMeta),
        },
        select: { id: true },
      });
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT notif_enqueue_sp');
      return {
        notificationId: created.id,
        deduplicated: false,
        allowedChannels: effectiveChannels,
      };
    } catch (err: any) {
      try {
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT notif_enqueue_sp');
      } catch (_) {}
      if (err?.code === 'P2002') {
        const dup = await tx.notification.findFirst({
          where: {
            userId: event.recipientId,
            idempotencyKey: effectiveKey,
          },
          select: { id: true },
        });
        return {
          notificationId: dup?.id,
          deduplicated: true,
          allowedChannels: [],
        };
      }
      throw err;
    }
  }

  /**
   * Parses outbox tracking state safely from Notification.metadata JSON.
   */
  public static parseOutboxMetadata(rawMetadata?: string | null): {
    claimToken?: string;
    claimedAt?: string;
    leaseUpdatedAt?: string;
    attemptCount: number;
    maxAttempts?: number;
    deliveredChannels?: string[];
    lastError?: string | null;
    lastFailedAt?: string | null;
    nextRetryAt?: string | null;
    permanentlyFailedAt?: string | null;
    completedAt?: string | null;
  } {
    if (!rawMetadata) return { attemptCount: 0 };
    try {
      const parsed = JSON.parse(rawMetadata);
      const outbox = parsed && typeof parsed === 'object' ? parsed.outbox : null;
      if (!outbox || typeof outbox !== 'object') return { attemptCount: 0 };
      return {
        ...outbox,
        attemptCount: Number(outbox.attemptCount || 0),
      };
    } catch (_) {
      return { attemptCount: 0 };
    }
  }

  /**
   * Processes a single durable queued notification by ID or idempotencyKey post-commit.
   * Preserves existing void return contract while delegating to processQueuedNotificationWithResult.
   */
  async processQueuedNotification(idOrKey: string, options?: OutboxProcessingOptions): Promise<void> {
    await this.processQueuedNotificationWithResult(idOrKey, options);
  }

  /**
   * Fenced atomic outbox processor with:
   * - Unique per-claim ownership token (claimToken)
   * - Lease renewal heartbeat during slow active deliveries
   * - Fenced completion updates preventing stale workers from overwriting newer worker state
   * - Bounded exponential backoff retries transitioning to PERMANENT_FAILED after maxAttempts
   *
   * Note on External Delivery Semantics:
   * Because downstream external providers (FCM, SMTP, SMS gateways) do not support distributed
   * two-phase commit or cross-provider idempotency, a process crash occurring *after* external
   * send completes and *before* the DB SENT commit will trigger lease recovery and re-delivery
   * (standard at-least-once delivery guarantee).
   */
  async processQueuedNotificationWithResult(
    idOrKey: string,
    options?: OutboxProcessingOptions
  ): Promise<{
    outcome: 'CLAIMED_SENT' | 'CLAIMED_FAILED' | 'PERMANENT_FAILED' | 'SKIPPED' | 'YIELDED_LOCKED' | 'FENCED_OUT';
    claimToken?: string;
    attemptCount?: number;
  }> {
    const leaseDurationMs = options?.leaseDurationMs ?? NotificationDispatcher.DEFAULT_LEASE_DURATION_MS;
    const heartbeatIntervalMs =
      options?.heartbeatIntervalMs ?? Math.min(NotificationDispatcher.DEFAULT_HEARTBEAT_INTERVAL_MS, Math.max(50, Math.floor(leaseDurationMs / 3)));
    const maxAttempts = Math.max(1, options?.maxAttempts ?? NotificationDispatcher.DEFAULT_MAX_ATTEMPTS);
    const baseBackoffMs = options?.baseBackoffMs ?? NotificationDispatcher.DEFAULT_BASE_BACKOFF_MS;
    const maxBackoffMs = options?.maxBackoffMs ?? NotificationDispatcher.DEFAULT_MAX_BACKOFF_MS;

    const notif = await prisma.notification.findFirst({
      where: {
        OR: [{ id: idOrKey }, { idempotencyKey: idOrKey }],
      },
    });

    if (
      !notif ||
      notif.status === 'SENT' ||
      notif.status === 'DELIVERED' ||
      notif.status === 'PERMANENT_FAILED'
    ) {
      return { outcome: 'SKIPPED' };
    }

    const existingOutbox = NotificationDispatcher.parseOutboxMetadata(notif.metadata);
    if (notif.status === 'FAILED' && existingOutbox.attemptCount >= maxAttempts) {
      // Safeguard: seal any legacy FAILED record already at/above attempt limit
      await prisma.$executeRaw`
        UPDATE "Notification"
        SET
          "status" = 'PERMANENT_FAILED',
          "scheduledAt" = NULL,
          "metadata" = jsonb_set(
            CASE
              WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{'
                THEN "metadata"::jsonb
              ELSE '{}'::jsonb
            END,
            '{outbox}',
            COALESCE(
              (CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END) -> 'outbox',
              '{}'::jsonb
            ) || jsonb_build_object('permanentlyFailedAt', ${new Date().toISOString()}::text),
            true
          )::text
        WHERE "id" = ${notif.id}
          AND "status" = 'FAILED'
      `;
      return { outcome: 'PERMANENT_FAILED', attemptCount: existingOutbox.attemptCount };
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const staleProcessingCutoff = new Date(now.getTime() - leaseDurationMs);
    const claimToken = randomUUID();

    // Atomic CAS claim with unique fencing token + bounded attemptCount check (§2, §3)
    const claimedRows = await prisma.$queryRaw<Array<{ id: string; status: string; metadata: string | null }>>`
      UPDATE "Notification"
      SET
        "status" = 'PROCESSING',
        "scheduledAt" = ${now}::timestamp,
        "metadata" = jsonb_set(
          CASE
            WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{'
              THEN "metadata"::jsonb
            ELSE '{}'::jsonb
          END,
          '{outbox}',
          COALESCE(
            (CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END) -> 'outbox',
            '{}'::jsonb
          ) || jsonb_build_object(
            'claimToken', ${claimToken}::text,
            'claimedAt', ${nowIso}::text,
            'leaseUpdatedAt', ${nowIso}::text,
            'attemptCount', COALESCE(
              NULLIF(
                (CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END) -> 'outbox' ->> 'attemptCount',
                ''
              )::int,
              0
            ) + 1,
            'maxAttempts', ${maxAttempts}::int
          ),
          true
        )::text
      WHERE "id" = ${notif.id}
        AND COALESCE(
          NULLIF(
            (CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END) -> 'outbox' ->> 'attemptCount',
            ''
          )::int,
          0
        ) < ${maxAttempts}::int
        AND (
          ("status" = 'QUEUED' AND ("scheduledAt" IS NULL OR "scheduledAt" <= ${now}::timestamp))
          OR ("status" = 'FAILED' AND ("scheduledAt" IS NULL OR "scheduledAt" <= ${now}::timestamp))
          OR ("status" = 'PROCESSING' AND "scheduledAt" <= ${staleProcessingCutoff}::timestamp)
          OR ("status" = 'PROCESSING' AND "scheduledAt" IS NULL AND "createdAt" <= ${staleProcessingCutoff}::timestamp)
        )
      RETURNING "id", "status", "metadata"
    `;

    if (!claimedRows || claimedRows.length === 0) {
      return { outcome: 'YIELDED_LOCKED' };
    }

    const claimedOutbox = NotificationDispatcher.parseOutboxMetadata(claimedRows[0].metadata);
    const attemptCount = claimedOutbox.attemptCount;

    // Lease renewal heartbeat for slow active deliveries while holding ownership token
    let leaseLost = false;
    const heartbeatTimer = setInterval(() => {
      const hbNow = new Date();
      void prisma.$queryRaw<Array<{ id: string }>>`
        UPDATE "Notification"
        SET
          "scheduledAt" = ${hbNow}::timestamp,
          "metadata" = jsonb_set(
            CASE
              WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{'
                THEN "metadata"::jsonb
              ELSE '{}'::jsonb
            END,
            '{outbox,leaseUpdatedAt}',
            to_jsonb(${hbNow.toISOString()}::text),
            true
          )::text
        WHERE "id" = ${notif.id}
          AND "status" = 'PROCESSING'
          AND (
            CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END
          ) -> 'outbox' ->> 'claimToken' = ${claimToken}::text
        RETURNING "id"
      `
        .then((rows) => {
          if (!rows || rows.length === 0) {
            leaseLost = true;
            clearInterval(heartbeatTimer);
          }
        })
        .catch(() => {});
    }, heartbeatIntervalMs);

    let deliveredSet = new Set<string>(
      Array.isArray(claimedOutbox.deliveredChannels)
        ? claimedOutbox.deliveredChannels.map((c) => String(c))
        : []
    );

    try {
      const allowedChannels: NotificationChannel[] = notif.channels
        ? JSON.parse(notif.channels)
        : [NotificationChannel.IN_APP, NotificationChannel.PUSH];

      const remainingChannels = options?.deliverFn
        ? allowedChannels
        : allowedChannels.filter((ch) => !deliveredSet.has(ch));

      const deliveries = options?.deliverFn
        ? await options.deliverFn(notif, allowedChannels)
        : remainingChannels.length > 0
        ? await notificationDeliveryService.deliverChannels({
            notificationId: notif.id,
            recipientId: notif.userId,
            recipientType: notif.recipientType || 'CUSTOMER',
            idempotencyKey: notif.idempotencyKey || `outbox_${notif.id}`,
            correlationId: notif.eventId || notif.id,
            channels: remainingChannels,
            content: {
              titleAr: notif.titleAr,
              titleEn: notif.titleEn,
              bodyAr: notif.bodyAr,
              bodyEn: notif.bodyEn,
              deepLink: notif.deepLink || undefined,
              imageUrl: notif.imageUrl || undefined,
            },
            category: notif.category || 'SYSTEM',
            priority: notif.priority || 'HIGH',
            entityType: notif.entityType || undefined,
            entityId: notif.entityId || undefined,
            data: {
              ...(notif.data ? JSON.parse(notif.data) : {}),
              idempotencyKey: notif.idempotencyKey || `outbox_${notif.id}`,
            },
          })
        : [];

      if (leaseLost) {
        console.warn(`[NotificationDispatcher] [stale_worker_fenced] notificationId=${notif.id} claimToken=${claimToken} reason="Lease lost during delivery"`);
        return { outcome: 'FENCED_OUT', claimToken, attemptCount };
      }

      for (const d of deliveries) {
        if (d.success) {
          deliveredSet.add(d.channel);
        }
      }

      const retryableFailures = deliveries.filter(
        (d) => !d.success && !d.suppressed && !d.permanentError
      );
      const hasAnySuccess =
        deliveredSet.size > 0 || deliveries.some((d) => d.success);
      const allCompletedOrNonRetryable =
        retryableFailures.length === 0 && hasAnySuccess;

      if (allCompletedOrNonRetryable) {
        const completedAtIso = new Date().toISOString();
        const deliveredArr = Array.from(deliveredSet);
        const finalized = await prisma.$queryRaw<Array<{ id: string }>>`
          UPDATE "Notification"
          SET
            "status" = 'SENT',
            "scheduledAt" = NULL,
            "metadata" = jsonb_set(
              CASE
                WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{'
                  THEN "metadata"::jsonb
                ELSE '{}'::jsonb
              END,
              '{outbox}',
              COALESCE(
                (CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END) -> 'outbox',
                '{}'::jsonb
              ) || jsonb_build_object(
                'completedAt', ${completedAtIso}::text,
                'lastError', NULL,
                'deliveredChannels', ${JSON.stringify(deliveredArr)}::jsonb
              ),
              true
            )::text
          WHERE "id" = ${notif.id}
            AND "status" = 'PROCESSING'
            AND (
              CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END
            ) -> 'outbox' ->> 'claimToken' = ${claimToken}::text
          RETURNING "id"
        `;

        if (!finalized || finalized.length === 0) {
          console.warn(`[NotificationDispatcher] [stale_worker_fenced] notificationId=${notif.id} claimToken=${claimToken} reason="Claim overwritten before SENT update"`);
          return { outcome: 'FENCED_OUT', claimToken, attemptCount };
        }

        return { outcome: 'CLAIMED_SENT', claimToken, attemptCount };
      }

      const allPermanentOrSuppressed =
        deliveries.length > 0 &&
        retryableFailures.length === 0 &&
        !hasAnySuccess;
      const channelErrors = deliveries
        .filter((d) => !d.success)
        .map((d) => `${d.channel}: ${d.error || 'Delivery failed'}`)
        .join('; ');
      const wrappedErr: any = new Error(channelErrors || 'All notification delivery channels failed');
      if (allPermanentOrSuppressed) {
        wrappedErr.permanentError = true;
      }
      throw wrappedErr;
    } catch (err: any) {
      const errorMsg = String(err?.message || err || 'Unknown delivery failure')
        .replace(/(token|key|secret|password|bearer|authorization)[=:\s]+[^\s,;]+/gi, '$1=[REDACTED]')
        .slice(0, 500);

      const failedAt = new Date();
      const failedAtIso = failedAt.toISOString();
      const isPermanentFailure = Boolean(err?.permanentError) || attemptCount >= maxAttempts;
      const nextStatus = isPermanentFailure ? 'PERMANENT_FAILED' : 'FAILED';
      const backoffMs = Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, Math.max(0, attemptCount - 1)));
      const nextRetryAt = isPermanentFailure ? null : new Date(failedAt.getTime() + backoffMs);
      const nextRetryAtIso = nextRetryAt ? nextRetryAt.toISOString() : null;
      const permanentlyFailedAtIso = isPermanentFailure ? failedAtIso : null;

      console.error(
        `[NotificationDispatcher] [${isPermanentFailure ? 'notification_permanently_failed' : 'notification_delivery_failed'}] notificationId=${notif.id} attempt=${attemptCount}/${maxAttempts} claimToken=${claimToken} nextStatus=${nextStatus} error="${errorMsg}"`
      );

      const updatedFailure = await prisma.$queryRaw<Array<{ id: string }>>`
        UPDATE "Notification"
        SET
          "status" = ${nextStatus}::text,
          "scheduledAt" = ${nextRetryAt}::timestamp,
          "metadata" = jsonb_set(
            CASE
              WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{'
                THEN "metadata"::jsonb
              ELSE '{}'::jsonb
            END,
            '{outbox}',
            COALESCE(
              (CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END) -> 'outbox',
              '{}'::jsonb
            ) || jsonb_build_object(
              'lastError', ${errorMsg}::text,
              'lastFailedAt', ${failedAtIso}::text,
              'nextRetryAt', ${nextRetryAtIso}::text,
              'permanentlyFailedAt', ${permanentlyFailedAtIso}::text,
              'deliveredChannels', ${JSON.stringify(Array.from(deliveredSet))}::jsonb
            ),
            true
          )::text
        WHERE "id" = ${notif.id}
          AND "status" = 'PROCESSING'
          AND (
            CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END
          ) -> 'outbox' ->> 'claimToken' = ${claimToken}::text
        RETURNING "id"
      `;

      if (!updatedFailure || updatedFailure.length === 0) {
        console.warn(`[NotificationDispatcher] [stale_worker_fenced] notificationId=${notif.id} claimToken=${claimToken} reason="Claim overwritten before FAILED update"`);
        return { outcome: 'FENCED_OUT', claimToken, attemptCount };
      }

      return {
        outcome: isPermanentFailure ? 'PERMANENT_FAILED' : 'CLAIMED_FAILED',
        claimToken,
        attemptCount,
      };
    } finally {
      clearInterval(heartbeatTimer);
    }
  }

  /**
   * Background recovery worker: processes due QUEUED, due backoff-eligible FAILED,
   * and lease-expired PROCESSING notifications. Permanently failed notifications (PERMANENT_FAILED)
   * are excluded from automatic retry and remain observable via getPermanentlyFailedNotifications().
   */
  private static priorityRank(type?: string | null, category?: string | null, metadata?: string | null): number {
    const t = String(type || '').toUpperCase();
    const c = String(category || '').toUpperCase();
    let priorityField = '';
    if (metadata && metadata.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(metadata);
        priorityField = String(parsed?.priority || '').toUpperCase();
      } catch (_) {}
    }

    if (
      priorityField === 'P0' ||
      priorityField === 'URGENT' ||
      t === 'SECURITY' ||
      c === 'SECURITY' ||
      c === 'OTP' ||
      c === 'ACCOUNT' ||
      c === 'PASSWORD_RESET'
    ) {
      return 1;
    }

    if (
      priorityField === 'P1' ||
      priorityField === 'HIGH' ||
      t === 'ORDER' ||
      t === 'PAYMENT' ||
      c === 'ORDER' ||
      c === 'PAYMENT' ||
      c === 'REFUND' ||
      c === 'WALLET' ||
      c === 'PAYOUT' ||
      c === 'COMMISSION'
    ) {
      return 2;
    }

    if (
      priorityField === 'P3' ||
      priorityField === 'LOW' ||
      t === 'PROMOTION' ||
      c === 'PROMOTION' ||
      c === 'CAMPAIGN' ||
      c === 'MEGA_CAMPAIGN' ||
      c === 'FLASH_SALE' ||
      c === 'CART_ABANDONMENT'
    ) {
      return 20;
    }

    return 5;
  }

  async processAllQueued(limit = 25, options?: OutboxProcessingOptions): Promise<number> {
    const now = new Date();
    const leaseDurationMs = options?.leaseDurationMs ?? NotificationDispatcher.DEFAULT_LEASE_DURATION_MS;
    const staleProcessingCutoff = new Date(now.getTime() - leaseDurationMs);
    const emailCfg = resolveEmailConfig();
    const concurrency = Math.max(1, options?.concurrency ?? emailCfg.queue.concurrency ?? 5);

    const queuedNotifs = await prisma.notification.findMany({
      where: {
        OR: [
          {
            status: 'QUEUED',
            OR: [{ scheduledAt: null }, { scheduledAt: { lte: now } }],
          },
          {
            status: 'FAILED',
            OR: [{ scheduledAt: null }, { scheduledAt: { lte: now } }],
          },
          {
            status: 'PROCESSING',
            OR: [
              { scheduledAt: { lte: staleProcessingCutoff } },
              { scheduledAt: null, createdAt: { lte: staleProcessingCutoff } },
            ],
          },
        ],
      },
      take: limit * 2,
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        type: true,
        category: true,
        metadata: true,
        createdAt: true,
      },
    });

    // Prioritize critical transactional notifications ahead of marketing campaigns.
    // When nonessential marketing processing is paused by an admin, defer rank >= 20 items cleanly
    // while keeping critical OTP, security, order, payment, refund, and admin emails flowing.
    const nonessentialPaused = emailCfg.queue.nonessentialPaused;
    const prioritized = queuedNotifs
      .map((row) => ({
        id: row.id,
        rank: NotificationDispatcher.priorityRank(row.type, row.category, row.metadata),
        createdAtMs: row.createdAt.getTime(),
      }))
      .filter((item) => !(nonessentialPaused && item.rank >= 20))
      .sort((a, b) => a.rank - b.rank || a.createdAtMs - b.createdAtMs)
      .slice(0, limit);

    let cursor = 0;
    const workerCount = Math.min(concurrency, prioritized.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < prioritized.length) {
        const item = prioritized[cursor++];
        try {
          await this.processQueuedNotificationWithResult(item.id, options);
        } catch (e) {
          console.error(`[NotificationDispatcher] Batch queued notification recovery failed for ${item.id}:`, e);
        }
      }
    });
    await Promise.all(workers);

    return prioritized.length;
  }

  /**
   * Re-queues eligible FAILED or PERMANENT_FAILED notifications for controlled recovery.
   * Never blindly retries AMBIGUOUS_TIMEOUT messages to prevent duplicate customer emails.
   */
  async recoverFailedNotifications(params?: {
    limit?: number;
    includePermanentFailed?: boolean;
    notificationIds?: string[];
  }): Promise<{ requeued: number; processed: number; skippedAmbiguous: number }> {
    const limit = Math.min(200, Math.max(1, params?.limit ?? 50));
    const statuses = params?.includePermanentFailed ? ['FAILED', 'PERMANENT_FAILED'] : ['FAILED'];

    const where: any = {
      status: { in: statuses },
    };
    if (params?.notificationIds && params.notificationIds.length > 0) {
      where.id = { in: params.notificationIds };
    }

    const candidates = await prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: {
        id: true,
        idempotencyKey: true,
        metadata: true,
      },
    });

    if (candidates.length === 0) {
      return { requeued: 0, processed: 0, skippedAmbiguous: 0 };
    }

    const { emailTrackingService } = await import('./email-tracking.service');
    const eligibleIds: string[] = [];
    let skippedAmbiguous = 0;

    for (const c of candidates) {
      const outbox = NotificationDispatcher.parseOutboxMetadata(c.metadata);
      const lastErrUpper = String(outbox.lastError || '').toUpperCase();
      if (lastErrUpper.includes('AMBIGUOUS_TIMEOUT')) {
        skippedAmbiguous++;
        continue;
      }
      if (c.idempotencyKey) {
        const rec = await emailTrackingService.getIdempotencyRecord(c.idempotencyKey);
        if (rec?.state === 'AMBIGUOUS') {
          skippedAmbiguous++;
          continue;
        }
      }
      eligibleIds.push(c.id);
    }

    if (eligibleIds.length === 0) {
      return { requeued: 0, processed: 0, skippedAmbiguous };
    }

    const updateRes = await prisma.notification.updateMany({
      where: { id: { in: eligibleIds } },
      data: {
        status: 'QUEUED',
        scheduledAt: null,
      },
    });

    const processed = await this.processAllQueued(limit);
    return {
      requeued: updateRes.count,
      processed,
      skippedAmbiguous,
    };
  }

  /**
   * Returns permanently failed outbox notifications with preserved failure diagnostics for observability.
   */
  async getPermanentlyFailedNotifications(limit = 50) {
    const rows = await prisma.notification.findMany({
      where: { status: 'PERMANENT_FAILED' },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        userId: true,
        category: true,
        type: true,
        titleAr: true,
        titleEn: true,
        status: true,
        idempotencyKey: true,
        metadata: true,
        createdAt: true,
      },
    });

    return rows.map((row) => {
      const outbox = NotificationDispatcher.parseOutboxMetadata(row.metadata);
      return {
        ...row,
        attemptCount: outbox.attemptCount,
        maxAttempts: outbox.maxAttempts ?? NotificationDispatcher.DEFAULT_MAX_ATTEMPTS,
        lastError: outbox.lastError || null,
        lastFailedAt: outbox.lastFailedAt || null,
        permanentlyFailedAt: outbox.permanentlyFailedAt || null,
      };
    });
  }

  /**
   * Retries a single failed NotificationDelivery record from the DLQ inspector.
   */
  async retryFailedDelivery(deliveryId: string): Promise<{
    success: boolean;
    deliveryId: string;
    channel?: string;
    status: string;
    error?: string;
  }> {
    const delivery = await prisma.notificationDelivery.findUnique({
      where: { id: deliveryId },
      include: { notification: true },
    });

    if (!delivery) {
      return { success: false, deliveryId, status: 'NOT_FOUND', error: 'Delivery record not found' };
    }

    const notif = delivery.notification;
    if (!notif) {
      return {
        success: false,
        deliveryId,
        channel: delivery.channel,
        status: 'FAILED',
        error: 'Parent notification record no longer exists',
      };
    }

    let parsedData: Record<string, any> = {};
    if (notif.data) {
      try {
        parsedData = JSON.parse(notif.data);
      } catch (_) {}
    }

    const channel = delivery.channel as NotificationChannel;
    const outcomes = await notificationDeliveryService.deliverChannels({
      notificationId: notif.id,
      recipientId: delivery.recipientId,
      recipientType: notif.recipientType || 'CUSTOMER',
      idempotencyKey: `${notif.idempotencyKey || notif.id}_retry_${Date.now()}`,
      correlationId: notif.eventId || notif.id,
      channels: [channel],
      content: {
        titleAr: notif.titleAr,
        titleEn: notif.titleEn,
        bodyAr: notif.bodyAr,
        bodyEn: notif.bodyEn,
        deepLink: notif.deepLink || undefined,
        imageUrl: notif.imageUrl || undefined,
      },
      category: notif.category || 'SYSTEM',
      priority: notif.priority || 'HIGH',
      entityType: notif.entityType || undefined,
      entityId: notif.entityId || undefined,
      data: parsedData,
    });

    const outcome = outcomes[0];
    const succeeded = Boolean(outcome?.success);
    await prisma.notificationDelivery.update({
      where: { id: delivery.id },
      data: {
        attemptCount: (delivery.attemptCount || 1) + 1,
        status: succeeded ? 'SENT' : 'FAILED',
        sentAt: succeeded ? new Date() : delivery.sentAt,
        lastError: succeeded ? null : (outcome?.error || delivery.lastError),
      },
    });

    return {
      success: succeeded,
      deliveryId: delivery.id,
      channel: delivery.channel,
      status: succeeded ? 'SENT' : 'FAILED',
      error: outcome?.error,
    };
  }
}

export const notificationDispatcher = NotificationDispatcher.get();

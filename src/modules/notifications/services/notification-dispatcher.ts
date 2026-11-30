import { prisma } from '../../../database/prisma';
import { NotificationType } from '@prisma/client';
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

export class NotificationDispatcher {
  private static instance: NotificationDispatcher;
  private isEmergencyKillSwitchActive = false;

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
   * Emergency Kill Switch controls (Admin RBAC only)
   */
  setEmergencyKillSwitch(active: boolean) {
    this.isEmergencyKillSwitchActive = active;
    console.warn(`[NotificationDispatcher] Emergency kill switch set to: ${active}`);
  }

  getEmergencyKillSwitch(): boolean {
    return this.isEmergencyKillSwitchActive;
  }

  /**
   * Main Dispatch Pipeline
   */
  async dispatch(event: DomainNotificationEvent): Promise<DispatchResult> {
    console.log(
      `[NotificationDispatcher] [notification_dispatch_started] eventId=${event.eventId} eventType=${event.eventType} category=${event.category} recipientId=${event.recipientId} priority=${event.priority}`
    );

    // 1. Emergency Kill Switch check (Critical security notifications always bypass)
    if (this.isEmergencyKillSwitchActive && event.category !== 'SECURITY') {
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
      channels: allowedChannels,
      content,
      category: event.category,
      priority: event.priority,
      entityType: event.entityType,
      data: {
        ...(event.data || {}),
        eventType: event.eventType,
        category: event.category,
        recipientType: event.recipientType,
      },
    });

    const channelsSent = deliveries.filter((d) => d.success).map((d) => d.channel);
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
   * Processes a single durable queued notification by ID or idempotencyKey post-commit.
   */
  async processQueuedNotification(idOrKey: string): Promise<void> {
    const notif = await prisma.notification.findFirst({
      where: {
        OR: [{ id: idOrKey }, { idempotencyKey: idOrKey }],
      },
    });

    if (!notif || notif.status === 'SENT' || notif.status === 'DELIVERED') {
      return; // Already processed or not found
    }

    // Atomic CAS transition with lease acquisition (§4)
    const staleProcessingCutoff = new Date(Date.now() - 5 * 60 * 1000); // 5 min lease
    const updated = await prisma.notification.updateMany({
      where: {
        id: notif.id,
        OR: [
          { status: { in: ['QUEUED', 'FAILED'] } },
          { status: 'PROCESSING', scheduledAt: { lte: staleProcessingCutoff } },
          { status: 'PROCESSING', scheduledAt: null, createdAt: { lte: staleProcessingCutoff } },
        ],
      },
      data: {
        status: 'PROCESSING',
        scheduledAt: new Date(),
      },
    });

    if (updated.count === 0) {
      return; // Claimed concurrently by another active worker
    }

    try {
      const allowedChannels: NotificationChannel[] = notif.channels
        ? JSON.parse(notif.channels)
        : [NotificationChannel.IN_APP, NotificationChannel.PUSH];

      const deliveries = await notificationDeliveryService.deliverChannels({
        notificationId: notif.id,
        recipientId: notif.userId,
        recipientType: notif.recipientType || 'CUSTOMER',
        channels: allowedChannels,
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
        data: notif.data ? JSON.parse(notif.data) : undefined,
      });

      const hasSuccess = deliveries.some((d) => d.success);
      await prisma.notification.update({
        where: { id: notif.id },
        data: {
          status: hasSuccess ? 'SENT' : 'FAILED',
        },
      });
    } catch (err: any) {
      console.error(`[NotificationDispatcher] Failed to process queued notification ${notif.id}:`, err);
      await prisma.notification.update({
        where: { id: notif.id },
        data: {
          status: 'FAILED',
        },
      });
    }
  }

  /**
   * Background recovery worker: processes all un-dispatched QUEUED or crashed PROCESSING notifications.
   */
  async processAllQueued(limit = 25): Promise<number> {
    const staleProcessingCutoff = new Date(Date.now() - 5 * 60 * 1000); // 5 mins
    const queuedNotifs = await prisma.notification.findMany({
      where: {
        OR: [
          { status: 'QUEUED' },
          { status: 'FAILED' },
          {
            status: 'PROCESSING',
            OR: [
              { scheduledAt: { lte: staleProcessingCutoff } },
              { scheduledAt: null, createdAt: { lte: staleProcessingCutoff } },
            ],
          },
        ],
      },
      take: limit,
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });

    for (const item of queuedNotifs) {
      try {
        await this.processQueuedNotification(item.id);
      } catch (e) {
        console.error(`[NotificationDispatcher] Batch queued notification recovery failed for ${item.id}:`, e);
      }
    }

    return queuedNotifs.length;
  }
}

export const notificationDispatcher = NotificationDispatcher.get();

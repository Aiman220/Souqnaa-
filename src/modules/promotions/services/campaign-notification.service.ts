import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { AppError } from '../../../middleware/error.middleware';
import { notificationDispatcher } from '../../notifications/services/notification-dispatcher';
import {
  AppType,
  NotificationCategory,
  NotificationChannel,
  NotificationPriority,
} from '../../notifications/notification.types';

const EVENT_LEASE_MS = 5 * 60 * 1000;
const MAX_EVENT_ATTEMPTS = 5;

export interface SellerNotificationTargeting {
  sellerIds?: string[];
  categoryIds?: string[];
  cityIds?: string[];
  governorateIds?: string[];
}

function normalizeIdList(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new AppError(`${field} must be an array`, 400);
  const ids = Array.from(new Set(value.map((id) => String(id).trim()).filter(Boolean)));
  if (ids.length > 500) throw new AppError(`${field} cannot contain more than 500 entries`, 400);
  return ids.length > 0 ? ids : undefined;
}

export function normalizeSellerNotificationTargeting(raw: unknown): SellerNotificationTargeting {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('sellerNotificationTargeting must be an object', 400);
  }
  const value = raw as Record<string, unknown>;
  const allowed = new Set(['sellerIds', 'categoryIds', 'cityIds', 'governorateIds']);
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length) throw new AppError(`Unsupported seller notification filter: ${unknown[0]}`, 400);
  const normalized: SellerNotificationTargeting = {};
  const sellerIds = normalizeIdList(value.sellerIds, 'sellerIds');
  const categoryIds = normalizeIdList(value.categoryIds, 'categoryIds');
  const cityIds = normalizeIdList(value.cityIds, 'cityIds');
  const governorateIds = normalizeIdList(value.governorateIds, 'governorateIds');
  if (sellerIds) normalized.sellerIds = sellerIds;
  if (categoryIds) normalized.categoryIds = categoryIds;
  if (cityIds) normalized.cityIds = cityIds;
  if (governorateIds) normalized.governorateIds = governorateIds;
  return normalized;
}

export function campaignNotificationDeepLink(entityType: string, id: string): string {
  return entityType === 'FLASH_SALE'
    ? `souqnaa-seller://seller/marketing/flash-sales/${id}`
    : `souqnaa-seller://seller/marketing/campaigns/${id}`;
}

export function buildCampaignNotificationContent(event: any, notificationType: string) {
  const nameAr = event.campaign?.nameAr || event.campaign?.name || event.flashSaleCampaign?.name || 'حملة سوقناا';
  const nameEn = event.campaign?.nameEn || event.campaign?.name || event.flashSaleCampaign?.name || 'SOUQNA campaign';
  if (notificationType === 'CAMPAIGN_CANCELLED') return {
    titleAr: 'تم إلغاء الحملة', titleEn: 'Campaign Cancelled',
    bodyAr: `تم إلغاء حملة ${nameAr}.`, bodyEn: `The ${nameEn} campaign has been cancelled.`,
  };
  if (notificationType === 'CAMPAIGN_UPDATED') return {
    titleAr: 'تحديث على الحملة', titleEn: 'Campaign Updated',
    bodyAr: `تم تحديث تفاصيل حملة ${nameAr}. افتح التفاصيل للاطلاع على آخر الشروط والمواعيد.`,
    bodyEn: `${nameEn} has been updated. Open the campaign to review the latest terms and dates.`,
  };
  if (event.entityType === 'FLASH_SALE') return {
    titleAr: 'تخفيضات سريعة جديدة!', titleEn: 'New Flash Sale!',
    bodyAr: `تم إطلاق عرض فلاش جديد: ${nameAr}. شارك منتجاتك واستفد من فرصة زيادة المبيعات.`,
    bodyEn: `A new flash sale is available: ${nameEn}. Submit your products and participate now.`,
  };
  return {
    titleAr: 'حملة جديدة متاحة!', titleEn: 'New Campaign Available!',
    bodyAr: `أطلق سوقنا حملة جديدة: ${nameAr}. انضم الآن وشارك منتجاتك لزيادة مبيعاتك.`,
    bodyEn: `SOUQNA has launched a new campaign: ${nameEn}. Join now and promote your products.`,
  };
}

type CampaignLike = {
  id: string;
  name?: string;
  nameAr?: string | null;
  nameEn?: string | null;
  campaignType?: string;
  status?: string;
  startAt: Date;
  endAt: Date;
  publishedAt?: Date | null;
  sellerNotificationTargeting?: unknown;
};

type FlashSaleLike = {
  id: string;
  name: string;
  status?: string;
  startAt: Date;
  endAt: Date;
  publishedAt?: Date | null;
  sellerNotificationTargeting?: unknown;
};

export class CampaignNotificationService {
  async validateTargeting(tx: any, raw: unknown): Promise<SellerNotificationTargeting> {
    const targeting = normalizeSellerNotificationTargeting(raw);
    const checks: Array<[string, string[] | undefined, (ids: string[]) => Promise<number>]> = [
      ['sellerIds', targeting.sellerIds, async (ids) => tx.seller.count({ where: { id: { in: ids } } })],
      ['categoryIds', targeting.categoryIds, async (ids) => tx.category.count({ where: { id: { in: ids } } })],
      ['cityIds', targeting.cityIds, async (ids) => tx.city.count({ where: { id: { in: ids } } })],
      ['governorateIds', targeting.governorateIds, async (ids) => tx.governorate.count({ where: { id: { in: ids } } })],
    ];
    for (const [field, ids, countMatches] of checks) {
      if (!ids) continue;
      if ((await countMatches(ids)) !== ids.length) {
        throw new AppError(`One or more ${field} values are invalid`, 400);
      }
    }
    return targeting;
  }

  async isSellerEligibleForTargeting(sellerId: string, raw: unknown, options: { storeId?: string; categoryId?: string } = {}) {
    const targeting = normalizeSellerNotificationTargeting(raw);
    if (targeting.sellerIds && !targeting.sellerIds.includes(sellerId)) return false;
    if (options.categoryId && targeting.categoryIds && !targeting.categoryIds.includes(options.categoryId)) return false;
    const addressWhere: any = {};
    if (targeting.cityIds) addressWhere.cityId = { in: targeting.cityIds };
    if (targeting.governorateIds) addressWhere.city = { governorateId: { in: targeting.governorateIds } };
    return Boolean(await prisma.seller.findFirst({
      where: {
        id: sellerId, status: 'ACTIVE', isFinanciallyRestricted: false,
        user: { isActive: true, role: 'SELLER' },
        stores: { some: {
          ...(options.storeId ? { id: options.storeId } : {}),
          isActive: true,
          products: { some: {
            isActive: true, isSuspended: false,
            ...(targeting.categoryIds && !options.categoryId ? { categoryId: { in: targeting.categoryIds } } : {}),
          } },
          ...(Object.keys(addressWhere).length ? { addresses: { some: addressWhere } } : {}),
        } },
      }, select: { id: true },
    }));
  }

  async recordCampaignEvent(
    tx: any,
    campaign: CampaignLike,
    eventType: 'PUBLISHED' | 'UPDATED' | 'CANCELLED',
    actorId?: string,
    options: { scheduledAt?: Date; parentEventId?: string; targeting?: SellerNotificationTargeting } = {}
  ) {
    const scheduledAt = options.scheduledAt || new Date();
    const targeting = options.targeting || normalizeSellerNotificationTargeting(campaign.sellerNotificationTargeting);
    const eventKey = eventType === 'UPDATED'
      ? `CAMPAIGN:${campaign.id}:UPDATED:${randomUUID()}`
      : `CAMPAIGN:${campaign.id}:${eventType}`;
    const recipientSourceEventIds = options.parentEventId
      ? await tx.campaignNotificationEvent.findMany({
          where: { campaignId: campaign.id, eventType: { in: ['PUBLISHED', 'UPDATED'] }, status: { not: 'CANCELLED' } },
          select: { id: true },
        }).then((rows: Array<{ id: string }>) => rows.map((row) => row.id))
      : undefined;
    const created = await tx.campaignNotificationEvent.create({
      data: {
        campaignId: campaign.id,
        entityType: 'CAMPAIGN',
        eventType,
        eventKey,
        scheduledAt,
        publishedAt: campaign.publishedAt || new Date(),
        createdBy: actorId || null,
        parentEventId: options.parentEventId || null,
        targeting: options.parentEventId
          ? { ...targeting, recipientSourceEventId: options.parentEventId, recipientSourceEventIds }
          : targeting,
      },
    });
    await this.logAdminAction(tx, actorId, eventType, 'CAMPAIGN', campaign.id, created.id);
    return created;
  }

  async recordFlashSaleEvent(
    tx: any,
    campaign: FlashSaleLike,
    eventType: 'PUBLISHED' | 'UPDATED' | 'CANCELLED',
    actorId?: string,
    options: { scheduledAt?: Date; parentEventId?: string; targeting?: SellerNotificationTargeting } = {}
  ) {
    const scheduledAt = options.scheduledAt || new Date();
    const targeting = options.targeting || normalizeSellerNotificationTargeting(campaign.sellerNotificationTargeting);
    const eventKey = eventType === 'UPDATED'
      ? `FLASH_SALE:${campaign.id}:UPDATED:${randomUUID()}`
      : `FLASH_SALE:${campaign.id}:${eventType}`;
    const recipientSourceEventIds = options.parentEventId
      ? await tx.campaignNotificationEvent.findMany({
          where: { flashSaleCampaignId: campaign.id, eventType: { in: ['PUBLISHED', 'UPDATED'] }, status: { not: 'CANCELLED' } },
          select: { id: true },
        }).then((rows: Array<{ id: string }>) => rows.map((row) => row.id))
      : undefined;
    const created = await tx.campaignNotificationEvent.create({
      data: {
        flashSaleCampaignId: campaign.id,
        entityType: 'FLASH_SALE',
        eventType,
        eventKey,
        scheduledAt,
        publishedAt: campaign.publishedAt || new Date(),
        createdBy: actorId || null,
        parentEventId: options.parentEventId || null,
        targeting: options.parentEventId
          ? { ...targeting, recipientSourceEventId: options.parentEventId, recipientSourceEventIds }
          : targeting,
      },
    });
    await this.logAdminAction(tx, actorId, eventType, 'FLASH_SALE', campaign.id, created.id);
    return created;
  }

  async latestNotificationEvent(tx: any, entityType: 'CAMPAIGN' | 'FLASH_SALE', entityId: string) {
    return tx.campaignNotificationEvent.findFirst({
      where: {
        ...(entityType === 'CAMPAIGN' ? { campaignId: entityId } : { flashSaleCampaignId: entityId }),
        eventType: { in: ['PUBLISHED', 'UPDATED'] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async cancelPendingPublishEvents(tx: any, entityType: 'CAMPAIGN' | 'FLASH_SALE', entityId: string) {
    await tx.campaignNotificationEvent.updateMany({
      where: {
        ...(entityType === 'CAMPAIGN' ? { campaignId: entityId } : { flashSaleCampaignId: entityId }),
        eventType: { in: ['PUBLISHED', 'UPDATED'] },
        status: { in: ['QUEUED', 'PROCESSING'] },
      },
      data: { status: 'CANCELLED', claimToken: null, claimedAt: null, processedAt: new Date() },
    });
  }

  async processDueEvents(limit = 5, batchSize = 100): Promise<number> {
    const now = new Date();
    const staleClaimedAt = new Date(now.getTime() - EVENT_LEASE_MS);
    const claimToken = randomUUID();
    const events = await prisma.$queryRaw<Array<{ id: string; attemptCount: number }>>`
      WITH due AS (
        SELECT "id"
        FROM "CampaignNotificationEvent"
        WHERE "scheduledAt" <= ${now}
          AND "status" IN ('QUEUED', 'PROCESSING')
          AND ("claimToken" IS NULL OR "claimedAt" IS NULL OR "claimedAt" < ${staleClaimedAt})
        ORDER BY "scheduledAt" ASC, "createdAt" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT ${Math.max(1, Math.min(50, limit))}
      )
      UPDATE "CampaignNotificationEvent" AS event
      SET "status" = 'PROCESSING', "claimToken" = ${claimToken}, "claimedAt" = ${now},
          "updatedAt" = ${now}
      FROM due
      WHERE event."id" = due."id"
      RETURNING event."id", event."attemptCount"
    `;

    for (const row of events) {
      if (row.attemptCount >= MAX_EVENT_ATTEMPTS) {
        await prisma.campaignNotificationEvent.updateMany({
          where: { id: row.id, claimToken },
          data: { status: 'FAILED', claimToken: null, claimedAt: null, lastError: 'Campaign dispatch retry limit exceeded' },
        });
        continue;
      }
      try {
        await this.processEventBatch(row.id, claimToken, batchSize);
      } catch (error: any) {
        await this.recordEventFailure(row.id, claimToken, error);
      }
    }
    return events.length;
  }

  private async processEventBatch(eventId: string, claimToken: string, batchSize: number): Promise<void> {
    const event = await prisma.campaignNotificationEvent.findUnique({
      where: { id: eventId },
      include: { campaign: true, flashSaleCampaign: true },
    });
    if (!event || event.status === 'CANCELLED' || event.claimToken !== claimToken) return;
    const target = event.targeting as unknown as SellerNotificationTargeting & {
      recipientSourceEventId?: string;
      recipientSourceEventIds?: string[];
    };
    const candidates = target.recipientSourceEventId
      ? await this.findPreviousRecipients(
          target.recipientSourceEventIds?.length ? target.recipientSourceEventIds : [target.recipientSourceEventId],
          event.targetingCursor,
          batchSize,
        )
      : await this.findEligibleSellers(target, event.targetingCursor, batchSize);

    await prisma.$transaction(async (tx) => {
      const locked = await tx.campaignNotificationEvent.findFirst({
        where: { id: eventId, status: 'PROCESSING', claimToken },
        select: { id: true, targetingCursor: true },
      });
      if (!locked) return;

      if (candidates.length === 0) {
        await tx.campaignNotificationEvent.update({
          where: { id: eventId },
          data: { status: 'DISPATCHED', claimToken: null, claimedAt: null, processedAt: new Date(), lastError: null },
        });
        return;
      }

      const recipientRows: Array<{ id: string; eventId: string; sellerId: string; notificationId?: string | null }> = [];
      const notificationType = event.eventType === 'CANCELLED'
        ? 'CAMPAIGN_CANCELLED'
        : event.eventType === 'UPDATED'
          ? 'CAMPAIGN_UPDATED'
          : 'CAMPAIGN_PUBLISHED';
      const title = buildCampaignNotificationContent(event, notificationType);

      for (const seller of candidates) {
        const isFlashSale = event.entityType === 'FLASH_SALE';
        const category = isFlashSale ? NotificationCategory.FLASH_SALE : NotificationCategory.MEGA_CAMPAIGN;
        const userId = seller.userId;
        const deepLink = campaignNotificationDeepLink(event.entityType || '', event.campaignId || event.flashSaleCampaignId || '');
        const data = {
          campaignId: event.campaignId || event.flashSaleCampaignId,
          campaignType: isFlashSale ? 'FLASH_SALE' : (event.campaign?.campaignType || 'CAMPAIGN'),
          notificationType,
          deepLink,
          publishedAt: event.publishedAt?.toISOString() || event.notificationCreatedAt.toISOString(),
          startAt: (event.campaign?.startAt || event.flashSaleCampaign?.startAt)?.toISOString(),
          endAt: (event.campaign?.endAt || event.flashSaleCampaign?.endAt)?.toISOString(),
        };
        const queued = await notificationDispatcher.enqueueInTransaction(tx, {
          eventId: `${event.id}:${seller.id}`,
          idempotencyKey: `campaign_notification_${event.id}_${userId}`,
          eventType: isFlashSale ? `FLASH_SALE_${notificationType}` : `MEGA_CAMPAIGN_${notificationType}`,
          category,
          priority: NotificationPriority.P3_INFO,
          recipientId: userId,
          recipientType: AppType.SELLER,
          entityType: event.entityType,
          entityId: event.campaignId || event.flashSaleCampaignId || undefined,
          deepLink,
          data: { ...data, titleAr: title.titleAr, titleEn: title.titleEn, bodyAr: title.bodyAr, bodyEn: title.bodyEn },
          createdAt: new Date(),
        }, [NotificationChannel.IN_APP, NotificationChannel.REAL_TIME, NotificationChannel.PUSH]);
        recipientRows.push({
          id: randomUUID(),
          eventId: event.id,
          sellerId: seller.id,
          notificationId: queued.notificationId || null,
        });
      }

      const inserted = await tx.campaignNotificationRecipient.createMany({ data: recipientRows, skipDuplicates: true });
      const lastSellerId = candidates[candidates.length - 1].id;
      await tx.campaignNotificationEvent.update({
        where: { id: eventId },
        data: {
          targetingCursor: lastSellerId,
          targetedCount: { increment: inserted.count },
          status: candidates.length < batchSize ? 'DISPATCHED' : 'QUEUED',
          claimToken: null,
          claimedAt: null,
          processedAt: candidates.length < batchSize ? new Date() : null,
          lastError: null,
        },
      });
    });
  }

  private async findEligibleSellers(target: SellerNotificationTargeting, cursor: string | null, take: number) {
    const where: any = {
      status: 'ACTIVE',
      isFinanciallyRestricted: false,
      user: { isActive: true, role: 'SELLER' },
      stores: { some: { isActive: true, products: { some: { isActive: true, isSuspended: false } } } },
    };
    if (target.sellerIds) where.id = { in: target.sellerIds };
    if (target.categoryIds) {
      where.stores = { some: { isActive: true, products: { some: { isActive: true, isSuspended: false, categoryId: { in: target.categoryIds } } } } };
    }
    if (target.cityIds || target.governorateIds) {
      const locationWhere: any = {};
      if (target.cityIds) locationWhere.cityId = { in: target.cityIds };
      if (target.governorateIds) locationWhere.city = { governorateId: { in: target.governorateIds, not: null } };
      where.stores = {
        ...(where.stores || {}),
        some: {
          isActive: true,
          ...(target.categoryIds ? { products: { some: { isActive: true, isSuspended: false, categoryId: { in: target.categoryIds } } } } : { products: { some: { isActive: true, isSuspended: false } } }),
          addresses: { some: locationWhere },
        },
      };
    }
    if (cursor) where.id = { ...(where.id || {}), gt: cursor };
    return prisma.seller.findMany({
      where,
      select: { id: true, userId: true },
      orderBy: { id: 'asc' },
      take: Math.max(1, Math.min(500, take)),
    });
  }

  private async findPreviousRecipients(parentEventIds: string[], cursor: string | null, take: number) {
    const rows = await prisma.campaignNotificationRecipient.findMany({
      where: {
        eventId: { in: parentEventIds },
        ...(cursor ? { sellerId: { gt: cursor } } : {}),
        seller: {
          status: 'ACTIVE',
          isFinanciallyRestricted: false,
          user: { isActive: true, role: 'SELLER' },
          stores: { some: { isActive: true, products: { some: { isActive: true, isSuspended: false } } } },
        },
      },
      select: { seller: { select: { id: true, userId: true } } },
      orderBy: { sellerId: 'asc' },
      distinct: ['sellerId'],
      take: Math.max(1, Math.min(500, take)),
    });
    return rows.map((row) => row.seller);
  }

  private async recordEventFailure(eventId: string, claimToken: string, error: any) {
    const message = String(error?.message || error || 'Campaign notification processing failed')
      .replace(/(token|key|secret|password|bearer|authorization)[=:\s]+[^\s,;]+/gi, '$1=[REDACTED]')
      .slice(0, 500);
    const current = await prisma.campaignNotificationEvent.findFirst({
      where: { id: eventId, status: 'PROCESSING', claimToken },
      select: { attemptCount: true },
    });
    if (!current) return;
    const attemptCount = current.attemptCount + 1;
    const permanent = attemptCount >= MAX_EVENT_ATTEMPTS;
    const delay = Math.min(30 * 60 * 1000, 30 * 1000 * Math.pow(2, attemptCount - 1));
    await prisma.campaignNotificationEvent.updateMany({
      where: { id: eventId, status: 'PROCESSING', claimToken },
      data: {
        status: permanent ? 'FAILED' : 'QUEUED',
        attemptCount,
        scheduledAt: permanent ? new Date() : new Date(Date.now() + delay),
        claimToken: null,
        claimedAt: null,
        lastError: message,
      },
    });
  }

  async getHistory(entityType: 'CAMPAIGN' | 'FLASH_SALE', entityId: string) {
    const events = await prisma.campaignNotificationEvent.findMany({
      where: entityType === 'CAMPAIGN' ? { campaignId: entityId } : { flashSaleCampaignId: entityId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    return Promise.all(events.map(async (event) => {
      const [metrics] = await prisma.$queryRaw<Array<{
        targeted: number; sent: number; pending: number; processing: number; failed: number; deliveryConfirmed: number;
      }>>`
        SELECT
          COUNT(*)::int AS targeted,
          COUNT(*) FILTER (WHERE n."status" IN ('SENT', 'DELIVERED') AND (
            NOT EXISTS (SELECT 1 FROM "NotificationDelivery" d0 WHERE d0."notificationId" = n."id" AND d0."channel" = 'PUSH')
            OR EXISTS (
              SELECT 1 FROM "NotificationDelivery" accepted
              WHERE accepted."notificationId" = n."id" AND accepted."channel" = 'PUSH'
                AND accepted."status" IN ('SENT', 'DELIVERED')
                AND accepted."createdAt" = (
                  SELECT MAX(latest."createdAt") FROM "NotificationDelivery" latest
                  WHERE latest."notificationId" = n."id" AND latest."channel" = 'PUSH'
                )
            )
          ))::int AS sent,
          COUNT(*) FILTER (WHERE n."id" IS NULL OR n."status" = 'QUEUED')::int AS pending,
          COUNT(*) FILTER (WHERE n."status" = 'PROCESSING')::int AS processing,
          COUNT(*) FILTER (WHERE n."status" IN ('FAILED', 'PERMANENT_FAILED') OR EXISTS (
            SELECT 1 FROM "NotificationDelivery" latest
            WHERE latest."notificationId" = n."id" AND latest."channel" = 'PUSH'
              AND latest."status" = 'FAILED'
              AND latest."createdAt" = (
                SELECT MAX(last_push."createdAt") FROM "NotificationDelivery" last_push
                WHERE last_push."notificationId" = n."id" AND last_push."channel" = 'PUSH'
              )
          ))::int AS failed,
          COUNT(DISTINCT r."id") FILTER (WHERE EXISTS (
            SELECT 1 FROM "NotificationDelivery" d
            WHERE d."notificationId" = n."id" AND d."status" = 'DELIVERED'
          ))::int AS "deliveryConfirmed"
        FROM "CampaignNotificationRecipient" r
        LEFT JOIN "Notification" n ON n."id" = r."notificationId"
        WHERE r."eventId" = ${event.id}
      `;
      return {
        id: event.id,
        entityType: event.entityType,
        eventType: event.eventType,
        status: event.status,
        scheduledAt: event.scheduledAt,
        publishedAt: event.publishedAt,
        notificationCreatedAt: event.notificationCreatedAt,
        processedAt: event.processedAt,
        createdAt: event.createdAt,
        lastError: event.lastError,
        targetedSellers: metrics?.targeted || 0,
        successfullySent: metrics?.sent || 0,
        pending: metrics?.pending || 0,
        processing: metrics?.processing || 0,
        failed: metrics?.failed || 0,
        deliveryConfirmed: metrics?.deliveryConfirmed || 0,
      };
    }));
  }

  async getRecipients(eventId: string, status?: string, page = 1, limit = 50) {
    const where: any = { eventId };
    const recipientStatus = String(status || '').toUpperCase();
    if (recipientStatus === 'FAILED') {
      where.notification = {
        OR: [
          { status: { in: ['FAILED', 'PERMANENT_FAILED'] } },
          { deliveries: { some: { channel: 'PUSH', status: 'FAILED' } } },
        ],
      };
    }
    if (recipientStatus === 'PENDING') where.notification = { status: 'QUEUED' };
    if (recipientStatus === 'PROCESSING') where.notification = { status: 'PROCESSING' };
    if (recipientStatus === 'SENT') where.notification = { status: { in: ['SENT', 'DELIVERED'] } };
    const boundedLimit = Math.max(1, Math.min(100, limit));
    const [rows, total] = await Promise.all([
      prisma.campaignNotificationRecipient.findMany({
        where,
        include: { notification: { include: { deliveries: { orderBy: { createdAt: 'desc' }, take: 5 } } } },
        orderBy: { createdAt: 'asc' },
        skip: (Math.max(1, page) - 1) * boundedLimit,
        take: boundedLimit,
      }),
      prisma.campaignNotificationRecipient.count({ where }),
    ]);
    return {
      page: Math.max(1, page),
      limit: boundedLimit,
      total,
      recipients: rows.map((row) => {
        const notification = row.notification;
        const latestPush = notification?.deliveries.find((d) => d.channel === 'PUSH');
        const status = !notification ? 'PENDING' :
          notification.status === 'PROCESSING' ? 'PROCESSING' :
          notification.status === 'FAILED' || notification.status === 'PERMANENT_FAILED' || latestPush?.status === 'FAILED' ? 'FAILED' :
          latestPush?.status === 'DELIVERED' || notification.status === 'DELIVERED' ? 'DELIVERY_CONFIRMED' :
          latestPush?.status === 'SENT' || notification.status === 'SENT' ? 'ACCEPTED' : 'PENDING';
        const failedDelivery = notification?.deliveries.find((d) => d.status === 'FAILED');
        return {
          sellerId: row.sellerId,
          notificationId: row.notificationId,
          status,
          providerDeliveries: notification?.deliveries.map((d) => ({
            channel: d.channel,
            provider: d.provider,
            status: d.status,
            sentAt: d.sentAt,
            deliveredAt: d.deliveredAt,
            error: d.lastError,
          })) || [],
          lastError: failedDelivery?.lastError || null,
          createdAt: row.createdAt,
        };
      }),
    };
  }

  async retryFailed(eventId: string, adminId: string) {
    const event = await prisma.campaignNotificationEvent.findUnique({ where: { id: eventId } });
    if (!event) throw new AppError('Campaign notification event not found', 404);
    const failed = await prisma.campaignNotificationRecipient.findMany({
      where: {
        eventId,
        notification: {
          OR: [
            { status: { in: ['FAILED', 'PERMANENT_FAILED'] } },
            { deliveries: { some: { channel: 'PUSH', status: 'FAILED' } } },
          ],
        },
      },
      select: { notificationId: true },
    });
    const notificationIds = failed.map((row) => row.notificationId).filter((id): id is string => Boolean(id));
    const retried = notificationIds.length === 0 ? 0 : await prisma.$executeRaw`
      UPDATE "Notification"
      SET "status" = 'QUEUED', "scheduledAt" = NULL,
          "metadata" = jsonb_set(
            CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END,
            '{outbox}',
            COALESCE(
              (CASE WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{' THEN "metadata"::jsonb ELSE '{}'::jsonb END) -> 'outbox',
              '{}'::jsonb
            ) || jsonb_build_object('attemptCount', 0, 'lastError', NULL, 'lastFailedAt', NULL, 'nextRetryAt', NULL, 'permanentlyFailedAt', NULL),
            true
      )::text
      WHERE "id" IN (${Prisma.join(notificationIds)})
        AND "status" IN ('FAILED', 'PERMANENT_FAILED', 'SENT')
    `;
    await prisma.$transaction(async (tx) => {
      if (event.status === 'FAILED') {
        await tx.campaignNotificationEvent.update({
          where: { id: eventId },
          data: { status: 'QUEUED', attemptCount: 0, scheduledAt: new Date(), lastError: null },
        });
      }
      await this.logAdminAction(tx, adminId, 'RETRIED', event.entityType, event.campaignId || event.flashSaleCampaignId || eventId, eventId, { retryCount: Number(retried) });
    });
    return { retried: Number(retried), eventStatus: event.status === 'FAILED' ? 'QUEUED' : event.status };
  }

  private async logAdminAction(tx: any, adminId: string | undefined, action: string, targetType: string, targetId: string, eventId: string, extra: Record<string, unknown> = {}) {
    await tx.notificationAuditLog.create({
      data: {
        adminId: adminId || null,
        action: action === 'CANCELLED' ? 'BROADCAST_CANCELLED' : action === 'RETRIED' ? 'BROADCAST_RETRIED' : 'BROADCAST_CREATED',
        targetType,
        targetId,
        details: JSON.stringify({ eventId, eventType: action, ...extra }),
      },
    });
  }
}

export const campaignNotificationService = new CampaignNotificationService();

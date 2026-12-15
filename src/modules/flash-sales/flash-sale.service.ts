import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { AppError } from '../../middleware/error.middleware';
import { SocketService } from '../../services/websocket/socket.service';
import {
  FlashSaleStatus,
  FlashSaleDiscountType,
  FlashSaleItemStatus,
  FlashSaleSubmissionStatus,
  FlashSaleReservationStatus,
  FlashSaleCouponPolicy,
  NotificationType,
  Prisma,
} from '@prisma/client';
import { notificationEventBus } from '../notifications/services/event-bus';
import { NotificationEventFactory } from '../notifications/events/domain-events';
import { AppType } from '../notifications/notification.types';
import { TaxMath } from '../tax/tax.math';
import { campaignNotificationService, SellerNotificationTargeting } from '../promotions/services/campaign-notification.service';
import { invalidateHomeFeedCache } from '../home/home.routes';

export interface PriceCalculationResult {
  originalPrice: number;
  flashSalePrice: number;
  discountType: FlashSaleDiscountType;
  discountValue: number;
  discountAmount: number;
  percentageSaved: number;
}

export class FlashSaleService {
  private static instance: FlashSaleService;

  static getInstance(): FlashSaleService {
    if (!FlashSaleService.instance) {
      FlashSaleService.instance = new FlashSaleService();
    }
    return FlashSaleService.instance;
  }

  // ============================================================================
  // 1. PRICING CALCULATION (Authoritative Server Logic)
  // ============================================================================
  calculateFinalPrice(
    originalPrice: number,
    discountType: FlashSaleDiscountType,
    discountValue: number,
    maximumDiscount?: number | null
  ): PriceCalculationResult {
    const origDec = TaxMath.toDecimal(originalPrice);
    if (origDec.isNegative()) throw new AppError('Original price cannot be negative', 400);

    const discountValDec = TaxMath.toDecimal(discountValue);
    let flashDec = origDec;
    let discountDec = new Prisma.Decimal(0);

    switch (discountType) {
      case FlashSaleDiscountType.PERCENTAGE: {
        const pct = Prisma.Decimal.max(
          new Prisma.Decimal(0),
          Prisma.Decimal.min(new Prisma.Decimal(100), discountValDec)
        );
        discountDec = origDec.mul(pct).div(100);
        if (maximumDiscount !== null && maximumDiscount !== undefined) {
          const maxDec = TaxMath.toDecimal(maximumDiscount);
          if (maxDec.gt(0)) {
            discountDec = Prisma.Decimal.min(discountDec, maxDec);
          }
        }
        discountDec = TaxMath.nonNegativeExact(discountDec);
        flashDec = TaxMath.nonNegativeExact(origDec.minus(discountDec));
        break;
      }
      case FlashSaleDiscountType.FIXED: {
        discountDec = TaxMath.nonNegativeExact(discountValDec);
        if (maximumDiscount !== null && maximumDiscount !== undefined) {
          const maxDec = TaxMath.toDecimal(maximumDiscount);
          if (maxDec.gt(0)) {
            discountDec = Prisma.Decimal.min(discountDec, maxDec);
          }
        }
        discountDec = Prisma.Decimal.min(discountDec, origDec);
        flashDec = TaxMath.nonNegativeExact(origDec.minus(discountDec));
        break;
      }
      case FlashSaleDiscountType.SPECIAL_PRICE: {
        flashDec = TaxMath.nonNegativeExact(discountValDec);
        if (flashDec.gt(origDec)) {
          flashDec = origDec;
        }
        discountDec = TaxMath.nonNegativeExact(origDec.minus(flashDec));
        break;
      }
      default:
        flashDec = origDec;
        discountDec = new Prisma.Decimal(0);
    }

    // Currency precision: round to 2 decimals or integer for YER
    const flashSalePrice = TaxMath.toNumber(flashDec);
    const discountAmount = TaxMath.toNumber(discountDec);
    const percentageSaved = origDec.gt(0)
      ? TaxMath.toNumber(discountDec.div(origDec).mul(100), 0)
      : 0;

    return {
      originalPrice: TaxMath.toNumber(origDec),
      flashSalePrice,
      discountType,
      discountValue: TaxMath.toNumber(discountValDec),
      discountAmount,
      percentageSaved,
    };
  }

  // ============================================================================
  // 2. CAMPAIGN LIFECYCLE & STATE MACHINE
  // ============================================================================
  validateStatusTransition(current: FlashSaleStatus, next: FlashSaleStatus): void {
    const validTransitions: Record<FlashSaleStatus, FlashSaleStatus[]> = {
      [FlashSaleStatus.DRAFT]: [FlashSaleStatus.SCHEDULED, FlashSaleStatus.ACTIVE, FlashSaleStatus.CANCELLED],
      [FlashSaleStatus.SCHEDULED]: [FlashSaleStatus.ACTIVE, FlashSaleStatus.CANCELLED],
      [FlashSaleStatus.ACTIVE]: [FlashSaleStatus.PAUSED, FlashSaleStatus.ENDED, FlashSaleStatus.CANCELLED],
      [FlashSaleStatus.PAUSED]: [FlashSaleStatus.ACTIVE, FlashSaleStatus.ENDED, FlashSaleStatus.CANCELLED],
      [FlashSaleStatus.ENDED]: [],
      [FlashSaleStatus.CANCELLED]: [],
    };

    if (!validTransitions[current].includes(next)) {
      throw new AppError(
        `Invalid campaign status transition from ${current} to ${next}`,
        400,
        'FLASH_SALE_INVALID_STATE_TRANSITION'
      );
    }
  }

  async createCampaign(data: {
    name: string;
    slug?: string;
    description?: string;
    bannerImage?: string;
    mobileBanner?: string;
    desktopBanner?: string;
    campaignColor?: string;
    campaignBadge?: string;
    startAt: Date;
    endAt: Date;
    timezone?: string;
    priority?: number;
    displayOrder?: number;
    maxProducts?: number;
    isFeatured?: boolean;
    customerEligibility?: string;
    minimumAppVersion?: string;
    termsAndConditions?: string;
    couponPolicy?: FlashSaleCouponPolicy;
    allowedCustomerSegments?: string;
    allowedCountries?: string;
    allowedCities?: string;
    minimumOrderAmount?: number;
    maximumOrders?: number;
    sellerNotificationTargeting?: SellerNotificationTargeting;
    createdBy?: string;
  }) {
    if (new Date(data.startAt) >= new Date(data.endAt)) {
      throw new AppError('Campaign start time must be before end time', 400);
    }

    const baseSlug = data.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const slug =
      data.slug ||
      `${baseSlug || 'flash-sale'}-${Date.now().toString(36)}`;

    const sellerNotificationTargeting = await campaignNotificationService.validateTargeting(
      prisma,
      data.sellerNotificationTargeting,
    );
    const campaign = await prisma.flashSaleCampaign.create({
      data: {
        name: data.name,
        slug,
        description: data.description,
        bannerImage: data.bannerImage,
        mobileBanner: data.mobileBanner,
        desktopBanner: data.desktopBanner,
        campaignColor: data.campaignColor,
        campaignBadge: data.campaignBadge,
        status: FlashSaleStatus.DRAFT,
        startAt: new Date(data.startAt),
        endAt: new Date(data.endAt),
        timezone: data.timezone || 'UTC',
        priority: data.priority || 0,
        displayOrder: data.displayOrder || 0,
        maxProducts: data.maxProducts,
        isFeatured: data.isFeatured ?? false,
        customerEligibility: data.customerEligibility || 'ALL',
        minimumAppVersion: data.minimumAppVersion,
        termsAndConditions: data.termsAndConditions,
        couponPolicy: data.couponPolicy || FlashSaleCouponPolicy.ALLOW_COUPONS,
        allowedCustomerSegments: data.allowedCustomerSegments,
        allowedCountries: data.allowedCountries,
        allowedCities: data.allowedCities,
        minimumOrderAmount: data.minimumOrderAmount,
        maximumOrders: data.maximumOrders,
        sellerNotificationTargeting: sellerNotificationTargeting as Prisma.InputJsonValue,
        createdBy: data.createdBy,
      },
    });

    await this.logAudit(data.createdBy, 'CREATE_CAMPAIGN', 'FlashSaleCampaign', campaign.id, null, campaign);
    await this.invalidateCampaignCache();
    return campaign;
  }

  async updateCampaign(
    id: string,
    data: Partial<{
      name: string;
      description: string;
      bannerImage: string;
      mobileBanner: string;
      desktopBanner: string;
      campaignColor: string;
      campaignBadge: string;
      startAt: Date;
      endAt: Date;
      timezone: string;
      priority: number;
      displayOrder: number;
      maxProducts: number;
      isFeatured: boolean;
      customerEligibility: string;
      minimumAppVersion: string;
      termsAndConditions: string;
      couponPolicy: FlashSaleCouponPolicy;
      allowedCustomerSegments: string;
      allowedCountries: string;
      allowedCities: string;
      minimumOrderAmount: number;
      maximumOrders: number;
      sellerNotificationTargeting: SellerNotificationTargeting;
    }>,
    adminId?: string
  ) {
    const existing = await prisma.flashSaleCampaign.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError('Campaign not found', 404, 'FLASH_SALE_NOT_FOUND', undefined, {
        ar: 'حملة العرض الخاطف غير موجودة',
        en: 'Campaign not found',
      });
    }

    if (existing.status === FlashSaleStatus.ENDED || existing.status === FlashSaleStatus.CANCELLED) {
      throw new AppError('Cannot update an ended or cancelled campaign', 400, 'FLASH_SALE_IMMUTABLE', undefined, {
        ar: 'لا يمكن تعديل حملة منتهية أو ملغاة',
        en: 'Cannot update an ended or cancelled campaign',
      });
    }

    const nextStart = data.startAt ? new Date(data.startAt) : undefined;
    const nextEnd = data.endAt ? new Date(data.endAt) : undefined;
    if ((nextStart && Number.isNaN(nextStart.getTime())) || (nextEnd && Number.isNaN(nextEnd.getTime()))) {
      throw new AppError('Invalid campaign dates', 400, 'FLASH_SALE_INVALID_DATES', undefined, {
        ar: 'تواريخ الحملة غير صالحة',
        en: 'Invalid campaign dates',
      });
    }
    const effectiveStart = nextStart ?? existing.startAt;
    const effectiveEnd = nextEnd ?? existing.endAt;
    if (effectiveStart >= effectiveEnd) {
      throw new AppError('Campaign start time must be before end time', 400, 'FLASH_SALE_INVALID_DATES', undefined, {
        ar: 'وقت بداية الحملة يجب أن يكون قبل وقت الانتهاء',
        en: 'Campaign start time must be before end time',
      });
    }

    const allowedKeys = [
      'name',
      'description',
      'bannerImage',
      'mobileBanner',
      'desktopBanner',
      'campaignColor',
      'campaignBadge',
      'timezone',
      'priority',
      'displayOrder',
      'maxProducts',
      'isFeatured',
      'customerEligibility',
      'minimumAppVersion',
      'termsAndConditions',
      'couponPolicy',
      'allowedCustomerSegments',
      'allowedCountries',
      'allowedCities',
      'minimumOrderAmount',
      'maximumOrders',
    ] as const;

    const updateData: Record<string, any> = {};
    for (const key of allowedKeys) {
      if ((data as any)[key] !== undefined) {
        updateData[key] = (data as any)[key];
      }
    }
    if (nextStart) updateData.startAt = nextStart;
    if (nextEnd) updateData.endAt = nextEnd;

    if (data.sellerNotificationTargeting !== undefined) {
      updateData.sellerNotificationTargeting = await campaignNotificationService.validateTargeting(
        prisma,
        data.sellerNotificationTargeting,
      );
    }
    const relevantFields = [
      'name', 'description', 'startAt', 'endAt', 'termsAndConditions', 'customerEligibility',
      'allowedCities', 'allowedCountries', 'allowedCustomerSegments', 'sellerNotificationTargeting',
    ];
    const isRelevantChange = relevantFields.some((field) => {
      if (updateData[field] === undefined) return false;
      const before: any = (existing as any)[field];
      const after = updateData[field];
      const normalize = (value: any) => value instanceof Date ? value.getTime() : JSON.stringify(value);
      return normalize(before) !== normalize(after);
    });

    const updated = await prisma.$transaction(async (tx) => {
      const current = await tx.flashSaleCampaign.update({ where: { id }, data: updateData });
      const alreadyPublished = Boolean(existing.publishedAt) &&
        (existing.status === FlashSaleStatus.ACTIVE ||
          (existing.status === FlashSaleStatus.SCHEDULED && existing.startAt <= new Date()));
      if (isRelevantChange && alreadyPublished) {
        const parent = await campaignNotificationService.latestNotificationEvent(tx, 'FLASH_SALE', id);
        await campaignNotificationService.recordFlashSaleEvent(tx, current, 'UPDATED', adminId, {
          parentEventId: parent?.id,
          targeting: (current.sellerNotificationTargeting || {}) as SellerNotificationTargeting,
        });
      }
      return current;
    });

    await this.logAudit(adminId, 'UPDATE_CAMPAIGN', 'FlashSaleCampaign', id, existing, updated);
    await this.invalidateCampaignCache(id);
    return updated;
  }

  async setCampaignStatus(
    id: string,
    nextStatus: FlashSaleStatus,
    adminId?: string,
    options: { activateNow?: boolean } = {}
  ) {
    const campaign = await prisma.flashSaleCampaign.findUnique({ where: { id } });
    if (!campaign) {
      throw new AppError('Campaign not found', 404, 'FLASH_SALE_NOT_FOUND', undefined, {
        ar: 'حملة العرض الخاطف غير موجودة',
        en: 'Campaign not found',
      });
    }

    const now = new Date();
    if (
      (nextStatus === FlashSaleStatus.ACTIVE || nextStatus === FlashSaleStatus.SCHEDULED) &&
      campaign.endAt <= now
    ) {
      throw new AppError(
        'Cannot publish or schedule an expired campaign. Please extend its end time first.',
        400,
        'FLASH_SALE_EXPIRED',
        undefined,
        {
          ar: 'لا يمكن نشر أو جدولة حملة منتهية الصلاحية. يرجى تمديد وقت انتهاء الحملة أولاً.',
          en: 'Cannot publish or schedule an expired campaign. Please extend its end time first.',
        }
      );
    }

    if (campaign.status === nextStatus) {
      if (nextStatus === FlashSaleStatus.ACTIVE && campaign.startAt > now && options.activateNow) {
        const current = await prisma.flashSaleCampaign.update({
          where: { id },
          data: { startAt: now },
        });
        await this.invalidateCampaignCache(id);
        return current;
      }
      return campaign;
    }

    let effectiveStatus: FlashSaleStatus = nextStatus;
    let adjustedStartAt: Date | undefined;

    if (nextStatus === FlashSaleStatus.ACTIVE) {
      if (campaign.status === FlashSaleStatus.PAUSED) {
        effectiveStatus = FlashSaleStatus.ACTIVE;
      } else if (campaign.status === FlashSaleStatus.SCHEDULED) {
        effectiveStatus = FlashSaleStatus.ACTIVE;
        if (campaign.startAt > now) {
          adjustedStartAt = now;
        }
      } else if (campaign.status === FlashSaleStatus.DRAFT) {
        const withinClockSkewMs = 5 * 60 * 1000;
        const isImmediateOrSkewed =
          campaign.startAt <= now ||
          Boolean(options.activateNow) ||
          campaign.startAt.getTime() - now.getTime() <= withinClockSkewMs;
        if (isImmediateOrSkewed) {
          effectiveStatus = FlashSaleStatus.ACTIVE;
          if (campaign.startAt > now) {
            adjustedStartAt = now;
          }
        } else {
          effectiveStatus = FlashSaleStatus.SCHEDULED;
        }
      }
    }

    this.validateStatusTransition(campaign.status, effectiveStatus);

    const updated = await prisma.$transaction(async (tx) => {
      const data: any = { status: effectiveStatus };
      if (adjustedStartAt) {
        data.startAt = adjustedStartAt;
      }
      if ((effectiveStatus === FlashSaleStatus.SCHEDULED || effectiveStatus === FlashSaleStatus.ACTIVE) && !campaign.publishedAt) {
        data.publishedAt = now;
      }
      if (effectiveStatus === FlashSaleStatus.CANCELLED) data.cancelledAt = now;
      const current = await tx.flashSaleCampaign.update({ where: { id }, data });

      const isFirstPublish = !campaign.publishedAt &&
        (campaign.status === FlashSaleStatus.DRAFT || campaign.status === FlashSaleStatus.SCHEDULED) &&
        (effectiveStatus === FlashSaleStatus.SCHEDULED || effectiveStatus === FlashSaleStatus.ACTIVE);
      if (isFirstPublish) {
        await campaignNotificationService.recordFlashSaleEvent(tx, current, 'PUBLISHED', adminId, {
          scheduledAt: effectiveStatus === FlashSaleStatus.SCHEDULED ? current.startAt : now,
        });
      } else if (
        campaign.status === FlashSaleStatus.SCHEDULED &&
        effectiveStatus === FlashSaleStatus.ACTIVE
      ) {
        await tx.campaignNotificationEvent.updateMany({
          where: {
            flashSaleCampaignId: id,
            eventType: 'PUBLISHED',
            status: 'QUEUED',
            scheduledAt: { gt: now },
          },
          data: { scheduledAt: now },
        });
      }
      if (effectiveStatus === FlashSaleStatus.CANCELLED && campaign.publishedAt) {
        const parent = await campaignNotificationService.latestNotificationEvent(tx, 'FLASH_SALE', id);
        await campaignNotificationService.cancelPendingPublishEvents(tx, 'FLASH_SALE', id);
        if (parent) {
          await campaignNotificationService.recordFlashSaleEvent(tx, current, 'CANCELLED', adminId, {
            parentEventId: parent.id,
          });
        }
      }
      return current;
    });

    // Notify via WebSocket
    this.broadcastCampaignEvent(effectiveStatus, updated);

    await this.logAudit(adminId, `CAMPAIGN_STATUS_${effectiveStatus}`, 'FlashSaleCampaign', id, campaign.status, effectiveStatus);
    await this.invalidateCampaignCache(id);
    return updated;
  }

  async deleteCampaign(id: string, adminId?: string) {
    const existing = await prisma.flashSaleCampaign.findUnique({
      where: { id },
      include: { _count: { select: { items: true, reservations: true, submissions: true } } },
    });
    if (!existing) {
      throw new AppError('Flash Sale campaign not found', 404, 'FLASH_SALE_NOT_FOUND', undefined, {
        ar: 'حملة العرض الخاطف غير موجودة',
        en: 'Flash Sale campaign not found',
      });
    }

    await this.logAudit(adminId, 'DELETE_CAMPAIGN', 'FlashSaleCampaign', id, existing, null);

    await prisma.$transaction(async (tx) => {
      await campaignNotificationService.cancelPendingPublishEvents(tx, 'FLASH_SALE', id);
      if (existing.publishedAt) {
        await tx.notificationAuditLog.create({
          data: {
            adminId: adminId || null,
            action: 'BROADCAST_CANCELLED',
            targetType: 'FLASH_SALE',
            targetId: id,
            details: JSON.stringify({
              eventType: 'CAMPAIGN_DELETED',
              campaignName: existing.name,
              previousStatus: existing.status,
            }),
          },
        });
      }
      await tx.campaignNotificationEvent.deleteMany({ where: { flashSaleCampaignId: id } });
      await tx.flashSaleReservation.deleteMany({ where: { campaignId: id } });
      await tx.flashSaleItem.deleteMany({ where: { campaignId: id } });
      await tx.flashSaleSellerSubmission.deleteMany({ where: { campaignId: id } });
      await tx.flashSaleCampaign.delete({ where: { id } });
    });

    this.broadcastCampaignEvent(FlashSaleStatus.CANCELLED, existing);
    await this.invalidateCampaignCache(id);
  }

  // ============================================================================
  // 3. SELLER SUBMISSION & ADMIN APPROVAL WORKFLOW
  // ============================================================================
  async submitProduct(sellerId: string, data: {
    campaignId: string;
    productId: string;
    variantId?: string;
    proposedPrice: number;
    proposedStock: number;
    proposedPurchaseLimit?: number;
    notes?: string;
  }) {
    const campaign = await prisma.flashSaleCampaign.findUnique({ where: { id: data.campaignId } });
    if (!campaign) throw new AppError('Campaign not found', 404, 'FLASH_SALE_NOT_FOUND');

    const now = new Date();
    if (
      (campaign.status !== FlashSaleStatus.SCHEDULED && campaign.status !== FlashSaleStatus.ACTIVE) ||
      campaign.endAt <= now ||
      (campaign.status === FlashSaleStatus.ACTIVE && campaign.startAt > now)
    ) {
      throw new AppError('Campaign is not accepting seller submissions', 400);
    }

    const product = await prisma.product.findUnique({
      where: { id: data.productId },
      include: { store: true, variants: true, inventory: true },
    });

    if (!product || product.store.sellerId !== sellerId) {
      throw new AppError('Product not found or does not belong to this seller', 403);
    }
    if (!product.isActive || product.isSuspended || !product.store.isActive) {
      throw new AppError('Product or store is not eligible for this campaign', 400);
    }
    if (!(await campaignNotificationService.isSellerEligibleForTargeting(
      sellerId,
      campaign.sellerNotificationTargeting,
      { storeId: product.storeId, categoryId: product.categoryId },
    ))) throw new AppError('Seller is not eligible for this flash sale', 403);

    let originalPrice = product.price;
    if (data.variantId) {
      const v = product.variants.find((x) => x.id === data.variantId);
      if (!v) throw new AppError('Variant not found', 404);
      originalPrice = v.price;
    }

    if (data.proposedPrice <= 0 || TaxMath.toDecimal(data.proposedPrice).gte(originalPrice)) {
      throw new AppError('Proposed Flash Sale price must be greater than 0 and less than original price', 400);
    }

    if (data.proposedStock <= 0) {
      throw new AppError('Proposed stock allocation must be greater than 0', 400);
    }

    // Check existing submission
    const existing = await prisma.flashSaleSellerSubmission.findFirst({
      where: {
        campaignId: data.campaignId,
        productId: data.productId,
        variantId: data.variantId || null,
        status: { in: [FlashSaleSubmissionStatus.PENDING_REVIEW, FlashSaleSubmissionStatus.APPROVED] },
      },
    });

    if (existing) {
      throw new AppError('A submission for this product already exists for this campaign', 400);
    }

    const submission = await prisma.flashSaleSellerSubmission.create({
      data: {
        campaignId: data.campaignId,
        sellerId,
        productId: data.productId,
        variantId: data.variantId || null,
        proposedPrice: data.proposedPrice,
        proposedStock: data.proposedStock,
        proposedPurchaseLimit: data.proposedPurchaseLimit || 1,
        notes: data.notes,
        status: FlashSaleSubmissionStatus.PENDING_REVIEW,
      },
    });

    // Real-time broadcast to Admins & Clients
    try {
      const socket = SocketService.get();
      if (socket) {
        socket.emitGlobal('flashsale:submission:new', {
          submissionId: submission.id,
          campaignId: data.campaignId,
          sellerId,
          productId: data.productId,
          status: 'PENDING_REVIEW',
          timestamp: new Date().toISOString(),
        });
      }
    } catch (_) {}

    await this.logAudit(sellerId, 'SUBMIT_PRODUCT', 'FlashSaleSellerSubmission', submission.id, null, submission);
    return submission;
  }

  async reviewSubmission(
    submissionId: string,
    action: 'APPROVE' | 'REJECT',
    options?: {
      overridePrice?: number;
      overrideStock?: number;
      overrideLimit?: number;
      discountType?: FlashSaleDiscountType;
      rejectionReason?: string;
    },
    adminId?: string
  ) {
    const submission = await prisma.flashSaleSellerSubmission.findUnique({
      where: { id: submissionId },
      include: {
        product: true,
        variant: true,
        campaign: true,
        seller: {
          select: {
            id: true,
            userId: true,
            stores: { select: { name: true }, take: 1 },
          },
        },
      },
    });

    if (!submission) throw new AppError('Submission not found', 404, 'FLASH_SALE_SUBMISSION_NOT_FOUND');
    if (submission.status !== FlashSaleSubmissionStatus.PENDING_REVIEW) {
      throw new AppError('Submission has already been reviewed', 400, 'FLASH_SALE_SUBMISSION_ALREADY_REVIEWED');
    }

    const prodName = submission.product.nameAr || submission.product.nameEn || 'المنتج';

    if (action === 'REJECT') {
      const reason = options?.rejectionReason || 'تم الرفض من قبل إدارة المنصة';
      const updated = await prisma.flashSaleSellerSubmission.update({
        where: { id: submissionId },
        data: {
          status: FlashSaleSubmissionStatus.REJECTED,
          rejectionReason: reason,
          reviewedBy: adminId,
          reviewedAt: new Date(),
        },
      });

      // Notify seller of rejection via centralized notification platform
      if (submission.seller?.userId) {
        try {
          notificationEventBus.publish(
            NotificationEventFactory.campaignEvent({
              eventType: 'FLASH_SALE_SUBMISSION_REJECTED',
              recipientId: submission.seller.userId,
              campaignId: submission.campaignId,
              campaignTitleAr: submission.campaign.name,
              campaignTitleEn: submission.campaign.name,
              recipientType: AppType.SELLER,
              data: {
                submissionId,
                productId: submission.productId,
                productName: prodName,
                campaignName: submission.campaign.name,
                reason,
              },
            })
          );
        } catch (err) {
          console.error('[FlashSale Notification Error]:', err);
        }
      }

      // Real-time broadcast rejection to seller & admins
      try {
        const socket = SocketService.get();
        if (socket) {
          const payload = {
            submissionId,
            campaignId: submission.campaignId,
            sellerId: submission.sellerId,
            status: 'REJECTED',
            rejectionReason: reason,
            timestamp: new Date().toISOString(),
          };
          socket.emitGlobal('flashsale:submission:reviewed', payload);
          if (submission.seller?.userId) {
            socket.emitToUser(submission.seller.userId, 'flashsale:submission:reviewed', payload);
          }
        }
      } catch (_) {}

      await this.logAudit(adminId, 'REJECT_SUBMISSION', 'FlashSaleSellerSubmission', submissionId, null, updated);
      return updated;
    }

    // APPROVAL: copy into authoritative FlashSaleItem
    const originalPrice = submission.variant?.price ?? submission.product.price;
    const finalPrice = options?.overridePrice ?? submission.proposedPrice;
    const origDec = TaxMath.toDecimal(originalPrice);
    const finalDec = TaxMath.toDecimal(finalPrice);
    const finalStock = options?.overrideStock ?? submission.proposedStock;
    const finalLimit = options?.overrideLimit ?? submission.proposedPurchaseLimit;
    const discountType = options?.discountType || FlashSaleDiscountType.SPECIAL_PRICE;
    const discountValue =
      discountType === FlashSaleDiscountType.PERCENTAGE
        ? (origDec.gt(0) ? TaxMath.toNumber(origDec.minus(finalDec).div(origDec).mul(100), 0) : 0)
        : finalDec;

    const result = await prisma.$transaction(async (tx) => {
      // 1. Mark submission approved
      const subUpdated = await tx.flashSaleSellerSubmission.update({
        where: { id: submissionId },
        data: {
          status: FlashSaleSubmissionStatus.APPROVED,
          reviewedBy: adminId,
          reviewedAt: new Date(),
        },
      });

      // 2. Create or update authoritative FlashSaleItem (handles nullable variantId cleanly)
      const existingItem = await tx.flashSaleItem.findFirst({
        where: {
          campaignId: submission.campaignId,
          productId: submission.productId,
          variantId: submission.variantId || null,
        },
      });

      const item = existingItem
        ? await tx.flashSaleItem.update({
            where: { id: existingItem.id },
            data: {
              originalPrice,
              flashSalePrice: finalPrice,
              discountType,
              discountValue,
              allocatedStock: finalStock,
              remainingStock: Math.max(0, finalStock - existingItem.reservedStock - existingItem.soldStock),
              perCustomerLimit: finalLimit,
              approvedAt: new Date(),
              status: FlashSaleItemStatus.ACTIVE,
            },
          })
        : await tx.flashSaleItem.create({
            data: {
              campaignId: submission.campaignId,
              sellerId: submission.sellerId,
              productId: submission.productId,
              variantId: submission.variantId || null,
              skuId: submission.variant?.sku || submission.product.sku || null,
              originalPrice,
              flashSalePrice: finalPrice,
              discountType,
              discountValue,
              allocatedStock: finalStock,
              reservedStock: 0,
              soldStock: 0,
              remainingStock: finalStock,
              perCustomerLimit: finalLimit,
              sellerProposedPrice: submission.proposedPrice,
              sellerProposedStock: submission.proposedStock,
              submittedAt: submission.createdAt,
              reviewedAt: new Date(),
              approvedAt: new Date(),
              status: FlashSaleItemStatus.ACTIVE,
            },
          });

      return { subUpdated, item };
    });

    // Notify seller of approval via centralized notification platform
    if (submission.seller?.userId) {
      try {
        notificationEventBus.publish(
          NotificationEventFactory.campaignEvent({
            eventType: 'FLASH_SALE_SUBMISSION_APPROVED',
            recipientId: submission.seller.userId,
            campaignId: submission.campaignId,
            campaignTitleAr: submission.campaign.name,
            campaignTitleEn: submission.campaign.name,
            recipientType: AppType.SELLER,
            data: {
              submissionId,
              productId: submission.productId,
              productName: prodName,
              campaignName: submission.campaign.name,
              flashPrice: TaxMath.toNumber(finalDec),
              stock: finalStock,
            },
          })
        );
      } catch (err) {
        console.error('[FlashSale Notification Error]:', err);
      }
    }

    // Real-time broadcast approval to seller & admins
    try {
      const socket = SocketService.get();
      if (socket) {
        const payload = {
          submissionId,
          campaignId: submission.campaignId,
          sellerId: submission.sellerId,
          status: 'APPROVED',
          approvedPrice: TaxMath.toNumber(finalDec),
          approvedStock: finalStock,
          timestamp: new Date().toISOString(),
        };
        socket.emitGlobal('flashsale:submission:reviewed', payload);
        if (submission.seller?.userId) {
          socket.emitToUser(submission.seller.userId, 'flashsale:submission:reviewed', payload);
        }
      }
    } catch (_) {}

    await this.logAudit(adminId, 'APPROVE_SUBMISSION', 'FlashSaleItem', result.item.id, null, result.item);
    await this.invalidateCampaignCache(submission.campaignId);
    return result;
  }

  // ============================================================================
  // 4. ATOMIC ANTI-OVERSELLING STOCK RESERVATION
  // ============================================================================
  async reserveStock(params: {
    flashSaleItemId: string;
    customerId: string;
    quantity: number;
    idempotencyKey?: string;
    cartId?: string;
    reservationTtlMinutes?: number;
  }) {
    const { flashSaleItemId, customerId, quantity, idempotencyKey, cartId, reservationTtlMinutes = 10 } = params;

    if (quantity <= 0) {
      throw new AppError('الكمية المطلوبة يجب أن تكون أكبر من صفر', 400, 'FLASH_SALE_INVALID_QUANTITY');
    }

    const now = new Date();

    // 1. Idempotency Check
    if (idempotencyKey) {
      const existingReservation = await prisma.flashSaleReservation.findUnique({
        where: { idempotencyKey },
      });
      if (existingReservation) {
        if (existingReservation.customerId !== customerId) {
          throw new AppError('تعارض في مفتاح منع التكرار', 400);
        }
        if (
          existingReservation.status === FlashSaleReservationStatus.RESERVED &&
          existingReservation.expiresAt > now
        ) {
          return existingReservation;
        }
      }
    }

    // 2. Fetch Item and validate active campaign
    const item = await prisma.flashSaleItem.findUnique({
      where: { id: flashSaleItemId },
      include: { campaign: true },
    });

    if (!item) {
      throw new AppError('منتج العرض الخاطف غير موجود', 404, 'FLASH_SALE_ITEM_NOT_FOUND');
    }
    if (
      item.campaign.status !== FlashSaleStatus.ACTIVE ||
      now < item.campaign.startAt ||
      now > item.campaign.endAt
    ) {
      throw new AppError('حملة العرض الخاطف غير نشطة حالياً', 400, 'FLASH_SALE_NOT_ACTIVE');
    }

    // Reuse an existing active reservation for the same customer & item (prevents
    // false limit errors when the customer re-taps "حجز وشراء الآن" before expiry)
    const activeExistingHold = await prisma.flashSaleReservation.findFirst({
      where: {
        flashSaleItemId,
        customerId,
        status: FlashSaleReservationStatus.RESERVED,
        expiresAt: { gt: now },
      },
      orderBy: { expiresAt: 'desc' },
    });
    if (activeExistingHold && activeExistingHold.quantity >= quantity) {
      if (cartId && !activeExistingHold.cartId) {
        return await prisma.flashSaleReservation.update({
          where: { id: activeExistingHold.id },
          data: { cartId },
        });
      }
      return activeExistingHold;
    }

    if (item.status !== FlashSaleItemStatus.ACTIVE) {
      throw new AppError('عذراً، نفدت كمية العرض الخاطف أو المنتج غير متاح حالياً', 400, 'FLASH_SALE_ITEM_INACTIVE');
    }

    // 3. Check Customer Purchase Limit
    const userConverted = await prisma.flashSaleReservation.aggregate({
      where: {
        flashSaleItemId,
        customerId,
        status: FlashSaleReservationStatus.CONVERTED,
      },
      _sum: { quantity: true },
    });

    const userActiveReserved = await prisma.flashSaleReservation.aggregate({
      where: {
        flashSaleItemId,
        customerId,
        status: FlashSaleReservationStatus.RESERVED,
        expiresAt: { gt: now },
      },
      _sum: { quantity: true },
    });

    const totalUserQty =
      (userConverted._sum.quantity || 0) + (userActiveReserved._sum.quantity || 0) + quantity;

    if (totalUserQty > item.perCustomerLimit) {
      throw new AppError(
        `لقد وصلت للحد الأقصى المسموح لشرائه من هذا العرض (${item.perCustomerLimit})`,
        400,
        'FLASH_SALE_CUSTOMER_LIMIT_REACHED'
      );
    }

    // 4. ATOMIC CONDITIONAL SQL UPDATE (Crucial anti-overselling requirement)
    // Decrement remaining, increment reservedStock in a single atomic statement
    const runAtomicReserve = async () =>
      prisma.$queryRaw<Array<{
        id: string;
        allocatedStock: number;
        reservedStock: number;
        soldStock: number;
        remainingStock: number;
      }>>`
        UPDATE "FlashSaleItem"
        SET 
          "reservedStock" = "reservedStock" + ${quantity},
          "remainingStock" = "allocatedStock" - ("reservedStock" + ${quantity}) - "soldStock",
          "updatedAt" = NOW()
        WHERE "id" = ${flashSaleItemId}
          AND ("allocatedStock" - "reservedStock" - "soldStock") >= ${quantity}
          AND "status" = 'ACTIVE'
        RETURNING "id", "allocatedStock", "reservedStock", "soldStock", "remainingStock";
      `;

    let updatedRows = await runAtomicReserve();

    // If stock appears exhausted, flush any expired reservations for this item and retry once
    if (!updatedRows || updatedRows.length === 0) {
      const staleForItem = await prisma.flashSaleReservation.findMany({
        where: {
          flashSaleItemId,
          status: FlashSaleReservationStatus.RESERVED,
          expiresAt: { lt: now },
        },
        select: { id: true },
        take: 50,
      });
      if (staleForItem.length > 0) {
        for (const stale of staleForItem) {
          try {
            await this.releaseReservation(stale.id, undefined, 'EXPIRED');
          } catch (_) {}
        }
        updatedRows = await runAtomicReserve();
      }
    }

    if (!updatedRows || updatedRows.length === 0) {
      // Check if completely sold out to update status
      const fresh = await prisma.flashSaleItem.findUnique({ where: { id: flashSaleItemId } });
      if (fresh && fresh.allocatedStock - fresh.reservedStock - fresh.soldStock <= 0) {
        await prisma.flashSaleItem.update({
          where: { id: flashSaleItemId },
          data: { status: FlashSaleItemStatus.SOLD_OUT },
        });
        this.broadcastItemEvent('flashsale:item:sold_out', { itemId: flashSaleItemId });
      }
      throw new AppError(
        'عذراً، نفدت كمية العرض الخاطف المتوفرة أو تم حجزها بالكامل',
        409,
        'FLASH_SALE_STOCK_UNAVAILABLE'
      );
    }

    const updatedItem = updatedRows[0];
    const expiresAt = new Date(Date.now() + reservationTtlMinutes * 60 * 1000);

    // 5. Create authoritative Reservation record
    const reservation = await prisma.flashSaleReservation.create({
      data: {
        flashSaleItemId,
        campaignId: item.campaignId,
        customerId,
        cartId,
        quantity,
        unitPrice: item.flashSalePrice,
        totalAmount: TaxMath.multiplyExact(item.flashSalePrice, quantity),
        status: FlashSaleReservationStatus.RESERVED,
        idempotencyKey,
        expiresAt,
      },
    });

    // Broadcast stock update
    this.broadcastItemEvent('flashsale:item:stock', {
      itemId: flashSaleItemId,
      remainingStock: updatedItem.remainingStock,
      allocatedStock: updatedItem.allocatedStock,
    });

    return reservation;
  }

  // ============================================================================
  // 5. RESERVATION RELEASE & CONVERSION
  // ============================================================================
  async releaseReservation(reservationId: string, customerId?: string, reason = 'EXPIRED') {
    const reservation = await prisma.flashSaleReservation.findUnique({
      where: { id: reservationId },
    });

    if (!reservation) return null;
    if (reservation.status !== FlashSaleReservationStatus.RESERVED) return reservation;

    if (customerId && reservation.customerId !== customerId) {
      throw new AppError('Unauthorized reservation release', 403);
    }

    const nextStatus =
      reason === 'EXPIRED' ? FlashSaleReservationStatus.EXPIRED : FlashSaleReservationStatus.RELEASED;

    return await prisma.$transaction(async (tx) => {
      // 1. Mark reservation released/expired
      const updatedRes = await tx.flashSaleReservation.update({
        where: { id: reservationId },
        data: { status: nextStatus },
      });

      // 2. Atomic release of reserved stock back to available pool
      await tx.$executeRaw`
        UPDATE "FlashSaleItem"
        SET 
          "reservedStock" = GREATEST(0, "reservedStock" - ${reservation.quantity}),
          "remainingStock" = "allocatedStock" - GREATEST(0, "reservedStock" - ${reservation.quantity}) - "soldStock",
          "status" = CASE WHEN "status" = 'SOLD_OUT' THEN 'ACTIVE'::"FlashSaleItemStatus" ELSE "status" END,
          "updatedAt" = NOW()
        WHERE "id" = ${reservation.flashSaleItemId};
      `;

      return updatedRes;
    });
  }

  async convertReservation(reservationId: string, orderId: string) {
    const reservation = await prisma.flashSaleReservation.findUnique({
      where: { id: reservationId },
    });

    if (!reservation) throw new AppError('Reservation not found', 404);
    if (reservation.status === FlashSaleReservationStatus.CONVERTED) {
      return reservation; // Idempotent
    }
    if (reservation.status !== FlashSaleReservationStatus.RESERVED) {
      throw new AppError('Cannot convert inactive or expired reservation', 400);
    }

    return await prisma.$transaction(async (tx) => {
      // 1. Mark reservation CONVERTED
      const updatedRes = await tx.flashSaleReservation.update({
        where: { id: reservationId },
        data: {
          status: FlashSaleReservationStatus.CONVERTED,
          orderId,
        },
      });

      // 2. Atomic conversion: decrement reservedStock, increment soldStock
      await tx.$executeRaw`
        UPDATE "FlashSaleItem"
        SET 
          "reservedStock" = GREATEST(0, "reservedStock" - ${reservation.quantity}),
          "soldStock" = "soldStock" + ${reservation.quantity},
          "remainingStock" = "allocatedStock" - GREATEST(0, "reservedStock" - ${reservation.quantity}) - ("soldStock" + ${reservation.quantity}),
          "status" = CASE 
            WHEN ("allocatedStock" - GREATEST(0, "reservedStock" - ${reservation.quantity}) - ("soldStock" + ${reservation.quantity})) <= 0 
            THEN 'SOLD_OUT'::"FlashSaleItemStatus" 
            ELSE "status" 
          END,
          "updatedAt" = NOW()
        WHERE "id" = ${reservation.flashSaleItemId};
      `;

      return updatedRes;
    });
  }

  // ============================================================================
  // 6. INVENTORY RECONCILIATION & BACKGROUND CLEANUP
  // ============================================================================
  async expireStaleReservations(): Promise<number> {
    const now = new Date();
    const staleReservations = await prisma.flashSaleReservation.findMany({
      where: {
        status: FlashSaleReservationStatus.RESERVED,
        expiresAt: { lt: now },
      },
      take: 100,
    });

    let count = 0;
    for (const res of staleReservations) {
      try {
        await this.releaseReservation(res.id, undefined, 'EXPIRED');
        count++;
      } catch (err) {
        console.error(`[FlashSale] Failed to expire reservation ${res.id}:`, err);
      }
    }
    return count;
  }

  async activateScheduledCampaigns(): Promise<number> {
    const now = new Date();
    const scheduled = await prisma.flashSaleCampaign.findMany({
      where: {
        status: FlashSaleStatus.SCHEDULED,
        startAt: { lte: now },
        endAt: { gt: now },
      },
    });

    for (const c of scheduled) {
      await this.setCampaignStatus(c.id, FlashSaleStatus.ACTIVE, 'SYSTEM');
    }
    return scheduled.length;
  }

  async endExpiredCampaigns(): Promise<number> {
    const now = new Date();
    const active = await prisma.flashSaleCampaign.findMany({
      where: {
        status: { in: [FlashSaleStatus.ACTIVE, FlashSaleStatus.PAUSED] },
        endAt: { lte: now },
      },
    });

    for (const c of active) {
      await this.setCampaignStatus(c.id, FlashSaleStatus.ENDED, 'SYSTEM');
    }
    return active.length;
  }

  async reconcileInventory(): Promise<{ discrepanciesFound: number; corrected: number }> {
    const items = await prisma.flashSaleItem.findMany();
    let discrepanciesFound = 0;
    let corrected = 0;

    for (const item of items) {
      const calculatedRemaining = item.allocatedStock - item.reservedStock - item.soldStock;
      if (item.remainingStock !== calculatedRemaining || calculatedRemaining < 0) {
        discrepanciesFound++;
        await prisma.flashSaleItem.update({
          where: { id: item.id },
          data: {
            remainingStock: Math.max(0, calculatedRemaining),
            status: calculatedRemaining <= 0 ? FlashSaleItemStatus.SOLD_OUT : item.status,
          },
        });
        await this.logAudit(
          'SYSTEM',
          'RECONCILE_STOCK_DISCREPANCY',
          'FlashSaleItem',
          item.id,
          { remainingStock: item.remainingStock },
          { remainingStock: Math.max(0, calculatedRemaining) }
        );
        corrected++;
      }
    }

    return { discrepanciesFound, corrected };
  }

  // ============================================================================
  // 7. ANALYTICS (Admin & Seller Isolation)
  // ============================================================================
  async getAdminCampaignAnalytics(campaignId: string) {
    const campaign = await prisma.flashSaleCampaign.findUnique({
      where: { id: campaignId },
      include: {
        items: {
          include: {
            product: { select: { id: true, nameAr: true, nameEn: true, price: true } },
            seller: { select: { id: true, user: { select: { firstName: true, lastName: true } } } },
          },
        },
      },
    });

    if (!campaign) throw new AppError('Campaign not found', 404);

    const convertedReservations = await prisma.flashSaleReservation.findMany({
      where: {
        campaignId,
        status: FlashSaleReservationStatus.CONVERTED,
      },
    });

    const totalSoldUnits = convertedReservations.reduce((sum, r) => sum + r.quantity, 0);
    const totalRevenueDec = TaxMath.sumExact(convertedReservations.map((r) => r.totalAmount));
    const totalRevenue = TaxMath.toNumber(totalRevenueDec);

    const totalAllocatedStock = campaign.items.reduce((sum, i) => sum + i.allocatedStock, 0);
    const totalReservedStock = campaign.items.reduce((sum, i) => sum + i.reservedStock, 0);
    const totalRemainingStock = campaign.items.reduce((sum, i) => sum + i.remainingStock, 0);

    const totalOriginalValueDec = TaxMath.sumExact(
      campaign.items.map((i) => TaxMath.multiplyExact(i.originalPrice, i.soldStock))
    );
    const totalDiscountsGiven = TaxMath.toNumber(
      TaxMath.nonNegativeExact(totalOriginalValueDec.minus(totalRevenueDec))
    );
    const sellThroughRate =
      totalAllocatedStock > 0 ? Math.round((totalSoldUnits / totalAllocatedStock) * 100) : 0;

    return {
      campaignId: campaign.id,
      campaignName: campaign.name,
      status: campaign.status,
      totalProducts: campaign.items.length,
      totalAllocatedStock,
      totalReservedStock,
      totalSoldUnits,
      totalRemainingStock,
      totalRevenue,
      totalDiscountsGiven,
      sellThroughRate,
      items: campaign.items.map((i) => ({
        id: i.id,
        productId: i.productId,
        productName: i.product.nameAr,
        sellerName: `${i.seller.user.firstName} ${i.seller.user.lastName}`,
        originalPrice: TaxMath.toNumber(i.originalPrice),
        flashSalePrice: TaxMath.toNumber(i.flashSalePrice),
        allocatedStock: i.allocatedStock,
        reservedStock: i.reservedStock,
        soldStock: i.soldStock,
        remainingStock: i.remainingStock,
        revenue: TaxMath.multiply(i.flashSalePrice, i.soldStock),
        status: i.status,
      })),
    };
  }

  async getSellerAnalytics(sellerId: string) {
    const items = await prisma.flashSaleItem.findMany({
      where: { sellerId },
      include: {
        campaign: { select: { id: true, name: true, status: true, startAt: true, endAt: true } },
        product: { select: { id: true, nameAr: true } },
      },
    });

    const submissions = await prisma.flashSaleSellerSubmission.findMany({
      where: { sellerId },
    });

    const approvedItems = items.filter(
      (i) =>
        i.status !== FlashSaleItemStatus.PENDING &&
        i.status !== FlashSaleItemStatus.REJECTED
    );
    const activeItemsCount = approvedItems.filter(
      (i) => i.status === FlashSaleItemStatus.ACTIVE
    ).length;
    const totalAllocated = approvedItems.reduce((sum, i) => sum + i.allocatedStock, 0);
    const totalReserved = approvedItems.reduce((sum, i) => sum + i.reservedStock, 0);
    const totalSold = approvedItems.reduce((sum, i) => sum + i.soldStock, 0);
    const totalRevenue = TaxMath.toNumber(
      TaxMath.sumExact(approvedItems.map((i) => TaxMath.multiplyExact(i.soldStock, i.flashSalePrice)))
    );
    const sellThrough = totalAllocated > 0 ? Math.round((totalSold / totalAllocated) * 100) : 0;

    return {
      totalSubmissions: submissions.length,
      approvedProducts: approvedItems.length,
      activeItemsCount,
      totalAllocatedStock: totalAllocated,
      totalReservedStock: totalReserved,
      totalReservations: totalReserved,
      totalSoldUnits: totalSold,
      totalUnitsSold: totalSold,
      totalRevenue,
      sellThroughRate: sellThrough,
      campaigns: approvedItems.map((i) => ({
        campaignId: i.campaignId,
        campaignName: i.campaign.name,
        campaignStatus: i.campaign.status,
        productName: i.product.nameAr,
        flashSalePrice: TaxMath.toNumber(i.flashSalePrice),
        allocatedStock: i.allocatedStock,
        reservedStock: i.reservedStock,
        soldStock: i.soldStock,
        remainingStock: i.remainingStock,
        revenue: TaxMath.multiply(i.soldStock, i.flashSalePrice),
      })),
    };
  }

  // ============================================================================
  // 8. REDIS CACHE & REAL-TIME WEBSOCKET HELPERS
  // ============================================================================
  async getActiveCampaignsCached() {
    const cacheKey = 'flash_sales:active_list';
    const cached = await redis.getJson<any[]>(cacheKey);
    if (cached) return cached;

    const campaigns = await prisma.flashSaleCampaign.findMany({
      where: {
        status: FlashSaleStatus.ACTIVE,
        startAt: { lte: new Date() },
        endAt: { gt: new Date() },
      },
      orderBy: [{ priority: 'desc' }, { displayOrder: 'asc' }],
      include: {
        items: {
          where: { status: { in: [FlashSaleItemStatus.ACTIVE, FlashSaleItemStatus.SOLD_OUT] } },
          include: {
            product: {
              include: {
                images: { where: { isPrimary: true } },
                store: { select: { id: true, name: true, logo: true } },
              },
            },
          },
        },
      },
    });

    await redis.setJson(cacheKey, campaigns, 60); // 1 minute TTL
    return campaigns;
  }

  async invalidateCampaignCache(campaignId?: string) {
    await redis.del('flash_sales:active_list');
    await redis.del('flash_sales:upcoming_list');
    if (campaignId) {
      await redis.del(`flash_sales:campaign:${campaignId}`);
    }
    await invalidateHomeFeedCache();
  }

  private broadcastCampaignEvent(status: FlashSaleStatus, campaign: any) {
    try {
      const socket = SocketService.get();
      if (!socket) return;
      const eventMap: Partial<Record<FlashSaleStatus, string>> = {
        [FlashSaleStatus.ACTIVE]: 'flashsale:campaign:started',
        [FlashSaleStatus.PAUSED]: 'flashsale:campaign:paused',
        [FlashSaleStatus.ENDED]: 'flashsale:campaign:ended',
        [FlashSaleStatus.CANCELLED]: 'flashsale:campaign:cancelled',
      };
      const evt = eventMap[status];
      if (evt) {
        socket.emitGlobal(evt, {
          campaignId: campaign.id,
          name: campaign.name,
          status,
          serverTime: new Date().toISOString(),
        });
      }
    } catch (_) {}
  }

  private broadcastItemEvent(event: string, data: any) {
    try {
      const socket = SocketService.get();
      if (socket) {
        socket.emitGlobal(event, { ...data, serverTime: new Date().toISOString() });
      }
    } catch (_) {}
  }

  private async logAudit(
    actorId: string | undefined,
    action: string,
    resource: string,
    entityId: string,
    before: any,
    after: any
  ) {
    try {
      await prisma.auditLog.create({
        data: {
          userId: actorId || null,
          action,
          resource,
          details: JSON.stringify({ entityId, before, after }),
        },
      });
    } catch (_) {}
  }
}

export const flashSaleService = FlashSaleService.getInstance();

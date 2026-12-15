import { Router, Request, Response, NextFunction } from 'express';
import { VoucherStatus } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { redis } from '../../../database/redis';
import { config } from '../../../config';
import { authenticate } from '../../../middleware/auth.middleware';
import { requireSeller } from '../../../middleware/rbac.middleware';
import { ResponseUtil } from '../../../utils/response.util';
import { AppError } from '../../../middleware/error.middleware';
import { VoucherService } from '../voucher.service';
import { VoucherAnalyticsService } from '../services/voucher-analytics.service';
import { TaxMath } from '../../tax/tax.math';
import { randomUUID } from 'crypto';
import { notificationDispatcher } from '../../notifications/services/notification-dispatcher';
import { NotificationCategory, NotificationPriority, AppType } from '../../notifications/notification.types';

const ALLOWED_SELLER_SCOPES = new Set(['SELLER', 'STORE', 'PRODUCT', 'CATEGORY', 'PRODUCT_SET']);
const ALLOWED_STATUS_VALUES = new Set<string>(Object.values(VoucherStatus));

function formatCurrencyLabel(currency?: string | null): string {
  const code = (currency || config.marketplace.currency || 'YER').toUpperCase();
  if (code === 'YER') return 'ر.ي';
  if (code === 'SAR') return 'ر.س';
  if (code === 'USD') return 'USD';
  return code;
}

function parseOptionalPositiveInt(raw: unknown, fieldLabel: string): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const parsed = typeof raw === 'number' ? raw : parseInt(String(raw), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AppError(`${fieldLabel} يجب أن يكون عدداً صحيحاً أكبر من صفر`, 400);
  }
  return parsed;
}

function parseOptionalNonNegativeNumber(raw: unknown, fieldLabel: string): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  let value: number;
  try {
    value = TaxMath.toNumber(String(raw));
  } catch {
    value = NaN;
  }
  if (Number.isNaN(value) || value < 0) {
    throw new AppError(`${fieldLabel} يجب أن يكون رقماً صحيحاً أو عشرياً غير سالب`, 400);
  }
  return value;
}

const router = Router();
router.use(authenticate, requireSeller);

async function invalidateStorefrontCache(sellerId: string) {
  try {
    const stores = await prisma.store.findMany({
      where: { sellerId },
      select: { id: true, slug: true },
    });
    for (const store of stores) {
      await Promise.all([
        redis.del(`storefront:${store.slug}`),
        redis.del(`storefront:${store.id}`),
      ]);
    }
  } catch (_) {}
}

async function getSellerId(userId: string): Promise<string> {
  const seller = await prisma.seller.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!seller) {
    throw new AppError('لم يتم العثور على حساب بائع مرتبط', 403);
  }
  return seller.id;
}

// GET /api/v1/seller/vouchers/analytics/summary — Overall vouchers analytics
router.get('/analytics/summary', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sellerId = await getSellerId(req.user!.userId);
    const summary = await VoucherAnalyticsService.getSellerAnalytics(sellerId);
    ResponseUtil.success(res, summary);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/seller/vouchers — List seller vouchers
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sellerId = await getSellerId(req.user!.userId);
    const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : undefined;
    const rawSearch = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const now = new Date();

    const andConditions: any[] = [
      { OR: [{ sellerId }, { ownerId: sellerId }] },
    ];

    if (rawStatus && rawStatus !== 'ALL') {
      if (rawStatus === 'ACTIVE') {
        andConditions.push({
          status: VoucherStatus.ACTIVE,
          startAt: { lte: now },
          endAt: { gt: now },
        });
      } else if (rawStatus === 'SCHEDULED') {
        andConditions.push({
          status: VoucherStatus.ACTIVE,
          startAt: { gt: now },
        });
      } else if (rawStatus === 'EXPIRED') {
        andConditions.push({
          OR: [
            { status: VoucherStatus.EXPIRED },
            { endAt: { lte: now } },
          ],
        });
      } else if (ALLOWED_STATUS_VALUES.has(rawStatus)) {
        andConditions.push({ status: rawStatus as VoucherStatus });
      } else {
        throw new AppError(`حالة القسيمة غير صالحة: ${rawStatus}`, 400);
      }
    }

    if (rawSearch.length > 0) {
      andConditions.push({
        OR: [
          { code: { contains: rawSearch, mode: 'insensitive' } },
          { name: { contains: rawSearch, mode: 'insensitive' } },
          { description: { contains: rawSearch, mode: 'insensitive' } },
        ],
      });
    }

    const where = andConditions.length === 1 ? andConditions[0] : { AND: andConditions };

    const vouchers = await prisma.voucher.findMany({
      where,
      include: {
        products: { include: { product: true } },
        categories: { include: { category: true } },
        _count: {
          select: {
            customerVouchers: true,
            redemptions: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    ResponseUtil.success(res, vouchers);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/seller/vouchers — Create seller voucher
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sellerId = await getSellerId(req.user!.userId);
    const body = req.body;

    const rawCode = body.code;
    const rawName = body.name || body.titleAr || body.titleEn || body.title;
    const description = body.description || body.titleAr || body.titleEn;
    let voucherType = String(body.voucherType || 'DISCOUNT').toUpperCase();
    let scopeType = String(body.scopeType || 'SELLER').toUpperCase();
    if (['STORE', 'SELLER', 'PRODUCT', 'CATEGORY', 'PRODUCT_SET', 'CART'].includes(voucherType)) {
      scopeType = voucherType;
      voucherType = 'DISCOUNT';
    }
    if (!ALLOWED_SELLER_SCOPES.has(scopeType)) {
      scopeType = 'SELLER';
    }
    if (!['DISCOUNT', 'FREE_SHIPPING', 'DISCOUNT_AND_FREE_SHIPPING', 'CASHBACK'].includes(voucherType)) {
      throw new AppError('نوع القسيمة غير صالح', 400);
    }

    const rawDiscountType = String(body.discountType || 'PERCENTAGE').toUpperCase();
    const discountType = rawDiscountType === 'FIXED_AMOUNT' ? 'FIXED' : rawDiscountType;
    if (discountType !== 'PERCENTAGE' && discountType !== 'FIXED') {
      throw new AppError('نوع الخصم يجب أن يكون نسبة مئوية أو مبلغاً ثابتاً', 400);
    }

    const rawDiscountValue = body.discountValue !== undefined ? body.discountValue : body.value;
    const rawMaxDiscount = body.maximumDiscount !== undefined ? body.maximumDiscount : body.maxDiscount;
    const rawMinSpend = body.minimumOrderAmount !== undefined ? body.minimumOrderAmount : (body.minSpend ?? 0);
    const rawMinEligible = body.minimumEligibleAmount !== undefined ? body.minimumEligibleAmount : rawMinSpend;
    const usageLimit = parseOptionalPositiveInt(body.usageLimit, 'الحد الأقصى للاستخدام');
    const claimLimit = parseOptionalPositiveInt(body.claimLimit, 'الحد الأقصى للمطالبة');
    const perCustomerClaimLimit =
      parseOptionalPositiveInt(body.perCustomerClaimLimit ?? body.perCustomerLimit, 'حد المطالبة لكل عميل') ?? 1;
    const perCustomerUsageLimit =
      parseOptionalPositiveInt(body.perCustomerUsageLimit ?? body.perCustomerLimit, 'حد الاستخدام لكل عميل') ?? 1;
    const isClaimable =
      body.isClaimable !== undefined
        ? Boolean(body.isClaimable)
        : body.isPublic !== undefined
        ? Boolean(body.isPublic)
        : true;
    const currency = typeof body.currency === 'string' && body.currency.trim()
      ? body.currency.trim().toUpperCase()
      : (config.marketplace.currency || 'YER');
    const rawStartAt = body.startAt || body.validFrom;
    const rawEndAt = body.endAt || body.validUntil;
    const productIds = Array.isArray(body.productIds) ? body.productIds : [];
    const categoryIds = Array.isArray(body.categoryIds) ? body.categoryIds : [];

    if (!rawCode || !rawName || rawDiscountValue === undefined) {
      throw new AppError('يرجى ملء جميع الحقول الإلزامية للقسيمة (الرمز، الاسم، وقيمة الخصم)', 400);
    }

    const code = String(rawCode).trim().toUpperCase();
    const name = String(rawName).trim();
    let discountValue: number;
    try {
      discountValue = TaxMath.toNumber(String(rawDiscountValue));
    } catch {
      discountValue = NaN;
    }
    if (Number.isNaN(discountValue) || discountValue <= 0) {
      throw new AppError('قيمة الخصم يجب أن تكون رقماً أكبر من صفر', 400);
    }
    if (discountType === 'PERCENTAGE' && discountValue > 100) {
      throw new AppError('نسبة الخصم لا يمكن أن تتجاوز 100%', 400);
    }

    const maximumDiscount = parseOptionalNonNegativeNumber(rawMaxDiscount, 'الحد الأقصى للخصم');
    if (maximumDiscount !== undefined && maximumDiscount <= 0) {
      throw new AppError('الحد الأقصى للخصم يجب أن يكون أكبر من صفر', 400);
    }
    const minimumOrderAmount = parseOptionalNonNegativeNumber(rawMinSpend, 'الحد الأدنى للطلب') ?? 0;
    const minimumEligibleAmount = parseOptionalNonNegativeNumber(rawMinEligible, 'الحد الأدنى للمنتجات المؤهلة') ?? 0;

    const startAt = rawStartAt ? new Date(rawStartAt) : new Date();
    const endAt = rawEndAt ? new Date(rawEndAt) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    if (isNaN(startAt.getTime()) || isNaN(endAt.getTime())) {
      throw new AppError('تاريخ صلاحية القسيمة غير صالح', 400);
    }

    if (startAt >= endAt) {
      throw new AppError('تاريخ انتهاء القسيمة يجب أن يكون بعد تاريخ البدء', 400);
    }

    // Verify product IDs belong to this seller
    if (productIds.length > 0) {
      const storeIds = (
        await prisma.store.findMany({
          where: { sellerId },
          select: { id: true },
        })
      ).map((s) => s.id);

      const count = await prisma.product.count({
        where: {
          id: { in: productIds },
          storeId: { in: storeIds },
        },
      });

      if (count !== productIds.length) {
        throw new AppError('بعض المنتجات المحددة لا تنتمي لمتجرك', 403);
      }
    }

    const created = await VoucherService.createVoucher({
      code,
      name,
      description,
      ownerType: 'SELLER',
      ownerId: sellerId,
      sellerId,
      fundingType: 'SELLER',
      voucherType: voucherType as any,
      discountType,
      discountValue,
      maximumDiscount,
      minimumOrderAmount,
      minimumEligibleAmount,
      currency,
      scopeType: scopeType as any,
      isClaimable,
      usageLimit,
      claimLimit,
      perCustomerClaimLimit,
      perCustomerUsageLimit,
      startAt,
      endAt,
      status: 'ACTIVE',
      productIds,
      categoryIds,
      createdBy: req.user!.userId,
    });

    await invalidateStorefrontCache(sellerId);

    ResponseUtil.success(res, created, 'تم إنشاء قسيمة المتجر بنجاح', 201);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/seller/vouchers/:id — Voucher detail
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sellerId = await getSellerId(req.user!.userId);
    const voucher = await prisma.voucher.findUnique({
      where: { id: String(req.params.id) },
      include: {
        products: { include: { product: true } },
        categories: { include: { category: true } },
        _count: { select: { customerVouchers: true, redemptions: true } },
      },
    });

    if (!voucher) throw new AppError('القسيمة غير موجودة', 404);
    if (voucher.sellerId !== sellerId && voucher.ownerId !== sellerId) {
      throw new AppError('غير مصرح لك بالوصول إلى هذه القسيمة', 403);
    }

    ResponseUtil.success(res, voucher);
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/seller/vouchers/:id — Update voucher
router.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sellerId = await getSellerId(req.user!.userId);
    const body = req.body || {};
    const sanitized: Record<string, unknown> = {};
    if (body.name !== undefined) sanitized.name = String(body.name).trim();
    if (body.description !== undefined) sanitized.description = body.description;
    if (body.code !== undefined) sanitized.code = String(body.code).trim().toUpperCase();
    if (body.discountType !== undefined) {
      const dt = String(body.discountType).toUpperCase();
      sanitized.discountType = dt === 'FIXED_AMOUNT' ? 'FIXED' : dt;
    }
    if (body.discountValue !== undefined) sanitized.discountValue = TaxMath.toNumber(String(body.discountValue));
    if (body.maximumDiscount !== undefined) sanitized.maximumDiscount = parseOptionalNonNegativeNumber(body.maximumDiscount, 'الحد الأقصى للخصم');
    if (body.minimumOrderAmount !== undefined) sanitized.minimumOrderAmount = parseOptionalNonNegativeNumber(body.minimumOrderAmount, 'الحد الأدنى للطلب');
    if (body.minimumEligibleAmount !== undefined) sanitized.minimumEligibleAmount = parseOptionalNonNegativeNumber(body.minimumEligibleAmount, 'الحد الأدنى للمنتجات المؤهلة');
    if (body.usageLimit !== undefined) sanitized.usageLimit = parseOptionalPositiveInt(body.usageLimit, 'الحد الأقصى للاستخدام');
    if (body.claimLimit !== undefined) sanitized.claimLimit = parseOptionalPositiveInt(body.claimLimit, 'الحد الأقصى للمطالبة');
    if (body.perCustomerClaimLimit !== undefined) sanitized.perCustomerClaimLimit = parseOptionalPositiveInt(body.perCustomerClaimLimit, 'حد المطالبة لكل عميل');
    if (body.perCustomerUsageLimit !== undefined) sanitized.perCustomerUsageLimit = parseOptionalPositiveInt(body.perCustomerUsageLimit, 'حد الاستخدام لكل عميل');
    if (body.isClaimable !== undefined || body.isPublic !== undefined) {
      sanitized.isClaimable = body.isClaimable !== undefined ? Boolean(body.isClaimable) : Boolean(body.isPublic);
    }
    if (body.startAt !== undefined || body.validFrom !== undefined) sanitized.startAt = body.startAt || body.validFrom;
    if (body.endAt !== undefined || body.validUntil !== undefined) sanitized.endAt = body.endAt || body.validUntil;

    const updated = await VoucherService.updateVoucher(String(req.params.id), sanitized, sellerId);
    await invalidateStorefrontCache(sellerId);
    ResponseUtil.success(res, updated, 'تم تعديل القسيمة بنجاح');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/seller/vouchers/:id/activate — Activate
router.post('/:id/activate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sellerId = await getSellerId(req.user!.userId);
    const updated = await VoucherService.setVoucherStatus(String(req.params.id), 'ACTIVE', sellerId);
    await invalidateStorefrontCache(sellerId);
    ResponseUtil.success(res, updated, 'تم تفعيل القسيمة');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/seller/vouchers/:id/pause — Pause
router.post('/:id/pause', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sellerId = await getSellerId(req.user!.userId);
    const updated = await VoucherService.setVoucherStatus(String(req.params.id), 'PAUSED', sellerId);
    await invalidateStorefrontCache(sellerId);
    ResponseUtil.success(res, updated, 'تم إيقاف القسيمة مؤقتاً');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/seller/vouchers/:id/disable — Disable
router.post('/:id/disable', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sellerId = await getSellerId(req.user!.userId);
    const updated = await VoucherService.setVoucherStatus(String(req.params.id), 'DISABLED', sellerId);
    await invalidateStorefrontCache(sellerId);
    ResponseUtil.success(res, updated, 'تم تعطيل القسيمة');
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/seller/vouchers/:id/analytics — Voucher analytics
router.get('/:id/analytics', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sellerId = await getSellerId(req.user!.userId);
    const voucherId = String(req.params.id);
    const voucher = await prisma.voucher.findUnique({
      where: { id: voucherId },
      select: { id: true, sellerId: true, ownerId: true },
    });
    if (!voucher) throw new AppError('القسيمة غير موجودة', 404);
    if (voucher.sellerId !== sellerId && voucher.ownerId !== sellerId) {
      throw new AppError('غير مصرح لك بالوصول إلى تحليلات هذه القسيمة', 403);
    }
    const analytics = await VoucherAnalyticsService.getSellerAnalytics(sellerId, voucherId);
    ResponseUtil.success(res, analytics);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/seller/vouchers/:id/send-to-followers & /api/v1/seller/vouchers/send-to-followers
// Broadcast / gift voucher to store followers with auto wallet claim & in-app push notification
router.post(
  ['/:id/send-to-followers', '/send-to-followers', '/:id/distribute', '/distribute'],
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sellerId = await getSellerId(req.user!.userId);
      const voucherId = String(req.params.id || req.body.voucherId || '');

      if (!voucherId) {
        throw new AppError('يرجى تحديد القسيمة المراد إرسالها', 400);
      }

      // Fetch Store Info
      const store = await prisma.store.findFirst({
        where: { sellerId },
        select: { id: true, name: true, slug: true, logo: true },
      });

      // Verify Voucher
      const voucher = await prisma.voucher.findUnique({
        where: { id: voucherId },
        select: {
          id: true,
          code: true,
          name: true,
          status: true,
          startAt: true,
          endAt: true,
          discountType: true,
          discountValue: true,
          currency: true,
          minimumOrderAmount: true,
          sellerId: true,
          ownerId: true,
        },
      });

      if (!voucher) throw new AppError('القسيمة غير موجودة', 404);
      if (voucher.sellerId !== sellerId && voucher.ownerId !== sellerId) {
        throw new AppError('غير مصرح لك بإرسال هذه القسيمة', 403);
      }
      if (voucher.status !== 'ACTIVE') {
        throw new AppError('لا يمكن إرسال قسيمة غير نشطة، يرجى تفعيل القسيمة أولاً', 400);
      }
      if (new Date(voucher.endAt) < new Date()) {
        throw new AppError('هذه القسيمة منتهية الصلاحية', 400);
      }

      const target = String(req.body.target || 'ALL_FOLLOWERS');
      const customMessage = req.body.customMessage ? String(req.body.customMessage).trim() : null;
      let recipientUserIds: string[] = [];

      if (target === 'ALL_FOLLOWERS') {
        const follows = await prisma.socialFollow.findMany({
          where: {
            followedUserId: req.user!.userId,
            relationshipType: 'CUSTOMER_TO_SELLER',
            status: 'FOLLOWING',
          },
          select: { followerUserId: true },
        });
        recipientUserIds = follows.map((f) => f.followerUserId);
      } else {
        const rawList = req.body.customerUserIds || req.body.customerIds;
        if (Array.isArray(rawList)) {
          recipientUserIds = rawList.map(String).filter(Boolean);
        } else if (req.body.customerId || req.body.userId) {
          recipientUserIds = [String(req.body.customerId || req.body.userId)];
        }
      }

      if (recipientUserIds.length === 0) {
        if (target === 'ALL_FOLLOWERS') {
          throw new AppError('لا يوجد متابعون لمتجرك حتى الآن لمكافأتهم بالقسيمة.', 400);
        } else {
          throw new AppError('يرجى تحديد العملاء المستلمين للقسيمة.', 400);
        }
      }

      // Deduplicate recipient IDs and remove self
      recipientUserIds = Array.from(new Set(recipientUserIds)).filter((id) => id !== req.user!.userId);

      const storeName = store?.name || 'متجرنا';
      const currencyLabel = formatCurrencyLabel(voucher.currency);
      const discountText =
        voucher.discountType === 'PERCENTAGE'
          ? `${voucher.discountValue}%`
          : `${voucher.discountValue} ${currencyLabel}`;

      const notificationTitleAr = `هدية حصرية من متجر ${storeName} 🎁`;
      const notificationTitleEn = `Exclusive Gift from ${storeName} 🎁`;
      const notificationBodyAr = customMessage
        ? `${customMessage} (كود القسيمة: ${voucher.code})`
        : `أهداك متجر ${storeName} قسيمة خصم بقيمة ${discountText} لمتابعتك المتجر! استخدم الرمز: ${voucher.code}`;
      const notificationBodyEn = `Store ${storeName} gifted you a ${discountText} discount voucher! Use code: ${voucher.code}`;

      // Batch grant CustomerVouchers & create Notifications
      let newlyGrantedCount = 0;
      for (const customerId of recipientUserIds) {
        try {
          const existingClaim = await prisma.customerVoucher.findUnique({
            where: { customerId_voucherId: { customerId, voucherId: voucher.id } },
            select: { id: true },
          });

          // 1. Grant to wallet
          await prisma.customerVoucher.upsert({
            where: { customerId_voucherId: { customerId, voucherId: voucher.id } },
            update: { status: 'CLAIMED' },
            create: {
              customerId,
              voucherId: voucher.id,
              status: 'CLAIMED',
              claimSource: 'SELLER_FOLLOWERS',
              claimedAt: new Date(),
              expiresAt: voucher.endAt,
            },
          });
          if (!existingClaim) newlyGrantedCount += 1;

          // 2. Create in-app notification
          const notif = await prisma.notification.create({
            data: {
              userId: customerId,
              titleAr: notificationTitleAr,
              titleEn: notificationTitleEn,
              bodyAr: notificationBodyAr,
              bodyEn: notificationBodyEn,
              type: 'STORE_PROMOTION_TO_FOLLOWERS',
              data: JSON.stringify({
                type: 'VOUCHER_RECEIVED',
                voucherId: voucher.id,
                voucherCode: voucher.code,
                storeId: store?.id,
                storeSlug: store?.slug,
                storeName,
                discountText,
                discountValue: voucher.discountValue,
                discountType: voucher.discountType,
              }),
            },
          });

          notificationDispatcher.dispatch({
            eventId: randomUUID(),
            idempotencyKey: `voucher_gift_${voucher.id}_${customerId}`,
            eventType: 'VOUCHER_RECEIVED',
            category: NotificationCategory.PROMOTION,
            priority: NotificationPriority.NORMAL,
            recipientId: customerId,
            recipientType: AppType.CUSTOMER,
            entityType: 'VOUCHER',
            entityId: voucher.id,
            data: {
              titleAr: notificationTitleAr,
              titleEn: notificationTitleEn,
              bodyAr: notificationBodyAr,
              bodyEn: notificationBodyEn,
              voucherId: voucher.id,
              voucherCode: voucher.code,
              storeId: store?.id,
              discountText,
              deepLink: 'souqnaa://vouchers',
            },
            createdAt: new Date(),
          }).catch(() => {});

          // 3. Socket real-time push
          try {
            const socketSvc = (await import('../../../services/websocket/socket.service')).SocketService.get();
            socketSvc?.emitToUser(customerId, 'notification:new', notif);
            socketSvc?.emitToUser(customerId, 'voucher:received', {
              voucherId: voucher.id,
              voucherCode: voucher.code,
              storeName,
              discountText,
            });
          } catch (_) {}
        } catch (_) {}
      }

      // Update claimCount on voucher only for newly granted wallets
      if (newlyGrantedCount > 0) {
        await prisma.voucher.update({
          where: { id: voucher.id },
          data: { claimCount: { increment: newlyGrantedCount } },
        });
      }

      await invalidateStorefrontCache(sellerId);

      ResponseUtil.success(
        res,
        {
          voucherId: voucher.id,
          voucherCode: voucher.code,
          recipientCount: recipientUserIds.length,
          storeName,
        },
        `تم إرسال القسيمة بنجاح إلى ${recipientUserIds.length} من العملاء مع إشعار فوري 🎁`
      );
    } catch (error) {
      next(error);
    }
  }
);

export const sellerVoucherRoutes = router;

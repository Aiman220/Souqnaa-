import { Router, Request, Response, NextFunction } from 'express';
import { VoucherOwnerType, VoucherStatus, VoucherType } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { config } from '../../../config';
import { authenticate } from '../../../middleware/auth.middleware';
import { requireAdmin } from '../../../middleware/rbac.middleware';
import { ResponseUtil } from '../../../utils/response.util';
import { AppError } from '../../../middleware/error.middleware';
import { VoucherService } from '../voucher.service';
import { VoucherAnalyticsService } from '../services/voucher-analytics.service';
import { TaxMath } from '../../tax/tax.math';

const router = Router();
router.use(authenticate, requireAdmin);

const ALLOWED_STATUS_VALUES = new Set<string>(Object.values(VoucherStatus));
const ALLOWED_OWNER_TYPES = new Set<string>(Object.values(VoucherOwnerType));
const ALLOWED_VOUCHER_TYPES = new Set<string>(Object.values(VoucherType));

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
    throw new AppError(`${fieldLabel} يجب أن يكون رقماً غير سالب`, 400);
  }
  return value;
}

// GET /api/v1/admin/vouchers/analytics/summary & /analytics — Marketplace-wide analytics
router.get(['/analytics/summary', '/analytics'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { startDate, endDate } = req.query;
    const analytics = await VoucherAnalyticsService.getAdminAnalytics({
      startDate: startDate ? new Date(startDate as string) : undefined,
      endDate: endDate ? new Date(endDate as string) : undefined,
    });
    ResponseUtil.success(res, analytics);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/admin/vouchers — List all vouchers with filters
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      status,
      ownerType,
      voucherType,
      search,
      page = '1',
      limit = '100',
    } = req.query;

    const now = new Date();
    const andConditions: any[] = [];

    if (typeof ownerType === 'string' && ownerType.trim() && ownerType.trim().toUpperCase() !== 'ALL') {
      const normalizedOwner = ownerType.trim().toUpperCase();
      if (!ALLOWED_OWNER_TYPES.has(normalizedOwner)) {
        throw new AppError(`جهة الإصدار غير صالحة: ${normalizedOwner}`, 400);
      }
      andConditions.push({ ownerType: normalizedOwner as VoucherOwnerType });
    }

    if (typeof voucherType === 'string' && voucherType.trim() && voucherType.trim().toUpperCase() !== 'ALL') {
      const normalizedType = voucherType.trim().toUpperCase();
      if (!ALLOWED_VOUCHER_TYPES.has(normalizedType)) {
        throw new AppError(`نوع القسيمة غير صالح: ${normalizedType}`, 400);
      }
      andConditions.push({ voucherType: normalizedType as VoucherType });
    }

    if (typeof status === 'string' && status.trim() && status.trim().toUpperCase() !== 'ALL') {
      const normalizedStatus = status.trim().toUpperCase();
      if (normalizedStatus === 'ACTIVE') {
        andConditions.push({
          status: VoucherStatus.ACTIVE,
          startAt: { lte: now },
          endAt: { gt: now },
        });
      } else if (normalizedStatus === 'SCHEDULED') {
        andConditions.push({
          status: VoucherStatus.ACTIVE,
          startAt: { gt: now },
        });
      } else if (normalizedStatus === 'EXPIRED') {
        andConditions.push({
          OR: [{ status: VoucherStatus.EXPIRED }, { endAt: { lte: now } }],
        });
      } else if (normalizedStatus === 'REVOKED') {
        andConditions.push({ status: VoucherStatus.DISABLED });
      } else if (ALLOWED_STATUS_VALUES.has(normalizedStatus)) {
        andConditions.push({ status: normalizedStatus as VoucherStatus });
      } else {
        throw new AppError(`حالة القسيمة غير صالحة: ${normalizedStatus}`, 400);
      }
    }

    if (search && typeof search === 'string' && search.trim().length > 0) {
      const term = search.trim();
      andConditions.push({
        OR: [
          { code: { contains: term, mode: 'insensitive' } },
          { name: { contains: term, mode: 'insensitive' } },
          { description: { contains: term, mode: 'insensitive' } },
          {
            seller: {
              stores: {
                some: { name: { contains: term, mode: 'insensitive' } },
              },
            },
          },
        ],
      });
    }

    const where = andConditions.length > 0 ? { AND: andConditions } : {};
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(limit as string, 10) || 100));
    const skip = (pageNum - 1) * limitNum;

    const [total, vouchers] = await Promise.all([
      prisma.voucher.count({ where }),
      prisma.voucher.findMany({
        where,
        include: {
          seller: { include: { stores: true } },
          _count: {
            select: {
              customerVouchers: true,
              redemptions: true,
            },
          },
        },
        orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limitNum,
      }),
    ]);

    ResponseUtil.paginated(res, vouchers, total, pageNum, limitNum);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/vouchers — Create platform or managed voucher
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = req.body;

    const rawCode = body.code;
    const rawName = body.name || body.titleAr || body.titleEn || body.title;
    const description = body.description || body.titleAr || body.titleEn;
    const ownerType = String(body.ownerType || 'PLATFORM').toUpperCase() === 'SELLER' ? 'SELLER' : 'PLATFORM';
    let voucherType = String(body.voucherType || 'DISCOUNT').toUpperCase();
    let scopeType = String(body.scopeType || 'PLATFORM').toUpperCase();
    if (['STORE', 'SELLER', 'PRODUCT', 'CATEGORY', 'PRODUCT_SET', 'CART', 'PLATFORM'].includes(voucherType)) {
      scopeType = voucherType;
      voucherType = 'DISCOUNT';
    }
    if (!ALLOWED_VOUCHER_TYPES.has(voucherType)) {
      throw new AppError('نوع القسيمة غير صالح', 400);
    }

    const rawDiscountType = String(body.discountType || 'PERCENTAGE').toUpperCase();
    const discountType = rawDiscountType === 'FIXED_AMOUNT' ? 'FIXED' : rawDiscountType;
    if (discountType !== 'PERCENTAGE' && discountType !== 'FIXED') {
      throw new AppError('نوع الخصم غير صالح', 400);
    }

    const rawDiscountValue = body.discountValue !== undefined ? body.discountValue : body.value;
    const rawMaxDiscount = body.maximumDiscount !== undefined ? body.maximumDiscount : body.maxDiscount;
    const rawMinSpend = body.minimumOrderAmount !== undefined ? body.minimumOrderAmount : (body.minSpend ?? 0);
    const rawMinEligible = body.minimumEligibleAmount !== undefined ? body.minimumEligibleAmount : rawMinSpend;
    const currency =
      typeof body.currency === 'string' && body.currency.trim()
        ? body.currency.trim().toUpperCase()
        : (config.marketplace.currency || 'YER');
    const isClaimable =
      body.isClaimable !== undefined
        ? Boolean(body.isClaimable)
        : body.isPublic !== undefined
        ? Boolean(body.isPublic)
        : true;
    const isAutoApply = body.isAutoApply !== undefined ? Boolean(body.isAutoApply) : false;
    const isStackable = body.isStackable !== undefined ? Boolean(body.isStackable) : false;
    const priority = parseInt(body.priority as any, 10) || 0;
    const usageLimit = parseOptionalPositiveInt(body.usageLimit, 'الحد الأقصى للاستخدام');
    const claimLimit = parseOptionalPositiveInt(body.claimLimit, 'الحد الأقصى للمطالبة');
    const perCustomerClaimLimit =
      parseOptionalPositiveInt(body.perCustomerClaimLimit ?? body.perCustomerLimit, 'حد المطالبة لكل عميل') ?? 1;
    const perCustomerUsageLimit =
      parseOptionalPositiveInt(body.perCustomerUsageLimit ?? body.perCustomerLimit, 'حد الاستخدام لكل عميل') ?? 1;
    const rawStartAt = body.startAt || body.validFrom;
    const rawEndAt = body.endAt || body.validUntil;
    const firstOrderOnly = Boolean(body.firstOrderOnly);
    const newCustomerOnly = Boolean(body.newCustomerOnly);
    const sellerId = body.sellerId;
    const fundingType = ownerType === 'SELLER' ? (body.fundingType || 'SELLER') : (body.fundingType || 'PLATFORM');
    const freeShipping = Boolean(body.freeShipping) || voucherType === 'FREE_SHIPPING';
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
    if (voucherType === 'DISCOUNT' && discountType === 'PERCENTAGE' && discountValue > 100) {
      throw new AppError('نسبة الخصم لا يمكن أن تتجاوز 100%', 400);
    }

    const maximumDiscount = parseOptionalNonNegativeNumber(rawMaxDiscount, 'الحد الأقصى للخصم');
    if (maximumDiscount !== undefined && maximumDiscount <= 0) {
      throw new AppError('الحد الأقصى للخصم يجب أن يكون أكبر من صفر', 400);
    }
    const minimumOrderAmount = parseOptionalNonNegativeNumber(rawMinSpend, 'الحد الأدنى للطلب') ?? 0;
    const minimumEligibleAmount = parseOptionalNonNegativeNumber(rawMinEligible, 'الحد الأدنى للمنتجات المؤهلة') ?? 0;
    const rawMaxShip = body.maximumShippingDiscount !== undefined
      ? body.maximumShippingDiscount
      : (voucherType === 'FREE_SHIPPING' ? discountValue : undefined);
    const maximumShippingDiscount = parseOptionalNonNegativeNumber(rawMaxShip, 'الحد الأقصى لدعم الشحن');

    const startAt = rawStartAt ? new Date(rawStartAt) : new Date();
    const endAt = rawEndAt ? new Date(rawEndAt) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    if (isNaN(startAt.getTime()) || isNaN(endAt.getTime())) {
      throw new AppError('تاريخ صلاحية القسيمة غير صالح', 400);
    }

    if (startAt >= endAt) {
      throw new AppError('تاريخ انتهاء القسيمة يجب أن يكون بعد تاريخ البدء', 400);
    }

    const created = await VoucherService.createVoucher({
      code,
      name,
      description,
      ownerType,
      ownerId: ownerType === 'SELLER' && sellerId ? sellerId : req.user!.userId,
      voucherType: voucherType as any,
      discountType: discountType as any,
      discountValue,
      maximumDiscount,
      minimumOrderAmount,
      minimumEligibleAmount,
      currency,
      scopeType: scopeType as any,
      isClaimable,
      isAutoApply,
      isStackable,
      priority,
      usageLimit,
      claimLimit,
      perCustomerClaimLimit,
      perCustomerUsageLimit,
      startAt,
      endAt,
      status: 'ACTIVE',
      firstOrderOnly,
      newCustomerOnly,
      sellerId,
      fundingType,
      freeShipping: freeShipping || voucherType === 'FREE_SHIPPING',
      maximumShippingDiscount,
      productIds,
      categoryIds,
      createdBy: req.user!.userId,
    });

    ResponseUtil.success(res, created, 'تم إنشاء القسيمة بنجاح', 201);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/admin/vouchers/:id — Voucher detail
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const voucher = await prisma.voucher.findUnique({
      where: { id: String(req.params.id) },
      include: {
        seller: { include: { stores: true } },
        products: { include: { product: true } },
        categories: { include: { category: true } },
        _count: { select: { customerVouchers: true, redemptions: true } },
      },
    });
    if (!voucher) throw new AppError('القسيمة غير موجودة', 404);
    ResponseUtil.success(res, voucher);
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/admin/vouchers/:id — Update voucher
router.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await VoucherService.updateVoucher(String(req.params.id), req.body);
    ResponseUtil.success(res, updated, 'تم تعديل القسيمة بنجاح');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/vouchers/:id/activate — Activate
router.post('/:id/activate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await VoucherService.setVoucherStatus(String(req.params.id), 'ACTIVE');
    ResponseUtil.success(res, updated, 'تم تفعيل القسيمة');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/vouchers/:id/pause — Pause
router.post('/:id/pause', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await VoucherService.setVoucherStatus(String(req.params.id), 'PAUSED');
    ResponseUtil.success(res, updated, 'تم إيقاف القسيمة مؤقتاً');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/vouchers/:id/disable — Disable
router.post('/:id/disable', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await VoucherService.setVoucherStatus(String(req.params.id), 'DISABLED');
    ResponseUtil.success(res, updated, 'تم تعطيل القسيمة');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/vouchers/:id/revoke — Revoke unredeemed vouchers from customers
router.post('/:id/revoke', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const result = await prisma.$transaction(async (tx) => {
      // Mark voucher disabled
      await tx.voucher.update({
        where: { id },
        data: { status: 'DISABLED' },
      });

      // Revoke unclaimed or unredeemed vouchers
      const updatedCount = await tx.customerVoucher.updateMany({
        where: {
          voucherId: id,
          status: 'CLAIMED',
        },
        data: {
          status: 'REVOKED',
        },
      });

      return updatedCount;
    });

    ResponseUtil.success(res, result, 'تم إبطال القسيمة وسحبها من المستخدمين الذين لم يستخدموها بعد');
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/admin/vouchers/:id/redemptions — Redemption audit logs
router.get('/:id/redemptions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const voucherId = String(req.params.id);
    const voucher = await prisma.voucher.findUnique({
      where: { id: voucherId },
      select: { id: true },
    });
    if (!voucher) throw new AppError('القسيمة غير موجودة', 404);

    const redemptions = await prisma.voucherRedemption.findMany({
      where: { voucherId },
      include: {
        customer: {
          select: { id: true, firstName: true, lastName: true, phone: true, email: true },
        },
        order: { select: { id: true, orderNumber: true, total: true, createdAt: true } },
      },
      orderBy: { redeemedAt: 'desc' },
      take: 100,
    });

    const formatted = redemptions.map((r) => {
      const discount = TaxMath.toNumber(r.discountAmount);
      const customerFullName = [r.customer?.firstName, r.customer?.lastName]
        .filter((part) => typeof part === 'string' && part.trim().length > 0)
        .join(' ')
        .trim();

      return {
        ...r,
        createdAt: r.redeemedAt,
        platformSubsidy: r.fundingType === 'PLATFORM' ? discount : 0,
        sellerSubsidy: r.fundingType === 'SELLER' ? discount : 0,
        customer: r.customer
          ? {
              ...r.customer,
              name: customerFullName || r.customer.phone || r.customer.email || 'عميل سوقناا',
              phoneNumber: r.customer.phone,
            }
          : null,
      };
    });

    ResponseUtil.success(res, formatted);
  } catch (error) {
    next(error);
  }
});

export const adminVoucherRoutes = router;

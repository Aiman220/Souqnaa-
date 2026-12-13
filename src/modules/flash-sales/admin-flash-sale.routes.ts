import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../database/prisma';
import { authenticate } from '../../middleware/auth.middleware';
import { requireAdmin } from '../../middleware/rbac.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { AppError } from '../../middleware/error.middleware';
import { parseNonNegativeMoney } from '../../utils/non-negative-money.util';
import { TaxMath } from '../tax/tax.math';
import { flashSaleService } from './flash-sale.service';
import { campaignNotificationService } from '../promotions/services/campaign-notification.service';
import { FlashSaleStatus, FlashSaleDiscountType, FlashSaleItemStatus, FlashSaleCouponPolicy } from '@prisma/client';

function parseOptionalInt(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || Number.isNaN(parsed)) {
    throw new AppError(`${field} must be a valid integer`, 400, 'VALIDATION_ERROR', undefined, {
      ar: `يجب أن يكون حقل ${field} رقماً صحيحاً`,
      en: `${field} must be a valid integer`,
    });
  }
  return parsed;
}

function parseOptionalDate(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(`${field} must be a valid ISO date`, 400, 'VALIDATION_ERROR', undefined, {
      ar: `تاريخ ${field} غير صالح`,
      en: `${field} must be a valid ISO date`,
    });
  }
  return parsed;
}

function resolveCouponPolicy(body: Record<string, any>): FlashSaleCouponPolicy | undefined {
  if (body.couponPolicy) {
    return body.couponPolicy as FlashSaleCouponPolicy;
  }
  if (typeof body.allowCoupons === 'boolean') {
    return body.allowCoupons
      ? FlashSaleCouponPolicy.ALLOW_COUPONS
      : FlashSaleCouponPolicy.DISALLOW_COUPONS;
  }
  return undefined;
}

function buildCampaignUpdatePayload(body: Record<string, any>) {
  const name = body.name ?? body.titleAr ?? body.title;
  const campaignBadge = body.campaignBadge ?? body.badgeTextAr;
  const startAt = parseOptionalDate(body.startAt ?? body.startsAt, 'startAt');
  const endAt = parseOptionalDate(body.endAt ?? body.endsAt, 'endAt');
  const couponPolicy = resolveCouponPolicy(body);

  return {
    ...(name !== undefined && String(name).trim() ? { name: String(name).trim() } : {}),
    ...(body.description !== undefined ? { description: body.description ? String(body.description) : undefined } : {}),
    ...(body.bannerImage !== undefined ? { bannerImage: body.bannerImage ? String(body.bannerImage) : undefined } : {}),
    ...(body.mobileBanner !== undefined ? { mobileBanner: body.mobileBanner ? String(body.mobileBanner) : undefined } : {}),
    ...(body.desktopBanner !== undefined ? { desktopBanner: body.desktopBanner ? String(body.desktopBanner) : undefined } : {}),
    ...(body.campaignColor !== undefined ? { campaignColor: body.campaignColor ? String(body.campaignColor) : undefined } : {}),
    ...(campaignBadge !== undefined ? { campaignBadge: campaignBadge ? String(campaignBadge) : undefined } : {}),
    ...(startAt !== undefined ? { startAt } : {}),
    ...(endAt !== undefined ? { endAt } : {}),
    ...(body.timezone !== undefined ? { timezone: body.timezone ? String(body.timezone) : 'UTC' } : {}),
    ...(body.priority !== undefined ? { priority: parseOptionalInt(body.priority, 'priority') } : {}),
    ...(body.displayOrder !== undefined ? { displayOrder: parseOptionalInt(body.displayOrder, 'displayOrder') } : {}),
    ...(body.maxProducts !== undefined ? { maxProducts: parseOptionalInt(body.maxProducts, 'maxProducts') } : {}),
    ...(body.isFeatured !== undefined ? { isFeatured: Boolean(body.isFeatured) } : {}),
    ...(body.customerEligibility !== undefined ? { customerEligibility: body.customerEligibility ? String(body.customerEligibility) : 'ALL' } : {}),
    ...(body.minimumAppVersion !== undefined ? { minimumAppVersion: body.minimumAppVersion ? String(body.minimumAppVersion) : undefined } : {}),
    ...(body.termsAndConditions !== undefined ? { termsAndConditions: body.termsAndConditions ? String(body.termsAndConditions) : undefined } : {}),
    ...(couponPolicy !== undefined ? { couponPolicy } : {}),
    ...(body.minimumOrderAmount !== undefined && body.minimumOrderAmount !== null && body.minimumOrderAmount !== ''
      ? { minimumOrderAmount: parseNonNegativeMoney(body.minimumOrderAmount, 'Minimum order amount') }
      : {}),
    ...(body.maximumOrders !== undefined ? { maximumOrders: parseOptionalInt(body.maximumOrders, 'maximumOrders') } : {}),
    ...(body.sellerNotificationTargeting !== undefined ? { sellerNotificationTargeting: body.sellerNotificationTargeting } : {}),
  };
}

const router = Router();
router.use(authenticate, requireAdmin);

// GET /api/v1/admin/flash-sales — List all campaigns with filters & metrics
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { status, search } = req.query;

    const where: any = {};
    if (status && typeof status === 'string') {
      where.status = status as FlashSaleStatus;
    }
    if (search && typeof search === 'string') {
      where.name = { contains: search, mode: 'insensitive' };
    }

    const campaigns = await prisma.flashSaleCampaign.findMany({
      where,
      orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
      include: {
        items: {
          include: {
            product: {
              select: { id: true, nameAr: true, nameEn: true, price: true },
            },
          },
        },
        submissions: {
          include: {
            product: { select: { id: true, nameAr: true, nameEn: true, price: true, sku: true } },
            seller: {
              select: {
                id: true,
                stores: { select: { name: true }, take: 1 },
                user: { select: { firstName: true, lastName: true, email: true } },
              },
            },
            variant: true,
          },
          orderBy: { createdAt: 'desc' },
        },
        _count: {
          select: {
            items: true,
            submissions: true,
            reservations: true,
          },
        },
      },
    });

    ResponseUtil.success(res, campaigns);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/admin/flash-sales/submissions/pending — All pending submissions across campaigns
router.get('/submissions/pending', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const submissions = await prisma.flashSaleSellerSubmission.findMany({
      where: { status: 'PENDING_REVIEW' },
      include: {
        campaign: { select: { id: true, name: true, startAt: true, endAt: true, status: true } },
        product: { select: { id: true, nameAr: true, nameEn: true, price: true, sku: true } },
        seller: {
          select: {
            id: true,
            stores: { select: { name: true }, take: 1 },
            user: { select: { firstName: true, lastName: true, email: true } },
          },
        },
        variant: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    ResponseUtil.success(res, submissions);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/flash-sales — Create campaign
router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      name,
      title,
      titleAr,
      slug,
      description,
      bannerImage,
      mobileBanner,
      desktopBanner,
      campaignColor,
      campaignBadge,
      badgeTextAr,
      startAt,
      startsAt,
      endAt,
      endsAt,
      timezone,
      priority,
      displayOrder,
      maxProducts,
      isFeatured,
      customerEligibility,
      minimumAppVersion,
      termsAndConditions,
      minimumOrderAmount,
      maximumOrders,
      sellerNotificationTargeting,
    } = req.body;

    const campaignName = String(name || titleAr || title || '').trim();
    const parsedStart = parseOptionalDate(startAt || startsAt, 'startAt');
    const parsedEnd = parseOptionalDate(endAt || endsAt, 'endAt');

    if (!campaignName || !parsedStart || !parsedEnd) {
      throw new AppError('Campaign name, startAt, and endAt are required', 400, 'VALIDATION_ERROR', undefined, {
        ar: 'اسم الحملة وتاريخي البداية والنهاية مطلوبة',
        en: 'Campaign name, startAt, and endAt are required',
      });
    }

    const campaign = await flashSaleService.createCampaign({
      name: campaignName,
      slug: slug ? String(slug) : undefined,
      description: description ? String(description) : undefined,
      bannerImage: bannerImage ? String(bannerImage) : undefined,
      mobileBanner: mobileBanner ? String(mobileBanner) : undefined,
      desktopBanner: desktopBanner ? String(desktopBanner) : undefined,
      campaignColor: campaignColor ? String(campaignColor) : undefined,
      campaignBadge: campaignBadge ? String(campaignBadge) : (badgeTextAr ? String(badgeTextAr) : undefined),
      startAt: parsedStart,
      endAt: parsedEnd,
      timezone: timezone ? String(timezone) : 'UTC',
      priority: parseOptionalInt(priority, 'priority') ?? 0,
      displayOrder: parseOptionalInt(displayOrder, 'displayOrder') ?? 0,
      maxProducts: parseOptionalInt(maxProducts, 'maxProducts'),
      isFeatured: Boolean(isFeatured),
      customerEligibility: customerEligibility ? String(customerEligibility) : 'ALL',
      minimumAppVersion: minimumAppVersion ? String(minimumAppVersion) : undefined,
      termsAndConditions: termsAndConditions ? String(termsAndConditions) : undefined,
      couponPolicy: resolveCouponPolicy(req.body),
      minimumOrderAmount: minimumOrderAmount !== undefined && minimumOrderAmount !== null && minimumOrderAmount !== '' ? parseNonNegativeMoney(minimumOrderAmount, 'Minimum order amount') : undefined,
      maximumOrders: parseOptionalInt(maximumOrders, 'maximumOrders'),
      sellerNotificationTargeting,
      createdBy: req.user!.userId,
    });

    ResponseUtil.success(res, campaign, 'Flash Sale campaign created successfully', 201);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/admin/flash-sales/:id — Single campaign with items and submissions
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const campaign = await prisma.flashSaleCampaign.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            product: { select: { id: true, nameAr: true, nameEn: true, price: true, sku: true } },
            seller: {
          select: {
            id: true,
            stores: { select: { name: true }, take: 1 },
            user: { select: { firstName: true, lastName: true, email: true } },
          },
        },
            variant: true,
          },
        },
        submissions: {
          include: {
            product: { select: { id: true, nameAr: true, nameEn: true, price: true } },
            seller: { select: { id: true, user: { select: { firstName: true, lastName: true } } } },
          },
        },
      },
    });

    if (!campaign) throw new AppError('Campaign not found', 404);
    ResponseUtil.success(res, campaign);
  } catch (error) {
    next(error);
  }
});

// PUT & PATCH /api/v1/admin/flash-sales/:id — Edit campaign
const handleUpdateCampaign = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const payload = buildCampaignUpdatePayload(req.body || {});
    const updated = await flashSaleService.updateCampaign(id, payload, req.user!.userId);
    ResponseUtil.success(res, updated, 'Campaign updated successfully');
  } catch (error) {
    next(error);
  }
};
router.put('/:id', handleUpdateCampaign);
router.patch('/:id', handleUpdateCampaign);

// DELETE /api/v1/admin/flash-sales/:id — Delete campaign and cascade children
router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    await flashSaleService.deleteCampaign(id, req.user!.userId);
    ResponseUtil.success(res, null, 'Campaign deleted successfully');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/flash-sales/:id/items — Add product directly to campaign
router.post('/:id/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = String(req.params.id);
    const {
      productId,
      variantId,
      flashPrice,
      discountPrice,
      discountType,
      discountValue,
      allocatedStock,
      perCustomerLimit,
      minimumPurchaseQuantity,
      maximumPurchaseQuantity,
    } = req.body;

    const rawProductRef = String(productId || '').trim();
    if (!rawProductRef) {
      throw new AppError('productId is required', 400, 'VALIDATION_ERROR', undefined, {
        ar: 'يرجى تحديد المنتج المطلوب إضافته',
        en: 'productId is required',
      });
    }

    const campaign = await prisma.flashSaleCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign) {
      throw new AppError('Campaign not found', 404, 'FLASH_SALE_NOT_FOUND', undefined, {
        ar: 'حملة العرض الخاطف غير موجودة',
        en: 'Campaign not found',
      });
    }
    if (campaign.status === FlashSaleStatus.ENDED || campaign.status === FlashSaleStatus.CANCELLED) {
      throw new AppError('Cannot add products to an ended or cancelled campaign', 400, 'FLASH_SALE_IMMUTABLE', undefined, {
        ar: 'لا يمكن إضافة منتجات إلى حملة منتهية أو ملغاة',
        en: 'Cannot add products to an ended or cancelled campaign',
      });
    }

    let product = await prisma.product.findUnique({
      where: { id: rawProductRef },
      include: { store: true, variants: true },
    });
    if (!product) {
      product = await prisma.product.findFirst({
        where: {
          OR: [
            { sku: { equals: rawProductRef, mode: 'insensitive' } },
            { slug: { equals: rawProductRef, mode: 'insensitive' } },
          ],
        },
        include: { store: true, variants: true },
      });
    }
    if (!product) {
      throw new AppError('Product not found with id: ' + rawProductRef, 404, 'PRODUCT_NOT_FOUND', undefined, {
        ar: 'المنتج غير موجود. يرجى اختيار منتج صحيح من القائمة أو التحقق من المعرف.',
        en: 'Product not found with id: ' + rawProductRef,
      });
    }

    const resolvedVariantId = variantId ? String(variantId).trim() : null;
    const selectedVariant = resolvedVariantId
      ? product.variants.find((v) => v.id === resolvedVariantId)
      : undefined;
    if (resolvedVariantId && !selectedVariant) {
      throw new AppError('Product variant not found', 404, 'VARIANT_NOT_FOUND', undefined, {
        ar: 'المتغير المحدد غير موجود لهذا المنتج',
        en: 'Product variant not found',
      });
    }

    let seller = product.store?.sellerId
      ? await prisma.seller.findUnique({ where: { id: product.store.sellerId } })
      : null;
    if (!seller) {
      seller = await prisma.seller.findFirst({
        where: { stores: { some: { id: product.storeId } } },
      });
    }
    if (!seller) {
      seller = await prisma.seller.findFirst();
    }
    if (!seller) {
      throw new AppError('Seller not found', 404, 'SELLER_NOT_FOUND', undefined, {
        ar: 'تعذر العثور على ملف التاجر المرتبط بالمنتج',
        en: 'Seller not found',
      });
    }

    const basePrice = selectedVariant?.price ?? product.price;
    const rawExplicitPrice = flashPrice !== undefined && flashPrice !== null && flashPrice !== ''
      ? flashPrice
      : (discountPrice !== undefined && discountPrice !== null && discountPrice !== '' ? discountPrice : undefined);

    const normalizedDiscountType =
      discountType === 'PERCENTAGE'
        ? FlashSaleDiscountType.PERCENTAGE
        : discountType === 'FIXED'
          ? FlashSaleDiscountType.FIXED
          : FlashSaleDiscountType.SPECIAL_PRICE;

    const parsedDiscountValue =
      discountValue !== undefined && discountValue !== null && discountValue !== ''
        ? parseNonNegativeMoney(discountValue, 'Discount value')
        : undefined;

    let price: number;
    if (rawExplicitPrice !== undefined) {
      price = parseNonNegativeMoney(rawExplicitPrice, 'Flash-sale price');
    } else if (parsedDiscountValue !== undefined) {
      price = flashSaleService.calculateFinalPrice(
        TaxMath.toNumber(basePrice),
        normalizedDiscountType,
        parsedDiscountValue
      ).flashSalePrice;
    } else {
      price = TaxMath.multiply(basePrice, 0.8);
    }

    if (price <= 0) {
      throw new AppError('Flash-sale price must be greater than 0', 400, 'INVALID_FLASH_PRICE', undefined, {
        ar: 'يجب أن يكون سعر العرض أكبر من صفر',
        en: 'Flash-sale price must be greater than 0',
      });
    }
    if (TaxMath.toDecimal(price).gt(basePrice)) {
      throw new AppError('Flash-sale price cannot exceed the product original price', 400, 'INVALID_FLASH_PRICE', undefined, {
        ar: 'سعر العرض لا يمكن أن يكون أكبر من السعر الأصلي للمنتج',
        en: 'Flash-sale price cannot exceed the product original price',
      });
    }

    const stock = allocatedStock !== undefined && allocatedStock !== null && allocatedStock !== ''
      ? parseOptionalInt(allocatedStock, 'allocatedStock')!
      : 10;
    if (stock <= 0) {
      throw new AppError('Allocated stock must be at least 1', 400, 'INVALID_ALLOCATED_STOCK', undefined, {
        ar: 'يجب أن تكون الكمية المخصصة 1 على الأقل',
        en: 'Allocated stock must be at least 1',
      });
    }

    const limit = perCustomerLimit !== undefined && perCustomerLimit !== null && perCustomerLimit !== ''
      ? parseOptionalInt(perCustomerLimit, 'perCustomerLimit')!
      : 2;
    if (limit <= 0) {
      throw new AppError('Per-customer limit must be at least 1', 400, 'INVALID_CUSTOMER_LIMIT', undefined, {
        ar: 'الحد الأقصى للعميل يجب أن يكون 1 على الأقل',
        en: 'Per-customer limit must be at least 1',
      });
    }

    const existingItem = await prisma.flashSaleItem.findFirst({
      where: {
        campaignId,
        productId: product.id,
        variantId: resolvedVariantId,
      },
    });
    if (existingItem) {
      throw new AppError('Product is already added to this flash sale campaign', 409, 'FLASH_SALE_ITEM_EXISTS', undefined, {
        ar: 'هذا المنتج مضاف بالفعل إلى هذه الحملة',
        en: 'Product is already added to this flash sale campaign',
      });
    }

    const minQty = minimumPurchaseQuantity !== undefined && minimumPurchaseQuantity !== null && minimumPurchaseQuantity !== ''
      ? Math.max(1, parseOptionalInt(minimumPurchaseQuantity, 'minimumPurchaseQuantity')!)
      : 1;
    const maxQty = maximumPurchaseQuantity !== undefined && maximumPurchaseQuantity !== null && maximumPurchaseQuantity !== ''
      ? Math.max(minQty, parseOptionalInt(maximumPurchaseQuantity, 'maximumPurchaseQuantity')!)
      : Math.max(minQty, limit);

    const effectiveDiscountValue = parsedDiscountValue !== undefined
      ? parsedDiscountValue
      : normalizedDiscountType === FlashSaleDiscountType.PERCENTAGE
        ? (TaxMath.toDecimal(basePrice).gt(0)
            ? TaxMath.toNumber(TaxMath.subtractExact(basePrice, price).div(basePrice).mul(100), 2)
            : 0)
        : price;

    const item = await prisma.flashSaleItem.create({
      data: {
        campaignId,
        sellerId: seller.id,
        productId: product.id,
        variantId: resolvedVariantId,
        skuId: selectedVariant?.sku || product.sku || null,
        originalPrice: basePrice,
        flashSalePrice: price,
        discountType: normalizedDiscountType,
        discountValue: effectiveDiscountValue,
        allocatedStock: stock,
        reservedStock: 0,
        soldStock: 0,
        remainingStock: stock,
        perCustomerLimit: limit,
        minimumPurchaseQuantity: minQty,
        maximumPurchaseQuantity: maxQty,
        status: FlashSaleItemStatus.ACTIVE,
        approvedAt: new Date(),
      },
      include: {
        product: { select: { id: true, nameAr: true, nameEn: true, price: true } },
      },
    });

    await flashSaleService.invalidateCampaignCache(campaignId);
    ResponseUtil.created(res, item, 'Product added to Flash Sale campaign successfully');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/flash-sales/:id/schedule — Schedule campaign
router.post('/:id/schedule', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const updated = await flashSaleService.setCampaignStatus(
      id,
      FlashSaleStatus.SCHEDULED,
      req.user!.userId
    );
    ResponseUtil.success(res, updated, 'Campaign scheduled successfully');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/flash-sales/:id/publish — Publish & activate campaign
router.post('/:id/publish', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const activateNow =
      req.body?.activateNow === true ||
      req.body?.immediate === true ||
      req.body?.forceActivate === true;
    const updated = await flashSaleService.setCampaignStatus(
      id,
      FlashSaleStatus.ACTIVE,
      req.user!.userId,
      { activateNow }
    );
    ResponseUtil.success(
      res,
      updated,
      updated.status === FlashSaleStatus.SCHEDULED
        ? 'Campaign scheduled for its start time'
        : 'Campaign published and live'
    );
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/flash-sales/:id/pause — Pause campaign
router.post('/:id/pause', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const updated = await flashSaleService.setCampaignStatus(
      id,
      FlashSaleStatus.PAUSED,
      req.user!.userId
    );
    ResponseUtil.success(res, updated, 'Campaign paused');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/flash-sales/:id/resume — Resume campaign
router.post('/:id/resume', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const updated = await flashSaleService.setCampaignStatus(
      id,
      FlashSaleStatus.ACTIVE,
      req.user!.userId
    );
    ResponseUtil.success(res, updated, 'Campaign resumed');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/flash-sales/:id/cancel — Cancel campaign
router.post('/:id/cancel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const updated = await flashSaleService.setCampaignStatus(
      id,
      FlashSaleStatus.CANCELLED,
      req.user!.userId
    );
    ResponseUtil.success(res, updated, 'Campaign cancelled');
  } catch (error) {
    next(error);
  }
});

router.get('/:id/notifications', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const exists = await prisma.flashSaleCampaign.findUnique({ where: { id }, select: { id: true } });
    if (!exists) throw new AppError('Flash Sale campaign not found', 404);
    ResponseUtil.success(res, await campaignNotificationService.getHistory('FLASH_SALE', id));
  } catch (error) {
    next(error);
  }
});

router.get('/:id/notifications/:eventId/recipients', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = String(req.params.id);
    const eventId = String(req.params.eventId);
    const event = await prisma.campaignNotificationEvent.findFirst({ where: { id: eventId, flashSaleCampaignId: campaignId } });
    if (!event) throw new AppError('Campaign notification event not found', 404);
    const result = await campaignNotificationService.getRecipients(
      eventId,
      typeof req.query.status === 'string' ? req.query.status : undefined,
      Number(req.query.page || 1),
      Number(req.query.limit || 50),
    );
    ResponseUtil.success(res, result);
  } catch (error) {
    next(error);
  }
});

router.post('/:id/notifications/:eventId/retry', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = String(req.params.id);
    const eventId = String(req.params.eventId);
    const event = await prisma.campaignNotificationEvent.findFirst({ where: { id: eventId, flashSaleCampaignId: campaignId } });
    if (!event) throw new AppError('Campaign notification event not found', 404);
    const result = await campaignNotificationService.retryFailed(eventId, req.user!.userId);
    ResponseUtil.success(res, result, 'Failed campaign notifications have been queued for retry');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/flash-sales/:id/end — End campaign
router.post('/:id/end', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const updated = await flashSaleService.setCampaignStatus(
      id,
      FlashSaleStatus.ENDED,
      req.user!.userId
    );
    ResponseUtil.success(res, updated, 'Campaign ended');
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/admin/flash-sales/:id/submissions — View submissions queue
router.get('/:id/submissions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = String(req.params.id);
    const submissions = await prisma.flashSaleSellerSubmission.findMany({
      where: { campaignId },
      include: {
        product: { select: { id: true, nameAr: true, nameEn: true, price: true, sku: true } },
        variant: true,
        seller: {
          select: {
            id: true,
            stores: { select: { name: true }, take: 1 },
            user: { select: { firstName: true, lastName: true, email: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    ResponseUtil.success(res, submissions);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/flash-sales/submissions/:id/approve — Approve submission
router.post('/submissions/:id/approve', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const submissionId = String(req.params.id);
    const rawPrice = req.body.overridePrice ?? req.body.approvedPrice;
    const rawStock = req.body.overrideStock ?? req.body.approvedStock;
    const rawLimit = req.body.overrideLimit ?? req.body.approvedLimit;
    const { discountType } = req.body;

    const result = await flashSaleService.reviewSubmission(
      submissionId,
      'APPROVE',
      {
        overridePrice: rawPrice !== undefined ? parseNonNegativeMoney(rawPrice, 'Override price') : undefined,
        overrideStock: rawStock !== undefined ? parseInt(String(rawStock), 10) : undefined,
        overrideLimit: rawLimit !== undefined ? parseInt(String(rawLimit), 10) : undefined,
        discountType: discountType as FlashSaleDiscountType | undefined,
      },
      req.user!.userId
    );

    ResponseUtil.success(res, result, 'Submission approved and product added to campaign');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/admin/flash-sales/submissions/:id/reject — Reject submission
router.post('/submissions/:id/reject', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const submissionId = String(req.params.id);
    const rejectionReason = req.body.rejectionReason ?? req.body.reason;

    const result = await flashSaleService.reviewSubmission(
      submissionId,
      'REJECT',
      { rejectionReason: rejectionReason ? String(rejectionReason) : undefined },
      req.user!.userId
    );

    ResponseUtil.success(res, result, 'Submission rejected');
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/admin/flash-sales/:id/items/:itemId and /items/:itemId — Remove product from campaign
const handleDeleteItem = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = req.params.id ? String(req.params.id) : undefined;
    const itemId = String(req.params.itemId);
    let existing = await prisma.flashSaleItem.findUnique({
      where: { id: itemId },
      select: { id: true, campaignId: true },
    });
    if (!existing && campaignId) {
      existing = await prisma.flashSaleItem.findFirst({
        where: { campaignId, productId: itemId },
        select: { id: true, campaignId: true },
      });
    }
    if (!existing || (campaignId && existing.campaignId !== campaignId)) {
      throw new AppError('Flash sale item not found', 404, 'FLASH_SALE_ITEM_NOT_FOUND', undefined, {
        ar: 'المنتج غير موجود في هذه الحملة',
        en: 'Flash sale item not found',
      });
    }
    await prisma.flashSaleItem.delete({
      where: { id: existing.id },
    });
    await flashSaleService.invalidateCampaignCache(existing.campaignId);
    ResponseUtil.success(res, null, 'Product removed from campaign');
  } catch (error) {
    next(error);
  }
};
router.delete('/:id/items/:itemId', handleDeleteItem);
router.delete('/items/:itemId', handleDeleteItem);

// GET /api/v1/admin/flash-sales/:id/analytics — Campaign analytics
router.get('/:id/analytics', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = String(req.params.id);
    const analytics = await flashSaleService.getAdminCampaignAnalytics(campaignId);
    ResponseUtil.success(res, analytics);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/admin/flash-sales/:id/stock — Live stock monitor
router.get('/:id/stock', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = String(req.params.id);
    const items = await prisma.flashSaleItem.findMany({
      where: { campaignId },
      include: {
        product: { select: { id: true, nameAr: true, nameEn: true, price: true } },
        seller: { select: { id: true, user: { select: { firstName: true, lastName: true } } } },
      },
    });

    const stockMonitor = items.map((i) => {
      const remaining = i.allocatedStock - i.reservedStock - i.soldStock;
      const sellThrough = i.allocatedStock > 0 ? Math.round((i.soldStock / i.allocatedStock) * 100) : 0;
      return {
        id: i.id,
        productId: i.productId,
        productName: i.product.nameAr,
        sellerName: `${i.seller.user.firstName} ${i.seller.user.lastName}`,
        originalPrice: i.originalPrice,
        flashSalePrice: i.flashSalePrice,
        allocatedStock: i.allocatedStock,
        reservedStock: i.reservedStock,
        soldStock: i.soldStock,
        remainingStock: Math.max(0, remaining),
        sellThroughRate: sellThrough,
        status: i.status,
        isSoldOut: remaining <= 0 || i.status === FlashSaleItemStatus.SOLD_OUT,
      };
    });

    ResponseUtil.success(res, {
      campaignId,
      serverTime: new Date().toISOString(),
      items: stockMonitor,
    });
  } catch (error) {
    next(error);
  }
});

export const adminFlashSaleRoutes = router;

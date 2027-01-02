import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../../database/prisma';
import { config } from '../../../config';
import { authenticate, optionalAuth } from '../../../middleware/auth.middleware';
import { ResponseUtil } from '../../../utils/response.util';
import { AppError } from '../../../middleware/error.middleware';
import { VoucherService } from '../voucher.service';
import { VoucherClaimService } from '../services/voucher-claim.service';
import { VoucherCalculationService } from '../services/voucher-calculation.service';
import { VoucherRecommendationService } from '../services/voucher-recommendation.service';
import { VoucherValidationService } from '../services/voucher-validation.service';
import { TaxMath } from '../../tax/tax.math';
import { requireEmergencyModule } from '../../emergency-operations/emergency-operations.middleware';
import {
  CartEvaluationItem,
  VoucherErrorCode,
  VOUCHER_ERROR_MESSAGES,
} from '../voucher.types';

async function enrichEvaluationItems(rawItems: any[]): Promise<CartEvaluationItem[]> {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return [];
  const productIds = Array.from(
    new Set(rawItems.map((it) => String(it?.productId || '')).filter(Boolean))
  );
  const products =
    productIds.length > 0
      ? await prisma.product.findMany({
          where: { id: { in: productIds } },
          select: {
            id: true,
            storeId: true,
            categoryId: true,
            nameAr: true,
            nameEn: true,
            store: { select: { sellerId: true } },
          },
        })
      : [];
  const productMap = new Map(products.map((p) => [p.id, p]));

  return rawItems.map((it, idx) => {
    const prod = productMap.get(String(it?.productId || ''));
    const unitPrice = TaxMath.toNumber(it?.unitPrice ?? 0);
    const quantity = Math.max(1, parseInt(String(it?.quantity ?? 1), 10) || 1);
    const flashSaleUnitPrice =
      it?.flashSaleUnitPrice !== undefined && it?.flashSaleUnitPrice !== null
        ? TaxMath.toNumber(it.flashSaleUnitPrice)
        : null;
    const effectivePrice =
      Boolean(it?.isFlashSale) && flashSaleUnitPrice !== null
        ? flashSaleUnitPrice
        : unitPrice;
    const resolvedSellerId =
      prod?.store?.sellerId ||
      (it?.sellerId && it.sellerId !== 'seller' ? String(it.sellerId) : '');

    return {
      id: String(it?.id || it?.cartItemId || `${it?.productId || 'item'}_${idx}`),
      cartItemId: it?.cartItemId ? String(it.cartItemId) : undefined,
      productId: String(it?.productId || ''),
      variantId: it?.variantId ? String(it.variantId) : null,
      storeId: String(it?.storeId || prod?.storeId || ''),
      sellerId: resolvedSellerId,
      categoryId: it?.categoryId || prod?.categoryId || null,
      productNameAr: String(it?.productNameAr || prod?.nameAr || ''),
      productNameEn: String(it?.productNameEn || prod?.nameEn || ''),
      unitPrice,
      quantity,
      totalPrice: TaxMath.multiply(effectivePrice, quantity),
      isFlashSale: Boolean(it?.isFlashSale),
      flashSaleUnitPrice,
    };
  });
}

const router = Router();

// ==============================================================================
// 1. PUBLIC & DISCOVERY
// ==============================================================================

// GET /api/v1/vouchers — Voucher Center discovery
router.get('/', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const category = req.query.category as string | undefined;
    const customerId = (req as any).user?.userId;
    const vouchers = await VoucherService.getVoucherCenterVouchers({
      customerId,
      category,
    });
    ResponseUtil.success(res, vouchers);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/vouchers/available — Available vouchers to claim
router.get('/available', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const customerId = (req as any).user?.userId;
    const vouchers = await VoucherService.getVoucherCenterVouchers({
      customerId,
    });
    const available = vouchers.filter((v) => !v.isClaimed && !v.isDepleted);
    ResponseUtil.success(res, available);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/vouchers/product/:productId — Vouchers for a product
router.get('/product/:productId', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const productId = String(req.params.productId);
    const sellerId = req.query.sellerId as string | undefined;
    const customerId = (req as any).user?.userId;
    const vouchers = await VoucherService.getProductVouchers(productId, sellerId, customerId);
    ResponseUtil.success(res, vouchers);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/vouchers/store/:sellerId — Vouchers for a store
router.get('/store/:sellerId', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sellerId = String(req.params.sellerId);
    const customerId = (req as any).user?.userId;
    const vouchers = await VoucherService.getStoreVouchers(sellerId, customerId);
    ResponseUtil.success(res, vouchers);
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 2. AUTHENTICATED CUSTOMER ENDPOINTS
// ==============================================================================

// GET /api/v1/vouchers/my — My collected vouchers (MUST be before /:id)
router.get('/my', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tab = req.query.tab as string | undefined;
    const myVouchers = await VoucherClaimService.getCustomerVouchers(req.user!.userId, tab);
    ResponseUtil.success(res, myVouchers);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/vouchers/:id — Voucher details
router.get('/:id', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const voucher = await prisma.voucher.findUnique({
      where: { id: String(req.params.id) },
      include: {
        seller: { include: { stores: true } },
        products: { include: { product: true } },
        categories: { include: { category: true } },
      },
    });
    if (!voucher) throw new AppError('القسيمة غير موجودة', 404);
    ResponseUtil.success(res, voucher);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/vouchers/:id/claim — Collect a voucher
router.post('/:id/claim', authenticate, requireEmergencyModule('PROMOTIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { claimSource } = req.body;
    const claimed = await VoucherClaimService.claimVoucher({
      voucherId: String(req.params.id),
      customerId: req.user!.userId,
      claimSource,
    });
    ResponseUtil.success(res, claimed, 'تم استلام القسيمة بنجاح وإضافتها إلى قسائمك');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/vouchers/validate — Validate a voucher code
router.post('/validate', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { code, items } = req.body;
    if (!code) throw new AppError('رمز القسيمة مطلوب', 400);

    const customerId = (req as any).user?.userId;
    const enrichedItems = Array.isArray(items) && items.length > 0
      ? await enrichEvaluationItems(items)
      : undefined;
    const voucher = await VoucherService.validateCode(code, customerId, enrichedItems);
    ResponseUtil.success(res, voucher, 'القسيمة صالحة للاستخدام');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/vouchers/calculate — Calculate discounts for cart
router.post('/calculate', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      voucherCodes = [],
      shippingFee = 0,
      items = [],
      currency = config.marketplace.currency || 'YER',
    } = req.body;
    const customerId = (req as any).user?.userId;
    const enrichedItems = await enrichEvaluationItems(items);

    const requestedCodes: string[] = Array.isArray(voucherCodes)
      ? Array.from(
          new Set(
            voucherCodes
              .map((c: unknown) => String(c ?? '').trim())
              .filter((c: string) => c.length > 0)
          )
        )
      : [];

    const normalizedPairs = requestedCodes.map((raw) => ({
      raw,
      normalized: VoucherValidationService.normalizeCode(raw),
    }));
    const uniqueNormalized = Array.from(
      new Set(normalizedPairs.map((p) => p.normalized).filter(Boolean))
    );

    const vouchers =
      uniqueNormalized.length > 0
        ? await prisma.voucher.findMany({
            where: {
              normalizedCode: { in: uniqueNormalized },
            },
            include: {
              products: true,
              categories: true,
              seller: { include: { stores: { select: { id: true, name: true, logo: true } } } },
            },
          })
        : [];

    const foundNormalizedSet = new Set(vouchers.map((v) => v.normalizedCode));
    const missingRejected = normalizedPairs
      .filter((p) => !foundNormalizedSet.has(p.normalized))
      .map((p) => {
        const meta = VOUCHER_ERROR_MESSAGES[VoucherErrorCode.VOUCHER_NOT_FOUND];
        return {
          code: p.raw.toUpperCase(),
          reasonCode: VoucherErrorCode.VOUCHER_NOT_FOUND,
          reasonAr: meta.ar,
          reasonEn: meta.en,
        };
      });

    const result = await VoucherCalculationService.calculateCartDiscounts({
      customerId,
      items: enrichedItems,
      shippingFee: Math.max(0, TaxMath.toNumber(shippingFee ?? 0)),
      vouchers,
      currency,
    });

    if (missingRejected.length > 0) {
      result.rejectedVouchers = [...missingRejected, ...result.rejectedVouchers];
    }

    ResponseUtil.success(res, result);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/vouchers/recommend-best — Automatic best voucher engine
router.post('/recommend-best', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      items = [],
      shippingFee = 0,
      currency = config.marketplace.currency || 'YER',
    } = req.body;
    const customerId = (req as any).user?.userId;
    const enrichedItems = await enrichEvaluationItems(items);

    const result = await VoucherRecommendationService.recommendBestVouchers({
      customerId,
      items: enrichedItems,
      shippingFee: Math.max(0, TaxMath.toNumber(shippingFee ?? 0)),
      currency,
    });

    ResponseUtil.success(res, result);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/vouchers/apply — Apply voucher to user's cart
router.post('/apply', authenticate, requireEmergencyModule('PROMOTIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { code } = req.body;
    if (!code) throw new AppError('رمز القسيمة مطلوب', 400);

    const voucher = await VoucherService.validateCode(code, req.user!.userId);

    const cart = await prisma.cart.findUnique({
      where: { userId: req.user!.userId },
    });
    if (!cart) throw new AppError('السلة غير موجودة', 404);

    // Add code to appliedVouchers list
    const existing = cart.appliedVouchers ? cart.appliedVouchers.split(',').map((c) => c.trim()) : [];
    if (!existing.includes(voucher.code)) {
      existing.push(voucher.code);
    }

    await prisma.cart.update({
      where: { id: cart.id },
      data: {
        couponCode: voucher.code,
        appliedVouchers: existing.join(','),
      },
    });

    ResponseUtil.success(res, { appliedVouchers: existing }, 'تم تطبيق القسيمة على السلة');
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/vouchers/remove — Remove voucher from cart
router.delete('/remove', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { code } = req.body;
    const cart = await prisma.cart.findUnique({
      where: { userId: req.user!.userId },
    });
    if (!cart) throw new AppError('السلة غير موجودة', 404);

    let updatedList: string[] = [];
    if (cart.appliedVouchers) {
      const existing = cart.appliedVouchers.split(',').map((c) => c.trim());
      updatedList = code ? existing.filter((c) => c !== code.trim()) : [];
    }

    await prisma.cart.update({
      where: { id: cart.id },
      data: {
        couponCode: updatedList.length > 0 ? updatedList[0] : null,
        appliedVouchers: updatedList.length > 0 ? updatedList.join(',') : null,
      },
    });

    ResponseUtil.success(res, { appliedVouchers: updatedList }, 'تمت إزالة القسيمة من السلة');
  } catch (error) {
    next(error);
  }
});

export const customerVoucherRoutes = router;

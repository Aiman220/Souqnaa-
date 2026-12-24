import { Router, Request, Response, NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { authenticate } from '../../middleware/auth.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { AppError } from '../../middleware/error.middleware';
import { TaxEngine } from '../tax/tax.service';
import { SellerFinancialRiskService } from '../commission/seller-financial-risk.service';
import { CartAbandonmentJob } from '../../services/jobs/cart-abandonment.job';
import { cartAbandonmentService } from './abandonment/cart-abandonment.service';
import { FlashSaleService } from '../flash-sales/flash-sale.service';
import { campaignPricingService } from '../promotions/services/campaign-pricing.service';
import { deliveryServiceabilityService } from '../../services/delivery/delivery-serviceability.service';
import { RemoteConfigService } from '../remote-config/remote-config.service';
import { MoneyUtil } from '../../utils/money.util';
import { TaxMath } from '../tax/tax.math';
import { eventCollectorService } from '../recommendations/services/event-collector.service';
import { RecommendationEventType } from '../recommendations/types/recommendation.types';

const router = Router();
router.use(authenticate);

// GET /api/v1/cart — Multi-vendor grouped cart
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    let cart = await prisma.cart.findUnique({
      where: { userId: req.user!.userId },
      include: {
        items: {
          include: {
            product: {
              include: {
                store: {
                  select: {
                    id: true,
                    sellerId: true,
                    name: true,
                    slug: true,
                    logo: true,
                    latitude: true,
                    longitude: true,
                    isActive: true,
                    isVerified: true,
                    cashOnDeliveryEnabled: true,
                    createdAt: true,
                  },
                },
                images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }], take: 5 },
              },
            },

            variant: true,
          },
        },
      },
    });

    if (!cart) {
      cart = await prisma.cart.create({
        data: { userId: req.user!.userId },
        include: { items: { include: { product: { include: { store: true, images: true } }, variant: true } } },
      });
    }

    // Revalidate and Group items by store for multi-vendor checkout
    const storeMap: Record<string, { store: any; items: any[]; subtotal: number }> = {};
    const now = new Date();

    // Batch resolve any active flash sale reservations to eliminate N+1 queries
    const flashSaleReservationIds = cart.items
      .filter((i) => i.isFlashSale && i.flashSaleReservationId)
      .map((i) => i.flashSaleReservationId!)
      .filter(Boolean);

    const reservationMap = new Map<string, any>();
    if (flashSaleReservationIds.length > 0) {
      const reservations = await prisma.flashSaleReservation.findMany({
        where: { id: { in: flashSaleReservationIds } },
        include: { flashSaleItem: true },
      });
      for (const r of reservations) {
        reservationMap.set(r.id, r);
      }
    }

    // Batch resolve active CampaignProduct offers to eliminate N+1 queries
    const campaignPricingMap = await campaignPricingService.resolveActiveOffersForProducts(
      cart.items.map((i) => ({
        id: i.product.id,
        price: i.product.price,
        variants: i.variant ? [{ id: i.variant.id, price: i.variant.price }] : [],
      })),
      { now }
    );
    const resolvedCartCampaignOfferMap = new Map<string, any>();

    let subtotal = 0;
    for (const item of cart.items) {
      const storeId = item.product.storeId;
      const basePrice = item.variant?.price ?? item.product.price;
      let unitPrice: any = basePrice;
      let compareAtPrice: any = item.variant?.compareAtPrice ?? item.product.compareAtPrice ?? null;
      let isFlashSaleActive = false;
      let reservationExpired = false;
      let activeCampaignOffer: any = null;

      // Flash Sale revalidation from batch cache
      if (item.isFlashSale && item.flashSaleReservationId) {
        const resRecord = reservationMap.get(item.flashSaleReservationId);

        if (
          resRecord &&
          resRecord.status === 'RESERVED' &&
          resRecord.expiresAt > now &&
          resRecord.flashSaleItem.status === 'ACTIVE'
        ) {
          unitPrice = item.flashSaleUnitPrice ?? resRecord.unitPrice;
          isFlashSaleActive = true;
        } else {
          reservationExpired = true;
          // Clean up expired flash sale reference asynchronously without blocking
          prisma.cartItem.update({
            where: { id: item.id },
            data: {
              isFlashSale: false,
              flashSaleReservationId: null,
              flashSaleItemId: null,
            },
          }).catch(console.error);
        }
      }

      if (!isFlashSaleActive) {
        const prodCampaignPricing = campaignPricingMap.get(item.product.id);
        const candidateOffer = item.variant?.id
          ? (prodCampaignPricing?.variantOffers.get(item.variant.id) ?? null)
          : (prodCampaignPricing?.productOffer ?? null);
        if (
          candidateOffer &&
          candidateOffer.availableStock >= item.quantity &&
          (candidateOffer.purchaseLimit <= 0 || item.quantity <= candidateOffer.purchaseLimit)
        ) {
          unitPrice = candidateOffer.campaignPrice;
          compareAtPrice = candidateOffer.originalPrice;
          activeCampaignOffer = candidateOffer;
          resolvedCartCampaignOfferMap.set(item.id, candidateOffer);
        }
      }

      const itemTotal = MoneyUtil.multiply(unitPrice, item.quantity);
      subtotal = MoneyUtil.add(subtotal, itemTotal);

      if (!storeMap[storeId]) {
        storeMap[storeId] = {
          store: item.product.store,
          items: [],
          subtotal: 0,
        };
      }

      const primaryImage =
        item.variant?.image ??
        item.product?.images?.find((img: any) => img.isPrimary)?.url ??
        item.product?.images?.[0]?.url ??
        null;

      const isItemDigital = item.product?.fulfillmentType === 'DIGITAL' ||
        Boolean(item.product?.digitalDeliveryType) ||
        Boolean((item.product as any)?.digitalFileUrl);

      storeMap[storeId].items.push({
        ...item,
        fulfillmentType: isItemDigital ? 'DIGITAL' : (item.product?.fulfillmentType || 'PHYSICAL'),
        digitalDeliveryType: item.product?.digitalDeliveryType || null,
        isDigital: isItemDigital,
        variantName: item.variant?.nameAr || item.variant?.nameEn || null,
        variantNameAr: item.variant?.nameAr || null,
        variantNameEn: item.variant?.nameEn || null,
        variantSku: item.variant?.sku || null,
        image: primaryImage,
        sellingUnit: item.product?.sellingUnit || 'PIECE',
        unitDimensionsJson: item.product?.unitDimensionsJson || null,
        unitPrice: TaxMath.toNumber(unitPrice),
        compareAtPrice: compareAtPrice != null ? TaxMath.toNumber(compareAtPrice) : null,
        originalPrice: activeCampaignOffer ? activeCampaignOffer.originalPrice : TaxMath.toNumber(basePrice),
        discountPercent: activeCampaignOffer ? activeCampaignOffer.discountPercent : null,
        isCampaignOffer: Boolean(activeCampaignOffer),
        campaignProductId: activeCampaignOffer?.campaignProductId ?? null,
        campaignId: activeCampaignOffer?.campaignId ?? null,
        campaignName: activeCampaignOffer?.campaignName ?? null,
        campaignEndsAt: activeCampaignOffer?.campaignEndAt ?? null,
        campaignAvailableStock: activeCampaignOffer?.availableStock ?? null,
        campaignPurchaseLimit: activeCampaignOffer?.purchaseLimit ?? null,
        itemTotal,
        isFlashSale: isFlashSaleActive,
        reservationExpired,
        reservationExpiresAt: isFlashSaleActive ? item.reservationExpiresAt : null,
      });
      storeMap[storeId].subtotal = MoneyUtil.add(storeMap[storeId].subtotal, itemTotal);
    }

    const stores = Object.values(storeMap);

    // Calculate authoritative tax preview for cart
    const taxCalculationItems = cart.items.map((ci) => {
      let unitPrice: any = ci.variant?.price ?? ci.product.price;
      if (ci.isFlashSale && ci.flashSaleUnitPrice) {
        unitPrice = ci.flashSaleUnitPrice;
      } else {
        const campaignOffer = resolvedCartCampaignOfferMap.get(ci.id);
        if (campaignOffer) {
          unitPrice = campaignOffer.campaignPrice;
        }
      }
      return {
        id: ci.id,
        productId: ci.productId,
        variantId: ci.variantId || null,
        sellerId: ci.product.store?.sellerId || '',
        categoryId: ci.product.categoryId || null,
        productNameAr: ci.product.nameAr,
        productNameEn: ci.product.nameEn,
        unitPrice: TaxMath.toNumber(unitPrice),
        quantity: ci.quantity,
      };
    });

    const sellerIds = Array.from(new Set(stores.map((s: any) => s.store.sellerId).filter(Boolean)));

    // Run tax calculation, COD risk evaluation, and feature flag resolution concurrently
    const [taxResult, codEval, isCityDiscoveryActive] = await Promise.all([
      TaxEngine.calculateCartTax({
        items: taxCalculationItems,
        customerId: req.user!.userId,
      }),
      SellerFinancialRiskService.evaluateCodEligibility({
        sellerIds,
        customerId: req.user!.userId,
      }),
      RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
        userId: req.user!.userId,
      }),
    ]);

    let destination: any = null;
    let allStoresDeliverable = true;

    if (isCityDiscoveryActive) {
      destination = await deliveryServiceabilityService.resolveCustomerDestination(req);
      if (destination && stores.length > 0) {
        await Promise.all(
          stores.map(async (s: any) => {
            const isStoreDigitalOnly = s.items.length > 0 && s.items.every((it: any) =>
              it.fulfillmentType === 'DIGITAL' || it.isDigital === true || it.product?.fulfillmentType === 'DIGITAL' || Boolean(it.product?.digitalDeliveryType)
            );
            if (isStoreDigitalOnly) {
              s.isDeliverable = true;
              s.deliveryReason = 'DIGITAL_FULFILLMENT';
              s.deliveryReasonAr = 'تسليم رقمي فوري لجميع المدن والمحافظات';
              return;
            }
            const evalRes = await deliveryServiceabilityService.evaluateStoreServiceability(s.store, destination);
            s.isDeliverable = evalRes.isDeliverable;
            s.deliveryReason = evalRes.reason;
            s.deliveryReasonAr = evalRes.reasonAr;
            if (!evalRes.isDeliverable) allStoresDeliverable = false;
          })
        );
      }
    }

    const isCartDigitalOnly = cart.items.length > 0 && cart.items.every((it: any) =>
      it.product?.fulfillmentType === 'DIGITAL' || Boolean(it.product?.digitalDeliveryType)
    );
    if (isCartDigitalOnly) {
      allStoresDeliverable = true;
    }

    ResponseUtil.success(res, {
      cartId: cart.id,
      isDeliverable: allStoresDeliverable,
      destinationCity: destination?.cityName,
      stores,
      itemCount: cart.items.reduce((acc, i) => acc + i.quantity, 0),
      subtotal,
      couponCode: cart.couponCode,
      taxAmount: taxResult.totalTax,
      taxableSubtotal: taxResult.taxableSubtotal,
      taxSummary: taxResult.tax,
      estimatedTotal: taxResult.grandTotal,
      isCodAvailable: codEval.isCodAvailable,
      codReason: codEval.reason,
      customerCodEligibility: codEval.customerCodEligibility,
    });

    // Notify Cart Abandonment Engine of cart activity
    cartAbandonmentService.onCartOpened(req.user!.userId).catch(console.error);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/cart/items — Add item to cart
router.post('/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      productId,
      variantId,
      quantity = 1,
      isFlashSale = false,
      flashSaleItemId,
      flashSaleReservationId,
    } = req.body;

    const reqQty = parseInt(String(quantity), 10) || 1;

    // Validate product and stock with selective fields (avoids heavy full row and text overhead)
    const product = await prisma.product.findUnique({
      where: { id: productId },
      select: {
        id: true,
        price: true,
        storeId: true,
        isActive: true,
        inventory: {
          select: { quantity: true, reserved: true },
        },
        variants: variantId
          ? {
              where: { id: variantId },
              select: { id: true, price: true, stockQuantity: true },
            }
          : {
              select: { id: true, price: true, stockQuantity: true },
            },
      },
    });
    if (!product || !product.isActive) {
      throw new AppError('المنتج غير موجود أو غير متاح حالياً', 404);
    }

    const variant = variantId ? product.variants.find(v => v.id === variantId) : null;
    const availableStock = variant
      ? variant.stockQuantity
      : (product.inventory ? Math.max(0, product.inventory.quantity - (product.inventory.reserved || 0)) : 0);

    if (!isFlashSale && !flashSaleItemId && !flashSaleReservationId && availableStock <= 0) {
      throw new AppError('عذراً، هذا المنتج نفد من المخزون', 400);
    }

    // Fast cart lookup or creation with minimal projection
    const cart = await prisma.cart.upsert({
      where: { userId: req.user!.userId },
      create: { userId: req.user!.userId },
      update: {},
      select: { id: true },
    });

    let validFlashSale = false;
    let unitPriceFlashSale: Prisma.Decimal | null = null;
    let expiresAtFlashSale: Date | null = null;
    let resolvedFlashSaleItemId = flashSaleItemId ? String(flashSaleItemId) : null;
    let resolvedReservationId = flashSaleReservationId ? String(flashSaleReservationId) : null;

    if (isFlashSale && flashSaleReservationId && flashSaleItemId) {
      const resRecord = await prisma.flashSaleReservation.findUnique({
        where: { id: String(flashSaleReservationId) },
        include: { flashSaleItem: true },
      });

      if (
        resRecord &&
        resRecord.customerId === req.user!.userId &&
        resRecord.flashSaleItemId === flashSaleItemId &&
        resRecord.status === 'RESERVED' &&
        resRecord.expiresAt > new Date()
      ) {
        validFlashSale = true;
        unitPriceFlashSale = resRecord.unitPrice;
        expiresAtFlashSale = resRecord.expiresAt;
        resolvedReservationId = resRecord.id;
        resolvedFlashSaleItemId = resRecord.flashSaleItemId;
      }
    }

    // Anti-overselling auto-reservation fallback: if flash sale requested or product in flash sale without active reservation
    if ((isFlashSale || flashSaleItemId) && !validFlashSale) {
      const now = new Date();
      let targetFlashItem = null;

      if (resolvedFlashSaleItemId) {
        targetFlashItem = await prisma.flashSaleItem.findFirst({
          where: {
            id: resolvedFlashSaleItemId,
            status: 'ACTIVE',
            campaign: {
              status: 'ACTIVE',
              startAt: { lte: now },
              endAt: { gte: now },
            },
          },
        });
      } else {
        targetFlashItem = await prisma.flashSaleItem.findFirst({
          where: {
            productId,
            variantId: variantId || null,
            status: 'ACTIVE',
            campaign: {
              status: 'ACTIVE',
              startAt: { lte: now },
              endAt: { gte: now },
            },
          },
        });
      }

      if (targetFlashItem) {
        try {
          const autoReservation = await FlashSaleService.getInstance().reserveStock({
            flashSaleItemId: targetFlashItem.id,
            customerId: req.user!.userId,
            quantity: reqQty,
            cartId: cart.id,
          });

          validFlashSale = true;
          resolvedFlashSaleItemId = targetFlashItem.id;
          resolvedReservationId = autoReservation.id;
          unitPriceFlashSale = autoReservation.unitPrice;
          expiresAtFlashSale = autoReservation.expiresAt;
        } catch (resErr: any) {
          if (resErr?.code === 'FLASH_SALE_STOCK_UNAVAILABLE' || resErr?.message?.includes('unavailable')) {
            throw new AppError('عذراً، نفدت كمية العرض الخاطف المتوفرة لهذا المنتج', 400);
          }
          if (resErr?.code === 'FLASH_SALE_CUSTOMER_LIMIT_REACHED' || resErr?.message?.includes('limit')) {
            throw new AppError('عذراً، لقد تجاوزت الحد الأقصى المسموح لشرائه من هذا العرض الخاطف', 400);
          }
          throw resErr;
        }
      } else if (isFlashSale || flashSaleItemId) {
        throw new AppError('عذراً، انتهى العرض الخاطف لهذا المنتج أو غير متاح حالياً', 400);
      }
    }

    const existing = await prisma.cartItem.findFirst({
      where: {
        cartId: cart.id,
        productId,
        variantId: variantId || null,
      },
      select: { id: true, quantity: true },
    });

    const targetQuantity = existing ? existing.quantity + reqQty : reqQty;
    if (!validFlashSale && availableStock !== null && availableStock !== undefined && targetQuantity > availableStock) {
      throw new AppError(`عذراً، لا يمكن إضافة أكثر من ${availableStock} قطع المتوفرة في المخزون`, 400);
    }

    let item;
    if (existing) {
      item = await prisma.cartItem.update({
        where: { id: existing.id },
        data: {
          quantity: targetQuantity,
          isFlashSale: validFlashSale,
          flashSaleItemId: validFlashSale ? resolvedFlashSaleItemId : null,
          flashSaleReservationId: validFlashSale ? resolvedReservationId : null,
          flashSaleUnitPrice: validFlashSale ? unitPriceFlashSale : null,
          reservationExpiresAt: validFlashSale ? expiresAtFlashSale : null,
        },
      });
    } else {
      item = await prisma.cartItem.create({
        data: {
          cartId: cart.id,
          productId,
          variantId: variantId || null,
          quantity: targetQuantity,
          isFlashSale: validFlashSale,
          flashSaleItemId: validFlashSale ? resolvedFlashSaleItemId : null,
          flashSaleReservationId: validFlashSale ? resolvedReservationId : null,
          flashSaleUnitPrice: validFlashSale ? unitPriceFlashSale : null,
          reservationExpiresAt: validFlashSale ? expiresAtFlashSale : null,
        },
      });
    }

    // Fast aggregate for updated itemCount without requiring expensive full multi-vendor recalculation
    const cartAggregate = await prisma.cartItem.aggregate({
      where: { cartId: cart.id },
      _sum: { quantity: true },
    });

    const totalItemCount = cartAggregate._sum.quantity ?? targetQuantity;

    // Notify Cart Abandonment Engine of cart update asynchronously
    CartAbandonmentJob.onCartUpdated(cart.id, req.user!.userId).catch(console.error);

    // Record authoritative ADD_TO_CART event for recommendations (non-blocking)
    eventCollectorService
      .recordServerEvent({
        userId: req.user!.userId,
        sessionId: (req.headers['x-session-id'] as string) || `user_${req.user!.userId}`,
        eventType: RecommendationEventType.ADD_TO_CART,
        productId,
        metadata: { quantity: targetQuantity, source: 'cart_api' },
      })
      .catch(() => {});

    ResponseUtil.success(
      res,
      {
        item,
        cartId: cart.id,
        itemCount: totalItemCount,
      },
      'Item added to cart'
    );
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/cart/items/:id — Update quantity
router.put('/items/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const { quantity } = req.body;
    const qty = parseInt(String(quantity), 10);

    if (qty <= 0) {
      const itemRecord = await prisma.cartItem.findUnique({
        where: { id },
        select: { cartId: true, flashSaleReservationId: true },
      });
      if (itemRecord?.flashSaleReservationId) {
        await FlashSaleService.getInstance()
          .releaseReservation(itemRecord.flashSaleReservationId, req.user!.userId, 'CART_REMOVED')
          .catch(console.error);
      }
      await prisma.cartItem.delete({ where: { id } });
      if (itemRecord) {
        CartAbandonmentJob.onCartUpdated(itemRecord.cartId, req.user!.userId).catch(console.error);
      }
      return ResponseUtil.success(res, null, 'Item removed from cart');
    }

    const cartItem = await prisma.cartItem.findUnique({
      where: { id },
      select: {
        id: true,
        cartId: true,
        variantId: true,
        product: {
          select: {
            id: true,
            inventory: { select: { quantity: true, reserved: true } },
          },
        },
        variant: {
          select: {
            id: true,
            stockQuantity: true,
          },
        },
      },
    });

    if (!cartItem) {
      throw new AppError('عنصر السلة غير موجود', 404);
    }

    const availableStock = cartItem.variant
      ? cartItem.variant.stockQuantity
      : (cartItem.product.inventory ? Math.max(0, cartItem.product.inventory.quantity - (cartItem.product.inventory.reserved || 0)) : 0);

    if (availableStock <= 0) {
      throw new AppError('عذراً، هذا المنتج نفد من المخزون', 400);
    }
    if (qty > availableStock) {
      throw new AppError(`عذراً، الكمية المتاحة في المخزون هي ${availableStock} فقط`, 400);
    }

    const item = await prisma.cartItem.update({
      where: { id },
      data: { quantity: qty },
    });

    const cartAggregate = await prisma.cartItem.aggregate({
      where: { cartId: cartItem.cartId },
      _sum: { quantity: true },
    });

    // Notify Cart Abandonment Engine of cart update asynchronously
    CartAbandonmentJob.onCartUpdated(cartItem.cartId, req.user!.userId).catch(console.error);

    ResponseUtil.success(
      res,
      {
        item,
        cartId: cartItem.cartId,
        itemCount: cartAggregate._sum.quantity ?? qty,
      },
      'Cart updated'
    );
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/cart/items/:id — Remove item
router.delete('/items/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const itemRecord = await prisma.cartItem.findUnique({
      where: { id },
      select: { cartId: true, productId: true, flashSaleReservationId: true },
    });

    if (itemRecord?.flashSaleReservationId) {
      await FlashSaleService.getInstance()
        .releaseReservation(itemRecord.flashSaleReservationId, req.user!.userId, 'CART_REMOVED')
        .catch(console.error);
    }

    await prisma.cartItem.delete({ where: { id } });

    if (itemRecord) {
      CartAbandonmentJob.onCartUpdated(itemRecord.cartId, req.user!.userId).catch(console.error);
      eventCollectorService
        .recordServerEvent({
          userId: req.user!.userId,
          sessionId: (req.headers['x-session-id'] as string) || `user_${req.user!.userId}`,
          eventType: RecommendationEventType.REMOVE_FROM_CART,
          productId: itemRecord.productId,
          metadata: { source: 'cart_api' },
        })
        .catch(() => {});
    }

    ResponseUtil.success(res, null, 'Item removed from cart');
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/cart/clear — Clear cart
router.delete('/clear', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const cart = await prisma.cart.findUnique({ where: { userId: req.user!.userId } });
    if (cart) {
      await prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
      await cartAbandonmentService.onCartCleared(req.user!.userId).catch(console.error);
    }
    ResponseUtil.success(res, null, 'Cart cleared');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/cart/coupon — Apply coupon
router.post('/coupon', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { code } = req.body;
    const coupon = await prisma.coupon.findUnique({
      where: { code: code.toUpperCase() },
    });

    if (!coupon || !coupon.isActive || coupon.validUntil < new Date()) {
      throw new AppError('Invalid or expired coupon code', 400);
    }

    await prisma.cart.update({
      where: { userId: req.user!.userId },
      data: { couponCode: coupon.code },
    });

    ResponseUtil.success(res, {
      code: coupon.code,
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
    }, 'Coupon applied successfully');
  } catch (error) {
    next(error);
  }
});

export const cartRoutes = router;

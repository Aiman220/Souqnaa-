import { Router, Request, Response, NextFunction } from 'express';
import { config } from '../../config';
import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { authenticate } from '../../middleware/auth.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { UrlSecurityUtil } from '../../utils/url-security.util';
import { AppError } from '../../middleware/error.middleware';
import { checkoutLimiter } from '../../middleware/rate-limiter.middleware';
import {
  Prisma,
  OrderStatus,
  SellerOrderStatus,
  PaymentMethodType,
  PaymentStatus,
  DisputeStatus,
  CancellationRequestStatus,
  ReturnRequestStatus,
  RefundStatus,
  RefundActorType,
  NotificationType,
} from '@prisma/client';
import { OrderStateMachine } from './order.state-machine';
import { SocketService } from '../../services/websocket/socket.service';
import { deliveryQuoteService } from '../../services/delivery/delivery-quote.service';
import { allocateMultiSellerDeliveryFees } from '../../services/delivery/delivery-fee.service';
import { interGovernorateTrackingService } from '../../services/delivery/inter-governorate-tracking.service';
import { supportedAreasService } from '../locations/supported-areas.service';
import { RemoteConfigService } from '../remote-config/remote-config.service';
import { deliverySlotService } from '../../services/delivery/delivery-slot.service';
import { flashSaleService } from '../flash-sales/flash-sale.service';
import { eventCollectorService } from '../recommendations/services/event-collector.service';
import { RecommendationEventType } from '../recommendations/types/recommendation.types';
import { campaignPricingService, ActiveCampaignItemOffer } from '../promotions/services/campaign-pricing.service';
import { VoucherCalculationService } from '../vouchers/services/voucher-calculation.service';
import { VoucherRedemptionService } from '../vouchers/services/voucher-redemption.service';
import { VoucherFundingService } from '../vouchers/services/voucher-funding.service';
import { CartEvaluationItem } from '../vouchers/voucher.types';
import { CustomerWalletService } from '../wallet/customer-wallet.service';
import { OrderNumberService } from '../../services/orders/order-number.service';
import { OrderInvoiceService } from '../../services/orders/order-invoice.service';
import { RewardsLedgerService } from '../rewards/services/rewards-ledger.service';
import { RewardsConfigService } from '../rewards/services/rewards-config.service';
import { TaxEngine } from '../tax/tax.service';
import { TaxMath } from '../tax/tax.math';
import { RewardTxType, RewardTxSource } from '../rewards/rewards.types';
import { remoteConfigService } from '../remote-config/remote-config.service';
import { SellerFinancialRiskService } from '../commission/seller-financial-risk.service';
import { notificationEventBus } from '../notifications/services/event-bus';
import { notificationDispatcher } from '../notifications/services/notification-dispatcher';
import { NotificationEventFactory } from '../notifications/events/domain-events';
import { FirstOrderFreeShippingEligibilityService } from '../promotions/services/first-order-eligibility.service';
import { FirstOrderPromotionReservationService } from '../promotions/services/first-order-reservation.service';
import { FirstOrderShippingCalculation } from '../promotions/first-order-shipping.types';
import { UniversalShippingPromotionService } from '../promotions/services/universal-shipping-promotion.service';
import { ShippingPromotionReservationEngine } from '../promotions/services/shipping-promotion-reservation.engine';
import { digitalFulfillmentService } from '../../services/digital/digital-fulfillment.service';
import { ShippingFundingBreakdown } from '../promotions/universal-shipping-promotion.types';
import { CartAbandonmentJob } from '../../services/jobs/cart-abandonment.job';
import {
  assertEmergencyModuleOperational,
  requireEmergencyModule,
} from '../emergency-operations/emergency-operations.middleware';

const router = Router();
router.use(authenticate);

// ==============================================================================
// 0. GET AUTHORITATIVE CHECKOUT PAYMENT METHODS (GET /api/v1/orders/checkout-payment-methods)
// ==============================================================================
router.get('/checkout-payment-methods', requireEmergencyModule('CHECKOUT'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const evaluationContext = { userId: req.user!.userId };
    const { sellerId, productId } = req.query;

    const sellerIds = new Set<string>();
    if (sellerId) {
      sellerIds.add(String(sellerId));
    } else if (productId) {
      const prod = await prisma.product.findUnique({
        where: { id: String(productId) },
        include: { store: { select: { sellerId: true } } },
      });
      if (prod?.store?.sellerId) sellerIds.add(prod.store.sellerId);
    } else {
      const cart = await prisma.cart.findUnique({
        where: { userId: req.user!.userId },
        include: {
          items: {
            include: {
              product: {
                include: {
                  store: { select: { id: true, sellerId: true, isActive: true } },
                },
              },
            },
          },
        },
      });

      if (cart?.items) {
        for (const item of cart.items) {
          const sId = item.product.store?.sellerId;
          if (sId) sellerIds.add(sId);
        }
      }
    }

    const isWalletsActive = await remoteConfigService.isFeatureActive('electronic_wallet_providers', evaluationContext);

    // Evaluate authoritative COD eligibility across all sellers in cart
    const codEval = await SellerFinancialRiskService.evaluateCodEligibility({
      sellerIds: Array.from(sellerIds),
      customerId: req.user!.userId,
    });

    const methods: Array<{
      code: string;
      nameAr: string;
      nameEn: string;
      isAvailable: boolean;
      badge?: string;
      reason?: string;
    }> = [
        {
          code: 'SOUQNAAPAY',
          nameAr: 'محفظة سوقناا باي (SOUQNApay)',
          nameEn: 'SOUQNApay Wallet',
          isAvailable: true,
          badge: 'دفع فوري ⚡',
        },
        {
          code: 'YEMENI_WALLET',
          nameAr: 'المحافظ الإلكترونية اليمنية (حاسب، جوالي، ون كاش...)',
          nameEn: 'Yemeni Electronic Wallets',
          isAvailable: isWalletsActive,
          badge: 'تحويل مباشر 🏦',
          reason: isWalletsActive ? undefined : 'خدمة المحافظ الإلكترونية معطلة مؤقتاً',
        },
        {
          code: 'COD',
          nameAr: 'الدفع عند الاستلام (COD)',
          nameEn: 'Cash on Delivery',
          isAvailable: codEval.isCodAvailable,
          badge: 'كاش 💵',
          reason: codEval.reason,
        },
      ];

    ResponseUtil.success(res, {
      paymentMethods: methods,
      isCodAvailable: codEval.isCodAvailable,
      codReason: codEval.reason,
      sellerStatus: codEval.sellerStatus,
      customerCodEligibility: codEval.customerCodEligibility,
    });
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 1. CREATE MULTI-VENDOR ORDER (POST /api/v1/orders)
// ==============================================================================
router.post('/', checkoutLimiter, async (req: Request, res: Response, next: NextFunction) => {
  let universalReservationId: string | null = null;
  let firstOrderReservationId: string | null = null;
  let autoCreatedBuyNowReservationId: string | null = null;
  try {
    await assertEmergencyModuleOperational('CHECKOUT');
    await assertEmergencyModuleOperational('NEW_ORDER_PLACEMENT');
    const {
      addressId,
      deliveryMethodCode = 'standard',
      destinationAreaId,
      deliveryScheduleType = 'ASAP',
      deliveryDate,
      deliveryTimeSlotId,
      paymentMethod = 'CASH_ON_DELIVERY',
      notes,
      voucherCodes: rawVoucherCodes,
      walletProvider,
      walletSenderNumber,
      walletTransactionRef,
      walletReceiptUrl,
      // SOUQNAA Coins Integration
      useCoins = false,
      coinsToUse,
      coinsUsed,
      coinReservationId,
      coinQuoteId,
      // Purchase Mode & Cart Isolation
      purchaseMode = 'CART_CHECKOUT',
      buyNowItem,
      selectedCartItemIds,
      // Optional quote parity snapshot fields from client
      expectedDeliveryFee,
      quotedDeliveryFee,
      quotedTotalDeliveryFee,
      expectedDestinationAreaId,
      expectedDeliveryMethodCode,
      expectedConfigVersion,
      expectedQuoteExpiresAt,
      expectedDeliveryContext,
    } = req.body;

    // Check Idempotency Key (prevent duplicate orders on double taps / network retries)
    const idempotencyKey = (
      (req.headers['x-idempotency-key'] as string) ||
      (req.headers['idempotency-key'] as string) ||
      req.body.idempotencyKey ||
      req.body.checkout_idempotency_key ||
      req.body.checkoutIdempotencyKey ||
      ''
    ).trim();

    if (idempotencyKey) {
      const existingOrder = await prisma.order.findFirst({
        where: {
          idempotencyKey,
          userId: req.user!.userId,
        },
        include: {
          sellerOrders: {
            include: {
              seller: { include: { stores: { select: { name: true, logo: true } } } },
              items: {
                include: {
                  product: {
                    select: {
                      id: true,
                      nameAr: true,
                      nameEn: true,
                      sellingUnit: true,
                      unitDimensionsJson: true,
                      fulfillmentType: true,
                      digitalDeliveryType: true,
                      digitalInstructions: true,
                      images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
                    },
                  },
                  variant: { select: { id: true, nameAr: true, nameEn: true, sku: true, price: true, image: true } },
                  digitalFulfillment: {
                    select: {
                      id: true,
                      deliveryType: true,
                      status: true,
                      maskedPayload: true,
                      downloadUrl: true,
                      photoUrl: true,
                      notes: true,
                      downloadExpiresAt: true,
                      fulfilledAt: true,
                    },
                  },
                },
              },
            },
          },
          addressSnapshot: true,
          payment: true,
          statusHistory: { orderBy: { createdAt: 'asc' } },
        },
      });

      if (existingOrder) {
        const enrichedExistingOrder = {
          ...existingOrder,
          sellerOrders: (existingOrder.sellerOrders || []).map((so) => ({
            ...so,
            items: (so.items || []).map((item: any) => ({
              ...item,
              variantName: item.variant?.nameAr || item.variant?.nameEn || null,
              variantNameAr: item.variant?.nameAr || null,
              variantNameEn: item.variant?.nameEn || null,
              sku: item.variant?.sku || item.sku || item.product?.sku || null,
              productImage: item.variant?.image || item.product?.images?.[0]?.url || item.productImage || null,
            })),
          })),
        };
        return ResponseUtil.success(res, enrichedExistingOrder, 'تم استرجاع الطلب المنفذ مسبقاً بنجاح');
      }
    }

    const defaultCommissionSetting = await prisma.systemSetting.findUnique({
      where: { key: 'default_commission_rate' },
    });
    const defaultCommissionRate = defaultCommissionSetting
      ? TaxMath.toDecimal(defaultCommissionSetting.value)
      : TaxMath.toDecimal('0.10');

    let cart: any = null;
    let orderCheckoutItems: any[] = [];
    const isBuyNowFlow = String(purchaseMode || '').toUpperCase() === 'BUY_NOW';

    if (isBuyNowFlow) {
      if (!buyNowItem || !buyNowItem.productId) {
        throw new AppError('تفاصيل منتج الشراء المباشر غير متوفرة', 400);
      }
      const buyQty = parseInt(String(buyNowItem.quantity), 10) || 1;
      if (buyQty <= 0) {
        throw new AppError('الكمية المطلوبة يجب أن تكون قطعة واحدة على الأقل', 400);
      }

      const product = await prisma.product.findUnique({
        where: { id: String(buyNowItem.productId) },
        include: {
          category: true,
          store: { include: { seller: true } },
          inventory: true,
          variants: true,
        },
      });

      if (!product || !product.isActive) {
        throw new AppError('المنتج المطلوب للشراء غير متاح حالياً', 400);
      }

      let variant = null;
      if (buyNowItem.variantId) {
        variant = product.variants.find((v) => v.id === String(buyNowItem.variantId));
        if (!variant) {
          throw new AppError('خيار المنتج المحدد غير متوفر', 400);
        }
      }

      const availableStock = variant
        ? variant.stockQuantity
        : (product.inventory ? Math.max(0, product.inventory.quantity - (product.inventory.reserved || 0)) : 0);

      let validFlashSale = false;
      let resolvedFlashSaleItemId: string | null = buyNowItem.flashSaleItemId
        ? String(buyNowItem.flashSaleItemId)
        : null;
      let resolvedReservationId: string | null = buyNowItem.flashSaleReservationId
        ? String(buyNowItem.flashSaleReservationId)
        : null;
      let resolvedFlashSaleUnitPrice: Prisma.Decimal | null = null;
      const requestedFlashSale = Boolean(
        buyNowItem.isFlashSale || resolvedFlashSaleItemId || resolvedReservationId
      );

      if (resolvedReservationId) {
        const resRecord = await prisma.flashSaleReservation.findUnique({
          where: { id: resolvedReservationId },
          include: { flashSaleItem: { include: { campaign: true } } },
        });
        const now = new Date();
        const variantMismatch = resRecord?.flashSaleItem.variantId
          ? (!variant || resRecord.flashSaleItem.variantId !== variant.id)
          : Boolean(variant && buyNowItem.variantId && resRecord?.flashSaleItem.variantId);

        if (
          !resRecord ||
          resRecord.customerId !== req.user!.userId ||
          resRecord.status !== 'RESERVED' ||
          resRecord.expiresAt < now ||
          resRecord.flashSaleItem.productId !== product.id ||
          variantMismatch ||
          resRecord.flashSaleItem.campaign.status !== 'ACTIVE' ||
          resRecord.flashSaleItem.campaign.startAt > now ||
          resRecord.flashSaleItem.campaign.endAt < now
        ) {
          throw new AppError(
            `انتهت صلاحية حجز العرض السريع للمنتج: ${product.nameAr}. يرجى إعادة الحجز من صفحة العرض.`,
            400,
            'FLASH_SALE_RESERVATION_EXPIRED'
          );
        }
        if (resRecord.quantity < buyQty) {
          throw new AppError(
            `الكمية المحجوزة من العرض السريع هي ${resRecord.quantity} فقط. يرجى تعديل الكمية أو إعادة الحجز.`,
            400,
            'FLASH_SALE_QUANTITY_MISMATCH'
          );
        }
        validFlashSale = true;
        resolvedFlashSaleItemId = resRecord.flashSaleItemId;
        resolvedReservationId = resRecord.id;
        resolvedFlashSaleUnitPrice = resRecord.unitPrice;
      } else if (requestedFlashSale) {
        const now = new Date();
        const targetFlashItem = resolvedFlashSaleItemId
          ? await prisma.flashSaleItem.findFirst({
              where: {
                id: resolvedFlashSaleItemId,
                productId: product.id,
                status: 'ACTIVE',
                campaign: {
                  status: 'ACTIVE',
                  startAt: { lte: now },
                  endAt: { gt: now },
                },
              },
            })
          : await prisma.flashSaleItem.findFirst({
              where: {
                productId: product.id,
                variantId: variant ? variant.id : null,
                status: 'ACTIVE',
                campaign: {
                  status: 'ACTIVE',
                  startAt: { lte: now },
                  endAt: { gt: now },
                },
              },
            });

        if (!targetFlashItem) {
          throw new AppError(
            'عذراً، انتهى العرض الخاطف لهذا المنتج أو غير متاح حالياً',
            400,
            'FLASH_SALE_NOT_ACTIVE'
          );
        }

        const preExistingHold = await prisma.flashSaleReservation.findFirst({
          where: {
            flashSaleItemId: targetFlashItem.id,
            customerId: req.user!.userId,
            status: 'RESERVED',
            expiresAt: { gt: now },
          },
          select: { id: true, quantity: true },
        });
        const autoReservation = await flashSaleService.reserveStock({
          flashSaleItemId: targetFlashItem.id,
          customerId: req.user!.userId,
          quantity: buyQty,
        });
        if (!preExistingHold || preExistingHold.id !== autoReservation.id) {
          autoCreatedBuyNowReservationId = autoReservation.id;
        }
        validFlashSale = true;
        resolvedFlashSaleItemId = targetFlashItem.id;
        resolvedReservationId = autoReservation.id;
        resolvedFlashSaleUnitPrice = autoReservation.unitPrice;
      }

      if (!validFlashSale && availableStock < buyQty) {
        throw new AppError(`عذراً، الكمية المطلوبة غير متوفرة في المخزون (المتبقي: ${availableStock})`, 400);
      }

      orderCheckoutItems = [
        {
          id: `buynow_${product.id}_${Date.now()}`,
          cartId: 'direct_purchase',
          productId: product.id,
          variantId: variant ? variant.id : null,
          quantity: buyQty,
          product,
          variant,
          isFlashSale: validFlashSale,
          flashSaleReservationId: validFlashSale ? resolvedReservationId : null,
          flashSaleItemId: validFlashSale ? resolvedFlashSaleItemId : null,
          flashSaleUnitPrice: validFlashSale ? resolvedFlashSaleUnitPrice : null,
        },
      ];
    } else {
      cart = await prisma.cart.findUnique({
        where: { userId: req.user!.userId },
        include: {
          items: {
            include: {
              product: {
                include: {
                  category: true,
                  store: { include: { seller: true } },
                  inventory: true,
                },
              },
              variant: true,
            },
          },
        },
      });

      if (!cart || cart.items.length === 0) {
        throw new AppError('سلة التسوق فارغة', 400);
      }

      if (Array.isArray(selectedCartItemIds) && selectedCartItemIds.length > 0) {
        const idSet = new Set(selectedCartItemIds.map(String));
        orderCheckoutItems = cart.items.filter((item: any) =>
          idSet.has(item.id) ||
          idSet.has(item.productId) ||
          (item.variantId && (idSet.has(`${item.productId}_${item.variantId}`) || idSet.has(item.variantId)))
        );
        if (orderCheckoutItems.length === 0) {
          orderCheckoutItems = cart.items;
        }
      } else {
        orderCheckoutItems = cart.items;
      }
    }

    // 0. Authoritative Product Fulfillment Classification (Physical vs Digital)
    // §33: Backend never trusts client-submitted delivery fee or fulfillment type.
    const isItemDigital = (item: any) =>
      item.product?.fulfillmentType === 'DIGITAL' || item.fulfillmentType === 'DIGITAL';
    const hasPhysicalItems = orderCheckoutItems.some((it) => !isItemDigital(it));
    const isDigitalOnly = !hasPhysicalItems;
    const hasDigitalItems = orderCheckoutItems.some((it) => isItemDigital(it));

    // 1. Resolve Delivery Address with fallback (ONLY required for physical items!)
    let address = null;
    if (hasPhysicalItems) {
      if (addressId) {
        address = await prisma.address.findFirst({
          where: { id: addressId, userId: req.user!.userId },
          include: { city: true, district: true },
        });
      }
      if (!address) {
        address = await prisma.address.findFirst({
          where: { userId: req.user!.userId },
          include: { city: true, district: true },
          orderBy: { isDefault: 'desc' },
        });
      }
      if (!address) {
        if (process.env.NODE_ENV === 'production') {
          throw new AppError('يرجى تحديد أو إضافة عنوان توصيل لإتمام طلب المنتجات المادية.', 400, 'ADDRESS_REQUIRED');
        }
        let defaultCity = await prisma.city.findFirst();
        if (!defaultCity) {
          let defaultCountry = await prisma.country.findFirst();
          if (!defaultCountry) {
            defaultCountry = await prisma.country.create({
              data: { code: 'YE', nameAr: 'الجمهورية اليمنية', nameEn: 'Yemen' },
            });
          }
          defaultCity = await prisma.city.create({
            data: { nameAr: 'صنعاء', nameEn: 'Sanaa', countryId: defaultCountry.id },
          });
        }
        address = await prisma.address.create({
          data: {
            userId: req.user!.userId,
            recipientName: req.user!.email?.split('@')[0] || 'عميل سوقناا',
            recipientPhone: '770000000',
            street: 'شارع الزبيري',
            cityId: defaultCity.id,
            isDefault: true,
          },
          include: { city: true, district: true },
        });
      }

      const isCityDiscoveryEnabled = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
        userId: req.user!.userId,
      });

      if (isCityDiscoveryEnabled && address) {
        const match = supportedAreasService.isAddressSupported(address);
        if (!match.isSupported) {
          throw new AppError(
            match.rejectionReasonAr || 'عنوان التوصيل المحدد يقع خارج نطاق التوصيل المدعوم حالياً في اليمن',
            400,
            'UNSUPPORTED_DELIVERY_AREA'
          );
        }
      }
    }

    // Regional Emergency Operations Check (Country / Governorate / City / Delivery Area)
    const orderGeo = {
      countryId: (address as any)?.city?.countryId || null,
      governorateId: (address as any)?.city?.governorateId || null,
      cityId: (address as any)?.cityId || null,
      districtId: (address as any)?.districtId || null,
      deliveryAreaId: destinationAreaId || (address as any)?.districtId || (address as any)?.cityId || null,
      cityName: (address as any)?.city?.nameAr || (address as any)?.city?.nameEn || null,
    };
    await assertEmergencyModuleOperational('NEW_ORDER_PLACEMENT', orderGeo);
    await assertEmergencyModuleOperational('CHECKOUT', orderGeo);
    if (hasPhysicalItems) {
      await assertEmergencyModuleOperational('DELIVERY_OPERATIONS', orderGeo);
    }

    // Map PaymentMethod
    let mappedPaymentMethod: PaymentMethodType = PaymentMethodType.CASH_ON_DELIVERY;
    const pmUpper = String(paymentMethod || '').toUpperCase();
    if (
      pmUpper === 'WALLET' ||
      pmUpper === 'LOCAL_WALLET' ||
      pmUpper === 'CUSTOMER_WALLET' ||
      pmUpper === 'SOUQNAAPAY' ||
      pmUpper === 'SOUQNAA_PAY'
    ) {
      mappedPaymentMethod = PaymentMethodType.WALLET;
    }
    else if (pmUpper === 'MADA') mappedPaymentMethod = PaymentMethodType.MADA;
    else if (pmUpper === 'APPLE_PAY' || pmUpper === 'APPLEPAY') mappedPaymentMethod = PaymentMethodType.APPLE_PAY;
    else if (pmUpper === 'CREDIT_CARD' || pmUpper === 'CARD' || pmUpper === 'VISA' || pmUpper === 'MASTERCARD') mappedPaymentMethod = PaymentMethodType.CREDIT_CARD;
    else if (pmUpper === 'STC_PAY' || pmUpper === 'STCPAY') mappedPaymentMethod = PaymentMethodType.STC_PAY;
    else if (
      pmUpper === 'YEMENI_WALLET' ||
      pmUpper === 'KURAIMI' ||
      pmUpper === 'HASEB' ||
      pmUpper === 'CASHPAY' ||
      pmUpper === 'CASH' ||
      pmUpper === 'ONECASH' ||
      pmUpper === 'JAWALI' ||
      pmUpper === 'JAIB' ||
      pmUpper === 'FLOOSAK' ||
      pmUpper === 'SABA_CASH' ||
      pmUpper === 'PAYS' ||
      pmUpper === 'EASY_PAY' ||
      pmUpper === 'SHAMIL_MONEY' ||
      pmUpper === 'MOBILE_MONEY' ||
      pmUpper === 'DAFAA' ||
      pmUpper === 'DAFA'
    ) {
      mappedPaymentMethod = PaymentMethodType.YEMENI_WALLET;
    }
    else mappedPaymentMethod = PaymentMethodType.CASH_ON_DELIVERY;

    // ==========================================
    // SERVER-SIDE FEATURE FLAG ENFORCEMENT
    // ==========================================
    const evaluationContext = { userId: req.user!.userId };

    // 1. Delivery Methods Guard
    if (deliveryMethodCode === 'scheduled' || deliveryScheduleType === 'SCHEDULED' || deliveryTimeSlotId) {
      const isScheduledActive = await remoteConfigService.isFeatureActive('scheduled_delivery', evaluationContext);
      if (!isScheduledActive) {
        throw new AppError('خدمة جدولة مواعيد التوصيل معطلة حالياً من قبل إدارة المنصة.', 400, 'FEATURE_DISABLED');
      }
    } else if (deliveryMethodCode === 'express') {
      const isExpressActive = await remoteConfigService.isFeatureActive('express_delivery', evaluationContext);
      if (!isExpressActive) {
        throw new AppError('خدمة التوصيل السريع (Express) معطلة حالياً من قبل إدارة المنصة.', 400, 'FEATURE_DISABLED');
      }
    }

    // 2. Payment Methods Guard
    if (mappedPaymentMethod !== PaymentMethodType.CASH_ON_DELIVERY) {
      await assertEmergencyModuleOperational('PAYMENTS', orderGeo);
    }
    if (Array.isArray(rawVoucherCodes) && rawVoucherCodes.length > 0) {
      await assertEmergencyModuleOperational('PROMOTIONS', orderGeo);
    }

    if (mappedPaymentMethod === PaymentMethodType.CASH_ON_DELIVERY) {
      if (isDigitalOnly) {
        throw new AppError(
          'منتجات التسليم الرقمي تتطلب وسيلة دفع إلكترونية مؤكدة (محفظة سوقناا أو المحافظ الرقمية).',
          400,
          'DIGITAL_COD_NOT_ALLOWED'
        );
      }
      const isCodActive = await remoteConfigService.isFeatureActive('cash_on_delivery', evaluationContext);
      if (!isCodActive) {
        throw new AppError('طريقة الدفع عند الاستلام معطلة حالياً، يرجى اختيار طريقة دفع بديلة.', 400, 'FEATURE_DISABLED');
      }
    } else if (
      mappedPaymentMethod === PaymentMethodType.WALLET ||
      mappedPaymentMethod === PaymentMethodType.MADA ||
      mappedPaymentMethod === PaymentMethodType.APPLE_PAY ||
      mappedPaymentMethod === PaymentMethodType.CREDIT_CARD ||
      mappedPaymentMethod === PaymentMethodType.STC_PAY
    ) {
      const isOnlineActive = await remoteConfigService.isFeatureActive('online_payment', evaluationContext);
      if (!isOnlineActive) {
        throw new AppError('بوابات الدفع الإلكتروني معطلة حالياً على مستوى المنصة لأعمال الصيانة.', 400, 'FEATURE_DISABLED');
      }
    } else if (mappedPaymentMethod === PaymentMethodType.YEMENI_WALLET || walletProvider) {
      const isWalletsActive = await remoteConfigService.isFeatureActive('electronic_wallet_providers', evaluationContext);
      if (!isWalletsActive) {
        throw new AppError('الدفع عبر المحافظ الإلكترونية معطل حالياً من قبل إدارة المنصة.', 400, 'FEATURE_DISABLED');
      }
      if (walletProvider) {
        const isProvActive = await remoteConfigService.isWalletProviderActive(String(walletProvider));
        if (!isProvActive) {
          throw new AppError(`مزود المحفظة الإلكترونية [${walletProvider}] معطل حالياً من قبل إدارة المنصة.`, 400, 'PROVIDER_DISABLED');
        }
      }
      if (mappedPaymentMethod === PaymentMethodType.YEMENI_WALLET) {
        const cleanReceiptUrl = typeof walletReceiptUrl === 'string' ? walletReceiptUrl.trim() : '';
        if (!cleanReceiptUrl) {
          throw new AppError(
            'يرجى إرفاق صورة إشعار التحويل البنكي لإتمام الطلب.',
            400,
            'RECEIPT_REQUIRED'
          );
        }
        if (!UrlSecurityUtil.isSafeUrl(cleanReceiptUrl)) {
          throw new AppError(
            'رابط إشعار التحويل غير صالح أو غير مسموح به لأسباب أمنية.',
            400,
            'INVALID_RECEIPT_URL'
          );
        }
      }
    }

    // 3. Coins / Rewards Redemption Guard
    const effectiveCoinsReq = coinsToUse !== undefined ? coinsToUse : coinsUsed;
    const effectiveUseCoins = useCoins === true || (effectiveCoinsReq && Number(effectiveCoinsReq) > 0);

    if (effectiveUseCoins) {
      const isCoinsActive = await remoteConfigService.isFeatureActive('coins_rewards', evaluationContext);
      if (!isCoinsActive) {
        throw new AppError('برنامج مكافآت ونقاط سوقناا معطل حالياً.', 400, 'FEATURE_DISABLED');
      }
    }

    // Group items by seller
    const sellerGroups = new Map<string, typeof orderCheckoutItems>();
    const resolvedCampaignOfferMap = new Map<string, ActiveCampaignItemOffer>();
    let subtotalDec = TaxMath.toDecimal(0);
    const fallbackSeller = await prisma.seller.findFirst();

    for (const item of orderCheckoutItems) {
      const sellerId = item.product.store?.sellerId || item.product.store?.seller?.id || fallbackSeller?.id || '';
      if (!sellerId) {
        throw new AppError(`تعذر تحديد المتجر التابع للمنتج: ${item.product.nameAr}`, 400);
      }

      const basePrice = item.variant?.price ?? item.product.price;
      let price = TaxMath.toDecimal(basePrice);

      // Revalidate Flash Sale reservation at checkout
      if (item.isFlashSale && item.flashSaleReservationId) {
        const resRecord = await prisma.flashSaleReservation.findUnique({
          where: { id: item.flashSaleReservationId },
          include: { flashSaleItem: { include: { campaign: true } } },
        });

        if (
          !resRecord ||
          resRecord.customerId !== req.user!.userId ||
          resRecord.status !== 'RESERVED' ||
          resRecord.expiresAt < new Date() ||
          resRecord.flashSaleItem.campaign.status !== 'ACTIVE' ||
          resRecord.flashSaleItem.campaign.endAt < new Date() ||
          resRecord.quantity < item.quantity
        ) {
          throw new AppError(
            `انتهت صلاحية حجز العرض السريع للمنتج: ${item.product.nameAr}. يرجى إعادة الحجز من صفحة العرض.`,
            400,
            'FLASH_SALE_RESERVATION_EXPIRED'
          );
        }
        price = TaxMath.toDecimal(resRecord.unitPrice);
      } else {
        const preferredCampaignId =
          isBuyNowFlow && typeof buyNowItem?.campaignId === 'string' && buyNowItem.campaignId.trim().length > 0
            ? buyNowItem.campaignId.trim()
            : null;
        const activeCampaignOffer = await campaignPricingService.resolveActiveOfferForProductItem(
          item.productId,
          item.variantId || null,
          basePrice,
          { preferredCampaignId, quantity: item.quantity }
        );
        if (
          activeCampaignOffer &&
          (activeCampaignOffer.purchaseLimit <= 0 || item.quantity <= activeCampaignOffer.purchaseLimit)
        ) {
          resolvedCampaignOfferMap.set(item.id, activeCampaignOffer);
          price = TaxMath.toDecimal(activeCampaignOffer.campaignPrice);
        }
      }

      subtotalDec = TaxMath.addExact(subtotalDec, TaxMath.multiplyExact(price, item.quantity));
      const group = sellerGroups.get(sellerId) || [];
      group.push(item);
      sellerGroups.set(sellerId, group);
    }
    const subtotal = TaxMath.toNumber(subtotalDec);

    const isExpress = deliveryMethodCode === 'express' || deliveryMethodCode === 'inter_governorate_express' || deliveryScheduleType === 'EXPRESS';
    const finalScheduleType = isExpress ? 'EXPRESS' : (deliveryScheduleType === 'SCHEDULED' ? 'SCHEDULED' : 'ASAP');

    // Authoritative resolution of active Delivery Methods
    const activeDeliveryMethods = await prisma.deliveryMethod.findMany({
      where: { isActive: true },
    });
    const deliveryMethodCodeMap = new Map(
      activeDeliveryMethods.map((m) => [m.code.toLowerCase(), m])
    );
    const checkoutDeliveryMethodCode = String(deliveryMethodCode || (isExpress ? 'express' : 'standard')).toLowerCase();
    const defaultDeliveryMethod = deliveryMethodCodeMap.get(checkoutDeliveryMethodCode)
      || deliveryMethodCodeMap.get('standard')
      || activeDeliveryMethods[0]
      || null;

    // Resolve per-seller delivery methods with strict validation against active methods
    const rawSellerMethodOverrides = (req.body.sellerDeliveryMethods && typeof req.body.sellerDeliveryMethods === 'object')
      ? req.body.sellerDeliveryMethods
      : {};
    const resolvedSellerDeliveryMethods = new Map<string, typeof defaultDeliveryMethod>();
    for (const sellerId of sellerGroups.keys()) {
      const customCode = rawSellerMethodOverrides[sellerId];
      if (customCode && typeof customCode === 'string') {
        const validatedMethod = deliveryMethodCodeMap.get(customCode.trim().toLowerCase());
        if (validatedMethod) {
          resolvedSellerDeliveryMethods.set(sellerId, validatedMethod);
          continue;
        }
      }
      resolvedSellerDeliveryMethods.set(sellerId, defaultDeliveryMethod);
    }

    // Determine parent order deliveryMethodId: only populated if ALL sellers share the EXACT same delivery method
    const distinctMethodIds = new Set(
      Array.from(resolvedSellerDeliveryMethods.values())
        .map((m) => m?.id)
        .filter(Boolean)
    );
    const parentDeliveryMethodId = distinctMethodIds.size === 1 ? Array.from(distinctMethodIds)[0] : null;

    const sellerOrdersInput = Array.from(sellerGroups.keys()).map((sellerId) => {
      const items = sellerGroups.get(sellerId) || [];
      const storeId = items[0]?.product?.storeId || '';
      const resolvedMethod = resolvedSellerDeliveryMethods.get(sellerId) || defaultDeliveryMethod;
      const isSellerExpress = Boolean(resolvedMethod?.code?.toLowerCase().includes('express')) || isExpress;

      const heavyItems = items.map((it: any) => ({
        productId: it.product?.id,
        name: it.product?.nameAr || it.product?.nameEn,
        quantity: it.quantity || 1,
        weightKg: it.product?.weight ?? null,
        lengthCm: it.product?.lengthCm ?? null,
        widthCm: it.product?.widthCm ?? null,
        heightCm: it.product?.heightCm ?? null,
        packageWeightKg: it.product?.packageWeightKg ?? null,
        packageLengthCm: it.product?.packageLengthCm ?? null,
        packageWidthCm: it.product?.packageWidthCm ?? null,
        packageHeightCm: it.product?.packageHeightCm ?? null,
        sellingUnit: it.product?.sellingUnit ?? null,
        unitDimensionsJson: it.product?.unitDimensionsJson ?? null,
        palletCount: it.product?.palletCount ?? null,
        packagingType: it.product?.packagingType ?? null,
        isFragile: it.product?.isFragile ?? false,
        isOversized: it.product?.isOversized ?? false,
        requiresForklift: it.product?.requiresForklift ?? false,
        requiresCrane: it.product?.requiresCrane ?? false,
        requiresSpecialVehicle: it.product?.requiresSpecialVehicle ?? false,
        specialVehicleType: it.product?.specialVehicleType ?? null,
        loadingRequirements: it.product?.loadingRequirements ?? null,
        unloadingRequirements: it.product?.unloadingRequirements ?? null,
        categorySlug: it.product?.category?.slug ?? null,
        categoryNameAr: it.product?.category?.nameAr ?? null,
        categoryNameEn: it.product?.category?.nameEn ?? null,
        isDigital: isItemDigital(it),
      }));

      const sellerHasPhysical = items.some((it) => !isItemDigital(it));

      return {
        sellerId,
        storeId,
        deliveryMethod: resolvedMethod?.code || (isExpress ? 'express' : 'standard'),
        isExpress: isSellerExpress,
        isDigital: !sellerHasPhysical,
        heavyItems,
      };
    });

    // Authoritative COD validation: Enforce that all sellers in order permit COD and are not financially restricted
    if (mappedPaymentMethod === PaymentMethodType.CASH_ON_DELIVERY) {
      const codEligibility = await SellerFinancialRiskService.evaluateCodEligibility({
        sellerIds: Array.from(sellerGroups.keys()),
        customerId: req.user!.userId,
      });

      if (!codEligibility.isCodAvailable) {
        throw new AppError(
          codEligibility.reason || 'خدمة الدفع عند الاستلام غير متاحة لهذا الطلب لوجود قيود على بعض المتاجر.',
          400,
          'COD_NOT_ELIGIBLE'
        );
      }
    }

    // Authoritative New Orders restriction check (Risk Policy & Debt limit enforcement)
    const orderSellers = await prisma.seller.findMany({
      where: { id: { in: Array.from(sellerGroups.keys()) } },
      include: {
        riskProfile: true,
        stores: { select: { name: true } },
      },
    });

    for (const s of orderSellers) {
      if (s.riskProfile?.newOrdersPaused || s.isFinanciallyRestricted) {
        const storeName = s.stores[0]?.name || 'أحد المتاجر';
        throw new AppError(
          `المتجر "${storeName}" متوقف مؤقتاً عن استقبال طلبات جديدة حالياً. يرجى إزالة منتجات هذا المتجر للمتابعة.`,
          400,
          'SELLER_NEW_ORDERS_PAUSED',
          undefined,
          {
            ar: `المتجر "${storeName}" متوقف مؤقتاً عن استقبال طلبات جديدة حالياً. يرجى إزالة منتجات هذا المتجر للمتابعة.`,
            en: `Store "${storeName}" is temporarily not accepting new orders at this time. Please remove this store's items to proceed.`,
          }
        );
      }
    }

    let quote: any;
    if (isDigitalOnly) {
      quote = {
        deliveryAvailable: true,
        isDigitalOnly: true,
        totalDeliveryFee: 0,
        currency: config.marketplace.currency || 'YER',
        policy: config.marketplace.multiVendorPolicy,
        slotFee: 0,
        storesStatus: [],
        standardAvailable: true,
        scheduledAvailable: false,
        expressAvailable: false,
        sellerQuotes: Array.from(sellerGroups.keys()).map((sellerId) => ({
          sellerId,
          storeId: sellerGroups.get(sellerId)?.[0]?.product?.storeId || '',
          storeName: 'التسليم الرقمي',
          deliveryFee: 0,
          originalDeliveryFee: 0,
          baseFee: 0,
          extraSellerFee: 0,
          weightFee: 0,
          expressFee: 0,
          slotFee: 0,
          deliveryDiscount: 0,
          deliveryAvailable: true,
          zoneId: null,
          zoneName: 'التسليم الرقمي',
          distanceKm: 0,
          durationMinutes: 0,
          currency: config.marketplace.currency || 'YER',
          pricingVersion: 'digital-v1',
          isExpress: false,
          isDigital: true,
        })),
      };
    } else {
      // Mixed or physical-only order
      // Separate physical sellers and digital-only sellers
      const physicalSellerOrdersInput = sellerOrdersInput.filter((so) => {
        const items = sellerGroups.get(so.sellerId) || [];
        return items.some((it) => !isItemDigital(it));
      });

      try {
        const physicalQuote = await deliveryQuoteService.createQuote({
          customerAddressId: address!.id,
          sellerOrders: physicalSellerOrdersInput,
          deliveryMethod: checkoutDeliveryMethodCode,
          destinationAreaId: destinationAreaId || undefined,
          isExpress,
          deliveryScheduleType: finalScheduleType as any,
          deliveryDate,
          deliveryTimeSlotId,
        });

        if (!physicalQuote.deliveryAvailable) {
          const unserviceableQuote = physicalQuote.sellerQuotes?.find((q: any) => !q.deliveryAvailable);
          const explanation = unserviceableQuote
            ? `المتجر "${unserviceableQuote.storeName || 'المحدد'}" لا يمكنه التوصيل إلى عنوانك المحدد (${address?.city?.nameAr || 'الموقع المختار'})`
            : (physicalQuote.storeWarning || 'عنوان التوصيل خارج نطاق التوصيل المسموح به لواحد أو أكثر من المتاجر المشاركة في الطلب');
          throw new AppError(explanation, 400, 'OUTSIDE_DELIVERY_AREA');
        }

        // Authoritative Safe Validation & Seller-Confirmation Enforcement (§Product-Driven Heavy Delivery)
        if (physicalQuote.requiresManualQuote || physicalQuote.deliveryMode === 'MANUAL_QUOTE') {
          const reasonAr = physicalQuote.quoteReason ||
            'الشحنة تتضمن بضائع ثقيلة أو مواصفات نقل غير مكتملة تتطلب تسعيراً خاصاً وتأكيداً مسبقاً من البائع قبل إتمام الطلب.';
          throw new AppError(reasonAr, 400, 'MANUAL_QUOTE_REQUIRED', undefined, {
            ar: reasonAr,
            en: 'This order contains heavy freight or incomplete transportation attributes requiring seller quote confirmation before placement.',
          });
        }

        // Prevent selecting/switching to an unavailable delivery method (e.g. normal delivery for oversized/pure heavy cargo)
        const explicitClientMethod = req.body.deliveryMethodCode
          ? String(req.body.deliveryMethodCode).trim().toLowerCase()
          : null;
        if (explicitClientMethod) {
          if (
            (explicitClientMethod === 'express' || explicitClientMethod === 'inter_governorate_express') &&
            physicalQuote.expressAvailable === false
          ) {
            throw new AppError(
              physicalQuote.expressDisabledReason || 'التوصيل السريع غير متاح لهذه الشحنة حالياً.',
              400,
              'DELIVERY_METHOD_NOT_AVAILABLE',
            );
          }
          if (explicitClientMethod === 'scheduled' && physicalQuote.scheduledAvailable === false) {
            throw new AppError(
              'التوصيل المجدول غير متاح لهذه الشحنة حالياً.',
              400,
              'DELIVERY_METHOD_NOT_AVAILABLE',
            );
          }
          if (
            (explicitClientMethod === 'standard' || explicitClientMethod === 'inter_governorate_standard') &&
            physicalQuote.standardAvailable === false &&
            physicalQuote.isHeavyDelivery &&
            !physicalQuote.hasMixedShipments
          ) {
            throw new AppError(
              'التوصيل العادي غير متاح للشحنات الثقيلة أو كبيرة الحجم. يرجى استخدام النقل الثقيل المحدد.',
              400,
              'DELIVERY_METHOD_NOT_AVAILABLE',
            );
          }
        }

        // Merge digital seller quotes (0 fee) with physical seller quotes
        const mergedQuotes = [...physicalQuote.sellerQuotes];
        for (const sellerId of sellerGroups.keys()) {
          const items = sellerGroups.get(sellerId) || [];
          const hasPhysical = items.some((it) => !isItemDigital(it));
          if (!hasPhysical) {
            mergedQuotes.push({
              sellerId,
              storeId: items[0]?.product?.storeId || '',
              storeName: 'التسليم الرقمي',
              deliveryFee: 0,
              baseFee: 0,
              extraSellerFee: 0,
              weightFee: 0,
              expressFee: 0,
              slotFee: 0,
              deliveryDiscount: 0,
              deliveryAvailable: true,
              zoneId: null,
              zoneName: 'التسليم الرقمي',
              distanceKm: 0,
              durationMinutes: 0,
              currency: config.marketplace.currency || 'YER',
              pricingVersion: 'digital-v1',
              isExpress: false,
              isDigital: true,
            } as any);
          }
        }

        quote = {
          ...physicalQuote,
          sellerQuotes: mergedQuotes,
          totalDeliveryFee: physicalQuote.totalDeliveryFee, // delivery fee is strictly for physical items only!
        };
      } catch (err: any) {
        throw new AppError(err.message || 'فشل في حساب رسوم التوصيل', err.statusCode || 400);
      }
    }

    // Verify client's quoted snapshot inputs against authoritative server quote if supplied
    const clientExpectedFeeRaw = expectedDeliveryFee ?? quotedDeliveryFee ?? quotedTotalDeliveryFee;
    if (!isDigitalOnly) {
      if (expectedQuoteExpiresAt) {
        const expMs = new Date(String(expectedQuoteExpiresAt)).getTime();
        if (Number.isFinite(expMs) && Date.now() > expMs) {
          throw new AppError(
            'انتهت صلاحية عرض سعر التوصيل. يرجى تحديث عرض التوصيل قبل تأكيد الطلب.',
            409,
            'QUOTE_EXPIRED',
          );
        }
      }
      if (
        expectedConfigVersion !== undefined &&
        expectedConfigVersion !== null &&
        quote.configVersion !== undefined &&
        Number(expectedConfigVersion) !== Number(quote.configVersion)
      ) {
        throw new AppError(
          'تغيرت إعدادات التوصيل المعتمدة منذ عرض السعر. يرجى تحديث عرض التوصيل قبل تأكيد الطلب.',
          409,
          'QUOTE_CONFIG_VERSION_MISMATCH',
        );
      }
      if (
        expectedDeliveryContext &&
        quote.deliveryContext &&
        String(expectedDeliveryContext) !== String(quote.deliveryContext)
      ) {
        throw new AppError(
          'تغير نطاق التوصيل (داخل المدينة / بين المحافظات) عن عرض السعر المحدد. يرجى تحديث العرض.',
          409,
          'QUOTE_CONTEXT_MISMATCH',
        );
      }
      if (
        expectedDestinationAreaId &&
        destinationAreaId &&
        String(expectedDestinationAreaId) !== String(destinationAreaId)
      ) {
        throw new AppError(
          'تغيرت منطقة التوصيل عن عرض السعر المحدد. يرجى تحديث عرض التوصيل قبل تأكيد الطلب.',
          409,
          'QUOTE_DESTINATION_MISMATCH',
        );
      }
      if (
        expectedDeliveryMethodCode &&
        checkoutDeliveryMethodCode &&
        String(expectedDeliveryMethodCode).toLowerCase() !== checkoutDeliveryMethodCode
      ) {
        throw new AppError(
          'تغيرت طريقة التوصيل عن عرض السعر المحدد. يرجى تحديث عرض التوصيل قبل تأكيد الطلب.',
          409,
          'QUOTE_METHOD_MISMATCH',
        );
      }
      if (
        clientExpectedFeeRaw !== undefined &&
        clientExpectedFeeRaw !== null &&
        clientExpectedFeeRaw !== '' &&
        Number.isFinite(Number(clientExpectedFeeRaw))
      ) {
        if (Math.abs(TaxMath.subtract(quote.totalDeliveryFee, Number(clientExpectedFeeRaw))) > 1) {
          throw new AppError(
            'تغيرت رسوم التوصيل المعتمدة عن العرض المعروض. يرجى تحديث عرض التوصيل ثم إعادة المحاولة.',
            409,
            'QUOTE_STALE_OR_CHANGED',
          );
        }
      }
    }

    // Reconcile per-seller original delivery fees to parent quote.totalDeliveryFee (handles COMBINED, MAXIMUM_FEE, PER_SELLER)
    const allocatedSellerDeliveryMap = allocateMultiSellerDeliveryFees(
      quote.sellerQuotes,
      quote.totalDeliveryFee,
      quote.policy,
    );

    // 1.1 Universal Shipping Promotions & First-Order Free Shipping Authoritative Evaluation & Reservation
    let universalCalculation: ShippingFundingBreakdown | null = null;
    let appliedUniversalPromotion: any = null;
    let firstOrderCalculation: FirstOrderShippingCalculation | null = null;
    let isShippingPromotionEligible = false;

    try {
      const userRecord = await prisma.user.findUnique({
        where: { id: req.user!.userId },
        select: { createdAt: true, phone: true, email: true, isVerified: true, isActive: true },
      });
      const completedOrderCount = await prisma.order.count({
        where: {
          userId: req.user!.userId,
          status: { in: ['CONFIRMED', 'PROCESSING', 'READY_TO_SHIP', 'SHIPPED', 'DELIVERED'] },
        },
      });

      const now = new Date();
      const accountAgeDays = userRecord
        ? Math.floor((now.getTime() - new Date(userRecord.createdAt).getTime()) / (1000 * 60 * 60 * 24))
        : 0;

      const sellerIdsList = Array.from(sellerGroups.keys());
      const sellerPreviousCounts = await Promise.all(
        sellerIdsList.map(async (sId) => {
          const count = await prisma.sellerOrder.count({
            where: {
              sellerId: sId,
              order: { userId: req.user!.userId, status: { in: ['CONFIRMED', 'PROCESSING', 'READY_TO_SHIP', 'SHIPPED', 'DELIVERED'] } },
            },
          });
          return { sellerId: sId, count };
        })
      );
      const sellerCountMap = new Map(sellerPreviousCounts.map((s) => [s.sellerId, s.count]));

      const rawSellerDeliveries = quote.sellerQuotes.map((sq: any) => ({
        sellerId: sq.sellerId,
        deliveryFee: allocatedSellerDeliveryMap.get(sq.sellerId) ?? sq.deliveryFee,
        deliveryZone: sq.zoneName || undefined,
      }));

      const productIdsInCart = orderCheckoutItems.map((it) => it.productId);
      const categoryIdsInCart = orderCheckoutItems.map((it) => it.product?.categoryId).filter(Boolean) as string[];

      const universalEvaluation = await UniversalShippingPromotionService.evaluateCheckout({
        context: {
          customer: {
            id: req.user!.userId,
            completedOrderCount,
            accountAgeDays,
            isPhoneVerified: Boolean(userRecord?.phone && userRecord?.isVerified),
            isEmailVerified: Boolean(userRecord?.email && userRecord?.isVerified),
            isRestricted: !userRecord?.isActive,
            ipAddress: req.ip,
          },
          order: {
            subtotal,
            itemCount: orderCheckoutItems.length,
            sellerCount: sellerIdsList.length,
            productIds: productIdsInCart,
            categoryIds: categoryIdsInCart,
          },
          delivery: {
            deliveryMethod: deliveryMethodCode || finalScheduleType,
            deliveryZone: quote.sellerQuotes[0]?.zoneName || undefined,
            originalShippingAmount: quote.totalDeliveryFee,
            isHeavyDelivery: Boolean(quote.isHeavyDelivery),
            deliveryMode: quote.deliveryMode,
            mandatorySpecialCharges: (quote.loadingFee || 0) + (quote.unloadingFee || 0) + (quote.forkliftFee || 0) + (quote.craneFee || 0) + (quote.accessSurcharge || 0),
            sellerDeliveries: rawSellerDeliveries,
          },
          sellers: sellerIdsList.map((sId) => ({
            id: sId,
            previousOrderCountFromSeller: sellerCountMap.get(sId) ?? 0,
            isActive: true,
            isPromotionEnabled: true,
          })),
          time: { now },
        },
      });

      if (universalEvaluation.appliedPromotions.length > 0 && universalEvaluation.aggregateCalculation.shippingPromotionDiscount > 0) {
        appliedUniversalPromotion = universalEvaluation.appliedPromotions[0];
        universalCalculation = universalEvaluation.aggregateCalculation;
        isShippingPromotionEligible = true;

        const res = await ShippingPromotionReservationEngine.reserve({
          customerId: req.user!.userId,
          promotionId: appliedUniversalPromotion.promotionId,
          promotionType: appliedUniversalPromotion.promotionType,
          promotionCode: appliedUniversalPromotion.promotionCode,
          calculation: universalCalculation,
          cartId: cart?.id || 'direct_purchase',
          idempotencyKey: idempotencyKey ? `usp_${idempotencyKey}` : undefined,
        });
        universalReservationId = res.reservationId;
      } else {
        // Fallback: evaluate First-Order Free Shipping Config Engine
        const eligibility = await FirstOrderFreeShippingEligibilityService.evaluateEligibility({
          customerId: req.user!.userId,
          cartSubtotal: subtotal,
          deliveryMethod: deliveryMethodCode || finalScheduleType,
          deliveryZoneId: quote.sellerQuotes[0]?.zoneId || null,
          deliveryZoneName: quote.sellerQuotes[0]?.zoneName || null,
          isHeavyDelivery: Boolean(quote.isHeavyDelivery),
          mandatorySpecialCharges: (quote.loadingFee || 0) + (quote.unloadingFee || 0) + (quote.forkliftFee || 0) + (quote.craneFee || 0) + (quote.accessSurcharge || 0),
          sellerIds: sellerIdsList,
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'],
          deviceId: (req.headers['x-device-id'] as string) || undefined,
        });

        if (eligibility.eligible && quote.totalDeliveryFee > 0) {
          isShippingPromotionEligible = true;
          const reservation = await FirstOrderPromotionReservationService.reservePromotion({
            customerId: req.user!.userId,
            cartId: cart?.id || 'direct_purchase',
            cartSubtotal: subtotal,
            originalShippingAmount: quote.totalDeliveryFee,
            deliveryMethod: deliveryMethodCode || finalScheduleType,
            deliveryZoneId: quote.sellerQuotes[0]?.zoneId || null,
            deliveryZoneName: quote.sellerQuotes[0]?.zoneName || null,
            sellerQuotes: quote.sellerQuotes.map((sq: any) => ({
              sellerId: sq.sellerId,
              deliveryFee: allocatedSellerDeliveryMap.get(sq.sellerId) ?? sq.deliveryFee,
            })),
            idempotencyKey: idempotencyKey ? `fos_${idempotencyKey}` : undefined,
          });
          firstOrderReservationId = reservation.reservationId;
          firstOrderCalculation = reservation.calculation;
        }
      }
    } catch (err: any) {
      if (err.statusCode === 409) throw err;
      console.warn('Shipping promotion check warning:', err.message);
    }

    // 2. Voucher Calculation & Authoritative Breakdown
    const requestedVoucherCodes: string[] = rawVoucherCodes
      ? (Array.isArray(rawVoucherCodes) ? rawVoucherCodes : [rawVoucherCodes])
      : cart?.appliedVouchers
        ? cart.appliedVouchers.split(',').map((c: string) => c.trim())
        : cart?.couponCode
          ? [cart.couponCode]
          : [];

    const cartEvalItems: CartEvaluationItem[] = orderCheckoutItems.map((it) => {
      const campaignOffer = resolvedCampaignOfferMap.get(it.id);
      const effectiveBasePrice = campaignOffer
        ? campaignOffer.campaignPrice
        : (it.variant?.price ?? it.product.price);
      return {
        id: it.id,
        cartItemId: it.id,
        productId: it.productId,
        variantId: it.variantId,
        storeId: it.product.storeId,
        sellerId: it.product.store?.sellerId || it.product.store?.seller?.id || fallbackSeller?.id || '',
        categoryId: it.product.categoryId,
        productNameAr: it.product.nameAr,
        productNameEn: it.product.nameEn,
        unitPrice: TaxMath.toNumber(effectiveBasePrice),
        quantity: it.quantity,
        totalPrice: TaxMath.multiply(effectiveBasePrice, it.quantity),
        isFlashSale: it.isFlashSale,
        flashSaleUnitPrice: it.flashSaleUnitPrice != null ? TaxMath.toNumber(it.flashSaleUnitPrice) : null,
      };
    });

    let voucherCalcResult = null;
    let appliedVouchersList: any[] = [];
    if (requestedVoucherCodes.length > 0) {
      const normalizedCodes = requestedVoucherCodes.map((c: string) =>
        c.trim().toUpperCase().replace(/[\s\-_]+/g, '')
      );
      const activeVouchers = await prisma.voucher.findMany({
        where: {
          normalizedCode: { in: normalizedCodes },
        },
        include: { products: true, categories: true },
      });

      voucherCalcResult = await VoucherCalculationService.calculateCartDiscounts({
        customerId: req.user!.userId,
        items: cartEvalItems,
        shippingFee: quote.totalDeliveryFee,
        sellerDeliveryFees: quote.sellerQuotes.map((sq: any) => ({
          sellerId: sq.sellerId,
          deliveryFee: sq.deliveryFee,
        })),
        vouchers: activeVouchers,
        currency: config.marketplace.currency || 'YER',
      });
      appliedVouchersList = voucherCalcResult.appliedVouchers;
    }

    const platformDiscount = voucherCalcResult ? voucherCalcResult.platformDiscount : 0;
    const sellerDiscount = voucherCalcResult ? voucherCalcResult.sellerDiscount : 0;
    const rawVoucherShippingDiscount = voucherCalcResult ? voucherCalcResult.shippingDiscount : 0;
    const activeShippingDiscount = universalCalculation
      ? universalCalculation.shippingPromotionDiscount
      : (firstOrderCalculation?.shippingPromotionDiscount ?? 0);

    const promoPlatformSubsidy = universalCalculation
      ? universalCalculation.platformShippingSubsidy
      : (firstOrderCalculation?.platformShippingSubsidy ?? 0);

    const promoSellerContribution = universalCalculation
      ? universalCalculation.sellerShippingContribution
      : (firstOrderCalculation?.sellerShippingContribution ?? 0);

    const promoSellerReimbursement = universalCalculation
      ? universalCalculation.sellerDeliveryReimbursement
      : (firstOrderCalculation?.sellerDeliveryReimbursement ?? 0);

    const promoCostBearer = universalCalculation
      ? universalCalculation.fundingType
      : (firstOrderCalculation?.costBearer ?? (rawVoucherShippingDiscount > 0 ? 'PLATFORM' : null));

    const activePromotionId = universalReservationId || firstOrderReservationId;
    const activePromotionType = appliedUniversalPromotion
      ? appliedUniversalPromotion.promotionType
      : (isShippingPromotionEligible ? 'FIRST_ORDER_FREE_SHIPPING' : (rawVoucherShippingDiscount > 0 ? 'VOUCHER' : null));
    const activePromotionName = appliedUniversalPromotion
      ? (appliedUniversalPromotion.promotionNameAr || appliedUniversalPromotion.promotionName)
      : (isShippingPromotionEligible ? 'شحن مجاني على أول طلب' : null);

    // Total shipping discount combines promotional shipping discount and any voucher shipping discount (capped at total delivery fee)
    const effectiveShippingDiscount = Math.min(
      quote.totalDeliveryFee,
      TaxMath.add(activeShippingDiscount, rawVoucherShippingDiscount)
    );
    const effectiveCustomerShippingCharge = TaxMath.nonNegative(TaxMath.subtract(quote.totalDeliveryFee, effectiveShippingDiscount));

    const platformFunding = TaxMath.add(voucherCalcResult?.platformFunding ?? 0, promoPlatformSubsidy);
    const sellerFunding = TaxMath.add(voucherCalcResult?.sellerFunding ?? 0, promoSellerContribution);
    const deliveryFee = effectiveCustomerShippingCharge;

    // ── SOUQNAA Coins Authoritative Calculation (§13, §14, §16, §51, §52) ──
    let coinsAccepted = 0;
    let coinDiscount = 0;
    let coinConversionRate = 100.0;
    let rewardPolicyVersion = '1.0.0';
    let coinReservationRecord: any = null;

    const effectiveCoins = coinsToUse !== undefined ? coinsToUse : coinsUsed;
    const effectiveReservationId = coinReservationId || coinQuoteId;

    if (effectiveUseCoins || effectiveReservationId) {
      const isCoinsEnabled = await RewardsConfigService.isEnabled('rewards_coins.enabled');
      const isRedemptionEnabled = await RewardsConfigService.isEnabled('rewards_coin_redemption.enabled');

      if (isCoinsEnabled && isRedemptionEnabled) {
        const rules = await RewardsConfigService.getRules();
        coinConversionRate = rules.redemptionRatio || 100.0;
        rewardPolicyVersion = rules.version || '1.0.0';

        // Check if there is an active reservation
        if (effectiveReservationId) {
          const resRec = await prisma.coinReservation.findUnique({
            where: { id: effectiveReservationId },
          });
          if (
            resRec &&
            resRec.customerId === req.user!.userId &&
            resRec.status === 'RESERVED' &&
            resRec.expiresAt > new Date()
          ) {
            coinReservationRecord = resRec;
            coinsAccepted = resRec.coins;
            coinDiscount = TaxMath.toNumber(resRec.discountAmount);
          }
        }

        // If no reservation or reservation expired, calculate dynamically on server
        if (!coinReservationRecord) {
          const availableCoins = await RewardsLedgerService.getAuthoritativeBalance(req.user!.userId);
          const eligibleSubtotal = TaxMath.nonNegative(TaxMath.subtract(subtotal, TaxMath.add(platformDiscount, sellerDiscount)));

          if (
            eligibleSubtotal >= (rules.minOrderAmount || 200) &&
            availableCoins >= (rules.minCoinsRequired || 50)
          ) {
            const maxOrderDiscount = TaxMath.multiply(eligibleSubtotal, rules.maxOrderPercentage || 0.20);
            const coinsForMaxDiscount = Math.floor(TaxMath.multiply(maxOrderDiscount, coinConversionRate));
            const maxUsable = Math.min(
              availableCoins,
              coinsForMaxDiscount,
              rules.maxCoinsPerOrder || 2000
            );

            const requested = effectiveCoins !== undefined ? Math.max(0, parseInt(String(effectiveCoins), 10)) : maxUsable;
            coinsAccepted = Math.min(requested, maxUsable);
            coinDiscount = TaxMath.divide(coinsAccepted, coinConversionRate);
          }
        }
      }
    }

    // ==========================================
    // SOUQNAA Centralized Production-Grade Tax Engine
    // ==========================================
    const taxCalculationItems = orderCheckoutItems.map((ci) => {
      let unitPrice: any = ci.variant?.price ?? ci.product.price;
      if (ci.isFlashSale && ci.flashSaleUnitPrice) {
        unitPrice = ci.flashSaleUnitPrice;
      } else {
        const campaignOffer = resolvedCampaignOfferMap.get(ci.id);
        if (campaignOffer) {
          unitPrice = campaignOffer.campaignPrice;
        }
      }
      const itemAllocations = voucherCalcResult?.allocations.filter((a) => a.cartItemId === ci.id) || [];
      const itemVoucherDiscount = TaxMath.toNumber(TaxMath.sumExact(itemAllocations.map((a) => a.discountAmount)));
      const sellerId = ci.product.store?.sellerId || ci.product.store?.seller?.id || fallbackSeller?.id || '';

      return {
        id: ci.id,
        productId: ci.productId,
        variantId: ci.variantId || null,
        sellerId,
        categoryId: ci.product.categoryId || null,
        productNameAr: ci.product.nameAr,
        productNameEn: ci.product.nameEn,
        unitPrice: TaxMath.toNumber(unitPrice),
        quantity: ci.quantity,
        discountAmount: itemVoucherDiscount,
      };
    });

    const taxResult = await TaxEngine.calculateCartTax({
      items: taxCalculationItems,
      shippingAmount: deliveryFee,
      customerId: req.user!.userId,
      currency: 'YER',
    });

    const taxAmount = taxResult.totalTax;
    const totalDiscounts = TaxMath.add(TaxMath.add(platformDiscount, sellerDiscount), coinDiscount);
    const total = TaxMath.nonNegative(
      TaxMath.add(
        TaxMath.add(TaxMath.subtract(subtotal, totalDiscounts), deliveryFee),
        taxResult.priceIncludesTax ? 0 : taxAmount
      )
    );

    // 0. Atomically reserve sequence and generate public order numbers
    const orderNumberData = await OrderNumberService.generateNextOrderNumber();

    const { newOrder, createdSellerOrders } = await prisma.$transaction(async (tx) => {
      // Repeat financial-risk validation under the same transaction as order
      // creation. IDs are locked in a stable order to reduce deadlock risk.
      await SellerFinancialRiskService.assertCheckoutEligibleForSellers(
        tx,
        Array.from(sellerGroups.keys())
      );

      // Maps to associate immutable snapshots
      const sellerOrderMap = new Map<string, string>();
      const orderItemMap = new Map<string, string>();

      // 1. Create main parent order with coin snapshot (§82) and taxAmount
      const createdOrder = await tx.order.create({
        data: {
          orderNumber: orderNumberData.orderNumber,
          orderSequence: orderNumberData.orderSequence,
          displayOrderNumber: orderNumberData.displayOrderNumber,
          idempotencyKey: idempotencyKey || null,
          userId: req.user!.userId,
          deliveryAddressId: address ? address.id : null,
          isDigitalOnly,
          hasDigitalItems,
          deliveryMethodId: parentDeliveryMethodId || null,
          status: OrderStatus.PENDING,
          currency: 'YER',
          subtotal,
          deliveryFee,
          discountAmount: totalDiscounts,
          taxAmount,
          total,
          notes,
          couponCode: appliedVouchersList.length > 0 ? appliedVouchersList.map((v) => v.code).join(',') : (cart?.couponCode || null),
          voucherId: appliedVouchersList[0]?.id || null,
          voucherCode: appliedVouchersList[0]?.code || null,
          platformDiscount,
          sellerDiscount,
          shippingDiscount: effectiveShippingDiscount,
          platformFunding,
          sellerFunding,
          originalShippingAmount: quote.totalDeliveryFee,
          shippingPromotionDiscount: effectiveShippingDiscount,
          customerShippingCharge: deliveryFee,
          platformShippingSubsidy: promoPlatformSubsidy,
          sellerShippingContribution: promoSellerContribution,
          sellerDeliveryReimbursement: promoSellerReimbursement,
          shippingCostBearer: promoCostBearer,
          shippingPromotionId: activePromotionId,
          shippingPromotionType: activePromotionType,
          shippingPromotionName: activePromotionName,
          shippingPromotionAppliedAt: isShippingPromotionEligible || effectiveShippingDiscount > 0 ? new Date() : null,
          deliveryScheduleType: finalScheduleType as any,
          deliveryDate: deliveryDate ? new Date(deliveryDate) : undefined,
          deliveryTimeSlotId: deliveryTimeSlotId || undefined,
          // SOUQNAA Coins Snapshot (§82)
          coinsUsed: coinsAccepted,
          coinDiscount,
          coinConversionRate,
          rewardPolicyVersion,
        },
      });

      const sellerOrdersList: Array<{
        id: string;
        sellerId: string;
        sellerOrderNumber: string;
        sellerSubtotal: number;
        customerDeliveryCharge: number;
        shippingPromotionDiscount: number;
      }> = [];

      // 2. Create immutable Address Snapshot (only if physical delivery address exists)
      if (address) {
        await tx.orderDeliveryAddress.create({
          data: {
            orderId: createdOrder.id,
            recipientName: address.recipientName,
            recipientPhone: address.recipientPhone,
            street: address.street,
            buildingNumber: address.buildingNumber,
            apartmentNumber: address.apartmentNumber,
            cityName: address.city?.nameAr ?? 'صنعاء',
            districtName: address.district?.nameAr ?? null,
            latitude: address.latitude,
            longitude: address.longitude,
          },
        });
      }

      // 3. Create Status History
      await tx.orderStatusHistory.create({
        data: {
          orderId: createdOrder.id,
          fromStatus: null,
          toStatus: 'PENDING',
          status: OrderStatus.PENDING,
          changedBy: req.user!.userId,
          changedByRole: 'CUSTOMER',
          note: 'تم إنشاء الطلب بنجاح وهو بانتظار قبول المتجر',
        },
      });

      // 4. Create Seller Orders & reserve inventory
      let subOrderIndex = 0;
      for (const [sellerId, items] of sellerGroups.entries()) {
        subOrderIndex++;
        const sellerOrderNumber = OrderNumberService.generateSellerOrderNumber(
          orderNumberData.orderNumber,
          subOrderIndex
        );

        const getEffectiveItemPrice = (i: any) =>
          i.isFlashSale && i.flashSaleUnitPrice != null
            ? i.flashSaleUnitPrice
            : (resolvedCampaignOfferMap.get(i.id)?.campaignPrice ?? i.variant?.price ?? i.product.price);

        const sellerSubtotal = TaxMath.toNumber(
          TaxMath.sumExact(items.map((i) => TaxMath.multiplyExact(getEffectiveItemPrice(i), i.quantity)))
        );

        let totalCommissionAmountDec = TaxMath.toDecimal(0);
        for (const i of items) {
          const itemTotalDec = TaxMath.multiplyExact(getEffectiveItemPrice(i), i.quantity);
          let effectiveRate: Prisma.Decimal | number = defaultCommissionRate;

          if (i.product.commissionRate !== null && i.product.commissionRate !== undefined) {
            effectiveRate = i.product.commissionRate;
          } else if (
            i.product.store?.seller?.commissionRate !== null &&
            i.product.store?.seller?.commissionRate !== undefined
          ) {
            effectiveRate = i.product.store.seller.commissionRate;
          } else if (
            i.product.category?.commissionRate !== null &&
            i.product.category?.commissionRate !== undefined
          ) {
            effectiveRate = i.product.category.commissionRate;
          }

          totalCommissionAmountDec = TaxMath.addExact(
            totalCommissionAmountDec,
            TaxMath.multiplyExact(itemTotalDec, effectiveRate, 4)
          );
        }
        const totalCommissionAmount = TaxMath.toNumber(totalCommissionAmountDec);

        const sellerAlloc = (universalCalculation?.sellerBreakdown?.find((b: any) => b.sellerId === sellerId)) ||
          (firstOrderCalculation?.sellerBreakdown?.find((b) => b.sellerId === sellerId));
        const sq = quote.sellerQuotes.find((q: any) => q.sellerId === sellerId);
        const sellerBreakdown = voucherCalcResult?.sellerBreakdowns?.[sellerId];
        const sellerVoucherDiscount = sellerBreakdown?.sellerDiscount || 0;
        const sellerPlatformDiscount = sellerBreakdown?.platformDiscount || 0;
        const sellerVoucherShipDiscount = sellerBreakdown?.shippingDiscount || 0;
        const sellerVoucherShipFunding = sellerBreakdown?.shippingFundingType || 'PLATFORM';

        const origSellerDelivery = sellerAlloc?.originalDeliveryFee ?? (allocatedSellerDeliveryMap.get(sellerId) ?? (sq?.deliveryFee ?? 0.0));
        const promoShipDiscount = sellerAlloc?.shippingPromotionDiscount ?? 0.0;
        const totalSellerShipDiscount = Math.min(origSellerDelivery, TaxMath.add(promoShipDiscount, sellerVoucherShipDiscount));
        const sellerCustCharge = TaxMath.nonNegative(TaxMath.subtract(origSellerDelivery, totalSellerShipDiscount));

        const promoPlatSubsidy = sellerAlloc?.platformShippingSubsidy ?? 0.0;
        const promoContrib = sellerAlloc?.sellerShippingContribution ?? 0.0;

        const voucherPlatSubsidy = sellerVoucherShipFunding === 'PLATFORM' ? sellerVoucherShipDiscount : 0.0;
        const voucherContrib = sellerVoucherShipFunding === 'SELLER' ? sellerVoucherShipDiscount : 0.0;

        const sellerPlatSubsidy = TaxMath.add(promoPlatSubsidy, voucherPlatSubsidy);
        const sellerContrib = TaxMath.add(promoContrib, voucherContrib);
        const sellerReimburse = sellerPlatSubsidy;

        // Seller delivery entitlement:
        // Sum of customer-paid delivery charge and platform delivery reimbursement (net of seller contribution).
        const effectiveSellerDeliveryEntitlement = TaxMath.add(sellerCustCharge, sellerReimburse);

        const sellerPayout = TaxMath.nonNegative(
          TaxMath.add(
            TaxMath.subtract(TaxMath.subtract(sellerSubtotal, sellerVoucherDiscount), totalCommissionAmount),
            effectiveSellerDeliveryEntitlement
          )
        );

        const sellerTaxBreakdown = taxResult.sellerBreakdowns[sellerId];
        const sellerTaxAmount = sellerTaxBreakdown ? sellerTaxBreakdown.sellerTotalTax : 0;

        const sellerDeliveryMethod = resolvedSellerDeliveryMethods.get(sellerId) || defaultDeliveryMethod;

        const sellerHasPhysical = items.some((it) => !isItemDigital(it));
        const sellerIsDigitalOnly = !sellerHasPhysical;
        const sellerHasDigital = items.some((it) => isItemDigital(it));

        const sellerOrder = await tx.sellerOrder.create({
          data: {
            orderId: createdOrder.id,
            sellerId,
            sellerOrderNumber,
            subOrderIndex,
            isDigitalOnly: sellerIsDigitalOnly,
            hasDigitalItems: sellerHasDigital,
            deliveryMethodId: sellerDeliveryMethod?.id || null,
            status: SellerOrderStatus.PENDING,
            subtotal: sellerSubtotal,
            deliveryFee: sellerCustCharge,
            originalDeliveryFee: origSellerDelivery,
            shippingPromotionDiscount: totalSellerShipDiscount,
            customerDeliveryCharge: sellerCustCharge,
            platformShippingSubsidy: sellerPlatSubsidy,
            sellerShippingContribution: sellerContrib,
            sellerDeliveryReimbursement: sellerReimburse,
            shippingCostBearer: promoCostBearer || (sellerVoucherShipDiscount > 0 ? sellerVoucherShipFunding : null),
            taxAmount: sellerTaxAmount,
            commissionAmount: totalCommissionAmount,
            sellerPayout,
            voucherDiscountAmount: TaxMath.add(sellerVoucherDiscount, sellerPlatformDiscount),
            sellerFundedDiscount: sellerVoucherDiscount,
            platformFundedDiscount: sellerPlatformDiscount,
          },
        });
        sellerOrderMap.set(sellerId, sellerOrder.id);
        sellerOrdersList.push({
          id: sellerOrder.id,
          sellerId,
          sellerOrderNumber,
          sellerSubtotal,
          customerDeliveryCharge: sellerCustCharge,
          shippingPromotionDiscount: totalSellerShipDiscount,
        });

        // Create Seller Order status history
        await tx.orderStatusHistory.create({
          data: {
            orderId: createdOrder.id,
            sellerOrderId: sellerOrder.id,
            fromStatus: null,
            toStatus: 'PENDING',
            status: OrderStatus.PENDING,
            changedBy: req.user!.userId,
            changedByRole: 'CUSTOMER',
            note: 'تم إنشاء طلب المتجر الفرعي بنجاح',
          },
        });

        // Create Order Items & Reserve Inventory
        for (const i of items) {
          let unitPrice: any = i.variant?.price ?? i.product.price;
          let flashItemMeta: any = null;
          let campaignOfferMeta: ActiveCampaignItemOffer | null = null;

          if (i.isFlashSale && i.flashSaleReservationId) {
            const resRecord = await prisma.flashSaleReservation.findUnique({
              where: { id: i.flashSaleReservationId },
              include: { flashSaleItem: true },
            });
            if (resRecord && resRecord.status === 'RESERVED') {
              unitPrice = resRecord.unitPrice;
              flashItemMeta = resRecord.flashSaleItem;
            }
          } else {
            const resolvedCamp = resolvedCampaignOfferMap.get(i.id) || null;
            if (resolvedCamp) {
              unitPrice = resolvedCamp.campaignPrice;
              campaignOfferMeta = resolvedCamp;
            }
          }

          const originalPrice = i.variant?.price ?? i.product.price;
          const itemAllocations = voucherCalcResult?.allocations.filter((a) => a.cartItemId === i.id) || [];
          const itemVoucherDiscount = TaxMath.toNumber(TaxMath.sumExact(itemAllocations.map((a) => a.discountAmount)));

          const itemTax = taxResult.breakdown.find((b) => b.itemId === i.id);
          const itemTaxAmount = itemTax ? itemTax.taxAmount : 0;

          const itemIsDigital = isItemDigital(i);

          const hasUnitDiscount = Boolean(i.isFlashSale || campaignOfferMeta);
          const createdOrderItem = await tx.orderItem.create({
            data: {
              sellerOrderId: sellerOrder.id,
              productId: i.productId,
              variantId: i.variantId,
              productNameAr: i.product.nameAr,
              productNameEn: i.product.nameEn,
              unitPrice,
              quantity: i.quantity,
              totalPrice: TaxMath.multiply(unitPrice, i.quantity),
              taxAmount: itemTaxAmount,
              voucherDiscountAmount: itemVoucherDiscount,
              fulfillmentType: itemIsDigital ? 'DIGITAL' : 'PHYSICAL',
              digitalFulfillmentStatus: itemIsDigital ? 'PENDING' : null,
              isFlashSale: i.isFlashSale ?? false,
              campaignId: flashItemMeta?.campaignId || campaignOfferMeta?.campaignId || null,
              flashSaleItemId: i.flashSaleItemId || null,
              originalPrice,
              flashSalePrice: i.isFlashSale ? unitPrice : null,
              discountType: flashItemMeta?.discountType || (campaignOfferMeta ? 'CAMPAIGN' : null),
              discountValue: flashItemMeta?.discountValue || (campaignOfferMeta ? campaignOfferMeta.discountPercent : null),
              discountAmount: hasUnitDiscount
                ? TaxMath.multiply(TaxMath.nonNegativeExact(TaxMath.subtractExact(originalPrice, unitPrice)), i.quantity)
                : 0,
              allocatedStock: flashItemMeta?.allocatedStock || (campaignOfferMeta ? campaignOfferMeta.campaignStock : null),
            },
          });
          orderItemMap.set(i.id, createdOrderItem.id);

          if (campaignOfferMeta) {
            const committed = await campaignPricingService.commitDirectCampaignSale(
              tx,
              campaignOfferMeta.campaignProductId,
              i.quantity
            );
            if (!committed) {
              throw new AppError(
                `عذراً، نفدت كمية عرض الحملة للمنتج: ${i.product.nameAr}. يرجى إعادة المحاولة.`,
                400,
                'CAMPAIGN_STOCK_EXHAUSTED'
              );
            }
          }

          if (itemIsDigital) {
            await tx.digitalFulfillment.create({
              data: {
                orderItemId: createdOrderItem.id,
                orderId: createdOrder.id,
                sellerOrderId: sellerOrder.id,
                productId: i.productId,
                customerId: req.user!.userId,
                deliveryType: i.product.digitalDeliveryType || 'CODE',
                status: 'PENDING',
                idempotencyKey: `init_df_${createdOrderItem.id}`,
              },
            });
          }

          // Tag allocations with orderItemId
          for (const alloc of itemAllocations) {
            alloc.orderItemId = createdOrderItem.id;
          }

          // If Flash Sale: Convert reservation (increments soldStock and releases reservation)
          if (i.isFlashSale && i.flashSaleReservationId) {
            await flashSaleService.convertReservation(i.flashSaleReservationId, createdOrder.id);
          } else {
            // Standard inventory reservation
            if (i.variantId) {
              await tx.productVariant.update({
                where: { id: i.variantId },
                data: { stockQuantity: { decrement: i.quantity } },
              });
            } else if (i.fulfillmentType !== 'DIGITAL') {
              await tx.inventory.upsert({
                where: { productId: i.productId },
                update: { reserved: { increment: i.quantity } },
                create: {
                  productId: i.productId,
                  quantity: 100,
                  reserved: i.quantity,
                },
              });
            }
          }
        }

        // Add to seller pending balance (seller payout strictly excludes tax liability)
        await tx.sellerBalance.upsert({
          where: { sellerId },
          update: { pendingBalance: { increment: sellerPayout } },
          create: {
            sellerId,
            pendingBalance: sellerPayout,
            availableBalance: 0,
            withdrawnBalance: 0,
          },
        });
      }

      // 4.1 Save immutable Order Tax Snapshots (Section 9 & Section 10)
      await TaxEngine.createOrderTaxSnapshots(
        tx,
        createdOrder.id,
        taxResult,
        sellerOrderMap,
        orderItemMap
      );

      // 5. Record immutable Voucher Redemptions and item allocations
      if (voucherCalcResult && appliedVouchersList.length > 0) {
        await VoucherRedemptionService.redeemVouchersForOrder({
          tx,
          orderId: createdOrder.id,
          customerId: req.user!.userId,
          currency: config.marketplace.currency || 'YER',
          vouchers: appliedVouchersList,
          allocations: voucherCalcResult.allocations,
          shippingDiscount: voucherCalcResult.shippingDiscount,
          idempotencyKey: (req.headers['idempotency-key'] as string) || undefined,
        });
      }

      // 5.2 Authoritatively Consume Shipping Promotion Reservation & Record Financial Ledger Entries
      if (universalReservationId && universalCalculation) {
        await ShippingPromotionReservationEngine.consume(tx, {
          reservationId: universalReservationId,
          orderId: createdOrder.id,
          calculation: universalCalculation,
        });

        // Record Platform Subsidy Debit in Financial Ledger
        if (universalCalculation.platformShippingSubsidy > 0) {
          await tx.financialTransaction.create({
            data: {
              transactionNumber: `FTX-SUB-${orderNumberData.orderNumber}`,
              type: 'SHIPPING_SUBSIDY_PLATFORM' as any,
              orderId: createdOrder.id,
              amount: universalCalculation.platformShippingSubsidy,
              direction: 'DEBIT',
              currency: 'YER',
              description: `دعم المنصة لرسوم التوصيل - عرض ${activePromotionName || 'شحن ترويجي'}`,
            },
          });
        }

        // Record Seller Delivery Reimbursements & Contributions per seller in Financial Ledger
        for (const alloc of universalCalculation.sellerBreakdown) {
          if (alloc.sellerDeliveryReimbursement > 0) {
            await tx.financialTransaction.create({
              data: {
                transactionNumber: `FTX-REIMB-${orderNumberData.orderNumber}-${alloc.sellerId.slice(0, 6)}`,
                type: 'SELLER_DELIVERY_REIMBURSEMENT' as any,
                orderId: createdOrder.id,
                sellerId: alloc.sellerId,
                amount: alloc.sellerDeliveryReimbursement,
                direction: 'CREDIT',
                currency: 'YER',
                description: `تعويض رسوم التوصيل للبائع - عرض ${activePromotionName || 'شحن ترويجي'}`,
              },
            });
          }
          if (alloc.sellerShippingContribution > 0) {
            await tx.financialTransaction.create({
              data: {
                transactionNumber: `FTX-CONTRIB-${orderNumberData.orderNumber}-${alloc.sellerId.slice(0, 6)}`,
                type: 'SELLER_SHIPPING_CONTRIBUTION' as any,
                orderId: createdOrder.id,
                sellerId: alloc.sellerId,
                amount: alloc.sellerShippingContribution,
                direction: 'DEBIT',
                currency: 'YER',
                description: `مساهمة البائع في رسوم التوصيل - عرض ${activePromotionName || 'شحن ترويجي'}`,
              },
            });
          }
        }
      } else if (firstOrderReservationId && firstOrderCalculation) {
        await FirstOrderPromotionReservationService.consumeReservation(tx, {
          reservationId: firstOrderReservationId,
          orderId: createdOrder.id,
          calculation: firstOrderCalculation,
        });

        // Record Platform Subsidy Debit in Financial Ledger
        if (firstOrderCalculation.platformShippingSubsidy > 0) {
          await tx.financialTransaction.create({
            data: {
              transactionNumber: `FTX-SUB-${orderNumberData.orderNumber}`,
              type: 'SHIPPING_SUBSIDY_PLATFORM' as any,
              orderId: createdOrder.id,
              amount: firstOrderCalculation.platformShippingSubsidy,
              direction: 'DEBIT',
              currency: 'YER',
              description: 'دعم المنصة لرسوم التوصيل - عرض الشحن المجاني للطلب الأول',
            },
          });
        }

        // Record Seller Delivery Reimbursements & Contributions per seller in Financial Ledger
        for (const alloc of firstOrderCalculation.sellerBreakdown) {
          if (alloc.sellerDeliveryReimbursement > 0) {
            await tx.financialTransaction.create({
              data: {
                transactionNumber: `FTX-REIMB-${orderNumberData.orderNumber}-${alloc.sellerId.slice(0, 6)}`,
                type: 'SELLER_DELIVERY_REIMBURSEMENT' as any,
                orderId: createdOrder.id,
                sellerId: alloc.sellerId,
                amount: alloc.sellerDeliveryReimbursement,
                direction: 'CREDIT',
                currency: 'YER',
                description: 'تعويض رسوم التوصيل للبائع - عرض الشحن المجاني للطلب الأول',
              },
            });
          }
          if (alloc.sellerShippingContribution > 0) {
            await tx.financialTransaction.create({
              data: {
                transactionNumber: `FTX-CONTRIB-${orderNumberData.orderNumber}-${alloc.sellerId.slice(0, 6)}`,
                type: 'SELLER_SHIPPING_CONTRIBUTION' as any,
                orderId: createdOrder.id,
                sellerId: alloc.sellerId,
                amount: alloc.sellerShippingContribution,
                direction: 'DEBIT',
                currency: 'YER',
                description: 'مساهمة البائع في رسوم التوصيل للطلب الأول',
              },
            });
          }
        }
      } else if (rawVoucherShippingDiscount > 0) {
        // Platform or Seller-funded Voucher Free Shipping Ledger Entries
        const shippingVoucher = appliedVouchersList.find((v) => v.voucherType === 'FREE_SHIPPING');
        const fundingType = shippingVoucher?.fundingType || 'PLATFORM';

        if (fundingType === 'PLATFORM') {
          await tx.financialTransaction.create({
            data: {
              transactionNumber: `FTX-SUB-${orderNumberData.orderNumber}`,
              type: 'SHIPPING_SUBSIDY_PLATFORM' as any,
              orderId: createdOrder.id,
              amount: rawVoucherShippingDiscount,
              direction: 'DEBIT',
              currency: 'YER',
              description: `دعم المنصة لرسوم التوصيل - قسيمة شحن مجاني (${shippingVoucher?.code || 'VOUCHER'})`,
            },
          });

          // Record seller delivery reimbursements per child seller order
          for (const sOrder of sellerOrdersList) {
            const sBreakdown = voucherCalcResult?.sellerBreakdowns?.[sOrder.sellerId];
            const sShipDiscount = sBreakdown?.shippingDiscount || 0;
            if (sShipDiscount > 0) {
              await tx.financialTransaction.create({
                data: {
                  transactionNumber: `FTX-REIMB-${orderNumberData.orderNumber}-${sOrder.sellerId.slice(0, 6)}`,
                  type: 'SELLER_DELIVERY_REIMBURSEMENT' as any,
                  orderId: createdOrder.id,
                  sellerId: sOrder.sellerId,
                  amount: sShipDiscount,
                  direction: 'CREDIT',
                  currency: 'YER',
                  description: `تعويض المنصة للمتجر عن قسيمة التوصيل المجاني للطلب الفرعي #${sOrder.sellerOrderNumber}`,
                },
              });
            }
          }
        }
      }

      // 5.1 Atomically Redeem SOUQNAA Coins via FIFO Ledger (§8, §16, §17, §18)
      if (coinsAccepted > 0) {
        const coinDebitResult = await RewardsLedgerService.debitCoinsFIFO(
          {
            customerId: req.user!.userId,
            coins: coinsAccepted,
            type: RewardTxType.REDEEM,
            source: RewardTxSource.PURCHASE,
            referenceType: 'ORDER',
            referenceId: createdOrder.id,
            idempotencyKey: `orderRedeem:${createdOrder.id}`,
            descriptionAr: `استخدام عملات سوقناا في الطلب #${orderNumberData.displayOrderNumber} (خصم ${coinDiscount} ر.ي)`,
            descriptionEn: `SOUQNAA Coins redeemed on order #${orderNumberData.displayOrderNumber} (${coinDiscount} YER discount)`,
          },
          tx
        );

        if (coinReservationRecord) {
          await tx.coinReservation.update({
            where: { id: coinReservationRecord.id },
            data: {
              status: 'CONFIRMED',
              orderId: createdOrder.id,
            },
          });
        }

        await tx.order.update({
          where: { id: createdOrder.id },
          data: { coinTransactionId: coinDebitResult.transaction.id },
        });
      }

      // 6. Handle Wallet Debit & Create Payment record
      // Security fix: Client-supplied instantPay is strictly eliminated.
      // Payment status is derived exclusively from committed wallet debit or gateway verification.
      const isWalletPayment = mappedPaymentMethod === PaymentMethodType.WALLET;
      const isYemeniWallet = mappedPaymentMethod === PaymentMethodType.YEMENI_WALLET;
      const effectiveProvider = walletProvider || (isWalletPayment ? 'SOUQNAAPAY' : (isYemeniWallet ? pmUpper : null));

      // Atomically debit customer wallet if paid using SOUQNApay / internal wallet
      if (isWalletPayment) {
        await CustomerWalletService.debitForOrder(
          {
            customerId: req.user!.userId,
            orderId: createdOrder.id,
            orderNumber: createdOrder.orderNumber,
            amount: total,
            currency: 'YER',
          },
          tx
        );
      }

      const sanitizedReceiptUrl =
        typeof walletReceiptUrl === 'string' && walletReceiptUrl.trim().length > 0
          ? walletReceiptUrl.trim()
          : null;

      const createdPayment = await tx.payment.create({
        data: {
          orderId: createdOrder.id,
          method: mappedPaymentMethod,
          amount: total,
          status: isWalletPayment ? PaymentStatus.PAID : PaymentStatus.PENDING,
          paidAt: isWalletPayment ? new Date() : null,
          transactionId: isWalletPayment ? `WTX-SQP-${createdOrder.orderNumber}` : (walletTransactionRef || null),
          walletProvider: effectiveProvider,
          walletSenderNumber: walletSenderNumber || null,
          walletTransactionRef: walletTransactionRef || null,
          walletReceiptUrl: sanitizedReceiptUrl,
        },
      });

      if (isWalletPayment) {
        await tx.paymentTransaction.create({
          data: {
            paymentId: createdPayment.id,
            gateway: 'SOUQNAAPAY',
            referenceId: createdPayment.transactionId,
            amount: total,
            status: PaymentStatus.PAID, // WALLET_DEBIT authoritative SOUQNAAPAY settlement
            rawResponse: JSON.stringify({
              channel: 'WALLET_DEBIT',
              paidAt: new Date(),
              transactionId: createdPayment.transactionId,
            }),
          },
        });

        // Add history record for SOUQNApay payment
        await tx.orderStatusHistory.create({
          data: {
            orderId: createdOrder.id,
            status: OrderStatus.PENDING,
            toStatus: OrderStatus.PENDING,
            changedBy: req.user!.userId,
            changedByRole: 'CUSTOMER',
            note: 'طريقة الدفع: SOUQNApay (سوقناا باي) - تم الدفع التلقائي الفوري وتأكيد العملية بدون انتظار موافقة الإدارة',
          },
        });
      } else if (isYemeniWallet || walletTransactionRef) {
        await tx.paymentTransaction.create({
          data: {
            paymentId: createdPayment.id,
            gateway: effectiveProvider || 'YEMENI_WALLET',
            referenceId: walletTransactionRef || null,
            amount: total,
            status: PaymentStatus.PENDING,
            rawResponse: JSON.stringify({
              walletProvider: effectiveProvider,
              walletSenderNumber,
              walletTransactionRef,
              walletReceiptUrl: sanitizedReceiptUrl,
              channel: 'MANUAL_WALLET_TRANSFER',
              submittedAt: new Date(),
            }),
          },
        });

        // Add history record detailing manual wallet transfer
        await tx.orderStatusHistory.create({
          data: {
            orderId: createdOrder.id,
            status: OrderStatus.PENDING,
            toStatus: OrderStatus.PENDING,
            changedBy: req.user!.userId,
            changedByRole: 'CUSTOMER',
            note: `طريقة الدفع: محفظة يمنية (${effectiveProvider || 'عامة'}) - مرجع التحويل: ${walletTransactionRef || 'بانتظار الإشعار'}`,
          },
        });
      }

      // 7. Clear Cart
      if (isBuyNowFlow) {
        // Buy Now directly purchases without touching or clearing persistent cart
      } else if (Array.isArray(selectedCartItemIds) && selectedCartItemIds.length > 0 && cart) {
        await tx.cartItem.deleteMany({
          where: {
            id: { in: selectedCartItemIds.map(String) },
            cartId: cart.id,
          },
        });
      } else if (cart) {
        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      }
      return { newOrder: createdOrder, createdSellerOrders: sellerOrdersList };
    });

    // Reserve scheduled slot atomically if scheduled (strictly physical deliveries only)
    if (!isDigitalOnly && finalScheduleType === 'SCHEDULED' && deliveryTimeSlotId && deliveryDate) {
      await deliverySlotService.reserveSlot(newOrder.id, deliveryTimeSlotId, deliveryDate);
    }

    // Save DeliveryQuoteSnapshots per seller order
    for (const so of createdSellerOrders) {
      const sq = quote.sellerQuotes.find((q: any) => q.sellerId === so.sellerId);
      if (sq) {
        const sellerAlloc = (universalCalculation?.sellerBreakdown?.find((b: any) => b.sellerId === so.sellerId)) ||
          (firstOrderCalculation?.sellerBreakdown?.find((b) => b.sellerId === so.sellerId));
        const sellerCustCharge =
          (so as any).customerDeliveryCharge ??
          sellerAlloc?.customerDeliveryCharge ??
          allocatedSellerDeliveryMap.get(so.sellerId) ??
          (sq?.deliveryFee ?? 0.0);
        const sellerShipDiscount =
          (so as any).shippingPromotionDiscount ??
          sellerAlloc?.shippingPromotionDiscount ??
          0.0;
        await deliveryQuoteService.saveSnapshot(so.id, sq, {
          deliveryScheduleType: finalScheduleType,
          deliveryDate,
          timeSlotId: deliveryTimeSlotId,
          timeSlotNameAr: quote.timeSlotNameAr,
          timeSlotStart: quote.timeSlotStart,
          timeSlotEnd: quote.timeSlotEnd,
          actualCustomerDeliveryFee: sellerCustCharge,
          promotionalDiscount: sellerShipDiscount,
          discountFundedBy: promoCostBearer || undefined,
        });

        // Initialize inter-governorate tracking & initial checkpoint (physical shipments only)
        if (sq.isInterGovernorate && !sq.isDigital && !isDigitalOnly) {
          await interGovernorateTrackingService.initializeShipment({
            sellerOrderId: so.id,
            originCityName: sq.zoneName?.split('—')[0]?.trim() || 'صنعاء',
            destinationCityName: address?.city?.nameAr || 'المدينة المحددة',
            deliveryMethodCode: sq.deliveryMethodCode,
            carrierName: sq.shippingProviderName,
            carrierCost: sq.carrierCost,
            estimatedDeliveryHours: sq.estimatedHoursMax || 48,
          });
        }
      }
    }

    // Notify Cart Abandonment Engine of completed checkout
    if (!isBuyNowFlow) {
      CartAbandonmentJob.onCheckoutCompleted(req.user!.userId, newOrder.id).catch(console.error);
    }

    // Record authoritative PURCHASE events for every distinct product in the order (non-blocking)
    prisma.orderItem
      .findMany({
        where: { sellerOrder: { orderId: newOrder.id } },
        select: { productId: true },
        distinct: ['productId'],
      })
      .then((items) => {
        if (items.length === 0) return;
        const sessionId =
          (req.headers['x-session-id'] as string) || `user_${req.user!.userId}`;
        return eventCollectorService.ingestBatch(
          items.map((it) => ({
            userId: req.user!.userId,
            sessionId,
            eventType: RecommendationEventType.PURCHASE,
            productId: it.productId,
            orderId: newOrder.id,
            metadata: { eventId: `purchase:${newOrder.id}:${it.productId}`, source: 'order_create' },
          }))
        );
      })
      .catch((err) => {
        console.warn('[Recommendation] PURCHASE event ingestion failed:', err?.message || err);
      });

    // Auto-fulfill digital items if order is already paid (e.g. SOUQNApay instant debit)
    const isWalletPayment = mappedPaymentMethod === PaymentMethodType.WALLET;
    if (isWalletPayment && hasDigitalItems) {
      const digitalItemsToFulfill = await prisma.orderItem.findMany({
        where: {
          sellerOrder: { orderId: newOrder.id },
          fulfillmentType: 'DIGITAL',
        },
      });
      for (const dItem of digitalItemsToFulfill) {
        try {
          await digitalFulfillmentService.fulfillDigitalItem({
            orderItemId: dItem.id,
            actorId: req.user!.userId,
            actorRole: 'CUSTOMER',
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'],
          });
        } catch (err: any) {
          console.warn('[DigitalFulfillment] auto-fulfill error:', err.message);
        }
      }

      // If all items in a digital-only seller order are fulfilled, transition to DELIVERED
      const createdSellerOrders = await prisma.sellerOrder.findMany({
        where: { orderId: newOrder.id, isDigitalOnly: true },
        include: { items: true },
      });
      for (const so of createdSellerOrders) {
        const allItemsFulfilled = so.items.every(
          (it) => it.fulfillmentType === 'DIGITAL' && it.digitalFulfillmentStatus === 'FULFILLED'
        );
        if (allItemsFulfilled && so.items.length > 0) {
          try {
            await OrderStateMachine.transitionSellerOrder({
              sellerOrderId: so.id,
              targetStatus: SellerOrderStatus.DELIVERED,
              changedBy: req.user!.userId,
              changedByRole: 'SYSTEM',
              note: 'تم إتمام التسليم الرقمي الفوري بنجاح للعميل',
            });
          } catch (transErr: any) {
            console.warn('[DigitalFulfillment] failed to transition sellerOrder to DELIVERED:', transErr.message);
          }
        }
      }
    }

    const order = newOrder;

    // Fetch full order for response
    const fullOrder = await prisma.order.findUnique({
      where: { id: order.id },
      include: {
        sellerOrders: {
          include: {
            seller: { include: { stores: { select: { name: true, logo: true } } } },
            items: {
              include: {
                product: {
                  select: {
                    id: true,
                    nameAr: true,
                    nameEn: true,
                    sellingUnit: true,
                    unitDimensionsJson: true,
                    fulfillmentType: true,
                    digitalDeliveryType: true,
                    digitalInstructions: true,
                    images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
                  },
                },
                variant: { select: { id: true, nameAr: true, nameEn: true, sku: true, price: true, image: true } },
                digitalFulfillment: {
                  select: {
                    id: true,
                    deliveryType: true,
                    status: true,
                    maskedPayload: true,
                    downloadUrl: true,
                    photoUrl: true,
                    notes: true,
                    downloadExpiresAt: true,
                    fulfilledAt: true,
                  },
                },
              },
            },
          },
        },
        addressSnapshot: true,
        payment: true,
        statusHistory: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (fullOrder && fullOrder.sellerOrders) {
      for (const so of fullOrder.sellerOrders) {
        if (so.items) {
          so.items = so.items.map((item: any) => ({
            ...item,
            variantName: item.variant?.nameAr || item.variant?.nameEn || null,
            variantNameAr: item.variant?.nameAr || null,
            variantNameEn: item.variant?.nameEn || null,
            sku: item.variant?.sku || item.sku || item.product?.sku || null,
            productImage: item.variant?.image || item.product?.images?.[0]?.url || item.productImage || null,
          }));
        }
      }
    }

    // Notify sellers and customer wallet
    try {
      const isPaidOrCod = fullOrder?.payment?.status === PaymentStatus.PAID ||
        fullOrder?.payment?.method === PaymentMethodType.CASH_ON_DELIVERY ||
        fullOrder?.payment?.method === ('COD' as any);

      if (!isPaidOrCod) {
        void SocketService.get()?.emitToAdminsWithPermission('finance:payments', 'admin:payment_transfer_submitted', {
          orderId: order.id,
          orderNumber: order.orderNumber,
          status: 'PENDING',
        });
      }

      for (const so of createdSellerOrders) {
        SocketService.get()?.emitToUser(so.sellerId, 'seller:new_order', {
          orderId: order.id,
          orderNumber: order.orderNumber,
          displayOrderNumber: order.displayOrderNumber,
          sellerOrderId: so.id,
          sellerOrderNumber: so.sellerOrderNumber,
        });
      }

      if (fullOrder?.payment?.method === PaymentMethodType.WALLET) {
        SocketService.get()?.emitToUser(req.user!.userId, 'customer:wallet_updated', {
          userId: req.user!.userId,
          action: 'ORDER_PAYMENT',
          orderId: order.id,
          orderNumber: order.orderNumber,
          displayOrderNumber: order.displayOrderNumber,
          amount: fullOrder.total,
        });
        SocketService.get()?.emitToUser(req.user!.userId, 'wallet:updated', {
          userId: req.user!.userId,
          action: 'ORDER_PAYMENT',
          orderId: order.id,
          orderNumber: order.orderNumber,
          displayOrderNumber: order.displayOrderNumber,
          amount: fullOrder.total,
        });
      }
    } catch (_) { }

    // Centralized Domain Notification Event Dispatches (§1 - SOUQNAA NOTIFICATION PLATFORM)
    const sellerUserIds: string[] = [];
    try {
      const storeNames = Array.from(
        new Set(
          (fullOrder?.sellerOrders || [])
            .map((so: any) => so.seller?.stores?.[0]?.name?.trim())
            .filter((n: any): n is string => Boolean(n))
        )
      );
      notificationEventBus.publish(
        NotificationEventFactory.orderEvent({
          eventType: 'ORDER_CREATED',
          recipientId: req.user!.userId,
          orderId: order.id,
          orderNumber: order.displayOrderNumber || order.orderNumber,
          sellerName: storeNames.length > 0 ? storeNames.join('، ') : undefined,
          totalAmount: TaxMath.toNumber(order.total),
        })
      );

      for (const so of createdSellerOrders) {
        const sRecord = await prisma.seller.findUnique({
          where: { id: so.sellerId },
          select: { userId: true, stores: { select: { name: true }, take: 1 } },
        });
        if (sRecord?.userId) {
          sellerUserIds.push(sRecord.userId);
          notificationEventBus.publish(
            NotificationEventFactory.sellerOrderEvent({
              eventType: 'SELLER_NEW_ORDER',
              recipientId: sRecord.userId,
              orderId: order.id,
              orderNumber: so.sellerOrderNumber,
              totalAmount: so.sellerSubtotal,
              sellerOrderId: so.id,
            })
          );
        }
      }
    } catch (notifErr) {
      console.error('[Orders] Notification event dispatch error:', notifErr);
    }

    try {
      const socket = SocketService.get();
      if (socket) {
        socket.emitOrderStatusUpdate({
          orderId: order.id,
          orderNumber: order.orderNumber,
          status: order.status,
          parentStatus: order.status,
          version: fullOrder?.updatedAt ? fullOrder.updatedAt.getTime() : Date.now(),
          timestamp: new Date().toISOString(),
          changedByRole: 'CUSTOMER',
          customerUserId: req.user!.userId,
          sellerUserIds,
        });
        if (fullOrder) {
          socket.emitToUser(req.user!.userId, 'order:created', fullOrder);
        }
        for (const so of createdSellerOrders) {
          const sRecord = await prisma.seller.findUnique({
            where: { id: so.sellerId },
            select: { userId: true },
          });
          if (sRecord?.userId) {
            socket.emitToUser(sRecord.userId, 'order:created', {
              ...(fullOrder || order),
              sellerOrderId: so.id,
              sellerOrderNumber: so.sellerOrderNumber,
            });
          }
        }
      }
    } catch (_) { }

    try {
      const userSettingsRec = await prisma.systemSetting.findUnique({
        where: { key: `user_settings_${req.user!.userId}` },
      });
      let userSettings: any = {};
      if (userSettingsRec?.value) {
        try {
          userSettings = JSON.parse(userSettingsRec.value);
        } catch (_) { }
      }
      const shouldSendInvoiceEmail = userSettings.orderInvoiceEmail !== false;
      const customerEmail = req.user?.email || (fullOrder as any)?.user?.email;
      if (shouldSendInvoiceEmail && customerEmail && fullOrder) {
        OrderInvoiceService.sendInvoiceEmail(fullOrder, customerEmail, 'ar').catch(() => { });
      }
    } catch (_) { }

    ResponseUtil.created(res, fullOrder, 'تم إنشاء الطلب بنجاح');
  } catch (error) {
    if (universalReservationId) {
      ShippingPromotionReservationEngine.release({ reservationId: universalReservationId }).catch(() => { });
    }
    if (firstOrderReservationId) {
      FirstOrderPromotionReservationService.releaseReservation(firstOrderReservationId).catch(() => { });
    }
    if (autoCreatedBuyNowReservationId) {
      flashSaleService.releaseReservation(autoCreatedBuyNowReservationId, req.user?.userId, 'CHECKOUT_FAILED').catch(() => { });
    }
    next(error);
  }
});

// ==============================================================================
// 1.5 HELPER: BUILD AUTHORITATIVE PRISMA FILTER FOR CUSTOMER PURCHASE HISTORY
// ==============================================================================
function buildCustomerPurchaseFilterWhere(userId: string, filter: string): any {
  const f = filter.toUpperCase().trim().replace('-', '_');
  const baseWhere: any = { userId };

  switch (f) {
    case 'TO_PAY':
      return {
        ...baseWhere,
        status: {
          notIn: [
            OrderStatus.DELIVERED,
            OrderStatus.CANCELLED_BY_CUSTOMER,
            OrderStatus.CANCELLED_BY_SELLER,
            OrderStatus.REJECTED_BY_SELLER,
            OrderStatus.CANCELLED_BY_ADMIN,
          ],
        },
        OR: [
          { payment: { is: null } },
          {
            payment: {
              paidAt: null,
              method: { not: PaymentMethodType.CASH_ON_DELIVERY },
              status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
            },
          },
        ],
      };

    case 'PENDING':
      return {
        ...baseWhere,
        NOT: {
          OR: [
            { payment: { is: null } },
            {
              payment: {
                paidAt: null,
                method: { not: PaymentMethodType.CASH_ON_DELIVERY },
                status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
              },
            },
          ],
        },
        OR: [
          { status: OrderStatus.PENDING },
          { sellerOrders: { some: { status: SellerOrderStatus.PENDING } } },
        ],
      };

    case 'TO_SHIP':
      return {
        ...baseWhere,
        OR: [
          {
            status: {
              in: [
                OrderStatus.CONFIRMED,
                OrderStatus.PROCESSING,
                OrderStatus.READY_TO_SHIP,
              ],
            },
          },
          {
            sellerOrders: {
              some: {
                status: {
                  in: [
                    SellerOrderStatus.CONFIRMED,
                    SellerOrderStatus.PROCESSING,
                    SellerOrderStatus.READY_TO_SHIP,
                  ],
                },
              },
            },
          },
        ],
      };

    case 'SHIPPED':
      return {
        ...baseWhere,
        OR: [
          { status: OrderStatus.SHIPPED },
          { sellerOrders: { some: { status: SellerOrderStatus.SHIPPED } } },
        ],
      };

    case 'TO_RECEIVE':
      return {
        ...baseWhere,
        OR: [
          { status: OrderStatus.SHIPPED },
          { sellerOrders: { some: { status: SellerOrderStatus.SHIPPED } } },
        ],
      };

    case 'COMPLETED':
      return {
        ...baseWhere,
        status: OrderStatus.DELIVERED,
        returnRequests: { none: {} },
        refundRequests: { none: {} },
        sellerOrders: {
          none: {
            OR: [
              { returnRequests: { some: {} } },
              { refundRequests: { some: {} } },
              {
                status: {
                  notIn: [
                    SellerOrderStatus.DELIVERED,
                    SellerOrderStatus.CANCELLED_BY_CUSTOMER,
                    SellerOrderStatus.CANCELLED_BY_SELLER,
                    SellerOrderStatus.REJECTED_BY_SELLER,
                    SellerOrderStatus.CANCELLED_BY_ADMIN,
                  ],
                },
              },
            ],
          },
        },
      };

    case 'REFUND':
      return {
        ...baseWhere,
        OR: [
          { status: { in: [OrderStatus.REFUND_PENDING, OrderStatus.REFUNDED] } },
          { refundRequests: { some: {} } },
          {
            sellerOrders: {
              some: {
                OR: [
                  { status: { in: [SellerOrderStatus.REFUND_PENDING, SellerOrderStatus.REFUNDED] } },
                  { refundRequests: { some: {} } },
                ],
              },
            },
          },
        ],
      };

    case 'RETURN':
      return {
        ...baseWhere,
        OR: [
          { status: { in: [OrderStatus.RETURN_REQUESTED, OrderStatus.RETURN_APPROVED, OrderStatus.RETURNED] } },
          { returnRequests: { some: {} } },
          {
            sellerOrders: {
              some: {
                OR: [
                  { status: { in: [SellerOrderStatus.RETURN_REQUESTED, SellerOrderStatus.RETURN_APPROVED, SellerOrderStatus.RETURNED] } },
                  { returnRequests: { some: {} } },
                ],
              },
            },
          },
        ],
      };

    case 'CANCELED':
    case 'CANCELLED':
      return {
        ...baseWhere,
        OR: [
          {
            status: {
              in: [
                OrderStatus.CANCELLED_BY_CUSTOMER,
                OrderStatus.CANCELLED_BY_SELLER,
                OrderStatus.REJECTED_BY_SELLER,
                OrderStatus.CANCELLED_BY_ADMIN,
                OrderStatus.CANCELLATION_REQUESTED,
              ],
            },
          },
          { cancellationRequests: { some: {} } },
        ],
      };

    case 'TO_REVIEW':
      return {
        ...baseWhere,
        OR: [
          { status: OrderStatus.DELIVERED },
          { sellerOrders: { some: { status: SellerOrderStatus.DELIVERED } } },
        ],
        sellerOrders: {
          some: {
            status: SellerOrderStatus.DELIVERED,
            items: {
              some: {
                productReviews: { none: { userId } },
              },
            },
          },
        },
      };

    case 'ALL':
    default:
      return baseWhere;
  }
}

// ==============================================================================
// 1.8 CUSTOMER PURCHASE SUMMARY (GET /api/v1/orders/summary)
// ==============================================================================
router.get('/summary', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const cacheKey = `order_summary:${userId}`;

    // Fast-path: Check Redis cache first (sub-millisecond return)
    const cached = await redis.get(cacheKey);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        return ResponseUtil.success(res, parsed);
      } catch (_) { }
    }

    // 1. Fetch unread notifications referencing customer's orders
    const unreadNotifs = await prisma.notification.findMany({
      where: {
        userId,
        isRead: false,
        OR: [
          { entityType: 'order' },
          { entityType: 'ORDER' },
          { category: 'ORDER' },
        ],
      },
      select: { entityId: true },
    });
    const unreadEntityIds = new Set(unreadNotifs.map((n) => n.entityId).filter(Boolean) as string[]);

    // 2. Fetch customer's orders with selective columns to minimize payload & query duration
    const orders = await prisma.order.findMany({
      where: { userId },
      select: {
        id: true,
        orderNumber: true,
        displayOrderNumber: true,
        status: true,
        payment: { select: { status: true, method: true, paidAt: true } },
        returnRequests: { select: { id: true, status: true } },
        refundRequests: { select: { id: true, status: true } },
        cancellationRequests: { select: { id: true, status: true } },
        sellerOrders: {
          select: {
            id: true,
            status: true,
            sellerOrderNumber: true,
            returnRequests: { select: { id: true, status: true } },
            refundRequests: { select: { id: true, status: true } },
            cancellationRequests: { select: { id: true, status: true } },
            items: {
              select: {
                id: true,
                productReviews: {
                  where: { userId },
                  select: { id: true },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const filterKeys = [
      'ALL',
      'TO_PAY',
      'PENDING',
      'TO_SHIP',
      'SHIPPED',
      'TO_RECEIVE',
      'COMPLETED',
      'REFUND',
      'RETURN',
      'CANCELED',
      'TO_REVIEW',
    ];

    const totals: Record<string, number> = {};
    const unreads: Record<string, number> = {};
    const actionables: Record<string, number> = {};

    for (const k of filterKeys) {
      totals[k] = 0;
      unreads[k] = 0;
      actionables[k] = 0;
    }

    for (const o of orders) {
      const isOrderUnread =
        unreadEntityIds.has(o.id) ||
        (o.orderNumber && unreadEntityIds.has(o.orderNumber)) ||
        (o.displayOrderNumber && unreadEntityIds.has(o.displayOrderNumber)) ||
        o.sellerOrders.some(
          (so: any) =>
            unreadEntityIds.has(so.id) ||
            (so.sellerOrderNumber && unreadEntityIds.has(so.sellerOrderNumber))
        );

      const isTerminal = (
        [
          OrderStatus.DELIVERED,
          OrderStatus.CANCELLED_BY_CUSTOMER,
          OrderStatus.CANCELLED_BY_SELLER,
          OrderStatus.REJECTED_BY_SELLER,
          OrderStatus.CANCELLED_BY_ADMIN,
        ] as OrderStatus[]
      ).includes(o.status);

      const isCod = o.payment?.method === PaymentMethodType.CASH_ON_DELIVERY;
      const isPaid = o.payment?.paidAt != null || o.payment?.status === PaymentStatus.PAID;
      const isToPay = !isTerminal && !isCod && !isPaid;

      const hasPendingSuborder = (o.sellerOrders || []).some(
        (so: any) => so.status === SellerOrderStatus.PENDING
      );
      const isPending = (o.status === OrderStatus.PENDING || hasPendingSuborder) && !isToPay;

      const hasToShipSuborder = (o.sellerOrders || []).some(
        (so: any) =>
          so.status === SellerOrderStatus.CONFIRMED ||
          so.status === SellerOrderStatus.PROCESSING ||
          so.status === SellerOrderStatus.READY_TO_SHIP
      );
      const isToShip = (
        [OrderStatus.CONFIRMED, OrderStatus.PROCESSING, OrderStatus.READY_TO_SHIP] as OrderStatus[]
      ).includes(o.status) || hasToShipSuborder;

      const hasShippedSuborder = (o.sellerOrders || []).some(
        (so: any) => so.status === SellerOrderStatus.SHIPPED
      );
      const isShipped = o.status === OrderStatus.SHIPPED || hasShippedSuborder;
      const isToReceive = isShipped;

      const hasReturns =
        (
          [OrderStatus.RETURN_REQUESTED, OrderStatus.RETURN_APPROVED, OrderStatus.RETURNED] as OrderStatus[]
        ).includes(o.status) ||
        (o.returnRequests && o.returnRequests.length > 0) ||
        (o.sellerOrders || []).some((so: any) => so.returnRequests && so.returnRequests.length > 0);

      const hasRefunds =
        ([OrderStatus.REFUND_PENDING, OrderStatus.REFUNDED] as OrderStatus[]).includes(o.status) ||
        (o.refundRequests && o.refundRequests.length > 0) ||
        (o.sellerOrders || []).some((so: any) => so.refundRequests && so.refundRequests.length > 0);

      const nonCancelledSuborders = (o.sellerOrders || []).filter(
        (so: any) =>
          ![
            SellerOrderStatus.CANCELLED_BY_CUSTOMER,
            SellerOrderStatus.CANCELLED_BY_SELLER,
            SellerOrderStatus.REJECTED_BY_SELLER,
            SellerOrderStatus.CANCELLED_BY_ADMIN,
          ].includes(so.status)
      );

      const isCompleted =
        o.status === OrderStatus.DELIVERED &&
        !hasReturns &&
        !hasRefunds &&
        (nonCancelledSuborders.length === 0 ||
          nonCancelledSuborders.every((so: any) => so.status === SellerOrderStatus.DELIVERED));

      const isCanceled =
        (
          [
            OrderStatus.CANCELLED_BY_CUSTOMER,
            OrderStatus.CANCELLED_BY_SELLER,
            OrderStatus.REJECTED_BY_SELLER,
            OrderStatus.CANCELLED_BY_ADMIN,
            OrderStatus.CANCELLATION_REQUESTED,
          ] as OrderStatus[]
        ).includes(o.status) ||
        (o.cancellationRequests && o.cancellationRequests.length > 0);

      const isToReview = (o.sellerOrders || []).some(
        (so: any) =>
          (so.status === SellerOrderStatus.DELIVERED || o.status === OrderStatus.DELIVERED) &&
          (so.items || []).some(
            (item: any) => !item.productReviews || item.productReviews.length === 0
          )
      );

      // ALL
      totals['ALL']++;
      if (isOrderUnread) unreads['ALL']++;

      // TO_PAY
      if (isToPay) {
        totals['TO_PAY']++;
        if (isOrderUnread) unreads['TO_PAY']++;
        actionables['TO_PAY']++;
      }

      // PENDING
      if (isPending) {
        totals['PENDING']++;
        if (isOrderUnread) unreads['PENDING']++;
      }

      // TO_SHIP
      if (isToShip) {
        totals['TO_SHIP']++;
        if (isOrderUnread) unreads['TO_SHIP']++;
      }

      // SHIPPED
      if (isShipped) {
        totals['SHIPPED']++;
        if (isOrderUnread) unreads['SHIPPED']++;
      }

      // TO_RECEIVE
      if (isToReceive) {
        totals['TO_RECEIVE']++;
        if (isOrderUnread) unreads['TO_RECEIVE']++;
        actionables['TO_RECEIVE']++;
      }

      // COMPLETED
      if (isCompleted) {
        totals['COMPLETED']++;
        if (isOrderUnread) unreads['COMPLETED']++;
      }

      // REFUND
      if (hasRefunds) {
        totals['REFUND']++;
        if (isOrderUnread) unreads['REFUND']++;
        actionables['REFUND']++;
      }

      // RETURN
      if (hasReturns) {
        totals['RETURN']++;
        if (isOrderUnread) unreads['RETURN']++;
        actionables['RETURN']++;
      }

      // CANCELED
      if (isCanceled) {
        totals['CANCELED']++;
        if (isOrderUnread) unreads['CANCELED']++;
      }

      // TO_REVIEW (Actionable delivered unreviewed orders count)
      if (isToReview) {
        totals['TO_REVIEW']++;
        actionables['TO_REVIEW']++;
        // Note: unreads['TO_REVIEW'] is intentionally 0. Badge is derived from totalCount/actionableCount.
      }
    }

    const nowIso = new Date().toISOString();
    const summaries: Record<string, any> = {};

    for (const k of filterKeys) {
      summaries[k] = {
        filter: k,
        totalCount: totals[k],
        unreadCount: unreads[k],
        actionableCount: actionables[k],
        lastUpdatedAt: nowIso,
      };
    }

    const payload = { summaries, lastUpdatedAt: nowIso };
    try {
      await redis.set(cacheKey, JSON.stringify(payload), 30);
    } catch (_) { }

    ResponseUtil.success(res, payload);
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 1.85 MARK FILTER ORDERS AS READ (POST /api/v1/orders/mark-filter-read)
// ==============================================================================
router.post('/mark-filter-read', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const filter = (req.body?.filter || req.query?.filter) as string | undefined;

    // TO_REVIEW represents actionable review items, not unread notifications
    if (filter === 'TO_REVIEW') {
      return ResponseUtil.success(res, { markedCount: 0, filter: 'TO_REVIEW' }, 'تم');
    }

    const targetOrderIds: string[] = [];

    if (!filter || filter === 'ALL') {
      const orders = await prisma.order.findMany({
        where: { userId },
        select: {
          id: true,
          orderNumber: true,
          displayOrderNumber: true,
          sellerOrders: { select: { id: true, sellerOrderNumber: true } },
        },
      });
      for (const o of orders) {
        targetOrderIds.push(o.id);
        if (o.orderNumber) targetOrderIds.push(o.orderNumber);
        if (o.displayOrderNumber) targetOrderIds.push(o.displayOrderNumber);
        if (o.sellerOrders) {
          for (const so of o.sellerOrders) {
            if (so.id) targetOrderIds.push(so.id);
            if (so.sellerOrderNumber) targetOrderIds.push(so.sellerOrderNumber);
          }
        }
      }
    } else {
      const orders = await prisma.order.findMany({
        where: { userId },
        include: {
          payment: { select: { status: true, method: true, paidAt: true } },
          returnRequests: { select: { id: true, status: true } },
          refundRequests: { select: { id: true, status: true } },
          cancellationRequests: { select: { id: true, status: true } },
          sellerOrders: {
            include: {
              returnRequests: { select: { id: true, status: true } },
              refundRequests: { select: { id: true, status: true } },
              cancellationRequests: { select: { id: true, status: true } },
              items: {
                include: {
                  productReviews: {
                    where: { userId },
                    select: { id: true },
                  },
                },
              },
            },
          },
        },
      });

      for (const o of orders) {
        const isTerminal = (
          [
            OrderStatus.DELIVERED,
            OrderStatus.CANCELLED_BY_CUSTOMER,
            OrderStatus.CANCELLED_BY_SELLER,
            OrderStatus.REJECTED_BY_SELLER,
            OrderStatus.CANCELLED_BY_ADMIN,
          ] as OrderStatus[]
        ).includes(o.status);

        const isCod = o.payment?.method === PaymentMethodType.CASH_ON_DELIVERY;
        const isPaid = o.payment?.paidAt != null || o.payment?.status === PaymentStatus.PAID;
        const isToPay = !isTerminal && !isCod && !isPaid;

        const hasPendingSuborder = (o.sellerOrders || []).some(
          (so: any) => so.status === SellerOrderStatus.PENDING
        );
        const isPending = (o.status === OrderStatus.PENDING || hasPendingSuborder) && !isToPay;

        const hasToShipSuborder = (o.sellerOrders || []).some(
          (so: any) =>
            so.status === SellerOrderStatus.CONFIRMED ||
            so.status === SellerOrderStatus.PROCESSING ||
            so.status === SellerOrderStatus.READY_TO_SHIP
        );
        const isToShip = (
          [OrderStatus.CONFIRMED, OrderStatus.PROCESSING, OrderStatus.READY_TO_SHIP] as OrderStatus[]
        ).includes(o.status) || hasToShipSuborder;

        const hasShippedSuborder = (o.sellerOrders || []).some(
          (so: any) => so.status === SellerOrderStatus.SHIPPED
        );
        const isShipped = o.status === OrderStatus.SHIPPED || hasShippedSuborder;
        const isToReceive = isShipped;

        const hasReturns =
          (
            [OrderStatus.RETURN_REQUESTED, OrderStatus.RETURN_APPROVED, OrderStatus.RETURNED] as OrderStatus[]
          ).includes(o.status) ||
          (o.returnRequests && o.returnRequests.length > 0) ||
          (o.sellerOrders || []).some((so: any) =>
            [SellerOrderStatus.RETURN_REQUESTED, SellerOrderStatus.RETURN_APPROVED, SellerOrderStatus.RETURNED].includes(so.status) ||
            (so.returnRequests && so.returnRequests.length > 0)
          );

        const hasRefunds =
          ([OrderStatus.REFUND_PENDING, OrderStatus.REFUNDED] as OrderStatus[]).includes(o.status) ||
          (o.refundRequests && o.refundRequests.length > 0) ||
          (o.sellerOrders || []).some((so: any) =>
            [SellerOrderStatus.REFUND_PENDING, SellerOrderStatus.REFUNDED].includes(so.status) ||
            (so.refundRequests && so.refundRequests.length > 0)
          );

        const nonCancelledSuborders = (o.sellerOrders || []).filter(
          (so: any) =>
            ![
              SellerOrderStatus.CANCELLED_BY_CUSTOMER,
              SellerOrderStatus.CANCELLED_BY_SELLER,
              SellerOrderStatus.REJECTED_BY_SELLER,
              SellerOrderStatus.CANCELLED_BY_ADMIN,
            ].includes(so.status)
        );

        const isCompleted =
          o.status === OrderStatus.DELIVERED &&
          !hasReturns &&
          !hasRefunds &&
          (nonCancelledSuborders.length === 0 ||
            nonCancelledSuborders.every((so: any) => so.status === SellerOrderStatus.DELIVERED));

        const isCanceled =
          (
            [
              OrderStatus.CANCELLED_BY_CUSTOMER,
              OrderStatus.CANCELLED_BY_SELLER,
              OrderStatus.REJECTED_BY_SELLER,
              OrderStatus.CANCELLED_BY_ADMIN,
              OrderStatus.CANCELLATION_REQUESTED,
            ] as OrderStatus[]
          ).includes(o.status) ||
          (o.cancellationRequests && o.cancellationRequests.length > 0);

        let matches = false;
        switch (filter) {
          case 'TO_PAY': matches = isToPay; break;
          case 'PENDING': matches = isPending; break;
          case 'TO_SHIP': matches = isToShip; break;
          case 'SHIPPED': matches = isShipped; break;
          case 'TO_RECEIVE': matches = isToReceive; break;
          case 'COMPLETED': matches = isCompleted; break;
          case 'REFUND': matches = hasRefunds; break;
          case 'RETURN': matches = hasReturns; break;
          case 'CANCELED': matches = isCanceled; break;
        }

        if (matches) {
          targetOrderIds.push(o.id);
          if (o.orderNumber) targetOrderIds.push(o.orderNumber);
          if (o.displayOrderNumber) targetOrderIds.push(o.displayOrderNumber);
          if (o.sellerOrders) {
            for (const so of o.sellerOrders) {
              if (so.id) targetOrderIds.push(so.id);
              if (so.sellerOrderNumber) targetOrderIds.push(so.sellerOrderNumber);
            }
          }
        }
      }
    }

    let markedCount = 0;
    if (targetOrderIds.length > 0) {
      const updateRes = await prisma.notification.updateMany({
        where: {
          userId,
          isRead: false,
          entityId: { in: targetOrderIds },
        },
        data: {
          isRead: true,
          readAt: new Date(),
        },
      });
      markedCount = updateRes.count;
    }

    try {
      await redis.del(`order_summary:${userId}`);
      const remainingUnreadNotifs = await prisma.notification.count({
        where: { userId, isRead: false },
      });
      SocketService.get()?.emitNotificationBadge(userId, remainingUnreadNotifs);
      SocketService.get()?.emitToUser(userId, 'order:summary_updated', {
        userId,
        filter,
        markedCount,
        timestamp: new Date().toISOString(),
      });
    } catch (_) { }

    ResponseUtil.success(res, { markedCount }, 'تم تحديث حالة القراءة بنجاح');
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 1.9 MARK ORDER AS READ (POST /api/v1/orders/:id/read)
// ==============================================================================
router.post('/:id/read', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const userId = req.user!.userId;

    // Security & BOLA Check: verify order belongs to this customer
    const order = await prisma.order.findFirst({
      where: {
        OR: [
          { id },
          { orderNumber: id },
          { displayOrderNumber: id },
          { sellerOrders: { some: { sellerOrderNumber: id } } },
        ],
        userId,
      },
      select: {
        id: true,
        orderNumber: true,
        displayOrderNumber: true,
        sellerOrders: { select: { id: true, sellerOrderNumber: true } },
      },
    });

    if (!order) {
      return ResponseUtil.notFound(res, 'الطلب غير موجود أو غير مصرح بالوصول إليه');
    }

    const entityIds = [order.id];
    if (order.orderNumber) entityIds.push(order.orderNumber);
    if (order.displayOrderNumber) entityIds.push(order.displayOrderNumber);
    for (const so of order.sellerOrders || []) {
      if (so.id) entityIds.push(so.id);
      if (so.sellerOrderNumber) entityIds.push(so.sellerOrderNumber);
    }

    // Idempotently mark unread notifications for this order as read
    const updateRes = await prisma.notification.updateMany({
      where: {
        userId,
        isRead: false,
        entityId: { in: entityIds },
      },
      data: {
        isRead: true,
        readAt: new Date(),
      },
    });

    try {
      await redis.del(`order_summary:${userId}`);
      const remainingUnreadNotifs = await prisma.notification.count({
        where: { userId, isRead: false },
      });
      SocketService.get()?.emitNotificationBadge(userId, remainingUnreadNotifs);
      SocketService.get()?.emitToUser(userId, 'order:read', {
        orderId: order.id,
        readCount: updateRes.count,
      });
      SocketService.get()?.emitToUser(userId, 'order:summary_updated', {
        userId,
        orderId: order.id,
        timestamp: new Date().toISOString(),
      });
    } catch (_) { }

    ResponseUtil.success(
      res,
      {
        orderId: order.id,
        isRead: true,
        markedCount: updateRes.count,
      },
      'تم تحديث حالة القراءة بنجاح'
    );
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 2. LIST CUSTOMER ORDERS (GET /api/v1/orders)
// ==============================================================================
function resolveDeliveryMethodDetails(so: any, parentOrder?: any): {
  deliveryMethodName: string;
  deliveryMethodCode: string;
  isExpress: boolean;
  isScheduled: boolean;
  isDigital?: boolean;
} {
  const relevantItems = so?.items || (parentOrder?.sellerOrders ? parentOrder.sellerOrders.flatMap((s: any) => s.items || []) : []);
  const isDigitalOnly = relevantItems.length > 0 && relevantItems.every((it: any) => it.fulfillmentType === 'DIGITAL' || it.product?.fulfillmentType === 'DIGITAL');
  if (isDigitalOnly) {
    return {
      deliveryMethodName: 'تسليم رقمي فوري ⚡',
      deliveryMethodCode: 'digital',
      isExpress: false,
      isScheduled: false,
      isDigital: true,
    };
  }

  const delivMethod = so?.deliveryMethod || parentOrder?.deliveryMethod;
  const rawScheduleType = String(
    so?.deliveryScheduleType ||
    parentOrder?.deliveryScheduleType ||
    so?.deliveryQuoteSnapshot?.deliveryScheduleType ||
    parentOrder?.deliveryQuoteSnapshot?.deliveryScheduleType ||
    ''
  ).toUpperCase();
  const isExpress =
    so?.isExpress === true ||
    so?.isExpressDelivery === true ||
    so?.deliveryQuoteSnapshot?.isExpress === true ||
    rawScheduleType === 'EXPRESS' ||
    delivMethod?.code?.toLowerCase() === 'express';

  const isScheduled =
    rawScheduleType === 'SCHEDULED' ||
    delivMethod?.code?.toLowerCase() === 'scheduled' ||
    so?.deliveryQuoteSnapshot?.timeSlotNameAr != null ||
    so?.deliveryTimeSlot != null ||
    parentOrder?.deliveryTimeSlot != null;

  let deliveryMethodName = '';
  let deliveryMethodCode = delivMethod?.code || (isExpress ? 'express' : (isScheduled ? 'scheduled' : 'standard'));

  if (delivMethod?.nameAr || delivMethod?.nameEn) {
    deliveryMethodName = delivMethod.nameAr || delivMethod.nameEn || '';
  } else if (isExpress) {
    deliveryMethodName = 'توصيل سريع (خلال ساعات)';
    deliveryMethodCode = 'express';
  } else if (isScheduled) {
    const slot =
      so?.deliveryQuoteSnapshot?.timeSlotNameAr ||
      so?.deliveryTimeSlot?.nameAr ||
      parentOrder?.deliveryTimeSlot?.nameAr ||
      (parentOrder?.slotBooking as any)?.timeSlot?.nameAr ||
      '';
    deliveryMethodName = slot ? `توصيل مجدول (${slot})` : 'توصيل مجدول';
    deliveryMethodCode = 'scheduled';
  } else if (delivMethod?.code === 'same_day') {
    deliveryMethodName = 'توصيل نفس اليوم';
    deliveryMethodCode = 'same_day';
  } else if (delivMethod?.code === 'pickup') {
    deliveryMethodName = 'استلام من المتجر';
    deliveryMethodCode = 'pickup';
  } else if (delivMethod?.code === 'heavy_transport' || deliveryMethodCode === 'heavy_transport') {
    deliveryMethodName = delivMethod?.nameAr || 'نقل ثقيل وبضائع ضخمة (Heavy Freight)';
    deliveryMethodCode = 'heavy_transport';
  } else {
    deliveryMethodName = 'توصيل قياسي';
    deliveryMethodCode = 'standard';
  }

  return { deliveryMethodName, deliveryMethodCode, isExpress, isScheduled };
}

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = req.query.page ? Math.max(1, parseInt(req.query.page as string, 10) || 1) : 1;
    // Enforce safe upper bound even when caller omits `limit` to prevent unbounded memory/IO scans
    const limit = req.query.limit ? Math.min(100, Math.max(1, parseInt(req.query.limit as string, 10) || 20)) : 100;
    const skip = (page - 1) * limit;
    const status = req.query.status as string | undefined;
    const filter = req.query.filter as string | undefined;

    let where: any;
    if (filter && filter !== 'ALL') {
      where = buildCustomerPurchaseFilterWhere(req.user!.userId, filter);
    } else if (status && status !== 'ALL') {
      where = { userId: req.user!.userId, status: status as OrderStatus };
    } else {
      where = { userId: req.user!.userId };
    }

    const [orders, total] = await Promise.all([
      prisma.order.findMany({
        where,
        include: {
          sellerOrders: {
            include: {
              seller: { include: { stores: { select: { name: true, logo: true } } } },
              items: {
                include: {
                  productReviews: {
                    where: { userId: req.user!.userId },
                    select: { id: true, rating: true },
                  },
                  product: {
                    select: {
                      id: true,
                      nameAr: true,
                      nameEn: true,
                      sellingUnit: true,
                      unitDimensionsJson: true,
                      fulfillmentType: true,
                      digitalDeliveryType: true,
                      digitalInstructions: true,
                      images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
                    },
                  },
                  variant: { select: { id: true, nameAr: true, nameEn: true, sku: true, price: true, image: true } },
                  digitalFulfillment: {
                    select: {
                      id: true,
                      deliveryType: true,
                      status: true,
                      maskedPayload: true,
                      downloadUrl: true,
                      photoUrl: true,
                      notes: true,
                      downloadExpiresAt: true,
                      fulfilledAt: true,
                    },
                  },
                },
              },
              deliveryMethod: true,
              deliveryQuoteSnapshot: true,
              deliveryOrder: true,
              statusHistory: { orderBy: { createdAt: 'asc' } },
              returnRequests: { orderBy: { createdAt: 'desc' } },
              refundRequests: {
                include: { evidence: true, items: true, reason: true },
                orderBy: { createdAt: 'desc' },
              },
            },
          },
          addressSnapshot: true,
          deliveryMethod: true,
          deliveryTimeSlot: true,
          slotBooking: { include: { timeSlot: true } },
          payment: true,
          statusHistory: { orderBy: { createdAt: 'desc' } },
          cancellationRequests: { orderBy: { createdAt: 'desc' } },
          returnRequests: { orderBy: { createdAt: 'desc' } },
          refundRequests: {
            include: { evidence: true, items: true, reason: true },
            orderBy: { createdAt: 'desc' },
          },
        },
        orderBy: { createdAt: 'desc' },
        ...(skip !== undefined ? { skip } : {}),
        ...(limit !== undefined ? { take: limit } : {}),
      }),
      prisma.order.count({ where }),
    ]);

    const orderIds = orders.map((o) => o.id);
    const orderNumbers = orders.map((o) => o.orderNumber);
    const displayOrderNumbers = orders.map((o) => o.displayOrderNumber).filter(Boolean) as string[];
    const sellerOrderIds: string[] = [];
    const sellerOrderNumbers: string[] = [];
    for (const o of orders) {
      for (const so of o.sellerOrders || []) {
        if (so.id) sellerOrderIds.push(so.id);
        if (so.sellerOrderNumber) sellerOrderNumbers.push(so.sellerOrderNumber);
      }
    }

    const allEntityIds = [
      ...orderIds,
      ...orderNumbers,
      ...displayOrderNumbers,
      ...sellerOrderIds,
      ...sellerOrderNumbers,
    ];

    const [disputes, unreadNotifs] = await Promise.all([
      prisma.dispute.findMany({
        where: {
          orderId: { in: allEntityIds },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.notification.findMany({
        where: {
          userId: req.user!.userId,
          isRead: false,
          entityId: { in: allEntityIds },
        },
        select: { entityId: true },
      }),
    ]);

    const unreadSet = new Set(unreadNotifs.map((n) => n.entityId).filter(Boolean) as string[]);

    const enrichedOrders = orders.map((order) => {
      const matchIds = [order.id, order.orderNumber, order.displayOrderNumber].filter(Boolean) as string[];
      for (const so of order.sellerOrders || []) {
        if (so.id) matchIds.push(so.id);
        if (so.sellerOrderNumber) matchIds.push(so.sellerOrderNumber);
      }
      const sellerOrdersEnriched = (order.sellerOrders || []).map((so) => {
        const details = resolveDeliveryMethodDetails(so, order);
        return {
          ...so,
          deliveryScheduleType: (so as any).deliveryScheduleType || order.deliveryScheduleType || (details.isExpress ? 'EXPRESS' : (details.isScheduled ? 'SCHEDULED' : 'ASAP')),
          deliveryDate: (so as any).deliveryDate || order.deliveryDate,
          deliveryTimeSlotId: (so as any).deliveryTimeSlotId || order.deliveryTimeSlotId,
          deliveryTimeSlot: (so as any).deliveryTimeSlot || (order as any).deliveryTimeSlot,
          deliveryMethod: so.deliveryMethod || (order as any).deliveryMethod,
          deliveryMethodName: details.deliveryMethodName,
          deliveryMethodCode: details.deliveryMethodCode,
          items: (so.items || []).map((item: any) => {
            const isItemDigital = item.fulfillmentType === 'DIGITAL' || item.product?.fulfillmentType === 'DIGITAL';
            return {
              ...item,
              isDigital: isItemDigital,
              fulfillmentType: item.fulfillmentType || item.product?.fulfillmentType || 'PHYSICAL',
              digitalDeliveryType: item.digitalDeliveryType || item.product?.digitalDeliveryType || null,
              digitalFulfillment: item.digitalFulfillment || null,
              variantName: item.variant?.nameAr || item.variant?.nameEn || null,
              variantNameAr: item.variant?.nameAr || null,
              variantNameEn: item.variant?.nameEn || null,
              sku: item.variant?.sku || item.sku || item.product?.sku || null,
              productImage: item.variant?.image || item.product?.images?.[0]?.url || item.productImage || null,
            };
          }),
        };
      });
      const parentDetails = resolveDeliveryMethodDetails(null, order);
      return {
        ...order,
        deliveryMethodName: parentDetails.deliveryMethodName,
        deliveryMethodCode: parentDetails.deliveryMethodCode,
        sellerOrders: sellerOrdersEnriched,
        disputes: disputes.filter((d) => matchIds.includes(d.orderId)),
        isUnread: matchIds.some((id) => unreadSet.has(id)),
      };
    });

    const meta = page && limit ? {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    } : undefined;

    ResponseUtil.success(res, enrichedOrders, undefined, 200, meta);
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 3. GET ORDER DETAILS (GET /api/v1/orders/:id)
// ==============================================================================
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const order = await prisma.order.findFirst({
      where: {
        OR: [
          { id },
          { orderNumber: id },
          { displayOrderNumber: id },
          { sellerOrders: { some: { sellerOrderNumber: id } } },
        ],
        userId: req.user!.userId,
      },
      include: {
        sellerOrders: {
          include: {
            seller: { include: { stores: true } },
            items: {
              include: {
                product: {
                  select: {
                    id: true,
                    nameAr: true,
                    nameEn: true,
                    sellingUnit: true,
                    unitDimensionsJson: true,
                    fulfillmentType: true,
                    digitalDeliveryType: true,
                    digitalInstructions: true,
                    images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
                  },
                },
                variant: { select: { id: true, nameAr: true, nameEn: true, sku: true, price: true, image: true } },
                digitalFulfillment: {
                  select: {
                    id: true,
                    deliveryType: true,
                    status: true,
                    maskedPayload: true,
                    downloadUrl: true,
                    photoUrl: true,
                    notes: true,
                    downloadExpiresAt: true,
                    fulfilledAt: true,
                  },
                },
              },
            },
            deliveryMethod: true,
            deliveryOrder: true,
            deliveryQuoteSnapshot: true,
            cancellationRequests: true,
            returnRequests: { orderBy: { createdAt: 'desc' } },
            refundRequests: {
              include: { evidence: true, items: true, reason: true },
              orderBy: { createdAt: 'desc' },
            },
            statusHistory: { orderBy: { createdAt: 'asc' } },
          },
        },
        addressSnapshot: true,
        deliveryMethod: true,
        deliveryTimeSlot: true,
        slotBooking: { include: { timeSlot: true } },
        payment: true,
        statusHistory: { orderBy: { createdAt: 'asc' } },
        cancellationRequests: { orderBy: { createdAt: 'desc' } },
        returnRequests: { orderBy: { createdAt: 'desc' } },
        refundRequests: {
          include: { evidence: true, items: true, reason: true },
          orderBy: { createdAt: 'desc' },
        },
        taxSnapshots: true,
      },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    const orderAliases = [order.id, order.orderNumber, order.displayOrderNumber].filter(Boolean) as string[];
    for (const so of order.sellerOrders || []) {
      if (so.id) orderAliases.push(so.id);
      if (so.sellerOrderNumber) orderAliases.push(so.sellerOrderNumber);
    }

    const [disputes, unreadNotif] = await Promise.all([
      prisma.dispute.findMany({
        where: {
          orderId: { in: orderAliases },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.notification.findFirst({
        where: {
          userId: req.user!.userId,
          isRead: false,
          entityId: { in: orderAliases },
        },
        select: { id: true },
      }),
    ]);

    const sellerOrdersWithDisputes = order.sellerOrders.map(so => {
      const details = resolveDeliveryMethodDetails(so, order);
      return {
        ...so,
        deliveryScheduleType: (so as any).deliveryScheduleType || order.deliveryScheduleType || (details.isExpress ? 'EXPRESS' : (details.isScheduled ? 'SCHEDULED' : 'ASAP')),
        deliveryDate: (so as any).deliveryDate || order.deliveryDate,
        deliveryTimeSlotId: (so as any).deliveryTimeSlotId || order.deliveryTimeSlotId,
        deliveryTimeSlot: (so as any).deliveryTimeSlot || (order as any).deliveryTimeSlot,
        deliveryMethod: so.deliveryMethod || (order as any).deliveryMethod,
        deliveryMethodName: details.deliveryMethodName,
        deliveryMethodCode: details.deliveryMethodCode,
        items: (so.items || []).map((item: any) => {
          const isItemDigital = item.fulfillmentType === 'DIGITAL' || item.product?.fulfillmentType === 'DIGITAL';
          return {
            ...item,
            isDigital: isItemDigital,
            fulfillmentType: item.fulfillmentType || item.product?.fulfillmentType || 'PHYSICAL',
            digitalDeliveryType: item.digitalDeliveryType || item.product?.digitalDeliveryType || null,
            digitalFulfillment: item.digitalFulfillment || null,
            variantName: item.variant?.nameAr || item.variant?.nameEn || null,
            variantNameAr: item.variant?.nameAr || null,
            variantNameEn: item.variant?.nameEn || null,
            sku: item.variant?.sku || item.sku || item.product?.sku || null,
            productImage: item.variant?.image || item.product?.images?.[0]?.url || item.productImage || null,
          };
        }),
        disputes: disputes.filter(d => d.sellerId === so.sellerId || !d.sellerId),
      };
    });

    const parentDetails = resolveDeliveryMethodDetails(null, order);

    ResponseUtil.success(res, {
      ...order,
      deliveryMethodName: parentDetails.deliveryMethodName,
      deliveryMethodCode: parentDetails.deliveryMethodCode,
      sellerOrders: sellerOrdersWithDisputes,
      disputes,
      isUnread: Boolean(unreadNotif),
    });
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 3.0 SECURE DIGITAL ITEM RETRIEVAL & CODE REVEAL
// ==============================================================================
router.get('/:id/digital-items/:itemId/reveal', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { itemId } = req.params;
    const result = await digitalFulfillmentService.getCustomerDigitalCode({
      orderItemId: String(itemId),
      customerId: req.user!.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    ResponseUtil.success(res, result, 'تم استرجاع بيانات التسليم الرقمي بنجاح');
  } catch (error) {
    next(error);
  }
});

router.get('/:id/digital-items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const order = await prisma.order.findFirst({
      where: {
        OR: [{ id }, { orderNumber: id }],
        userId: req.user!.userId,
      },
      include: {
        payment: true,
        sellerOrders: {
          include: {
            items: {
              where: { fulfillmentType: 'DIGITAL' },
              include: {
                product: {
                  select: {
                    id: true,
                    nameAr: true,
                    nameEn: true,
                    digitalDeliveryType: true,
                    digitalInstructions: true,
                  },
                },
                digitalFulfillment: {
                  select: {
                    id: true,
                    deliveryType: true,
                    status: true,
                    maskedPayload: true,
                    downloadUrl: true,
                    photoUrl: true,
                    notes: true,
                    downloadExpiresAt: true,
                    fulfilledAt: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    const digitalItems = (order.sellerOrders || []).flatMap((so) => so.items || []);
    ResponseUtil.success(res, {
      orderId: order.id,
      orderNumber: order.orderNumber,
      isPaymentPaid: order.payment?.status === PaymentStatus.PAID,
      items: digitalItems,
    });
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 3.1 DIGITAL INVOICE / RECEIPT (GET /api/v1/orders/:id/invoice)
// ==============================================================================
router.get(['/:id/invoice', '/:id/receipt'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const order = await prisma.order.findFirst({
      where: {
        OR: [
          { id },
          { orderNumber: id },
          { displayOrderNumber: id },
          { sellerOrders: { some: { sellerOrderNumber: id } } },
        ],
        userId: req.user!.userId,
      },
      include: {
        sellerOrders: {
          include: {
            seller: { include: { stores: true } },
            items: true,
          },
        },
        addressSnapshot: true,
        payment: true,
        user: { select: { firstName: true, lastName: true, phone: true } },
      },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    const invoiceData = OrderInvoiceService.buildInvoiceData(order);

    if (req.query.format === 'html' || req.headers.accept?.includes('text/html')) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.send(OrderInvoiceService.renderHtmlReceipt(invoiceData));
    }

    ResponseUtil.success(res, invoiceData, 'تم استرجاع بيانات الفاتورة بنجاح');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/orders/:id/invoice/email — Send invoice directly via email
router.post('/:id/invoice/email', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const { email } = req.body;
    const locale = (req.headers['accept-language']?.includes('en') ? 'en' : 'ar') as 'ar' | 'en';

    const order = await prisma.order.findFirst({
      where: {
        OR: [{ id }, { orderNumber: id }],
        ...(req.user?.role !== 'ADMIN' ? { userId: req.user!.userId } : {}),
      },
      include: {
        sellerOrders: {
          include: {
            seller: { include: { stores: true } },
            items: true,
          },
        },
        addressSnapshot: true,
        payment: true,
        user: { select: { firstName: true, lastName: true, phone: true, email: true } },
      },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    const result = await OrderInvoiceService.sendInvoiceEmail(order, email, locale);
    ResponseUtil.success(res, result, 'تم إرسال الفاتورة عبر البريد الإلكتروني بنجاح');
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 4. CUSTOMER CANCEL ORDER IMMEDIATELY (POST /api/v1/orders/:id/cancel)
// Only valid when status === 'PENDING'
// ==============================================================================
router.post('/:id/cancel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const { reason, note } = req.body;

    const order = await prisma.order.findFirst({
      where: {
        OR: [{ id }, { orderNumber: id }],
        userId: req.user!.userId,
      },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    if (order.status !== OrderStatus.PENDING) {
      throw new AppError(
        'لا يمكن إلغاء الطلب فورياً في حالته الحالية. يرجى تقديم طلب إلغاء ليتم مراجعته من قبل المتجر.',
        400
      );
    }

    const updated = await OrderStateMachine.transitionOrder({
      orderId: order.id,
      targetStatus: OrderStatus.CANCELLED_BY_CUSTOMER,
      changedBy: req.user!.userId,
      changedByRole: 'CUSTOMER',
      reason: reason || 'CUSTOMER_CHANGED_MIND',
      note: note || 'إلغاء فوري للطلب من قبل العميل',
    });

    // Release slot booking if any
    await deliverySlotService.releaseSlot(order.id);

    ResponseUtil.success(res, updated, 'تم إلغاء الطلب بنجاح وتحرير المخزون');
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 5. CUSTOMER REQUEST CANCELLATION (POST /api/v1/orders/:id/cancellation-request)
// Valid when status is CONFIRMED, PROCESSING, READY_TO_SHIP
// ==============================================================================
router.post('/:id/cancellation-request', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const { reason, description, sellerOrderId } = req.body;

    if (!reason) throw new AppError('سبب طلب الإلغاء مطلوب', 400);

    const order = await prisma.order.findFirst({
      where: {
        OR: [{ id }, { orderNumber: id }],
        userId: req.user!.userId,
      },
      include: {
        sellerOrders: {
          include: {
            seller: { select: { id: true, userId: true } },
          },
        },
      },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    const validStatuses = [
      OrderStatus.CONFIRMED,
      OrderStatus.PROCESSING,
    ];

    if (!validStatuses.includes(order.status as any)) {
      if (order.status === OrderStatus.READY_TO_SHIP) {
        throw new AppError('تم تجهيز الطلب للشحن ولا يمكن إلغاؤه في هذه المرحلة وفقاً لسياسة المنصة.', 400);
      }
      if (order.status === OrderStatus.SHIPPED) {
        throw new AppError('الطلب قيد التوصيل والشحن حالياً ولا يمكن إلغاؤه.', 400);
      }
      if (order.status === OrderStatus.DELIVERED) {
        throw new AppError('تم تسليم الطلب بالفعل، لا يمكن الإلغاء. يرجى استخدام طلب الاسترجاع (Return/Refund).', 400);
      }
      throw new AppError(
        `لا يمكن طلب إلغاء طلب في حالة: [${order.status}].`,
        400
      );
    }

    const effectiveSellerOrderId = sellerOrderId || (order.sellerOrders.length === 1 ? order.sellerOrders[0].id : null);

    const cancellationRequest = await prisma.$transaction(async (tx) => {
      // 1. Create cancellation request
      const reqRecord = await tx.cancellationRequest.create({
        data: {
          orderId: order.id,
          sellerOrderId: effectiveSellerOrderId,
          requestedBy: req.user!.userId,
          requestedByRole: 'CUSTOMER',
          reason,
          description: description || null,
          status: CancellationRequestStatus.PENDING,
        },
      });

      // 2. Mark order and target seller order status
      await tx.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.CANCELLATION_REQUESTED },
      });

      if (effectiveSellerOrderId) {
        await tx.sellerOrder.update({
          where: { id: effectiveSellerOrderId },
          data: { status: SellerOrderStatus.CANCELLATION_REQUESTED },
        });
      } else {
        await tx.sellerOrder.updateMany({
          where: { orderId: order.id },
          data: { status: SellerOrderStatus.CANCELLATION_REQUESTED },
        });
      }

      // 3. Log status history
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          sellerOrderId: sellerOrderId || null,
          fromStatus: order.status,
          toStatus: 'CANCELLATION_REQUESTED',
          status: OrderStatus.CANCELLATION_REQUESTED,
          changedBy: req.user!.userId,
          changedByRole: 'CUSTOMER',
          reason,
          note: `طلب العميل إلغاء الطلب: ${reason}`,
        },
      });

      return reqRecord;
    });

    // Notify sellers via Push, In-App Notifications and Sockets
    try {
      const targetSellerOrders = effectiveSellerOrderId
        ? order.sellerOrders.filter((s) => s.id === effectiveSellerOrderId)
        : order.sellerOrders;

      for (const so of targetSellerOrders) {
        const sellerUserId = so.seller?.userId;
        if (sellerUserId) {
          // 1. In-App Notification in DB
          await prisma.notification.create({
            data: {
              userId: sellerUserId,
              recipientType: 'SELLER',
              category: 'ORDER',
              priority: 'HIGH',
              titleAr: 'طلب إلغاء من العميل ⚠️',
              titleEn: 'Customer Cancellation Request ⚠️',
              bodyAr: `طلب العميل إلغاء الطلب #${order.orderNumber}. السبب: ${reason}`,
              bodyEn: `Customer requested cancellation for order #${order.orderNumber}. Reason: ${reason}`,
              type: NotificationType.ORDER_STATUS,
              data: JSON.stringify({
                orderId: order.id,
                orderNumber: order.orderNumber,
                sellerOrderId: so.id,
                requestId: cancellationRequest.id,
                reason,
              }),
              deepLink: `souqnaa://seller/orders/${order.id}`,
              status: 'SENT',
              isRead: false,
            },
          });

          // 2. Push Notification via Dispatcher
          notificationDispatcher.dispatch(
            NotificationEventFactory.sellerCancellationRequestedEvent({
              recipientId: sellerUserId,
              orderId: order.id,
              orderNumber: order.orderNumber,
              sellerOrderId: so.id,
              reason,
            })
          ).catch(() => { });
        }
      }

      const cancellationPayload = {
        orderId: order.id,
        orderNumber: order.orderNumber,
        requestId: cancellationRequest.id,
        reason,
      };
      const socketSvc = SocketService.get();
      socketSvc?.emitToUser(order.userId, 'order:cancellation_requested', cancellationPayload);
      for (const target of targetSellerOrders) {
        if (target.seller?.userId) socketSvc?.emitToUser(target.seller.userId, 'order:cancellation_requested', cancellationPayload);
      }
      SocketService.get()?.emitOrderStatusUpdate({
        orderId: order.id,
        orderNumber: order.orderNumber,
        displayOrderNumber: order.displayOrderNumber || undefined,
        sellerOrderId: sellerOrderId || undefined,
        customerUserId: order.userId,
        sellerUserIds: targetSellerOrders.map((s) => s.seller?.userId).filter(Boolean) as string[],
        status: OrderStatus.CANCELLATION_REQUESTED,
        changedByRole: 'CUSTOMER',
        extra: { previousStatus: order.status },
      });
    } catch (_) { }

    ResponseUtil.created(
      res,
      cancellationRequest,
      'تم إرسال طلب الإلغاء بنجاح وسيتم مراجعته من قبل المتجر'
    );
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 6. CUSTOMER CONFIRM DELIVERY (POST /api/v1/orders/:id/confirm-delivery)
// Valid when status === 'SHIPPED'
// ==============================================================================
router.post(['/:id/confirm-delivery', '/:id/confirm-received', '/:id/received'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const bodySellerOrderId = req.body?.sellerOrderId ? String(req.body.sellerOrderId).trim() : null;

    // 1. Check if the request targets a specific SellerOrder (by body.sellerOrderId or by :id)
    let targetSellerOrder = null;
    if (bodySellerOrderId) {
      targetSellerOrder = await prisma.sellerOrder.findFirst({
        where: {
          OR: [{ id: bodySellerOrderId }, { sellerOrderNumber: bodySellerOrderId }],
          order: { userId: req.user!.userId },
        },
        include: {
          order: true,
          items: true,
        },
      });
      if (!targetSellerOrder) {
        throw new AppError('شحنة المتجر غير موجودة', 404);
      }
    } else {
      // Check if :id is a SellerOrder
      targetSellerOrder = await prisma.sellerOrder.findFirst({
        where: {
          OR: [{ id }, { sellerOrderNumber: id }],
          order: { userId: req.user!.userId },
        },
        include: {
          order: true,
          items: true,
        },
      });
    }

    if (targetSellerOrder) {
      // Customer confirms receipt of this specific sub-order / shipment
      if (targetSellerOrder.status === SellerOrderStatus.DELIVERED) {
        // Idempotent: already delivered
        const fullOrder = await prisma.order.findUnique({
          where: { id: targetSellerOrder.orderId },
          include: {
            sellerOrders: {
              include: {
                items: true,
                seller: { select: { id: true, userId: true, stores: { select: { id: true, name: true }, take: 1 } } },
                deliveryOrder: true,
                statusHistory: { orderBy: { createdAt: 'desc' } },
              },
            },
            statusHistory: { orderBy: { createdAt: 'desc' } },
            payment: true,
            deliveryAddress: true,
          },
        });
        return ResponseUtil.success(res, fullOrder, 'تم تأكيد استلام الشحنة مسبقاً');
      }

      if (targetSellerOrder.status !== SellerOrderStatus.SHIPPED && targetSellerOrder.status !== SellerOrderStatus.READY_TO_SHIP) {
        throw new AppError('لا يمكن تأكيد استلام هذه الشحنة إلا بعد شحنها من قبل المتجر', 400);
      }

      await OrderStateMachine.transitionSellerOrder({
        sellerOrderId: targetSellerOrder.id,
        targetStatus: SellerOrderStatus.DELIVERED,
        changedBy: req.user!.userId,
        changedByRole: 'CUSTOMER',
        note: 'تم تأكيد استلام الشحنة من قبل العميل بنجاح',
      });
      // ORDER_COMPLETED recommendation events are emitted post-commit by
      // OrderStateMachine.transitionSellerOrder (single authoritative producer).

      const fullOrder = await prisma.order.findUnique({
        where: { id: targetSellerOrder.orderId },
        include: {
          sellerOrders: {
            include: {
              items: true,
              seller: { select: { id: true, userId: true, stores: { select: { id: true, name: true }, take: 1 } } },
              deliveryOrder: true,
              statusHistory: { orderBy: { createdAt: 'desc' } },
            },
          },
          statusHistory: { orderBy: { createdAt: 'desc' } },
          payment: true,
          deliveryAddress: true,
        },
      });

      return ResponseUtil.success(res, fullOrder, 'تم تأكيد استلام الشحنة بنجاح، شكراً لتسوقك معنا!');
    }

    // 2. Otherwise, :id is a parent Order
    const order = await prisma.order.findFirst({
      where: {
        OR: [{ id }, { orderNumber: id }],
        userId: req.user!.userId,
      },
      include: {
        sellerOrders: {
          include: { items: true },
        },
      },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    const shippedSubOrders = order.sellerOrders.filter(
      (so) => so.status === SellerOrderStatus.SHIPPED || so.status === SellerOrderStatus.READY_TO_SHIP
    );
    const deliveredSubOrders = order.sellerOrders.filter(
      (so) => so.status === SellerOrderStatus.DELIVERED
    );

    if (shippedSubOrders.length === 0) {
      if (deliveredSubOrders.length > 0 && deliveredSubOrders.length === order.sellerOrders.length) {
        const fullOrder = await prisma.order.findUnique({
          where: { id: order.id },
          include: {
            sellerOrders: {
              include: {
                items: true,
                seller: { select: { id: true, userId: true, stores: { select: { id: true, name: true }, take: 1 } } },
                deliveryOrder: true,
                statusHistory: { orderBy: { createdAt: 'desc' } },
              },
            },
            statusHistory: { orderBy: { createdAt: 'desc' } },
            payment: true,
            deliveryAddress: true,
          },
        });
        return ResponseUtil.success(res, fullOrder, 'تم تأكيد استلام كافة شحنات هذا الطلب مسبقاً');
      }
      throw new AppError('لا توجد شحنات مشحونة حالياً لتأكيد استلامها', 400);
    }

    // Transition ONLY the shipped sub-orders to DELIVERED.
    // PENDING, CONFIRMED, or PROCESSING sub-orders will REMAIN in their respective state!
    for (const so of shippedSubOrders) {
      await OrderStateMachine.transitionSellerOrder({
        sellerOrderId: so.id,
        targetStatus: SellerOrderStatus.DELIVERED,
        changedBy: req.user!.userId,
        changedByRole: 'CUSTOMER',
        note: 'تم تأكيد استلام الشحنة من قبل العميل بنجاح',
      });
    }
    // ORDER_COMPLETED recommendation events are emitted post-commit per sellerOrder
    // by OrderStateMachine.transitionSellerOrder (single authoritative producer).

    const fullUpdatedOrder = await prisma.order.findUnique({
      where: { id: order.id },
      include: {
        sellerOrders: {
          include: {
            items: true,
            seller: { select: { id: true, userId: true, stores: { select: { id: true, name: true }, take: 1 } } },
            deliveryOrder: true,
            statusHistory: { orderBy: { createdAt: 'desc' } },
          },
        },
        statusHistory: { orderBy: { createdAt: 'desc' } },
        payment: true,
        deliveryAddress: true,
      },
    });

    ResponseUtil.success(res, fullUpdatedOrder, 'تم تأكيد استلام الشحنات المشحونة بنجاح، شكراً لتسوقك معنا!');
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 6.5. MOCK PAYMENT CONFIRMATION (POST /api/v1/orders/:id/mock-pay)
// Dev/testing only — strictly forbidden in production.
// ==============================================================================
router.post('/:id/mock-pay', requireEmergencyModule('PAYMENTS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (process.env.NODE_ENV === 'production') {
      throw new AppError('عمليات الدفع التجريبية معطلة في بيئة الإنتاج. يرجى استخدام بوابات الدفع الرسمية.', 403, 'MOCK_PAY_FORBIDDEN_IN_PRODUCTION');
    }

    const id = String(req.params.id);
    const { gateway = 'Mada (Mock)' } = req.body;

    const order = await prisma.order.findFirst({
      where: {
        OR: [{ id }, { orderNumber: id }],
        userId: req.user!.userId,
      },
      include: { payment: true },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    if (order.status !== OrderStatus.PENDING) {
      throw new AppError(`لا يمكن الدفع لطلب بحالة: ${order.status}`, 400);
    }

    const txnId = `TXN-MOCK-${Date.now()}`;
    await prisma.$transaction(async (tx) => {
      let paymentRecord = await tx.payment.findUnique({ where: { orderId: order.id } });

      if (paymentRecord) {
        paymentRecord = await tx.payment.update({
          where: { id: paymentRecord.id },
          data: {
            status: PaymentStatus.PAID, // MOCK-PAY DEV ONLY (guarded by NODE_ENV !== 'production')
            transactionId: txnId,
            paidAt: new Date(),
          },
        });
      } else {
        paymentRecord = await tx.payment.create({
          data: {
            orderId: order.id,
            method: PaymentMethodType.MADA,
            amount: order.total,
            status: PaymentStatus.PAID, // MOCK-PAY DEV ONLY (guarded by NODE_ENV !== 'production')
            transactionId: txnId,
            paidAt: new Date(),
          },
        });
      }

      await tx.paymentTransaction.create({
        data: {
          paymentId: paymentRecord.id,
          gateway,
          referenceId: txnId,
          amount: order.total,
          status: PaymentStatus.PAID, // MOCK-PAY DEV ONLY (guarded by NODE_ENV !== 'production')
        },
      });
    });

    // Fetch order with updated payment info - Order stays PENDING until seller accepts!
    const updatedOrder = await prisma.order.findUnique({
      where: { id: order.id },
      include: {
        sellerOrders: {
          include: {
            seller: { include: { stores: { select: { name: true, logo: true } } } },
            items: true,
            statusHistory: { orderBy: { createdAt: 'desc' } },
            cancellationRequests: true,
          },
        },
        addressSnapshot: true,
        payment: true,
        statusHistory: { orderBy: { createdAt: 'asc' } },
      },
    });

    try {
      const paidPayload = {
        orderId: order.id,
        orderNumber: order.orderNumber,
        amount: order.total,
      };
      const socketSvc = SocketService.get();
      if (socketSvc) {
        socketSvc.emitToUser(req.user!.userId, 'order:paid', paidPayload);
        for (const sellerOrder of updatedOrder?.sellerOrders || []) {
          if (sellerOrder.seller?.userId) socketSvc.emitToUser(sellerOrder.seller.userId, 'order:paid', paidPayload);
        }
        void socketSvc.emitToAdminsWithPermission('orders:view', 'order:paid', {
          orderId: order.id,
          status: 'PAID',
        });
      }
    } catch (_) { }

    ResponseUtil.success(res, updatedOrder, 'تم تسجيل الدفع بنجاح. الطلب الآن بانتظار قبول المتجر');
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 7. CUSTOMER REQUEST RETURN (POST /api/v1/orders/:id/return-request or /return)
// Valid when status is SHIPPED or DELIVERED
// ==============================================================================
router.post(['/:id/return-request', '/:id/return'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const { reason, description, sellerOrderId, images, evidence } = req.body;

    if (!reason) throw new AppError('سبب طلب الإرجاع مطلوب', 400);

    const order = await prisma.order.findFirst({
      where: {
        OR: [{ id }, { orderNumber: id }],
        userId: req.user!.userId,
      },
      include: {
        payment: true,
        sellerOrders: {
          include: {
            items: true,
            seller: true,
          },
        },
      },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    if (order.status !== OrderStatus.SHIPPED && order.status !== OrderStatus.DELIVERED) {
      throw new AppError('طلب الإرجاع متاح فقط للطلبات المشحونة أو المستلمة', 400);
    }
    const targetSellerOrderId = sellerOrderId || (order.sellerOrders.length > 0 ? order.sellerOrders[0].id : null);

    const returnRequest = await prisma.$transaction(async (tx) => {
      const targetSellerOrder = targetSellerOrderId
        ? order.sellerOrders.find((s) => s.id === targetSellerOrderId)
        : order.sellerOrders[0];
      const targetSellerId = targetSellerOrder?.sellerId || order.sellerOrders[0]?.sellerId;
      const requestedAmt = targetSellerOrder
        ? TaxMath.nonNegative(
            TaxMath.subtract(
              TaxMath.add(
                TaxMath.add(
                  targetSellerOrder.subtotal,
                  targetSellerOrder.customerDeliveryCharge ?? targetSellerOrder.deliveryFee ?? 0
                ),
                targetSellerOrder.taxAmount ?? 0
              ),
              targetSellerOrder.voucherDiscountAmount ?? 0
            )
          )
        : TaxMath.toNumber(order.total ?? order.subtotal);

      // Create ReturnRequest with PENDING status for seller review
      const retRecord = await tx.returnRequest.create({
        data: {
          orderId: order.id,
          sellerOrderId: targetSellerOrderId,
          customerId: req.user!.userId,
          reason,
          description: description || null,
          status: ReturnRequestStatus.PENDING,
          refundAmount: requestedAmt,
        },
      });

      // Prepare evidence URLs
      let evidenceList: { fileUrl: string; mimeType?: string }[] = [];
      if (Array.isArray(images)) {
        evidenceList = images
          .filter((img) => img && (typeof img === 'string' ? img.trim().length > 0 : img.fileUrl))
          .map((img) => (typeof img === 'string' ? { fileUrl: img } : img));
      } else if (Array.isArray(evidence)) {
        evidenceList = evidence
          .filter((ev) => ev && (typeof ev === 'string' ? ev.trim().length > 0 : ev.fileUrl))
          .map((ev) => (typeof ev === 'string' ? { fileUrl: ev } : ev));
      }

      // Also create authoritative RefundRequest with UNDER_SELLER_REVIEW status for seller dashboard
      if (targetSellerId) {
        const refundNumber = `RF-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

        await tx.refundRequest.create({
          data: {
            refundNumber,
            orderId: order.id,
            sellerOrderId: targetSellerOrderId,
            customerId: req.user!.userId,
            sellerId: targetSellerId,
            status: RefundStatus.UNDER_SELLER_REVIEW,
            reasonText: reason,
            description: description || null,
            customerNote: description || null,
            requestedAmount: requestedAmt,
            currency: order.currency || 'YER',
            items: targetSellerOrder?.items && targetSellerOrder.items.length > 0
              ? {
                create: targetSellerOrder.items.map((it) => ({
                  orderItemId: it.id,
                  productId: it.productId,
                  variantId: it.variantId || null,
                  quantity: it.quantity,
                  requestedAmount: it.totalPrice,
                })),
              }
              : undefined,
            evidence: evidenceList.length > 0
              ? {
                create: evidenceList.map((ev) => ({
                  uploadedBy: req.user!.userId,
                  uploadedByRole: 'CUSTOMER' as any,
                  fileUrl: ev.fileUrl,
                  fileType: 'image/jpeg',
                  mimeType: ev.mimeType || 'image/jpeg',
                })),
              }
              : undefined,
            statusHistory: {
              create: [
                {
                  fromStatus: null,
                  toStatus: RefundStatus.UNDER_SELLER_REVIEW,
                  changedBy: req.user!.userId,
                  actorType: 'CUSTOMER' as any,
                  reason: 'تقديم طلب الإرجاع من قبل العميل للمراجعة من قبل المتجر',
                },
              ],
            },
          },
        });
      }

      await tx.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.RETURN_REQUESTED },
      });

      if (targetSellerOrderId) {
        await tx.sellerOrder.update({
          where: { id: targetSellerOrderId },
          data: { status: SellerOrderStatus.RETURN_REQUESTED },
        });
      } else {
        await tx.sellerOrder.updateMany({
          where: { orderId: order.id },
          data: { status: SellerOrderStatus.RETURN_REQUESTED },
        });
      }

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          sellerOrderId: targetSellerOrderId,
          fromStatus: order.status,
          toStatus: 'RETURN_REQUESTED',
          status: OrderStatus.RETURN_REQUESTED,
          changedBy: req.user!.userId,
          changedByRole: 'CUSTOMER',
          reason,
          note: `تم تقديم طلب الإرجاع وهو قيد مراجعة المتجر: ${reason}${description ? ` - ${description}` : ''}`,
        },
      });

      return retRecord;
    });

    try {
      const sellerOrdersForNotification = await prisma.sellerOrder.findMany({
        where: {
          orderId: order.id,
          ...(targetSellerOrderId ? { id: targetSellerOrderId } : {}),
        },
        select: { seller: { select: { userId: true } } },
      });
      const returnPayload = {
        orderId: order.id,
        orderNumber: order.orderNumber,
        reason,
        description,
      };
      SocketService.get()?.emitToUser(order.userId, 'order:return_requested', returnPayload);
      for (const sellerOrder of sellerOrdersForNotification) {
        if (sellerOrder.seller?.userId) SocketService.get()?.emitToUser(sellerOrder.seller.userId, 'order:return_requested', returnPayload);
      }
      SocketService.get()?.emitOrderStatusUpdate({
        orderId: order.id,
        orderNumber: order.orderNumber,
        displayOrderNumber: order.displayOrderNumber || undefined,
        sellerOrderId: targetSellerOrderId || undefined,
        customerUserId: order.userId,
        status: OrderStatus.RETURN_REQUESTED,
        changedByRole: 'CUSTOMER',
        extra: { previousStatus: order.status },
      });
      SocketService.get()?.emitToUser(order.userId, 'REFUND_CREATED', {
        orderId: order.id,
        orderNumber: order.orderNumber,
        reason,
      });
      SocketService.get()?.emitToUser(order.userId, 'order:refund_updated', {
        orderId: order.id,
        status: 'RETURN_REQUESTED',
      });
      void SocketService.get()?.emitToAdminsWithPermission('disputes:resolve', 'admin:return_requested', {
        orderId: order.id,
        returnRequestId: returnRequest.id,
      });
    } catch (_) { }

    ResponseUtil.created(res, returnRequest, 'تم تقديم طلب الإرجاع بنجاح وجارٍ مراجعته من قبل المتجر');
  } catch (error) {
    next(error);
  }
});

// ==============================================================================
// 8. DISPUTES (POST /api/v1/orders/:id/disputes)
// ==============================================================================
router.post(['/:id/disputes', '/:id/dispute'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const orderId = String(req.params.id);
    const { sellerId, reason, description } = req.body;
    if (!reason || !description) throw new AppError('سبب وتفاصيل النزاع مطلوبة', 400);

    const order = await prisma.order.findFirst({
      where: {
        OR: [{ id: orderId }, { orderNumber: orderId }],
        userId: req.user!.userId,
      },
      include: { sellerOrders: true },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    const targetSellerId = sellerId || order.sellerOrders[0]?.sellerId;
    if (!targetSellerId) throw new AppError('التاجر المعني بالنزاع غير محدد', 400);

    // Validate that the customer has not already accepted the seller rejection / closed the case
    const closedRefund = await prisma.refundRequest.findFirst({
      where: {
        orderId: order.id,
        status: RefundStatus.CLOSED,
      },
    });
    if (closedRefund) {
      throw new AppError('لا يمكن تصعيد النزاع للإدارة بعد قبول قرار المتجر وإغلاق القضية نهائياً', 400);
    }

    const closedReturn = await prisma.returnRequest.findFirst({
      where: {
        orderId: order.id,
        status: ReturnRequestStatus.COMPLETED,
      },
    });
    if (closedReturn) {
      throw new AppError('لا يمكن تصعيد النزاع للإدارة بعد قبول قرار المتجر وإغلاق القضية نهائياً', 400);
    }

    const closedHistory = await prisma.orderStatusHistory.findFirst({
      where: {
        orderId: order.id,
        OR: [
          { note: 'CLOSED_BY_CUSTOMER' },
          { reason: { contains: 'قبول العميل لقرار المتجر' } },
        ],
      },
    });
    if (closedHistory) {
      throw new AppError('لا يمكن تصعيد النزاع للإدارة بعد قبول قرار المتجر وإغلاق القضية نهائياً', 400);
    }

    // Validate if dispute was already resolved or rejected
    const resolvedDispute = await prisma.dispute.findFirst({
      where: {
        OR: [{ orderId: order.id }, { orderId: order.orderNumber }],
        status: { in: [DisputeStatus.RESOLVED, DisputeStatus.REJECTED] },
      },
    });
    if (resolvedDispute) {
      throw new AppError('تم البت في النزاع مسبقاً من قبل الإدارة ولا يمكن فتح نزاع جديد لهذا الطلب', 400);
    }

    // Validate that only ONE report to admin is allowed
    const existingOpenDispute = await prisma.dispute.findFirst({
      where: {
        OR: [{ orderId: order.id }, { orderId: order.orderNumber }],
        status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] },
      },
    });
    if (existingOpenDispute) {
      throw new AppError('تم تصعيد هذا النزاع للإدارة مسبقاً وهو قيد المراجعة حالياً، ولا يمكن تقديم أكثر من بلاغ واحد', 400);
    }

    const existingAdminRefund = await prisma.refundRequest.findFirst({
      where: {
        orderId: order.id,
        status: { in: [RefundStatus.ADMIN_REVIEW, RefundStatus.DISPUTED] },
      },
    });
    if (existingAdminRefund) {
      throw new AppError('تم تصعيد هذا الطلب للإدارة مسبقاً وهو قيد التحكيم حالياً، ولا يمكن تقديم أكثر من بلاغ واحد', 400);
    }

    // Create the dispute
    const dispute = await prisma.dispute.create({
      data: {
        customerId: req.user!.userId,
        sellerId: targetSellerId,
        orderId: order.id,
        reason,
        description,
        status: DisputeStatus.OPEN,
        refundAmount: order.total,
        adminNotes: `تم فتح النزاع من قبل العميل على الطلب #${order.orderNumber}`,
      },
    });

    // Ensure a related RefundRequest exists with status ADMIN_REVIEW so it appears in Seller Disputes
    let refundReq = await prisma.refundRequest.findFirst({
      where: { orderId: order.id },
      orderBy: { createdAt: 'desc' },
    });

    if (!refundReq) {
      refundReq = await prisma.refundRequest.create({
        data: {
          refundNumber: `REF-DSP-${dispute.id.substring(0, 8)}`,
          orderId: order.id,
          customerId: req.user!.userId,
          sellerId: targetSellerId,
          status: RefundStatus.ADMIN_REVIEW,
          reasonText: reason,
          description,
          requestedAmount: order.total,
        },
      });
    } else {
      await prisma.refundRequest.update({
        where: { id: refundReq.id },
        data: {
          status: RefundStatus.ADMIN_REVIEW,
        },
      });
    }

    // Record Status History
    await prisma.refundStatusHistory.create({
      data: {
        refundRequestId: refundReq.id,
        fromStatus: refundReq.status,
        toStatus: RefundStatus.ADMIN_REVIEW,
        changedBy: req.user!.userId,
        actorType: RefundActorType.CUSTOMER,
        reason: `تصعيد نزاع #${dispute.id}: ${reason}`,
      },
    });

    // Notify Seller, Admins and Customer via Unified Notification Dispatcher (In-App + Push + Realtime)
    try {
      const targetSeller = await prisma.seller.findUnique({
        where: { id: targetSellerId },
        select: { userId: true },
      });

      if (targetSeller?.userId) {
        // Dispatches canonical In-App DB record, FCM Push notification, and WebSocket alerts
        await notificationDispatcher.dispatch(
          NotificationEventFactory.disputeEvent({
            eventType: 'DISPUTE_SELLER_NOTIFIED',
            recipientId: targetSeller.userId,
            disputeId: dispute.id,
            orderId: order.id,
            orderNumber: order.orderNumber,
            refundId: refundReq.id,
            reason,
            deadline: '48h',
            recipientRole: 'SELLER',
          })
        );

        // Targeted socket alerts for seller
        const socketSvc = SocketService.get();
        if (socketSvc) {
          socketSvc.emitToUser(targetSeller.userId, 'dispute:created', {
            disputeId: dispute.id,
            orderId: order.id,
            orderNumber: order.orderNumber,
            refundId: refundReq.id,
            reason,
            status: dispute.status,
            createdAt: dispute.createdAt,
          });
          socketSvc.emitToUser(targetSeller.userId, 'refund:disputed', {
            disputeId: dispute.id,
            refundId: refundReq.id,
            orderId: order.id,
            status: 'ADMIN_REVIEW',
          });
        }
      }

      // Notify Customer of successful dispute submission
      notificationDispatcher.dispatch(
        NotificationEventFactory.disputeEvent({
          eventType: 'DISPUTE_CREATED',
          recipientId: req.user!.userId,
          disputeId: dispute.id,
          orderId: order.id,
          orderNumber: order.orderNumber,
          refundId: refundReq.id,
          reason,
          recipientRole: 'CUSTOMER',
        })
      ).catch(() => { });

      void SocketService.get()?.emitToAdminsWithPermission('disputes:resolve', 'admin:new_dispute', {
        disputeId: dispute.id,
        refundId: refundReq.id,
        orderId: order.id,
        orderNumber: order.orderNumber,
      });
      void SocketService.get()?.emitToAdminsWithPermission('disputes:resolve', 'dispute:created', {
        orderId: order.id,
        disputeId: dispute.id,
        refundId: refundReq.id,
      });
      void SocketService.get()?.emitToAdminsWithPermission('disputes:resolve', 'refund:disputed', {
        orderId: order.id,
        refundId: refundReq.id,
        status: 'ADMIN_REVIEW',
      });
    } catch (_) { }

    ResponseUtil.created(res, dispute, 'تم فتح تذكرة النزاع بنجاح وسيقوم فريق الدعم بمراجعتها');
  } catch (error) {
    next(error);
  }
});

export const orderRoutes = router;

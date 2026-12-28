import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { config } from '../../config';
import { AppError } from '../../middleware/error.middleware';
import { deliveryQuoteService } from '../../services/delivery/delivery-quote.service';
import { supportedAreasService } from '../locations/supported-areas.service';
import { TaxMath } from '../tax/tax.math';
import { campaignPricingService } from '../promotions/services/campaign-pricing.service';
import { eventCollectorService, hashLockKey } from '../recommendations/services/event-collector.service';
import {
  GuestSessionInfo,
  GuestCartValidationRequest,
  GuestCartValidationResponse,
  GuestCartItemOutput,
  GuestStoreGroup,
  GuestWishlistItemInput,
  GuestWishlistValidationResponse,
  GuestCheckoutPrepareRequest,
  GuestCheckoutPrepareResponse,
  GuestMergeRequest,
  GuestMergeResponse,
} from './guest.types';

// Bounded L1 hint only — PostgreSQL (AnalyticsEvent + pg_advisory_xact_lock) is authoritative.
const mergedSessions = new Set<string>();
const UUID_SESSION_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESERVED_GUEST_SESSIONS = new Set([
  'anonymous_session',
  'guest',
  'customer_session',
  'anonymous_search',
  'authenticated_session',
  'unknown_session',
]);

function guestMergeLockKey(sessionId: string): bigint {
  return hashLockKey('guest_merge', sessionId);
}

export class GuestService {
  static isValidGuestSessionId(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    const s = raw.trim();
    if (!s || s.length > 128) return false;
    const lower = s.toLowerCase();
    if (RESERVED_GUEST_SESSIONS.has(lower) || lower.startsWith('user_')) return false;
    return UUID_SESSION_REGEX.test(s);
  }
  /**
   * 1. Create or restore a secure guest session identifier.
   * Identifier is unique, random UUID v4, and has a 30-day expiration policy.
   */
  static createOrRestoreSession(clientSessionId?: string): GuestSessionInfo {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000); // 30 days

    let sessionId = clientSessionId?.trim();
    // Validate UUID format: 8-4-4-4-12 hex digits
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!sessionId || !uuidRegex.test(sessionId) || mergedSessions.has(sessionId)) {
      sessionId = crypto.randomUUID();
    }

    return {
      guestSessionId: sessionId,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * 2. Authoritative Server-side Guest Cart Validation (§7)
   * Never trusts local prices, stock, or eligibility.
   * Validates product, variant, store, active stock, flash sale, coupon, and groupings.
   */
  static async validateCart(request: GuestCartValidationRequest): Promise<GuestCartValidationResponse> {
    const { items = [], couponCode } = request;
    const warnings: string[] = [];
    let priceChanged = false;
    let quantityAdjusted = false;
    let outOfStock = false;

    const storeMap: Record<string, GuestStoreGroup> = {};
    const storeSubtotals = new Map<string, Prisma.Decimal>();
    let subtotal = new Prisma.Decimal(0);
    let totalItemCount = 0;
    const now = new Date();

    for (const item of items) {
      if (!item.productId) continue;

      const product = await prisma.product.findUnique({
        where: { id: item.productId },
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
            },
          },
          variants: true,
          inventory: true,
          images: { where: { isPrimary: true }, take: 1 },
        },
      });

      if (!product) {
        warnings.push('المنتج غير متوفر أو تم حذفه');
        outOfStock = true;
        continue;
      }

      if (!product.store.isActive) {
        warnings.push(`متجر "${product.store.name}" غير متاح حالياً`);
        continue;
      }

      // Resolve variant
      const variant = item.variantId ? product.variants.find(v => v.id === item.variantId) : null;

      // Authoritative Stock Check
      const availableStock = variant
        ? variant.stockQuantity
        : (product.inventory ? Math.max(0, product.inventory.quantity - (product.inventory.reserved || 0)) : 0);

      if (availableStock <= 0) {
        const pName = product.nameAr || product.nameEn;
        warnings.push(`نفد مخزون المنتج "${pName}"`);
        outOfStock = true;
        continue;
      }

      // Quantity adjustment
      let effectiveQuantity = Math.max(1, item.quantity);
      if (effectiveQuantity > availableStock) {
        const pName = product.nameAr || product.nameEn;
        warnings.push(`تم تعديل كمية "${pName}" من ${effectiveQuantity} إلى ${availableStock} (الحد الأقصى المتاح)`);
        effectiveQuantity = availableStock;
        quantityAdjusted = true;
      }

      // Authoritative Price Check
      let unitPrice = TaxMath.toDecimal(variant ? variant.price : product.price);
      let compareAtPrice = variant ? variant.compareAtPrice : product.compareAtPrice;
      let isFlashSaleActive = false;

      // Check for active Flash Sale on this product/variant
      const activeFlashSaleItem = await prisma.flashSaleItem.findFirst({
        where: {
          productId: product.id,
          variantId: variant?.id || null,
          status: 'ACTIVE',
          campaign: {
            status: 'ACTIVE',
            startAt: { lte: now },
            endAt: { gte: now },
          },
          remainingStock: { gt: 0 },
        },
      });

      if (activeFlashSaleItem) {
        unitPrice = TaxMath.toDecimal(activeFlashSaleItem.flashSalePrice);
        compareAtPrice = activeFlashSaleItem.originalPrice;
        isFlashSaleActive = true;
      }

      // Check for active approved CampaignProduct offer when not in Flash Sale
      let activeCampaignOffer = null;
      if (!isFlashSaleActive) {
        activeCampaignOffer = await campaignPricingService.resolveActiveOfferForProductItem(
          product.id,
          variant?.id || null,
          unitPrice,
          { quantity: effectiveQuantity, now }
        );
        if (
          activeCampaignOffer &&
          (activeCampaignOffer.purchaseLimit <= 0 || effectiveQuantity <= activeCampaignOffer.purchaseLimit)
        ) {
          unitPrice = TaxMath.toDecimal(activeCampaignOffer.campaignPrice);
          compareAtPrice = TaxMath.toDecimal(activeCampaignOffer.originalPrice);
        } else {
          activeCampaignOffer = null;
        }
      }

      // Check if price changed from last known local price
      if (
        item.lastKnownPrice !== undefined &&
        item.lastKnownPrice !== null &&
        Number.isFinite(Number(item.lastKnownPrice)) &&
        TaxMath.subtractExact(item.lastKnownPrice, unitPrice).abs().gt(0.01)
      ) {
        const pName = product.nameAr || product.nameEn;
        warnings.push(`تغير سعر المنتج "${pName}" من ${item.lastKnownPrice} إلى ${TaxMath.toNumber(unitPrice)} ${config.marketplace.currency}`);
        priceChanged = true;
      }

      const itemTotal = TaxMath.multiplyExact(unitPrice, effectiveQuantity);
      subtotal = TaxMath.addExact(subtotal, itemTotal);
      totalItemCount += effectiveQuantity;

      const storeId = product.storeId;
      if (!storeMap[storeId]) {
        storeMap[storeId] = {
          store: {
            id: product.store.id,
            sellerId: product.store.sellerId,
            name: product.store.name,
            slug: product.store.slug,
            logo: product.store.logo,
            isActive: product.store.isActive,
            isVerified: product.store.isVerified,
          },
          items: [],
          subtotal: 0,
        };
      }

      const primaryImg = product.images.length > 0 ? product.images[0].url : item.lastKnownImage || null;

      const itemOutput: GuestCartItemOutput = {
        id: item.id || (variant ? `${product.id}_${variant.id}` : product.id),
        productId: product.id,
        variantId: variant?.id || null,
        storeId: product.store.id,
        storeName: product.store.name,
        productName: product.nameEn,
        productNameAr: product.nameAr,
        image: primaryImg,
        unitPrice: TaxMath.toNumber(unitPrice),
        compareAtPrice: compareAtPrice !== null && compareAtPrice !== undefined ? TaxMath.toNumber(compareAtPrice) : null,
        quantity: effectiveQuantity,
        itemTotal: TaxMath.toNumber(itemTotal),
        isAvailable: true,
        stock: availableStock,
        isFlashSale: isFlashSaleActive,
        flashSaleReservationId: isFlashSaleActive ? activeFlashSaleItem?.id : null,
        isCampaignOffer: Boolean(activeCampaignOffer),
        campaignId: activeCampaignOffer?.campaignId ?? null,
        campaignProductId: activeCampaignOffer?.campaignProductId ?? null,
        campaignName: activeCampaignOffer?.campaignName ?? null,
        campaignPurchaseLimit: activeCampaignOffer?.purchaseLimit ?? null,
      };

      storeMap[storeId].items.push(itemOutput);
      const nextStoreSubtotal = TaxMath.addExact(storeSubtotals.get(storeId) ?? 0, itemTotal);
      storeSubtotals.set(storeId, nextStoreSubtotal);
      storeMap[storeId].subtotal = TaxMath.toNumber(nextStoreSubtotal);
    }

    // Coupon / Voucher evaluation
    let discountAmount = new Prisma.Decimal(0);
    let appliedCoupon: string | null = null;

    if (couponCode && couponCode.trim().length > 0) {
      const codeUpper = couponCode.trim().toUpperCase();
      const coupon = await prisma.coupon.findUnique({
        where: { code: codeUpper },
      });

      if (!coupon || !coupon.isActive || coupon.validUntil < now) {
        warnings.push(`كوبون الخصم "${codeUpper}" غير صالح أو منتهي الصلاحية`);
      } else if (coupon.minOrderValue && subtotal.lt(TaxMath.toDecimal(coupon.minOrderValue))) {
        warnings.push(`كوبون الخصم يتطلب حداً أدنى للطلب ${coupon.minOrderValue} ${config.marketplace.currency}`);
      } else {
        appliedCoupon = coupon.code;
        if (coupon.discountType === 'PERCENTAGE') {
          discountAmount = TaxMath.divideExact(TaxMath.multiplyExact(subtotal, coupon.discountValue, 4), 100);
          if (coupon.maxDiscount && discountAmount.gt(TaxMath.toDecimal(coupon.maxDiscount))) {
            discountAmount = TaxMath.toDecimal(coupon.maxDiscount);
          }
        } else {
          const fixedDiscount = TaxMath.toDecimal(coupon.discountValue);
          discountAmount = fixedDiscount.lt(subtotal) ? fixedDiscount : subtotal;
        }
      }
    }

    return {
      valid: warnings.length === 0,
      cartId: 'guest-cart',
      stores: Object.values(storeMap),
      itemCount: totalItemCount,
      subtotal: TaxMath.toNumber(subtotal),
      couponCode: appliedCoupon,
      discountAmount: TaxMath.toNumber(discountAmount),
      currency: config.marketplace.currency,
      warnings,
      priceChanged,
      quantityAdjusted,
      outOfStock,
    };
  }

  /**
   * 3. Authoritative Guest Wishlist Validation (§11, §12)
   * Returns live pricing, stock availability, and price-drop calculations.
   */
  static async validateWishlist(items: GuestWishlistItemInput[]): Promise<GuestWishlistValidationResponse> {
    const validatedItems: GuestWishlistValidationResponse['items'] = [];

    for (const item of items) {
      if (!item.productId) continue;

      const product = await prisma.product.findUnique({
        where: { id: item.productId },
        include: {
          store: { select: { id: true, name: true } },
          variants: true,
          inventory: true,
          images: { where: { isPrimary: true }, take: 1 },
        },
      });

      if (!product) continue;

      const variant = item.variantId ? product.variants.find(v => v.id === item.variantId) : null;
      const basePrice = TaxMath.toDecimal(variant ? variant.price : product.price);
      let currentPrice = basePrice;
      let compareAtPrice = variant ? variant.compareAtPrice : product.compareAtPrice;
      const activeCampaignOffer = await campaignPricingService.resolveActiveOfferForProductItem(
        product.id,
        variant?.id || null,
        basePrice
      );
      if (activeCampaignOffer) {
        currentPrice = TaxMath.toDecimal(activeCampaignOffer.campaignPrice);
        compareAtPrice = TaxMath.toDecimal(activeCampaignOffer.originalPrice);
      }
      const addedPrice = item.addedPrice && Number.isFinite(Number(item.addedPrice)) && Number(item.addedPrice) > 0
        ? TaxMath.toDecimal(item.addedPrice)
        : currentPrice;

      const availableStock = variant
        ? variant.stockQuantity
        : (product.inventory ? Math.max(0, product.inventory.quantity - (product.inventory.reserved || 0)) : 0);

      const isPriceDropped = addedPrice.gt(currentPrice);
      const priceDropAmount = isPriceDropped ? TaxMath.subtractExact(addedPrice, currentPrice) : new Prisma.Decimal(0);
      const priceDropPercentage = isPriceDropped && addedPrice.gt(0)
        ? Math.round(TaxMath.multiply(TaxMath.divideExact(priceDropAmount, addedPrice, 6), 100))
        : 0;

      validatedItems.push({
        productId: product.id,
        variantId: variant?.id || null,
        productName: product.nameEn,
        productNameAr: product.nameAr,
        storeId: product.store.id,
        storeName: product.store.name,
        image: product.images.length > 0 ? product.images[0].url : null,
        currentPrice: TaxMath.toNumber(currentPrice),
        compareAtPrice: compareAtPrice !== null && compareAtPrice !== undefined ? TaxMath.toNumber(compareAtPrice) : null,
        isInStock: availableStock > 0,
        availableStock,
        isPriceDropped,
        priceDropAmount: TaxMath.toNumber(priceDropAmount),
        priceDropPercentage,
        currency: config.marketplace.currency,
      });
    }

    return {
      items: validatedItems,
      totalCount: validatedItems.length,
    };
  }

  /**
   * 4. Guest Checkout Preparation (§14, §15, §16, §17, §18, §19, §20)
   * Resolves contact, address, delivery fees, campaign subsidies, and recalculates authoritative totals.
   */
  static async prepareCheckout(request: GuestCheckoutPrepareRequest): Promise<GuestCheckoutPrepareResponse> {
    const {
      guestSessionId,
      items,
      contact,
      address,
      deliveryMethodCode = 'standard',
      isExpress = false,
      deliveryScheduleType = 'ASAP',
      deliveryDate,
      deliveryTimeSlotId,
      couponCode,
      paymentMethod = 'CASH_ON_DELIVERY',
    } = request;

    const warnings: string[] = [];

    // 1. Contact validation
    if (!contact.fullName || contact.fullName.trim().length < 2) {
      warnings.push('يرجى إدخال اسم المستلم بالكامل');
    }
    const cleanPhone = (contact.phoneNumber || '').replace(/\s+/g, '');
    if (!cleanPhone || cleanPhone.length < 7) {
      warnings.push('يرجى إدخال رقم هاتف صحيح للتواصل');
    }

    // 2. Address validation
    if (!address.city || address.city.trim().length === 0) {
      warnings.push('يرجى تحديد المدينة');
    }
    if (!address.street || address.street.trim().length === 0) {
      warnings.push('يرجى إدخال عنوان الشارع والحي');
    }

    // 3. Cart Validation
    const cartValidation = await this.validateCart({ items, couponCode });
    warnings.push(...cartValidation.warnings);

    if (cartValidation.stores.length === 0) {
      throw new AppError('سلة المشتريات فارغة أو تحتوي على منتجات غير متاحة', 400);
    }

    // 4. Authoritative Delivery Calculation via centralized SOUQNAA deliveryQuoteService
    const productIds = Array.from(
      new Set(cartValidation.stores.flatMap((sg) => sg.items.map((it) => it.productId))),
    );
    const productRecords = productIds.length > 0
      ? await prisma.product.findMany({
          where: { id: { in: productIds } },
          include: { category: true, store: true },
        })
      : [];
    const prodMap = new Map(productRecords.map((p) => [p.id, p]));

    const isDigitalFulfillment = (ft?: string | null) =>
      ft === 'DIGITAL' || ft === 'NO_PHYSICAL_DELIVERY';

    const resolvedDestAreaId =
      request.destinationAreaId ||
      address.cityId ||
      supportedAreasService.matchSupportedArea(`${address.governorate || ''} ${address.city || ''}`).area?.canonicalId;

    const sellerOrders = cartValidation.stores.map((sg) => {
      const heavyItems = sg.items.map((it) => {
        const prod = prodMap.get(it.productId);
        return {
          productId: it.productId,
          name: it.productNameAr || it.productName,
          quantity: it.quantity || 1,
          weightKg: prod?.weight ?? null,
          lengthCm: prod?.lengthCm ?? null,
          widthCm: prod?.widthCm ?? null,
          heightCm: prod?.heightCm ?? null,
          packageWeightKg: prod?.packageWeightKg ?? null,
          packageLengthCm: prod?.packageLengthCm ?? null,
          packageWidthCm: prod?.packageWidthCm ?? null,
          packageHeightCm: prod?.packageHeightCm ?? null,
          sellingUnit: prod?.sellingUnit ?? null,
          unitDimensionsJson: prod?.unitDimensionsJson ?? null,
          palletCount: prod?.palletCount ?? null,
          packagingType: prod?.packagingType ?? null,
          isFragile: prod?.isFragile ?? false,
          isOversized: prod?.isOversized ?? false,
          requiresForklift: prod?.requiresForklift ?? false,
          requiresCrane: prod?.requiresCrane ?? false,
          requiresSpecialVehicle: prod?.requiresSpecialVehicle ?? false,
          specialVehicleType: prod?.specialVehicleType ?? null,
          loadingRequirements: prod?.loadingRequirements ?? null,
          unloadingRequirements: prod?.unloadingRequirements ?? null,
          categorySlug: prod?.category?.slug ?? null,
          categoryNameAr: prod?.category?.nameAr ?? null,
          categoryNameEn: prod?.category?.nameEn ?? null,
          isDigital: isDigitalFulfillment(prod?.fulfillmentType),
          fulfillmentType: prod?.fulfillmentType ?? null,
        };
      });

      const isSellerDigital = heavyItems.every((hi) => hi.isDigital);
      return {
        sellerId: sg.store.sellerId || sg.store.id,
        storeId: sg.store.id,
        deliveryMethod: deliveryMethodCode,
        isExpress: Boolean(
          isExpress ||
          deliveryMethodCode.toLowerCase().includes('express') ||
          deliveryScheduleType === 'EXPRESS',
        ),
        isDigital: isSellerDigital,
        heavyItems,
      };
    });

    const isDigitalOnly = sellerOrders.length > 0 && sellerOrders.every((so) => so.isDigital);

    const deliveryQuote = await deliveryQuoteService.createQuote({
      customerLocation: {
        latitude: address.latitude,
        longitude: address.longitude,
        areaId: resolvedDestAreaId,
        governorate: address.governorate,
        city: address.city,
        street: address.street,
      },
      destinationAreaId: resolvedDestAreaId,
      isDigitalOnly,
      sellerOrders,
      deliveryMethod: deliveryMethodCode,
      isExpress: Boolean(
        isExpress ||
        deliveryMethodCode.toLowerCase().includes('express') ||
        deliveryScheduleType === 'EXPRESS',
      ),
      deliveryScheduleType,
      deliveryDate,
      deliveryTimeSlotId,
    });

    if (!isDigitalOnly && !deliveryQuote.deliveryAvailable) {
      warnings.push(
        deliveryQuote.storeWarning ||
        deliveryQuote.reason ||
        'التوصيل غير متاح للعنوان أو المسار المحدد حالياً',
      );
    }

    const totalCalculatedFee = isDigitalOnly ? new Prisma.Decimal(0) : TaxMath.toDecimal(deliveryQuote.totalDeliveryFee);

    // Check Mega Campaign / Free Delivery threshold & platform subsidy (§18)
    let deliverySubsidy = new Prisma.Decimal(0);
    let deliveryDiscount = new Prisma.Decimal(0);
    let fundingSource: 'PLATFORM' | 'SELLER' | 'CUSTOMER' = 'CUSTOMER';

    if (
      !isDigitalOnly &&
      !deliveryQuote.isHeavyDelivery &&
      totalCalculatedFee.gt(0) &&
      TaxMath.toDecimal(cartValidation.subtotal).gte(TaxMath.toDecimal(config.marketplace.freeDeliveryThreshold))
    ) {
      deliverySubsidy = totalCalculatedFee;
      deliveryDiscount = totalCalculatedFee;
      fundingSource = 'PLATFORM';
    }

    const customerDeliveryCharge = TaxMath.nonNegativeExact(TaxMath.subtractExact(totalCalculatedFee, deliverySubsidy));
    const finalTotal = TaxMath.nonNegativeExact(
      TaxMath.addExact(
        TaxMath.subtractExact(cartValidation.subtotal, cartValidation.discountAmount),
        customerDeliveryCharge
      )
    );

    // Available Payment methods
    const availablePaymentMethods = [
      {
        code: 'CASH_ON_DELIVERY',
        nameAr: 'الدفع عند الاستلام',
        nameEn: 'Cash on Delivery',
        requiresAccount: false,
        descriptionAr: 'ادفع نقداً عند وصول مندوب التوصيل إلى باب منزلك.',
      },
      {
        code: 'YEMENI_WALLET',
        nameAr: 'المحافظ الإلكترونية اليمنية',
        nameEn: 'Yemeni Digital Wallets',
        requiresAccount: true,
        descriptionAr: 'الكريمي (حاسب)، جوالي، ون كاش، جيب، فلوسك.',
      },
      {
        code: 'SOUQNAAPAY',
        nameAr: 'محفظة سوقناا Pay',
        nameEn: 'Souqnaa Pay Wallet',
        requiresAccount: true,
        descriptionAr: 'الدفع الفوري من رصيد محفظتك الرقمية في سوقناا.',
      },
    ];

    return {
      valid: warnings.length === 0,
      guestSessionId,
      contact,
      address,
      deliverySelection: {
        deliveryMethodCode,
        isExpress,
        deliveryScheduleType,
        deliveryDate,
        deliveryTimeSlotId,
      },
      stores: cartValidation.stores,
      financials: {
        subtotal: cartValidation.subtotal,
        discountAmount: cartValidation.discountAmount,
        calculatedDeliveryFee: TaxMath.toNumber(totalCalculatedFee),
        deliveryDiscount: TaxMath.toNumber(deliveryDiscount),
        deliverySubsidy: TaxMath.toNumber(deliverySubsidy),
        customerDeliveryCharge: TaxMath.toNumber(customerDeliveryCharge),
        fundingSource,
        total: TaxMath.toNumber(finalTotal),
        currency: config.marketplace.currency,
      },
      warnings,
      requiresAuthToFinalize: true, // Final order placement requires registered account
      deliveryQuote,
      availablePaymentMethods,
    };
  }

  /**
   * 5. Deterministic Cart & Wishlist Merge on Authentication (§21, §22, §23, §24)
   * Safely migrates guest cart and wishlist into authenticated customer account.
   */
  static async mergeSession(
    userId: string,
    request: GuestMergeRequest
  ): Promise<GuestMergeResponse> {
    const rawSessionId = request?.guestSessionId;
    if (!GuestService.isValidGuestSessionId(rawSessionId)) {
      throw new AppError('معرف جلسة الزائر غير صالح أو محجوز', 400, 'INVALID_GUEST_SESSION');
    }
    const guestSessionId = rawSessionId.trim();
    const { cartItems = [], wishlistItems = [] } = request;

    // Single atomic PostgreSQL transaction covering:
    // 1. Advisory locks (fixed order: guest_merge -> guest_rec_merge)
    // 2. Durable completion marker & cross-user ownership check
    // 3. Cart merge (skipped when cartItems is empty — never creates empty Cart rows)
    // 4. Wishlist merge (skipped when wishlistItems is empty — never creates empty Wishlist rows)
    // 5. Recommendation event merge (only where userId IS NULL) + rec merge marker
    // 6. Final GUEST_SESSION_MERGED completion marker committed LAST
    //
    // If ANY step fails, PostgreSQL rolls back the entire transaction so there are
    // zero partial writes and the legitimate owner can safely retry.
    const mergeLockKey = guestMergeLockKey(guestSessionId);
    const recMergeLockKey = hashLockKey('guest_rec_merge', guestSessionId);

    const txResult = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${mergeLockKey})`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${recMergeLockKey})`;

        const existingSessionMarker = await tx.analyticsEvent.findFirst({
          where: {
            eventType: 'GUEST_SESSION_MERGED',
            sessionId: guestSessionId,
          },
          select: { id: true, customerId: true },
        });
        if (existingSessionMarker) {
          if (existingSessionMarker.customerId && existingSessionMarker.customerId !== userId) {
            throw new AppError(
              'لا يمكن دمج جلسة زائر مرتبطة بحساب آخر',
              409,
              'GUEST_SESSION_ALREADY_MERGED'
            );
          }
          return {
            alreadyMerged: true,
            mergedCartCount: 0,
            mergedWishlistCount: 0,
            mergedRecEventsCount: 0,
            adjustments: ['الجلسة مدمجة مسبقاً.'],
          };
        }

        const existingRecMarker = await tx.analyticsEvent.findFirst({
          where: {
            eventType: 'GUEST_REC_SESSION_MERGED',
            sessionId: guestSessionId,
          },
          select: { id: true, customerId: true },
        });
        if (existingRecMarker && existingRecMarker.customerId && existingRecMarker.customerId !== userId) {
          throw new AppError(
            'لا يمكن دمج جلسة زائر مرتبطة بحساب آخر',
            409,
            'GUEST_SESSION_ALREADY_MERGED'
          );
        }

        const adjustments: string[] = [];
        let mergedCartCount = 0;
        let mergedWishlistCount = 0;

        // Batch-load referenced products once inside the transaction (avoids N+1 queries)
        const referencedProductIds = Array.from(
          new Set(
            [...cartItems, ...wishlistItems]
              .map((item) => item?.productId)
              .filter((id): id is string => typeof id === 'string' && id.length > 0)
          )
        );
        const productMap = new Map<string, any>();
        if (referencedProductIds.length > 0) {
          const products = await tx.product.findMany({
            where: { id: { in: referencedProductIds } },
            include: { variants: true, inventory: true },
          });
          for (const product of products) {
            productMap.set(product.id, product);
          }
        }

        // 1. Cart Merge (avoid creating empty Cart rows for browsing-only guest merges)
        if (cartItems.length > 0) {
          let userCart = await tx.cart.findUnique({ where: { userId } });
          if (!userCart) {
            userCart = await tx.cart.create({ data: { userId } });
          }

          for (const item of cartItems) {
            if (!item.productId) continue;

            const product = productMap.get(item.productId);
            if (!product) continue;

            const variant = item.variantId
              ? product.variants.find((v: any) => v.id === item.variantId)
              : null;
            const availableStock = variant
              ? variant.stockQuantity
              : product.inventory
                ? Math.max(0, product.inventory.quantity - (product.inventory.reserved || 0))
                : 0;

            if (availableStock <= 0) {
              adjustments.push(
                `المنتج "${product.nameAr || product.nameEn}" نفد من المخزون ولم تتم إضافته إلى السلة.`
              );
              continue;
            }

            // Check if user already has this product + variant in DB cart
            const existingDbItem = await tx.cartItem.findFirst({
              where: {
                cartId: userCart.id,
                productId: product.id,
                variantId: variant?.id || null,
              },
            });

            const requestedQty = Math.max(1, item.quantity);

            if (existingDbItem) {
              const combinedQty = existingDbItem.quantity + requestedQty;
              const finalQty = Math.min(combinedQty, availableStock);
              if (finalQty < combinedQty) {
                adjustments.push(
                  `تم تقليص كمية "${product.nameAr || product.nameEn}" إلى ${finalQty} المتوفرة في المخزون.`
                );
              }
              await tx.cartItem.update({
                where: { id: existingDbItem.id },
                data: { quantity: finalQty },
              });
              mergedCartCount++;
            } else {
              const finalQty = Math.min(requestedQty, availableStock);
              if (finalQty < requestedQty) {
                adjustments.push(
                  `تم تقليص كمية "${product.nameAr || product.nameEn}" إلى ${finalQty} المتوفرة في المخزون.`
                );
              }
              await tx.cartItem.create({
                data: {
                  cartId: userCart.id,
                  productId: product.id,
                  variantId: variant?.id || null,
                  quantity: finalQty,
                },
              });
              mergedCartCount++;
            }
          }
        }

        // 2. Wishlist Merge (Deduplicated — avoid creating empty Wishlist rows for browsing-only merges)
        if (wishlistItems.length > 0) {
          let userWishlist = await tx.wishlist.findUnique({ where: { userId } });
          if (!userWishlist) {
            userWishlist = await tx.wishlist.create({ data: { userId } });
          }

          for (const wItem of wishlistItems) {
            if (!wItem.productId) continue;

            const product = productMap.get(wItem.productId);
            if (!product) continue;

            const variant = wItem.variantId
              ? product.variants.find((v: any) => v.id === wItem.variantId)
              : null;

            const existingWishlistItem = await tx.wishlistItem.findFirst({
              where: {
                wishlistId: userWishlist.id,
                productId: product.id,
                variantId: variant?.id || null,
              },
            });

            if (!existingWishlistItem) {
              const currentPrice = variant ? variant.price : product.price;
              await tx.wishlistItem.create({
                data: {
                  wishlistId: userWishlist.id,
                  productId: product.id,
                  variantId: variant?.id || null,
                  addedPrice:
                    wItem.addedPrice && Number.isFinite(Number(wItem.addedPrice))
                      ? TaxMath.toDecimal(wItem.addedPrice)
                      : currentPrice,
                  currentPrice,
                  priceCurrency: config.marketplace.currency,
                },
              });
              mergedWishlistCount++;
            }
          }
        }

        // 3. Recommendation event merge (only attach genuinely anonymous events)
        let mergedRecEventsCount = 0;
        if (!existingRecMarker) {
          const updatedEvents = await tx.recommendationEvent.updateMany({
            where: {
              sessionId: guestSessionId,
              userId: null,
            },
            data: {
              userId,
            },
          });
          mergedRecEventsCount = updatedEvents.count;

          await tx.analyticsEvent.create({
            data: {
              eventType: 'GUEST_REC_SESSION_MERGED',
              customerId: userId,
              sessionId: guestSessionId,
              metadata: JSON.stringify({
                status: 'COMPLETED',
                mergedEventsCount: mergedRecEventsCount,
              }),
            },
          });
        }

        // 4. Commit durable completion marker LAST — only after all DB operations succeeded
        await tx.analyticsEvent.create({
          data: {
            eventType: 'GUEST_SESSION_MERGED',
            customerId: userId,
            sessionId: guestSessionId,
            metadata: JSON.stringify({
              status: 'COMPLETED',
              cartItemsCount: cartItems.length,
              mergedCartItemCount: mergedCartCount,
              wishlistItemsCount: wishlistItems.length,
              mergedWishlistItemCount: mergedWishlistCount,
              mergedRecEventsCount,
            }),
          },
        });

        return {
          alreadyMerged: false,
          mergedCartCount,
          mergedWishlistCount,
          mergedRecEventsCount,
          adjustments,
        };
      },
      { maxWait: 10000, timeout: 20000 }
    );

    // Non-authoritative local L1 hint (PostgreSQL transaction above is the sole source of truth)
    mergedSessions.add(guestSessionId);

    // Post-commit best-effort cache invalidation (never rolls back a committed merge)
    if (!txResult.alreadyMerged) {
      await eventCollectorService
        .invalidateUserPersonalizationCache(userId, guestSessionId)
        .catch(() => {});
    }

    // Fetch full updated user cart
    const finalCart = await prisma.cart.findUnique({
      where: { userId },
      include: {
        items: {
          include: {
            product: {
              include: {
                store: true,
                images: { where: { isPrimary: true } },
              },
            },
            variant: true,
          },
        },
      },
    });

    return {
      success: true,
      mergedCartItemCount: txResult.mergedCartCount,
      mergedWishlistItemCount: txResult.mergedWishlistCount,
      adjustments: txResult.adjustments,
      cart: finalCart,
    };
  }
}

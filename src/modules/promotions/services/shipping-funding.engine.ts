/**
 * SOUQNA — UNIVERSAL SHIPPING PROMOTIONS SYSTEM
 * Authoritative Funding & Financial Allocation Engine
 * Version: 2.0.0
 */

import { Prisma, ShippingPromotion, ShippingFundingType } from '@prisma/client';
import {
  ShippingFundingBreakdown,
  SellerShippingFundingAllocation,
} from '../universal-shipping-promotion.types';
import { TaxMath } from '../../tax/tax.math';

export class ShippingFundingEngine {
  /**
   * Calculates the exact funding breakdown enforcing all financial invariants.
   *
   * Invariants:
   * 1. originalShippingAmount === customerShippingCharge + shippingPromotionDiscount
   * 2. shippingPromotionDiscount === platformShippingSubsidy + sellerShippingContribution
   * 3. sellerDeliveryReimbursement === platformShippingSubsidy (Platform reimburses seller for the platform's subsidy)
   * 4. Zero negative amounts permitted.
   * 5. isFreeShipping is true ONLY when customerShippingCharge === 0.
   */
  public static calculateFunding(params: {
    originalShippingAmount: number;
    promotion: ShippingPromotion;
    sellerDeliveries?: Array<{ sellerId: string; deliveryFee: number }>;
    mandatorySpecialCharges?: number;
  }): ShippingFundingBreakdown {
    const rawShipping = TaxMath.nonNegative(params.originalShippingAmount);
    if (rawShipping === 0) {
      return this.zeroBreakdown(params.promotion.fundingType);
    }

    const { promotion, sellerDeliveries } = params;

    // 1. Calculate Gross Discount
    let targetDiscount = 0;
    if (promotion.percentageDiscount !== null && promotion.percentageDiscount !== undefined) {
      const pctDec = Prisma.Decimal.max(
        TaxMath.toDecimal(0),
        Prisma.Decimal.min(TaxMath.toDecimal(100), TaxMath.toDecimal(promotion.percentageDiscount))
      );
      targetDiscount = TaxMath.toNumber(TaxMath.toDecimal(rawShipping).mul(pctDec).div(100));
    } else if (promotion.fixedDiscount !== null && promotion.fixedDiscount !== undefined) {
      targetDiscount = TaxMath.nonNegative(promotion.fixedDiscount);
    } else {
      // Default: 100% full shipping discount
      targetDiscount = rawShipping;
    }

    // Protect mandatory special charges (crane, forklift, loading, specialized handling labor)
    const mandatoryCharges = TaxMath.nonNegative(params.mandatorySpecialCharges || 0);
    const allowsSpecialDiscount = (promotion.deliveryEligibilityRules as any)?.allowSpecialChargesDiscount === true;
    const discountableCeiling = allowsSpecialDiscount
      ? rawShipping
      : TaxMath.nonNegative(TaxMath.subtractExact(rawShipping, mandatoryCharges));

    // 2. Cap by maximumDiscountAmount if configured
    if (promotion.maximumDiscountAmount !== null && promotion.maximumDiscountAmount !== undefined) {
      targetDiscount = Math.min(targetDiscount, TaxMath.nonNegative(promotion.maximumDiscountAmount));
    }
    targetDiscount = Math.min(targetDiscount, discountableCeiling);

    // 3. Absolute cap: discount cannot exceed original shipping
    const shippingPromotionDiscount = Math.min(rawShipping, TaxMath.nonNegative(targetDiscount));
    const customerShippingCharge = TaxMath.nonNegative(
      TaxMath.subtractExact(rawShipping, shippingPromotionDiscount)
    );

    // 4. Funding Breakdown based on FundingType
    let platformShippingSubsidy = 0;
    let sellerShippingContribution = 0;
    let sellerDeliveryReimbursement = 0;

    switch (promotion.fundingType) {
      case 'PLATFORM': {
        platformShippingSubsidy = shippingPromotionDiscount;
        sellerShippingContribution = 0;
        sellerDeliveryReimbursement = platformShippingSubsidy;
        break;
      }

      case 'SELLER': {
        platformShippingSubsidy = 0;
        sellerShippingContribution = shippingPromotionDiscount;
        sellerDeliveryReimbursement = 0;
        break;
      }

      case 'SHARED': {
        const platformRateDec = TaxMath.toDecimal(promotion.platformSubsidyRate ?? 70.0);
        const sellerRateDec = TaxMath.toDecimal(promotion.sellerContributionRate ?? 30.0);
        const totalRateDec = platformRateDec.plus(sellerRateDec);
        const normalizedPlatformFraction = totalRateDec.gt(0)
          ? platformRateDec.div(totalRateDec)
          : TaxMath.toDecimal(0.7);

        let rawPlatformSubsidy = TaxMath.multiply(
          shippingPromotionDiscount,
          normalizedPlatformFraction
        );

        // Check subsidy limits
        if (promotion.platformSubsidyLimit !== null && promotion.platformSubsidyLimit !== undefined) {
          rawPlatformSubsidy = Math.min(
            rawPlatformSubsidy,
            TaxMath.toNumber(promotion.platformSubsidyLimit)
          );
        }

        let rawSellerContribution = TaxMath.subtract(
          shippingPromotionDiscount,
          rawPlatformSubsidy
        );
        if (
          promotion.sellerContributionLimit !== null &&
          promotion.sellerContributionLimit !== undefined
        ) {
          rawSellerContribution = Math.min(
            rawSellerContribution,
            TaxMath.toNumber(promotion.sellerContributionLimit)
          );
        }

        // Enforce sum invariant exactly
        platformShippingSubsidy = rawPlatformSubsidy;
        sellerShippingContribution = TaxMath.subtract(
          shippingPromotionDiscount,
          platformShippingSubsidy
        );
        sellerDeliveryReimbursement = platformShippingSubsidy;
        break;
      }
    }

    // 5. Multi-Seller Proportional Allocation
    const sellerBreakdown = this.allocateAcrossSellers({
      originalShippingAmount: rawShipping,
      shippingPromotionDiscount,
      platformShippingSubsidy,
      sellerShippingContribution,
      sellerDeliveries: sellerDeliveries || [],
      fundingType: promotion.fundingType,
    });

    const isFreeShipping = customerShippingCharge === 0;

    // 6. Final Invariant Validation
    this.assertInvariants({
      originalShippingAmount: rawShipping,
      customerShippingCharge,
      shippingPromotionDiscount,
      platformShippingSubsidy,
      sellerShippingContribution,
    });

    return {
      originalShippingAmount: rawShipping,
      customerShippingCharge,
      shippingPromotionDiscount,
      platformShippingSubsidy,
      sellerShippingContribution,
      sellerDeliveryReimbursement,
      fundingType: promotion.fundingType,
      isFreeShipping,
      sellerBreakdown,
    };
  }

  /**
   * Allocates discounts and funding deterministically across seller sub-orders.
   */
  private static allocateAcrossSellers(params: {
    originalShippingAmount: number;
    shippingPromotionDiscount: number;
    platformShippingSubsidy: number;
    sellerShippingContribution: number;
    sellerDeliveries: Array<{ sellerId: string; deliveryFee: number }>;
    fundingType: ShippingFundingType;
  }): SellerShippingFundingAllocation[] {
    const {
      originalShippingAmount,
      shippingPromotionDiscount,
      platformShippingSubsidy,
      sellerShippingContribution,
      sellerDeliveries,
    } = params;

    if (!sellerDeliveries || sellerDeliveries.length === 0) {
      return [];
    }

    const allocations: SellerShippingFundingAllocation[] = [];
    let remainingDiscount = shippingPromotionDiscount;
    let remainingSubsidy = platformShippingSubsidy;
    let remainingContribution = sellerShippingContribution;

    for (let i = 0; i < sellerDeliveries.length; i++) {
      const item = sellerDeliveries[i];
      const isLast = i === sellerDeliveries.length - 1;
      const originalFee = Math.max(0, this.round(item.deliveryFee));

      if (originalShippingAmount === 0 || originalFee === 0) {
        allocations.push({
          sellerId: item.sellerId,
          originalDeliveryFee: originalFee,
          shippingPromotionDiscount: 0,
          customerDeliveryCharge: originalFee,
          platformShippingSubsidy: 0,
          sellerShippingContribution: 0,
          sellerDeliveryReimbursement: 0,
        });
        continue;
      }

      // Proportional ratio of this seller to total shipping fee
      const ratioDec = TaxMath.toDecimal(originalFee).div(originalShippingAmount);

      const itemDiscount = isLast
        ? remainingDiscount
        : Math.min(originalFee, TaxMath.multiply(shippingPromotionDiscount, ratioDec));

      const itemSubsidy = isLast
        ? remainingSubsidy
        : TaxMath.multiply(platformShippingSubsidy, ratioDec);

      const itemContribution = isLast
        ? remainingContribution
        : TaxMath.multiply(sellerShippingContribution, ratioDec);

      const customerPaid = TaxMath.subtract(originalFee, itemDiscount);

      allocations.push({
        sellerId: item.sellerId,
        originalDeliveryFee: originalFee,
        shippingPromotionDiscount: itemDiscount,
        customerDeliveryCharge: Math.max(0, customerPaid),
        platformShippingSubsidy: itemSubsidy,
        sellerShippingContribution: itemContribution,
        sellerDeliveryReimbursement: itemSubsidy,
      });

      remainingDiscount = TaxMath.subtract(remainingDiscount, itemDiscount);
      remainingSubsidy = TaxMath.subtract(remainingSubsidy, itemSubsidy);
      remainingContribution = TaxMath.subtract(remainingContribution, itemContribution);
    }

    return allocations;
  }

  /**
   * Strictly enforces financial invariants at runtime.
   */
  public static assertInvariants(values: {
    originalShippingAmount: number;
    customerShippingCharge: number;
    shippingPromotionDiscount: number;
    platformShippingSubsidy: number;
    sellerShippingContribution: number;
  }): void {
    const {
      originalShippingAmount,
      customerShippingCharge,
      shippingPromotionDiscount,
      platformShippingSubsidy,
      sellerShippingContribution,
    } = values;

    if (
      originalShippingAmount < 0 ||
      customerShippingCharge < 0 ||
      shippingPromotionDiscount < 0 ||
      platformShippingSubsidy < 0 ||
      sellerShippingContribution < 0
    ) {
      throw new Error('Financial Invariant Violation: Negative shipping amount detected.');
    }

    const shippingSum = this.round(customerShippingCharge + shippingPromotionDiscount);
    if (Math.abs(originalShippingAmount - shippingSum) > 0.01) {
      throw new Error(
        `Financial Invariant Violation: originalShippingAmount (${originalShippingAmount}) != customerShippingCharge (${customerShippingCharge}) + shippingPromotionDiscount (${shippingPromotionDiscount})`
      );
    }

    const fundingSum = this.round(platformShippingSubsidy + sellerShippingContribution);
    if (Math.abs(shippingPromotionDiscount - fundingSum) > 0.01) {
      throw new Error(
        `Financial Invariant Violation: shippingPromotionDiscount (${shippingPromotionDiscount}) != platformShippingSubsidy (${platformShippingSubsidy}) + sellerShippingContribution (${sellerShippingContribution})`
      );
    }
  }

  private static zeroBreakdown(fundingType: ShippingFundingType): ShippingFundingBreakdown {
    return {
      originalShippingAmount: 0,
      customerShippingCharge: 0,
      shippingPromotionDiscount: 0,
      platformShippingSubsidy: 0,
      sellerShippingContribution: 0,
      sellerDeliveryReimbursement: 0,
      fundingType,
      isFreeShipping: true,
      sellerBreakdown: [],
    };
  }

  private static round(val: number): number {
    return TaxMath.round(val);
  }
}

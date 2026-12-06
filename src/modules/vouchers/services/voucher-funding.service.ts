import { prisma } from '../../../database/prisma';
import { TaxMath } from '../../tax/tax.math';

export class VoucherFundingService {
  /**
   * Calculates net seller payout factoring in platform vs seller voucher funding and commission
   */
  public static calculateSellerPayout(params: {
    sellerSubtotal: number;
    commissionAmount: number;
    sellerFundedDiscount: number;
    platformFundedDiscount: number;
  }): {
    sellerPayout: number;
    sellerFundedDiscount: number;
    platformFundedDiscount: number;
  } {
    const {
      sellerSubtotal,
      commissionAmount,
      sellerFundedDiscount,
      platformFundedDiscount,
    } = params;

    // The seller bears their own discount.
    // The platform absorbs the platform discount, so it is reimbursed to the seller.
    const sellerPayout = TaxMath.toNumber(
      TaxMath.nonNegativeExact(
        TaxMath.toDecimal(sellerSubtotal)
          .minus(TaxMath.toDecimal(sellerFundedDiscount))
          .minus(TaxMath.toDecimal(commissionAmount))
      )
    );

    return {
      sellerPayout,
      sellerFundedDiscount,
      platformFundedDiscount,
    };
  }

  /**
   * Handle refund calculation for item(s) that had voucher discounts applied.
   * Returns exact refundable amount to customer, and how much is reversed for seller vs platform.
   */
  public static async calculateRefundImpact(params: {
    orderItemId: string;
    quantityToRefund: number;
    totalQuantity: number;
    itemUnitPrice: number;
  }): Promise<{
    originalAmount: number;
    voucherDiscountOnItem: number;
    actualCustomerPaid: number;
    sellerFundingReversal: number;
    platformFundingReversal: number;
  }> {
    const { orderItemId, quantityToRefund, totalQuantity, itemUnitPrice } = params;

    const allocations = await prisma.voucherDiscountAllocation.findMany({
      where: { orderItemId },
    });

    const totalItemDiscountDec = TaxMath.sumExact(allocations.map((a) => a.discountAmount));
    const sellerFundedTotalDec = TaxMath.sumExact(
      allocations.filter((a) => a.fundingType === 'SELLER').map((a) => a.discountAmount)
    );
    const platformFundedTotalDec = TaxMath.sumExact(
      allocations.filter((a) => a.fundingType === 'PLATFORM').map((a) => a.discountAmount)
    );

    const ratioDec =
      totalQuantity > 0
        ? TaxMath.toDecimal(quantityToRefund).div(totalQuantity)
        : TaxMath.toDecimal(1);

    const originalAmountDec = TaxMath.multiplyExact(itemUnitPrice, quantityToRefund);
    const allocatedDiscountForRefundDec = TaxMath.multiplyExact(totalItemDiscountDec, ratioDec);
    const actualCustomerPaidDec = TaxMath.nonNegativeExact(
      originalAmountDec.minus(allocatedDiscountForRefundDec)
    );

    const sellerFundingReversalDec = TaxMath.multiplyExact(sellerFundedTotalDec, ratioDec);
    const platformFundingReversalDec = TaxMath.multiplyExact(platformFundedTotalDec, ratioDec);

    return {
      originalAmount: TaxMath.toNumber(originalAmountDec),
      voucherDiscountOnItem: TaxMath.toNumber(allocatedDiscountForRefundDec),
      actualCustomerPaid: TaxMath.toNumber(actualCustomerPaidDec),
      sellerFundingReversal: TaxMath.toNumber(sellerFundingReversalDec),
      platformFundingReversal: TaxMath.toNumber(platformFundingReversalDec),
    };
  }
}

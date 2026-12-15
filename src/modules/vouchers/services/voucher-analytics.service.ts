import { prisma } from '../../../database/prisma';
import { TaxMath } from '../../tax/tax.math';

export class VoucherAnalyticsService {
  /**
   * Get marketplace-wide voucher analytics for Admin
   */
  public static async getAdminAnalytics(params?: { startDate?: Date; endDate?: Date }) {
    const where: any = {};
    if (params?.startDate || params?.endDate) {
      where.redeemedAt = {};
      if (params.startDate) where.redeemedAt.gte = params.startDate;
      if (params.endDate) where.redeemedAt.lte = params.endDate;
    }

    const [
      totalVouchers,
      platformVouchers,
      sellerVouchers,
      activeVouchers,
      depletedVouchers,
      totalClaims,
      redemptions,
    ] = await Promise.all([
      prisma.voucher.count(),
      prisma.voucher.count({ where: { ownerType: 'PLATFORM' } }),
      prisma.voucher.count({ where: { ownerType: 'SELLER' } }),
      prisma.voucher.count({ where: { status: 'ACTIVE' } }),
      prisma.voucher.count({ where: { status: 'DEPLETED' } }),
      prisma.customerVoucher.count(),
      prisma.voucherRedemption.findMany({
        where,
        select: {
          discountAmount: true,
          fundingType: true,
          eligibleAmount: true,
          orderId: true,
          customerId: true,
        },
      }),
    ]);

    const totalRedemptionsCount = redemptions.length;
    const totalDiscountAmount = TaxMath.toNumber(
      TaxMath.sumExact(redemptions.map((r) => r.discountAmount))
    );
    const platformCost = TaxMath.toNumber(
      TaxMath.sumExact(
        redemptions.filter((r) => r.fundingType === 'PLATFORM').map((r) => r.discountAmount)
      )
    );
    const sellerCost = TaxMath.toNumber(
      TaxMath.sumExact(
        redemptions.filter((r) => r.fundingType === 'SELLER').map((r) => r.discountAmount)
      )
    );

    const uniqueOrders = new Set(redemptions.map((r) => r.orderId)).size;
    const uniqueCustomers = new Set(redemptions.map((r) => r.customerId)).size;
    const redemptionRate = totalClaims > 0 ? (totalRedemptionsCount / totalClaims) * 100 : 0;

    return {
      totalVouchers,
      platformVouchers,
      sellerVouchers,
      activeVouchers,
      depletedVouchers,
      totalClaims,
      totalRedemptions: totalRedemptionsCount,
      redemptionRate: Math.round(redemptionRate * 10) / 10,
      totalDiscountAmount,
      platformCost,
      totalPlatformCost: platformCost,
      sellerCost,
      totalSellerCost: sellerCost,
      ordersInfluenced: uniqueOrders,
      customersReached: uniqueCustomers,
    };
  }

  /**
   * Get seller-specific voucher analytics (for all seller vouchers or a single voucher)
   */
  public static async getSellerAnalytics(sellerId: string, voucherId?: string) {
    const now = new Date();
    const voucherWhere: any = {
      OR: [{ sellerId }, { ownerId: sellerId }],
    };
    if (voucherId) voucherWhere.id = voucherId;

    const redemptionWhere: any = {
      OR: [
        { sellerId },
        { voucher: { OR: [{ sellerId }, { ownerId: sellerId }] } },
      ],
    };
    if (voucherId) redemptionWhere.voucherId = voucherId;

    const [vouchers, redemptions] = await Promise.all([
      prisma.voucher.findMany({
        where: voucherWhere,
        include: {
          _count: {
            select: {
              customerVouchers: true,
              redemptions: true,
            },
          },
        },
      }),
      prisma.voucherRedemption.findMany({
        where: redemptionWhere,
        orderBy: { redeemedAt: 'desc' },
        select: {
          id: true,
          voucherId: true,
          discountAmount: true,
          eligibleAmount: true,
          currency: true,
          orderId: true,
          customerId: true,
          redeemedAt: true,
          order: {
            select: {
              id: true,
              orderNumber: true,
              subtotal: true,
              total: true,
              sellerOrders: {
                where: { sellerId },
                select: {
                  subtotal: true,
                  sellerOrderNumber: true,
                },
              },
            },
          },
        },
      }),
    ]);

    const totalVouchers = vouchers.length;
    const activeVouchers = vouchers.filter(
      (v) => v.status === 'ACTIVE' && new Date(v.endAt) > now
    ).length;
    const totalClaims = vouchers.reduce(
      (sum, v) => sum + Math.max(v.claimCount, v._count?.customerVouchers ?? 0),
      0
    );
    const totalRedemptions = redemptions.length;
    const totalDiscountGiven = TaxMath.toNumber(
      TaxMath.sumExact(redemptions.map((r) => r.discountAmount))
    );

    // Compute real GMV from unique orders linked to redemptions (scoped to this seller's SellerOrder when present)
    const orderGmvMap = new Map<string, number>();
    for (const r of redemptions) {
      if (orderGmvMap.has(r.orderId)) continue;
      const sellerOrders = r.order?.sellerOrders || [];
      if (sellerOrders.length > 0) {
        orderGmvMap.set(
          r.orderId,
          TaxMath.toNumber(TaxMath.sumExact(sellerOrders.map((so) => so.subtotal)))
        );
      } else if (r.order?.subtotal !== undefined && r.order?.subtotal !== null) {
        orderGmvMap.set(r.orderId, TaxMath.toNumber(r.order.subtotal));
      } else if (r.order?.total !== undefined && r.order?.total !== null) {
        orderGmvMap.set(r.orderId, TaxMath.toNumber(r.order.total));
      } else {
        orderGmvMap.set(r.orderId, 0);
      }
    }
    const generatedSalesGmv = TaxMath.toNumber(
      TaxMath.sumExact(Array.from(orderGmvMap.values()))
    );

    const ordersGenerated = orderGmvMap.size;
    const uniqueCustomers = new Set(redemptions.map((r) => r.customerId)).size;
    const conversionRate = totalClaims > 0 ? (totalRedemptions / totalClaims) * 100 : 0;

    const recentRedemptions = redemptions.slice(0, 20).map((r) => {
      const sellerOrder = r.order?.sellerOrders?.[0];
      return {
        id: r.id,
        voucherId: r.voucherId,
        orderId: r.orderId,
        orderNumber: sellerOrder?.sellerOrderNumber || r.order?.orderNumber || r.orderId,
        discountAmount: TaxMath.toNumber(r.discountAmount),
        orderSubtotal: orderGmvMap.get(r.orderId) ?? 0,
        currency: r.currency,
        redeemedAt: r.redeemedAt,
        createdAt: r.redeemedAt,
      };
    });

    return {
      totalVouchers,
      vouchersCount: totalVouchers,
      activeVouchers,
      totalClaims,
      claimsCount: totalClaims,
      totalRedemptions,
      redemptionsCount: totalRedemptions,
      totalDiscountGiven,
      totalDiscountCost: totalDiscountGiven,
      generatedSalesGmv,
      ordersGenerated,
      uniqueCustomers,
      conversionRate: Math.round(conversionRate * 10) / 10,
      recentRedemptions,
      vouchersBreakdown: vouchers.map((v) => ({
        id: v.id,
        code: v.code,
        name: v.name,
        status: v.status,
        claims: Math.max(v.claimCount, v._count?.customerVouchers ?? 0),
        usages: Math.max(v.usageCount, v._count?.redemptions ?? 0),
        discountType: v.discountType,
        discountValue: v.discountValue,
      })),
    };
  }
}

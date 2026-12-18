import { prisma } from '../../../database/prisma';
import { ComparisonService } from './comparison.service';
import { TrendAnalysisService } from './trend-analysis.service';
import {
  DateRange,
  SellerOverviewKPIs,
  AdminOverviewKPIs,
} from '../types/analytics.types';
import { OrderStatus, Prisma, SellerOrderStatus } from '@prisma/client';
import { TaxMath } from '../../tax/tax.math';
import { RefundMetricsService } from './refund-metrics.service';

export class KPIService {
  /**
   * Builds the comprehensive Seller KPI Overview with authoritative data and period comparison.
   */
  public static async getSellerKPIOverview(
    sellerId: string,
    range: DateRange
  ): Promise<SellerOverviewKPIs> {
    // Current period aggregations
    const [
      currentOrders,
      prevOrders,
      currentItems,
      prevItems,
      pendingSettlements,
      completedSettlements,
      sellerBalance,
      pendingWithdrawals,
      completedWithdrawals,
      curTaxSnapshotAgg,
      prevTaxSnapshotAgg,
      curEngagement,
      prevEngagement,
    ] = await Promise.all([
      prisma.sellerOrder.findMany({
        where: {
          sellerId,
          createdAt: { gte: range.startDate, lte: range.endDate },
        },
        select: {
          id: true,
          status: true,
          subtotal: true,
          commissionAmount: true,
          taxAmount: true,
          sellerPayout: true,
          order: { select: { userId: true } },
        },
      }),
      prisma.sellerOrder.findMany({
        where: {
          sellerId,
          createdAt: { gte: range.previousStartDate, lte: range.previousEndDate },
        },
        select: {
          id: true,
          status: true,
          subtotal: true,
          commissionAmount: true,
          taxAmount: true,
          sellerPayout: true,
          order: { select: { userId: true } },
        },
      }),
      prisma.orderItem.aggregate({
        where: {
          sellerOrder: {
            sellerId,
            createdAt: { gte: range.startDate, lte: range.endDate },
          },
        },
        _sum: { quantity: true },
      }),
      prisma.orderItem.aggregate({
        where: {
          sellerOrder: {
            sellerId,
            createdAt: { gte: range.previousStartDate, lte: range.previousEndDate },
          },
        },
        _sum: { quantity: true },
      }),
      prisma.settlement.aggregate({
        where: {
          sellerId,
          status: { in: ['PENDING' as any, 'PROCESSING' as any] },
        },
        _sum: { netSettlementAmount: true },
      }),
      prisma.settlement.aggregate({
        where: {
          sellerId,
          status: 'COMPLETED' as any,
        },
        _sum: { netSettlementAmount: true },
      }),
      prisma.sellerBalance.findUnique({
        where: { sellerId },
        select: { pendingBalance: true, availableBalance: true, withdrawnBalance: true },
      }),
      prisma.withdrawal.aggregate({
        where: {
          sellerId,
          status: { in: ['PENDING' as any, 'PROCESSING' as any, 'APPROVED' as any] },
        },
        _sum: { amount: true },
      }),
      prisma.withdrawal.aggregate({
        where: {
          sellerId,
          status: 'COMPLETED' as any,
        },
        _sum: { amount: true },
      }),
      prisma.orderTaxSnapshot.aggregate({
        where: {
          sellerId,
          calculatedAt: { gte: range.startDate, lte: range.endDate },
        },
        _sum: { taxAmount: true },
      }),
      prisma.orderTaxSnapshot.aggregate({
        where: {
          sellerId,
          calculatedAt: { gte: range.previousStartDate, lte: range.previousEndDate },
        },
        _sum: { taxAmount: true },
      }),
      this.getSellerEngagementMetrics(sellerId, range.startDate, range.endDate),
      this.getSellerEngagementMetrics(sellerId, range.previousStartDate, range.previousEndDate),
    ]);

    // Current metrics computation
    const curTotalOrders = currentOrders.length;
    const curGrossSales = TaxMath.sumExact(currentOrders.map((o) => o.subtotal));
    const curNetEarnings = TaxMath.sumExact(currentOrders.map((o) => o.sellerPayout));
    const curCommission = TaxMath.sumExact(currentOrders.map((o) => o.commissionAmount));
    const curTaxFromOrders = TaxMath.sumExact(currentOrders.map((o) => o.taxAmount));
    const curTax = curTaxFromOrders.gt(0)
      ? curTaxFromOrders
      : TaxMath.toDecimal(curTaxSnapshotAgg._sum.taxAmount);
    const curCompleted = currentOrders.filter((o) => o.status === SellerOrderStatus.DELIVERED).length;
    const curCancelled = currentOrders.filter(
      (o) =>
        o.status === SellerOrderStatus.CANCELLED_BY_CUSTOMER ||
        o.status === SellerOrderStatus.CANCELLED_BY_SELLER ||
        o.status === SellerOrderStatus.REJECTED_BY_SELLER ||
        o.status === SellerOrderStatus.CANCELLED_BY_ADMIN
    ).length;
    const curRefunded = currentOrders.filter(
      (o) => o.status === SellerOrderStatus.REFUNDED || o.status === SellerOrderStatus.RETURNED
    ).length;
    const curAov = curTotalOrders > 0 ? TaxMath.divide(curGrossSales, curTotalOrders) : 0;
    const curUnits = currentItems._sum.quantity || 0;

    // Distinct customer counts
    const curCustomerMap = new Map<string, number>();
    for (const o of currentOrders) {
      const cId = (o as any).order?.userId;
      if (cId) curCustomerMap.set(cId, (curCustomerMap.get(cId) || 0) + 1);
    }
    const curUniqueCustomers = curCustomerMap.size;
    const curRepeatCustomers = Array.from(curCustomerMap.values()).filter((c) => c > 1).length;

    // Previous metrics computation
    const prevTotalOrders = prevOrders.length;
    const prevGrossSales = TaxMath.sumExact(prevOrders.map((o) => o.subtotal));
    const prevNetEarnings = TaxMath.sumExact(prevOrders.map((o) => o.sellerPayout));
    const prevCommission = TaxMath.sumExact(prevOrders.map((o) => o.commissionAmount));
    const prevTaxFromOrders = TaxMath.sumExact(prevOrders.map((o) => o.taxAmount));
    const prevTax = prevTaxFromOrders.gt(0)
      ? prevTaxFromOrders
      : TaxMath.toDecimal(prevTaxSnapshotAgg._sum.taxAmount);
    const prevCompleted = prevOrders.filter((o) => o.status === SellerOrderStatus.DELIVERED).length;
    const prevCancelled = prevOrders.filter(
      (o) =>
        o.status === SellerOrderStatus.CANCELLED_BY_CUSTOMER ||
        o.status === SellerOrderStatus.CANCELLED_BY_SELLER ||
        o.status === SellerOrderStatus.REJECTED_BY_SELLER ||
        o.status === SellerOrderStatus.CANCELLED_BY_ADMIN
    ).length;
    const prevRefunded = prevOrders.filter(
      (o) => o.status === SellerOrderStatus.REFUNDED || o.status === SellerOrderStatus.RETURNED
    ).length;
    const prevAov = prevTotalOrders > 0 ? TaxMath.divide(prevGrossSales, prevTotalOrders) : 0;
    const prevUnits = prevItems._sum.quantity || 0;

    const prevCustomerMap = new Map<string, number>();
    for (const o of prevOrders) {
      const cId = (o as any).order?.userId;
      if (cId) prevCustomerMap.set(cId, (prevCustomerMap.get(cId) || 0) + 1);
    }
    const prevUniqueCustomers = prevCustomerMap.size;
    const prevRepeatCustomers = Array.from(prevCustomerMap.values()).filter((c) => c > 1).length;

    // Authoritative refund amount from RefundRequest
    const [curRefundAmount, prevRefundAmount] = await Promise.all([
      RefundMetricsService.getCompletedRefundAmount({
        sellerId,
        startDate: range.startDate,
        endDate: range.endDate,
      }),
      RefundMetricsService.getCompletedRefundAmount({
        sellerId,
        startDate: range.previousStartDate,
        endDate: range.previousEndDate,
      }),
    ]);
    const curNetSales = TaxMath.nonNegativeExact(TaxMath.subtractExact(curGrossSales, curRefundAmount));
    const prevNetSales = TaxMath.nonNegativeExact(TaxMath.subtractExact(prevGrossSales, prevRefundAmount));

    const curViews = curEngagement.viewsCount;
    const curWishlist = curEngagement.wishlistAdds;
    const curCart = curEngagement.cartAdds;
    const curConversionRate = curViews > 0 ? Number(Math.min(100, (curTotalOrders / curViews) * 100).toFixed(2)) : 0;

    const prevViews = prevEngagement.viewsCount;
    const prevWishlist = prevEngagement.wishlistAdds;
    const prevCart = prevEngagement.cartAdds;
    const prevConversionRate = prevViews > 0 ? Number(Math.min(100, (prevTotalOrders / prevViews) * 100).toFixed(2)) : 0;

    const pendingSettlementAmount = Math.max(
      TaxMath.toNumber(pendingSettlements._sum.netSettlementAmount),
      TaxMath.toNumber(sellerBalance?.pendingBalance) + TaxMath.toNumber(pendingWithdrawals._sum.amount)
    );
    const completedSettlementAmount = Math.max(
      TaxMath.toNumber(completedSettlements._sum.netSettlementAmount),
      TaxMath.toNumber(completedWithdrawals._sum.amount),
      TaxMath.toNumber(sellerBalance?.withdrawnBalance)
    );

    return {
      grossSales: ComparisonService.compare(TaxMath.toNumber(curGrossSales), TaxMath.toNumber(prevGrossSales), 'REAL_TIME', curTotalOrders),
      netSales: {
        ...ComparisonService.compare(TaxMath.toNumber(curNetSales), TaxMath.toNumber(prevNetSales), 'REAL_TIME', curTotalOrders),
        currentValueExact: curNetSales.toFixed(2),
        previousValueExact: prevNetSales.toFixed(2),
      },
      totalOrders: ComparisonService.compare(curTotalOrders, prevTotalOrders, 'REAL_TIME', curTotalOrders),
      completedOrders: ComparisonService.compare(curCompleted, prevCompleted, 'REAL_TIME', curCompleted),
      cancelledOrders: ComparisonService.compare(curCancelled, prevCancelled, 'REAL_TIME', curCancelled),
      refundedOrders: ComparisonService.compare(curRefunded, prevRefunded, 'REAL_TIME', curRefunded),
      averageOrderValue: ComparisonService.compare(curAov, prevAov, 'REAL_TIME', curTotalOrders),
      unitsSold: ComparisonService.compare(curUnits, prevUnits, 'REAL_TIME', curUnits),
      uniqueCustomers: ComparisonService.compare(curUniqueCustomers, prevUniqueCustomers, 'REAL_TIME', curUniqueCustomers),
      repeatCustomers: ComparisonService.compare(curRepeatCustomers, prevRepeatCustomers, 'REAL_TIME', curRepeatCustomers),
      commissionAmount: ComparisonService.compare(TaxMath.toNumber(curCommission), TaxMath.toNumber(prevCommission), 'REAL_TIME', curTotalOrders),
      netEarnings: ComparisonService.compare(TaxMath.toNumber(curNetEarnings), TaxMath.toNumber(prevNetEarnings), 'REAL_TIME', curTotalOrders),
      pendingSettlement: ComparisonService.compare(
        pendingSettlementAmount,
        pendingSettlementAmount,
        'REAL_TIME'
      ),
      completedSettlement: ComparisonService.compare(
        completedSettlementAmount,
        completedSettlementAmount,
        'REAL_TIME'
      ),
      refundAmount: {
        ...ComparisonService.compare(TaxMath.toNumber(curRefundAmount), TaxMath.toNumber(prevRefundAmount), 'REAL_TIME', curRefunded),
        currentValueExact: curRefundAmount.toFixed(2),
        previousValueExact: prevRefundAmount.toFixed(2),
      },
      taxAmount: ComparisonService.compare(TaxMath.toNumber(curTax), TaxMath.toNumber(prevTax), 'REAL_TIME', curTotalOrders),
      productViews: ComparisonService.compare(curViews, prevViews, 'REAL_TIME', curViews),
      wishlistAdds: ComparisonService.compare(curWishlist, prevWishlist, 'REAL_TIME', curWishlist),
      cartAdds: ComparisonService.compare(curCart, prevCart, 'REAL_TIME', curCart),
      conversionRate: ComparisonService.compare(curConversionRate, prevConversionRate, 'REAL_TIME', curTotalOrders),
      currency: 'YER',
      freshness: 'REAL_TIME',
      generatedAt: new Date().toISOString(),
    };
  }

  private static async getSellerEngagementMetrics(
    sellerId: string,
    startDate: Date,
    endDate: Date
  ): Promise<{ viewsCount: number; wishlistAdds: number; cartAdds: number }> {
    const [
      recViews,
      recWishlist,
      recCart,
      evtViews,
      evtWishlist,
      evtCart,
      wishlistItemsCount,
      cartItemsCount,
      dailyMetricsAgg,
    ] = await Promise.all([
      prisma.recommendationEvent.count({
        where: {
          OR: [{ sellerId }, { product: { store: { sellerId } } }],
          eventType: { in: ['PRODUCT_VIEW', 'PRODUCT_CLICK', 'PRODUCT_IMAGE_VIEW'] as any },
          timestamp: { gte: startDate, lte: endDate },
        },
      }),
      prisma.recommendationEvent.count({
        where: {
          OR: [{ sellerId }, { product: { store: { sellerId } } }],
          eventType: 'ADD_TO_WISHLIST' as any,
          timestamp: { gte: startDate, lte: endDate },
        },
      }),
      prisma.recommendationEvent.count({
        where: {
          OR: [{ sellerId }, { product: { store: { sellerId } } }],
          eventType: 'ADD_TO_CART' as any,
          timestamp: { gte: startDate, lte: endDate },
        },
      }),
      prisma.analyticsEvent.count({
        where: {
          sellerId,
          eventType: { in: ['PRODUCT_VIEWED', 'PRODUCT_VIEW', 'GUEST_PRODUCT_VIEW'] },
          createdAt: { gte: startDate, lte: endDate },
        },
      }),
      prisma.analyticsEvent.count({
        where: {
          sellerId,
          eventType: { in: ['WISHLIST_ADD', 'ADD_TO_WISHLIST'] },
          createdAt: { gte: startDate, lte: endDate },
        },
      }),
      prisma.analyticsEvent.count({
        where: {
          sellerId,
          eventType: { in: ['CART_ADD', 'ADD_TO_CART'] },
          createdAt: { gte: startDate, lte: endDate },
        },
      }),
      prisma.wishlistItem.count({
        where: {
          product: { store: { sellerId } },
          createdAt: { gte: startDate, lte: endDate },
        },
      }),
      prisma.cartItem.count({
        where: {
          product: { store: { sellerId } },
          createdAt: { gte: startDate, lte: endDate },
        },
      }),
      prisma.analyticsProductMetric.aggregate({
        where: {
          sellerId,
          date: { gte: startDate, lte: endDate },
        },
        _sum: {
          viewsCount: true,
          wishlistAddsCount: true,
          cartAddsCount: true,
        },
      }),
    ]);

    return {
      viewsCount: Math.max(recViews + evtViews, dailyMetricsAgg._sum.viewsCount || 0),
      wishlistAdds: Math.max(wishlistItemsCount, recWishlist + evtWishlist, dailyMetricsAgg._sum.wishlistAddsCount || 0),
      cartAdds: Math.max(cartItemsCount, recCart + evtCart, dailyMetricsAgg._sum.cartAddsCount || 0),
    };
  }

  /**
   * Builds the Marketplace Admin KPI Overview consuming authoritative records across the platform.
   */
  public static async getAdminKPIOverview(range: DateRange): Promise<AdminOverviewKPIs> {
    const [
      curOrdersAgg,
      prevOrdersAgg,
      curCompletedOrders,
      prevCompletedOrders,
      curCancelledOrdersAgg,
      prevCancelledOrdersAgg,
      curRefund,
      prevRefund,
      curSellersCount,
      prevSellersCount,
      activeProductsCount,
      curCustomersCount,
      prevCustomersCount,
      curCommissionAgg,
      prevCommissionAgg,
      curSettlementAgg,
      prevSettlementAgg,
      curTaxAgg,
      prevTaxAgg,
    ] = await Promise.all([
      prisma.order.aggregate({
        where: { createdAt: { gte: range.startDate, lte: range.endDate } },
        _sum: { total: true, subtotal: true, taxAmount: true },
        _count: { id: true },
        _avg: { total: true },
      }),
      prisma.order.aggregate({
        where: { createdAt: { gte: range.previousStartDate, lte: range.previousEndDate } },
        _sum: { total: true, subtotal: true, taxAmount: true },
        _count: { id: true },
        _avg: { total: true },
      }),
      prisma.order.count({
        where: {
          status: OrderStatus.DELIVERED,
          createdAt: { gte: range.startDate, lte: range.endDate },
        },
      }),
      prisma.order.count({
        where: {
          status: OrderStatus.DELIVERED,
          createdAt: { gte: range.previousStartDate, lte: range.previousEndDate },
        },
      }),
      prisma.order.aggregate({
        where: {
          status: {
            in: [
              OrderStatus.CANCELLED_BY_CUSTOMER,
              OrderStatus.CANCELLED_BY_SELLER,
              OrderStatus.REJECTED_BY_SELLER,
              OrderStatus.CANCELLED_BY_ADMIN,
            ],
          },
          createdAt: { gte: range.startDate, lte: range.endDate },
        },
        _sum: { total: true },
        _count: { id: true },
      }),
      prisma.order.aggregate({
        where: {
          status: {
            in: [
              OrderStatus.CANCELLED_BY_CUSTOMER,
              OrderStatus.CANCELLED_BY_SELLER,
              OrderStatus.REJECTED_BY_SELLER,
              OrderStatus.CANCELLED_BY_ADMIN,
            ],
          },
          createdAt: { gte: range.previousStartDate, lte: range.previousEndDate },
        },
        _sum: { total: true },
        _count: { id: true },
      }),
      RefundMetricsService.getCompletedRefundAmount({
        startDate: range.startDate,
        endDate: range.endDate,
      }),
      RefundMetricsService.getCompletedRefundAmount({
        startDate: range.previousStartDate,
        endDate: range.previousEndDate,
      }),
      prisma.seller.count({ where: { status: 'ACTIVE' } }),
      prisma.seller.count({ where: { status: 'ACTIVE', createdAt: { lte: range.previousEndDate } } }),
      prisma.product.count({ where: { isActive: true } }),
      prisma.customer.count({ where: { createdAt: { gte: range.startDate, lte: range.endDate } } }),
      prisma.customer.count({ where: { createdAt: { gte: range.previousStartDate, lte: range.previousEndDate } } }),
      prisma.sellerOrder.aggregate({
        where: { createdAt: { gte: range.startDate, lte: range.endDate } },
        _sum: { commissionAmount: true },
      }),
      prisma.sellerOrder.aggregate({
        where: { createdAt: { gte: range.previousStartDate, lte: range.previousEndDate } },
        _sum: { commissionAmount: true },
      }),
      prisma.settlement.aggregate({
        where: { createdAt: { gte: range.startDate, lte: range.endDate } },
        _sum: { netSettlementAmount: true },
      }),
      prisma.settlement.aggregate({
        where: { createdAt: { gte: range.previousStartDate, lte: range.previousEndDate } },
        _sum: { netSettlementAmount: true },
      }),
      prisma.order.aggregate({
        where: { createdAt: { gte: range.startDate, lte: range.endDate } },
        _sum: { taxAmount: true },
      }),
      prisma.order.aggregate({
        where: { createdAt: { gte: range.previousStartDate, lte: range.previousEndDate } },
        _sum: { taxAmount: true },
      }),
    ]);

    const [curCancelledAmount, prevCancelledAmount] = await Promise.all([
      this.getCancelledOrderValue(range.startDate, range.endDate),
      this.getCancelledOrderValue(range.previousStartDate, range.previousEndDate),
    ]);

    const curGmv = TaxMath.toDecimal(curOrdersAgg._sum.total);
    const prevGmv = TaxMath.toDecimal(prevOrdersAgg._sum.total);
    const curNetSales = TaxMath.nonNegativeExact(TaxMath.subtractExact(curGmv, curRefund));
    const prevNetSales = TaxMath.nonNegativeExact(TaxMath.subtractExact(prevGmv, prevRefund));

    const curCancelledOrders = curCancelledOrdersAgg._count.id || 0;
    const prevCancelledOrders = prevCancelledOrdersAgg._count.id || 0;
    const curOrdersCount = curOrdersAgg._count.id || 0;
    const prevOrdersCount = prevOrdersAgg._count.id || 0;
    const curAov = TaxMath.toNumber(curOrdersAgg._avg.total);
    const prevAov = TaxMath.toNumber(prevOrdersAgg._avg.total);
    const gmvComparison = ComparisonService.compare(
      TaxMath.toNumber(curGmv),
      TaxMath.toNumber(prevGmv),
      'REAL_TIME',
      curOrdersCount
    );

    return {
      gmv: {
        ...gmvComparison,
        currentValueExact: curGmv.toFixed(2),
        previousValueExact: prevGmv.toFixed(2),
      },
      netSales: {
        ...ComparisonService.compare(TaxMath.toNumber(curNetSales), TaxMath.toNumber(prevNetSales), 'REAL_TIME', curOrdersCount),
        currentValueExact: curNetSales.toFixed(2),
        previousValueExact: prevNetSales.toFixed(2),
      },
      totalOrders: ComparisonService.compare(curOrdersCount, prevOrdersCount, 'REAL_TIME', curOrdersCount),
      completedOrders: ComparisonService.compare(curCompletedOrders, prevCompletedOrders, 'REAL_TIME', curCompletedOrders),
      cancelledOrders: ComparisonService.compare(curCancelledOrders, prevCancelledOrders, 'REAL_TIME', curCancelledOrders),
      cancelledAmount: {
        ...ComparisonService.compare(TaxMath.toNumber(curCancelledAmount), TaxMath.toNumber(prevCancelledAmount), 'REAL_TIME', curCancelledOrders),
        currentValueExact: curCancelledAmount.toFixed(2),
        previousValueExact: prevCancelledAmount.toFixed(2),
      },
      refundAmount: {
        ...ComparisonService.compare(TaxMath.toNumber(curRefund), TaxMath.toNumber(prevRefund), 'REAL_TIME'),
        currentValueExact: curRefund.toFixed(2),
        previousValueExact: prevRefund.toFixed(2),
      },
      activeSellersCount: ComparisonService.compare(curSellersCount, prevSellersCount, 'NEAR_REAL_TIME', curSellersCount),
      activeProductsCount: ComparisonService.compare(activeProductsCount, activeProductsCount, 'NEAR_REAL_TIME', activeProductsCount),
      activeCustomersCount: ComparisonService.compare(curCustomersCount, prevCustomersCount, 'NEAR_REAL_TIME', curCustomersCount),
      aov: ComparisonService.compare(curAov, prevAov, 'REAL_TIME', curOrdersCount),
      marketplaceCommission: ComparisonService.compare(
        TaxMath.toNumber(curCommissionAgg._sum.commissionAmount),
        TaxMath.toNumber(prevCommissionAgg._sum.commissionAmount),
        'REAL_TIME',
        curOrdersCount
      ),
      settlementVolume: ComparisonService.compare(
        TaxMath.toNumber(curSettlementAgg._sum.netSettlementAmount),
        TaxMath.toNumber(prevSettlementAgg._sum.netSettlementAmount),
        'REAL_TIME'
      ),
      taxVolume: ComparisonService.compare(
        TaxMath.toNumber(curTaxAgg._sum.taxAmount),
        TaxMath.toNumber(prevTaxAgg._sum.taxAmount),
        'REAL_TIME',
        curOrdersCount
      ),
      currency: 'YER',
      freshness: 'REAL_TIME',
      generatedAt: new Date().toISOString(),
    };
  }

  private static async getCancelledOrderValue(startDate: Date, endDate: Date): Promise<Prisma.Decimal> {
    const cancelledStatuses = [
      OrderStatus.CANCELLED_BY_CUSTOMER,
      OrderStatus.CANCELLED_BY_SELLER,
      OrderStatus.REJECTED_BY_SELLER,
      OrderStatus.CANCELLED_BY_ADMIN,
    ];
    const [cancelledSellerOrders, cancelledParentOrders] = await Promise.all([
      prisma.sellerOrder.findMany({
        where: { status: { in: cancelledStatuses }, createdAt: { gte: startDate, lte: endDate } },
        select: {
          orderId: true,
          subtotal: true,
          customerDeliveryCharge: true,
          deliveryFee: true,
          taxAmount: true,
          voucherDiscountAmount: true,
        },
      }),
      prisma.order.findMany({
        where: { status: { in: cancelledStatuses }, createdAt: { gte: startDate, lte: endDate } },
        select: { id: true, total: true },
      }),
    ]);
    const cancelledParentIds = new Set(cancelledParentOrders.map((order) => order.id));
    const sellerAmounts = new Map<string, Prisma.Decimal>();
    for (const order of cancelledSellerOrders) {
      const amount = TaxMath.nonNegativeExact(
        TaxMath.subtractExact(
          TaxMath.addExact(
            TaxMath.addExact(order.subtotal, order.customerDeliveryCharge ?? order.deliveryFee ?? 0),
            order.taxAmount ?? 0
          ),
          order.voucherDiscountAmount ?? 0
        )
      );
      sellerAmounts.set(order.orderId, TaxMath.addExact(sellerAmounts.get(order.orderId) ?? 0, amount));
    }

    let total = Array.from(sellerAmounts.entries())
      .filter(([orderId]) => !cancelledParentIds.has(orderId))
      .reduce((sum, [, amount]) => TaxMath.addExact(sum, amount), new Prisma.Decimal(0));
    for (const order of cancelledParentOrders) {
      total = TaxMath.addExact(total, order.total);
    }
    return total;
  }
}

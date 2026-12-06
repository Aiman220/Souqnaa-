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

export class KPIService {
  /**
   * Builds the comprehensive Seller KPI Overview with authoritative data and period comparison.
   */
  public static async getSellerKPIOverview(
    sellerId: string,
    range: DateRange
  ): Promise<SellerOverviewKPIs> {
    // Current period aggregations
    const [currentOrders, prevOrders, currentItems, prevItems, pendingSettlements, completedSettlements] =
      await Promise.all([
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
      ]);

    // Current metrics computation
    const curTotalOrders = currentOrders.length;
    const curGrossSales = TaxMath.sumExact(currentOrders.map((o) => o.subtotal));
    const curNetEarnings = TaxMath.sumExact(currentOrders.map((o) => o.sellerPayout));
    const curCommission = TaxMath.sumExact(currentOrders.map((o) => o.commissionAmount));
    const curTax = TaxMath.sumExact(currentOrders.map((o) => o.taxAmount));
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
    const prevTax = TaxMath.sumExact(prevOrders.map((o) => o.taxAmount));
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
    const [curRefundAgg, prevRefundAgg] = await Promise.all([
      prisma.refundRequest.aggregate({
        where: {
          sellerId,
          status: 'REFUNDED' as any,
          resolvedAt: { gte: range.startDate, lte: range.endDate },
        },
        _sum: { approvedAmount: true },
      }),
      prisma.refundRequest.aggregate({
        where: {
          sellerId,
          status: 'REFUNDED' as any,
          resolvedAt: { gte: range.previousStartDate, lte: range.previousEndDate },
        },
        _sum: { approvedAmount: true },
      }),
    ]);

    const curRefundAmount = TaxMath.toDecimal(curRefundAgg._sum.approvedAmount);
    const prevRefundAmount = TaxMath.toDecimal(prevRefundAgg._sum.approvedAmount);
    const curNetSales = TaxMath.nonNegativeExact(TaxMath.subtractExact(curGrossSales, curRefundAmount));
    const prevNetSales = TaxMath.nonNegativeExact(TaxMath.subtractExact(prevGrossSales, prevRefundAmount));

    return {
      grossSales: ComparisonService.compare(TaxMath.toNumber(curGrossSales), TaxMath.toNumber(prevGrossSales), 'REAL_TIME', curTotalOrders),
      netSales: ComparisonService.compare(TaxMath.toNumber(curNetSales), TaxMath.toNumber(prevNetSales), 'REAL_TIME', curTotalOrders),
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
        TaxMath.toNumber(pendingSettlements._sum.netSettlementAmount),
        TaxMath.toNumber(pendingSettlements._sum.netSettlementAmount),
        'REAL_TIME'
      ),
      completedSettlement: ComparisonService.compare(
        TaxMath.toNumber(completedSettlements._sum.netSettlementAmount),
        TaxMath.toNumber(completedSettlements._sum.netSettlementAmount),
        'REAL_TIME'
      ),
      refundAmount: ComparisonService.compare(TaxMath.toNumber(curRefundAmount), TaxMath.toNumber(prevRefundAmount), 'REAL_TIME', curRefunded),
      taxAmount: ComparisonService.compare(TaxMath.toNumber(curTax), TaxMath.toNumber(prevTax), 'REAL_TIME', curTotalOrders),
      currency: 'YER',
      freshness: 'REAL_TIME',
      generatedAt: new Date().toISOString(),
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
      curCancelledOrders,
      prevCancelledOrders,
      curRefundAgg,
      prevRefundAgg,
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
      prisma.order.count({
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
      }),
      prisma.order.count({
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
      }),
      prisma.refundRequest.aggregate({
        where: {
          status: 'REFUNDED' as any,
          resolvedAt: { gte: range.startDate, lte: range.endDate },
        },
        _sum: { approvedAmount: true },
      }),
      prisma.refundRequest.aggregate({
        where: {
          status: 'REFUNDED' as any,
          resolvedAt: { gte: range.previousStartDate, lte: range.previousEndDate },
        },
        _sum: { approvedAmount: true },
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

    const curGmv = TaxMath.toDecimal(curOrdersAgg._sum.total);
    const prevGmv = TaxMath.toDecimal(prevOrdersAgg._sum.total);
    const curRefund = TaxMath.toDecimal(curRefundAgg._sum.approvedAmount);
    const prevRefund = TaxMath.toDecimal(prevRefundAgg._sum.approvedAmount);
    const curNetSales = TaxMath.nonNegativeExact(TaxMath.subtractExact(curGmv, curRefund));
    const prevNetSales = TaxMath.nonNegativeExact(TaxMath.subtractExact(prevGmv, prevRefund));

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
      netSales: ComparisonService.compare(TaxMath.toNumber(curNetSales), TaxMath.toNumber(prevNetSales), 'REAL_TIME', curOrdersCount),
      totalOrders: ComparisonService.compare(curOrdersCount, prevOrdersCount, 'REAL_TIME', curOrdersCount),
      completedOrders: ComparisonService.compare(curCompletedOrders, prevCompletedOrders, 'REAL_TIME', curCompletedOrders),
      cancelledOrders: ComparisonService.compare(curCancelledOrders, prevCancelledOrders, 'REAL_TIME', curCancelledOrders),
      refundAmount: ComparisonService.compare(TaxMath.toNumber(curRefund), TaxMath.toNumber(prevRefund), 'REAL_TIME'),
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
}

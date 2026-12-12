import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { DateRange } from '../types/analytics.types';
import { TaxMath } from '../../tax/tax.math';

export interface CommissionAnalyticsReport {
  grossSales: number;
  commissionBase: number;
  averageCommissionRate: number;
  totalCommissionAmount: number;
  totalCommissionAmountExact: string;
  commissionAdjustments: number;
  commissionAdjustmentsExact: string;
  netCommissionAmount: number;
  netCommissionAmountExact: string;
  bySeller: {
    sellerId: string;
    sellerName: string;
    grossSales: number;
    commissionAmount: number;
    commissionAdjustments: number;
    commissionAmountExact: string;
    commissionAdjustmentsExact: string;
    netCommissionAmount: number;
    netCommissionAmountExact: string;
    effectiveRate: number;
  }[];
  byCategory: {
    categoryId: string;
    categoryNameAr: string;
    grossSales: number;
    commissionAmount: number;
    commissionAmountExact: string;
    commissionAdjustments: number;
    commissionAdjustmentsExact: string;
    netCommissionAmount: number;
    netCommissionAmountExact: string;
  }[];
  freshness: 'REAL_TIME';
  authoritativeSource: 'COMMISSION_ENGINE';
}

export class CommissionAnalyticsService {
  /**
   * Reads and aggregates authoritative Commission Engine records.
   * Strictly avoids recalculating commission formulas.
   */
  public static async getCommissionAnalytics(
    range: DateRange,
    sellerId?: string
  ): Promise<CommissionAnalyticsReport> {
    const where: any = {
      createdAt: { gte: range.startDate, lte: range.endDate },
    };
    if (sellerId) {
      where.sellerId = sellerId;
    }

    // Query authoritative seller orders
    const orders = await prisma.sellerOrder.findMany({
      where,
      select: {
        sellerId: true,
        subtotal: true,
        commissionAmount: true,
        seller: {
          select: {
            commissionRate: true,
            user: { select: { firstName: true, lastName: true } },
            stores: { select: { name: true } },
          },
        },
        items: {
          select: {
            totalPrice: true,
            product: {
              select: {
                categoryId: true,
                category: { select: { id: true, nameAr: true } },
              },
            },
          },
        },
      },
    });

    const completedRefunds = await prisma.refundRequest.findMany({
      where: {
        status: { in: ['REFUND_COMPLETED', 'REFUNDED'] },
        OR: [
          { resolvedAt: { gte: range.startDate, lte: range.endDate } },
          { resolvedAt: null, createdAt: { gte: range.startDate, lte: range.endDate } },
        ],
        ...(sellerId ? { sellerId } : {}),
      },
      select: {
        sellerId: true,
        snapshot: { select: { commissionReversal: true, metadata: true } },
        items: {
          select: {
            requestedAmount: true,
            orderItem: {
              select: {
                product: {
                  select: {
                    categoryId: true,
                    category: { select: { id: true, nameAr: true } },
                  },
                },
              },
            },
          },
        },
        seller: {
          select: {
            commissionRate: true,
            user: { select: { firstName: true, lastName: true } },
            stores: { select: { name: true } },
          },
        },
      },
    });

    let grossSales = new Prisma.Decimal(0);
    let totalCommissionAmount = new Prisma.Decimal(0);
    let rateSum = new Prisma.Decimal(0);

    const sellerMap = new Map<string, {
      sellerName: string;
      grossSales: Prisma.Decimal;
      commissionAmount: Prisma.Decimal;
      commissionAdjustments: Prisma.Decimal;
      rateSum: Prisma.Decimal;
      count: number;
    }>();

    const categoryMap = new Map<string, {
      categoryNameAr: string;
      grossSales: Prisma.Decimal;
      commissionAmount: Prisma.Decimal;
      commissionAdjustments: Prisma.Decimal;
    }>();

    for (const o of orders) {
      const sub = TaxMath.toDecimal(o.subtotal);
      const comm = TaxMath.toDecimal(o.commissionAmount);
      const rate = TaxMath.toDecimal(o.seller?.commissionRate ?? 0.10);

      grossSales = TaxMath.addExact(grossSales, sub);
      totalCommissionAmount = TaxMath.addExact(totalCommissionAmount, comm);
      rateSum = TaxMath.addExact(rateSum, rate, 6);

      // Group by Seller
      const sName =
        o.seller?.stores?.[0]?.name ||
        `${o.seller?.user?.firstName || ''} ${o.seller?.user?.lastName || ''}`.trim() ||
        'تاجر';

      const sData = sellerMap.get(o.sellerId) || {
        sellerName: sName,
        grossSales: new Prisma.Decimal(0),
        commissionAmount: new Prisma.Decimal(0),
        commissionAdjustments: new Prisma.Decimal(0),
        rateSum: new Prisma.Decimal(0),
        count: 0,
      };
      sData.grossSales = TaxMath.addExact(sData.grossSales, sub);
      sData.commissionAmount = TaxMath.addExact(sData.commissionAmount, comm);
      sData.rateSum = TaxMath.addExact(sData.rateSum, rate, 6);
      sData.count += 1;
      sellerMap.set(o.sellerId, sData);

      // Group by Category
      for (const item of o.items) {
        const catId = item.product?.categoryId || 'uncategorized';
        const catName = item.product?.category?.nameAr || 'غير مصنف';
        const itemGross = TaxMath.toDecimal(item.totalPrice);
        const itemComm = TaxMath.multiplyExact(itemGross, rate);

        const cData = categoryMap.get(catId) || {
          categoryNameAr: catName,
          grossSales: new Prisma.Decimal(0),
          commissionAmount: new Prisma.Decimal(0),
          commissionAdjustments: new Prisma.Decimal(0),
        };
        cData.grossSales = TaxMath.addExact(cData.grossSales, itemGross);
        cData.commissionAmount = TaxMath.addExact(cData.commissionAmount, itemComm);
        categoryMap.set(catId, cData);
      }
    }

    let commissionAdjustments = new Prisma.Decimal(0);
    for (const refund of completedRefunds) {
      let reversal = TaxMath.toDecimal(refund.snapshot?.commissionReversal ?? 0);
      if (reversal.isZero() && refund.snapshot?.metadata) {
        try {
          const metadata = JSON.parse(refund.snapshot.metadata);
          reversal = TaxMath.toDecimal(
            metadata.waterfall?.commissionReversalAmount ?? metadata.commissionReversalAmount ?? 0
          );
        } catch (_) {}
      }
      if (reversal.isNegative()) reversal = reversal.negated();
      commissionAdjustments = TaxMath.addExact(commissionAdjustments, reversal);

      const sellerName = refund.seller?.stores?.[0]?.name ||
        `${refund.seller?.user?.firstName || ''} ${refund.seller?.user?.lastName || ''}`.trim() || 'تاجر';
      const sellerData = sellerMap.get(refund.sellerId) || {
        sellerName,
        grossSales: new Prisma.Decimal(0),
        commissionAmount: new Prisma.Decimal(0),
        commissionAdjustments: new Prisma.Decimal(0),
        rateSum: new Prisma.Decimal(0),
        count: 0,
      };
      sellerData.commissionAdjustments = TaxMath.addExact(sellerData.commissionAdjustments, reversal);
      sellerMap.set(refund.sellerId, sellerData);

      const categoryWeights = new Map<string, { name: string; amount: Prisma.Decimal }>();
      for (const item of refund.items) {
        const categoryId = item.orderItem.product?.categoryId || 'uncategorized';
        const categoryName = item.orderItem.product?.category?.nameAr || 'غير مصنف';
        const current = categoryWeights.get(categoryId) || { name: categoryName, amount: new Prisma.Decimal(0) };
        current.amount = TaxMath.addExact(current.amount, item.requestedAmount);
        categoryWeights.set(categoryId, current);
      }
      if (categoryWeights.size === 0) {
        categoryWeights.set('uncategorized', { name: 'غير مصنف', amount: new Prisma.Decimal(1) });
      }
      const totalWeight = Array.from(categoryWeights.values())
        .reduce((sum, item) => TaxMath.addExact(sum, item.amount), new Prisma.Decimal(0));
      let remainingReversal = reversal;
      const weightedCategories = Array.from(categoryWeights.entries());
      for (let index = 0; index < weightedCategories.length; index++) {
        const [categoryId, weight] = weightedCategories[index];
        const allocation = index === weightedCategories.length - 1
          ? remainingReversal
          : Prisma.Decimal.min(
              remainingReversal,
              TaxMath.multiplyExact(reversal, TaxMath.divideExact(weight.amount, totalWeight, 12))
            );
        remainingReversal = TaxMath.subtractExact(remainingReversal, allocation);
        const categoryData = categoryMap.get(categoryId) || {
          categoryNameAr: weight.name,
          grossSales: new Prisma.Decimal(0),
          commissionAmount: new Prisma.Decimal(0),
          commissionAdjustments: new Prisma.Decimal(0),
        };
        categoryData.commissionAdjustments = TaxMath.addExact(categoryData.commissionAdjustments, allocation);
        categoryMap.set(categoryId, categoryData);
      }
    }

    const averageCommissionRate =
      orders.length > 0 ? TaxMath.multiply(TaxMath.divideExact(rateSum, orders.length, 6), 100) : 10.0;

    const bySeller = Array.from(sellerMap.entries()).map(([sId, d]) => ({
      sellerId: sId,
      sellerName: d.sellerName,
      grossSales: TaxMath.toNumber(d.grossSales),
      commissionAmount: TaxMath.toNumber(d.commissionAmount),
      commissionAdjustments: TaxMath.toNumber(d.commissionAdjustments),
      commissionAmountExact: d.commissionAmount.toFixed(2),
      commissionAdjustmentsExact: d.commissionAdjustments.toFixed(2),
      netCommissionAmount: TaxMath.toNumber(TaxMath.subtractExact(d.commissionAmount, d.commissionAdjustments)),
      netCommissionAmountExact: TaxMath.subtractExact(d.commissionAmount, d.commissionAdjustments).toFixed(2),
      effectiveRate: d.grossSales.gt(0)
        ? TaxMath.multiply(TaxMath.divideExact(d.commissionAmount, d.grossSales, 6), 100)
        : 0,
    })).sort((a, b) => b.commissionAmount - a.commissionAmount);

    const byCategory = Array.from(categoryMap.entries()).map(([cId, d]) => ({
      categoryId: cId,
      categoryNameAr: d.categoryNameAr,
      grossSales: TaxMath.toNumber(d.grossSales),
      commissionAmount: TaxMath.toNumber(d.commissionAmount),
      commissionAmountExact: d.commissionAmount.toFixed(2),
      commissionAdjustments: TaxMath.toNumber(d.commissionAdjustments),
      commissionAdjustmentsExact: d.commissionAdjustments.toFixed(2),
      netCommissionAmount: TaxMath.toNumber(TaxMath.subtractExact(d.commissionAmount, d.commissionAdjustments)),
      netCommissionAmountExact: TaxMath.subtractExact(d.commissionAmount, d.commissionAdjustments).toFixed(2),
    })).sort((a, b) => b.commissionAmount - a.commissionAmount);
    const netCommissionAmount = TaxMath.subtractExact(totalCommissionAmount, commissionAdjustments);

    return {
      grossSales: TaxMath.toNumber(grossSales),
      commissionBase: TaxMath.toNumber(grossSales),
      averageCommissionRate,
      totalCommissionAmount: TaxMath.toNumber(totalCommissionAmount),
      totalCommissionAmountExact: totalCommissionAmount.toFixed(2),
      commissionAdjustments: TaxMath.toNumber(commissionAdjustments),
      commissionAdjustmentsExact: commissionAdjustments.toFixed(2),
      netCommissionAmount: TaxMath.toNumber(netCommissionAmount),
      netCommissionAmountExact: netCommissionAmount.toFixed(2),
      bySeller,
      byCategory,
      freshness: 'REAL_TIME',
      authoritativeSource: 'COMMISSION_ENGINE',
    };
  }
}

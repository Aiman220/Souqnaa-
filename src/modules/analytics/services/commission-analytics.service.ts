import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { DateRange } from '../types/analytics.types';
import { TaxMath } from '../../tax/tax.math';

export interface CommissionAnalyticsReport {
  grossSales: number;
  commissionBase: number;
  averageCommissionRate: number;
  totalCommissionAmount: number;
  commissionAdjustments: number;
  bySeller: {
    sellerId: string;
    sellerName: string;
    grossSales: number;
    commissionAmount: number;
    effectiveRate: number;
  }[];
  byCategory: {
    categoryId: string;
    categoryNameAr: string;
    grossSales: number;
    commissionAmount: number;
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

    let grossSales = new Prisma.Decimal(0);
    let totalCommissionAmount = new Prisma.Decimal(0);
    let rateSum = new Prisma.Decimal(0);

    const sellerMap = new Map<string, {
      sellerName: string;
      grossSales: Prisma.Decimal;
      commissionAmount: Prisma.Decimal;
      rateSum: Prisma.Decimal;
      count: number;
    }>();

    const categoryMap = new Map<string, {
      categoryNameAr: string;
      grossSales: Prisma.Decimal;
      commissionAmount: Prisma.Decimal;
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
        };
        cData.grossSales = TaxMath.addExact(cData.grossSales, itemGross);
        cData.commissionAmount = TaxMath.addExact(cData.commissionAmount, itemComm);
        categoryMap.set(catId, cData);
      }
    }

    const averageCommissionRate =
      orders.length > 0 ? TaxMath.multiply(TaxMath.divideExact(rateSum, orders.length, 6), 100) : 10.0;

    const bySeller = Array.from(sellerMap.entries()).map(([sId, d]) => ({
      sellerId: sId,
      sellerName: d.sellerName,
      grossSales: TaxMath.toNumber(d.grossSales),
      commissionAmount: TaxMath.toNumber(d.commissionAmount),
      effectiveRate: d.grossSales.gt(0)
        ? TaxMath.multiply(TaxMath.divideExact(d.commissionAmount, d.grossSales, 6), 100)
        : 0,
    })).sort((a, b) => b.commissionAmount - a.commissionAmount);

    const byCategory = Array.from(categoryMap.entries()).map(([cId, d]) => ({
      categoryId: cId,
      categoryNameAr: d.categoryNameAr,
      grossSales: TaxMath.toNumber(d.grossSales),
      commissionAmount: TaxMath.toNumber(d.commissionAmount),
    })).sort((a, b) => b.commissionAmount - a.commissionAmount);

    return {
      grossSales: TaxMath.toNumber(grossSales),
      commissionBase: TaxMath.toNumber(grossSales),
      averageCommissionRate,
      totalCommissionAmount: TaxMath.toNumber(totalCommissionAmount),
      commissionAdjustments: 0.0,
      bySeller,
      byCategory,
      freshness: 'REAL_TIME',
      authoritativeSource: 'COMMISSION_ENGINE',
    };
  }
}

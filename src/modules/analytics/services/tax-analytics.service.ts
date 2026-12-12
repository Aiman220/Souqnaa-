import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { DateRange } from '../types/analytics.types';
import { TaxMath } from '../../tax/tax.math';

export interface TaxAnalyticsReport {
  taxableSales: number;
  taxableSalesExact: string;
  exemptSales: number;
  taxCollected: number;
  taxCollectedExact: string;
  taxRefunded: number;
  taxRefundedExact: string;
  netTax: number;
  netTaxExact: string;
  effectiveTaxRate: number;
  byCategory: {
    categoryId: string;
    categoryNameAr: string;
    taxableAmount: number;
    taxableAmountExact: string;
    taxAmount: number;
    taxAmountExact: string;
  }[];
  authoritativeSource: 'TAX_ENGINE_SNAPSHOTS';
  ruleVersionsApplied: string[];
}

export class TaxAnalyticsService {
  /**
   * Consumes authoritative Tax Engine snapshots without recalculating historical taxes.
   */
  public static async getTaxAnalytics(
    range: DateRange,
    sellerId?: string
  ): Promise<TaxAnalyticsReport> {
    const whereSnapshot: any = {
      calculatedAt: { gte: range.startDate, lte: range.endDate },
    };
    if (sellerId) {
      whereSnapshot.sellerId = sellerId;
    }

    // 1. Authoritative Order Tax Snapshots
    const snapshots = await prisma.orderTaxSnapshot.findMany({
      where: whereSnapshot,
      include: {
        orderItem: {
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

    // 2. Authoritative Refund Tax Records
    const refundTaxRecords = await prisma.refundTaxRecord.findMany({
      where: {
        createdAt: { gte: range.startDate, lte: range.endDate },
        ...(sellerId
          ? {
              OR: [
                { sellerOrderId: { in: (await prisma.sellerOrder.findMany({ where: { sellerId }, select: { id: true } })).map((s) => s.id) } },
                { refundRequest: { sellerId } },
              ],
            }
          : {}),
      },
      select: { refundedTax: true },
    });

    let taxableSales = new Prisma.Decimal(0);
    const exemptSales = new Prisma.Decimal(0);
    let taxCollected = new Prisma.Decimal(0);
    const ruleVersions = new Set<string>();

    const catTaxMap = new Map<string, { nameAr: string; taxable: Prisma.Decimal; tax: Prisma.Decimal }>();

    for (const snap of snapshots) {
      taxableSales = TaxMath.addExact(taxableSales, snap.taxableAmount);
      taxCollected = TaxMath.addExact(taxCollected, snap.taxAmount);
      if (snap.taxRuleVersion) ruleVersions.add(String(snap.taxRuleVersion));

      // Category breakdown from linked order item if available
      const item = snap.orderItem;
      const catId = item?.product?.categoryId || 'general';
      const catName = item?.product?.category?.nameAr || 'السلع العامة والخاضعة للضريبة';
      const cur = catTaxMap.get(catId) || { nameAr: catName, taxable: new Prisma.Decimal(0), tax: new Prisma.Decimal(0) };
      cur.taxable = TaxMath.addExact(cur.taxable, snap.taxableAmount);
      cur.tax = TaxMath.addExact(cur.tax, snap.taxAmount);
      catTaxMap.set(catId, cur);
    }

    const taxRefunded = TaxMath.sumExact(refundTaxRecords.map((r) => r.refundedTax));
    const netTax = TaxMath.nonNegativeExact(TaxMath.subtractExact(taxCollected, taxRefunded));
    const effectiveTaxRate = taxableSales.gt(0)
      ? TaxMath.multiply(TaxMath.divideExact(taxCollected, taxableSales, 6), 100)
      : 0;

    const byCategory = Array.from(catTaxMap.entries()).map(([cId, d]) => ({
      categoryId: cId,
      categoryNameAr: d.nameAr,
      taxableAmount: TaxMath.toNumber(d.taxable),
      taxableAmountExact: d.taxable.toFixed(2),
      taxAmount: TaxMath.toNumber(d.tax),
      taxAmountExact: d.tax.toFixed(2),
    })).sort((a, b) => b.taxAmount - a.taxAmount);

    return {
      taxableSales: TaxMath.toNumber(taxableSales),
      taxableSalesExact: taxableSales.toFixed(2),
      exemptSales: TaxMath.toNumber(exemptSales),
      taxCollected: TaxMath.toNumber(taxCollected),
      taxCollectedExact: taxCollected.toFixed(2),
      taxRefunded: TaxMath.toNumber(taxRefunded),
      taxRefundedExact: taxRefunded.toFixed(2),
      netTax: TaxMath.toNumber(netTax),
      netTaxExact: netTax.toFixed(2),
      effectiveTaxRate,
      byCategory,
      authoritativeSource: 'TAX_ENGINE_SNAPSHOTS',
      ruleVersionsApplied: Array.from(ruleVersions),
    };
  }
}

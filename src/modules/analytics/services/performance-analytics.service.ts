import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { DateRange } from '../types/analytics.types';
import { TaxMath } from '../../tax/tax.math';

export interface SellerPerformanceRow {
  sellerId: string;
  storeName: string;
  ownerName: string;
  grossSales: number;
  totalOrders: number;
  ordersCount?: number;
  unitsSold: number;
  aov: number;
  cancellationRate: number;
  refundRate: number;
  customerRating: number;
  averageRating?: number;
  fulfillmentRate: number;
  commissionGenerated: number;
  commissionAmount?: number;
  settlementVolume: number;
}

export class PerformanceAnalyticsService {
  /**
   * Generates a fully transparent, explainable seller performance leaderboard for Admin.
   */
  public static async getSellerLeaderboard(
    range: DateRange,
    sortBy:
      | 'sales'
      | 'orders'
      | 'units'
      | 'aov'
      | 'cancellationRate'
      | 'refundRate'
      | 'rating'
      | 'commission'
      | 'settlement' = 'sales',
    limit: number = 50
  ): Promise<SellerPerformanceRow[]> {
    const sellers = await prisma.seller.findMany({
      where: { status: 'ACTIVE' },
      select: {
        id: true,
        user: { select: { firstName: true, lastName: true } },
        stores: { select: { name: true, rating: true } },
      },
    });

    const sellerOrders = await prisma.sellerOrder.findMany({
      where: {
        createdAt: { gte: range.startDate, lte: range.endDate },
      },
      select: {
        sellerId: true,
        status: true,
        subtotal: true,
        commissionAmount: true,
        items: { select: { quantity: true } },
      },
    });

    const settlements = await prisma.settlement.findMany({
      where: {
        createdAt: { gte: range.startDate, lte: range.endDate },
      },
      select: { sellerId: true, netSettlementAmount: true },
    });

    const refunds = await prisma.refundRequest.findMany({
      where: {
        status: 'REFUNDED' as any,
        resolvedAt: { gte: range.startDate, lte: range.endDate },
      },
      select: { sellerId: true },
    });

    const refundCounts = new Map<string, number>();
    for (const r of refunds) {
      if (r.sellerId) refundCounts.set(r.sellerId, (refundCounts.get(r.sellerId) || 0) + 1);
    }

    const settlementVolumeMap = new Map<string, Prisma.Decimal>();
    for (const s of settlements) {
      const prev = settlementVolumeMap.get(s.sellerId) ?? new Prisma.Decimal(0);
      settlementVolumeMap.set(s.sellerId, TaxMath.addExact(prev, s.netSettlementAmount));
    }

    const sellerAggMap = new Map<string, {
      grossSales: Prisma.Decimal;
      orders: number;
      units: number;
      commission: Prisma.Decimal;
      delivered: number;
      cancelled: number;
    }>();

    for (const so of sellerOrders) {
      const cur = sellerAggMap.get(so.sellerId) || {
        grossSales: new Prisma.Decimal(0),
        orders: 0,
        units: 0,
        commission: new Prisma.Decimal(0),
        delivered: 0,
        cancelled: 0,
      };

      cur.grossSales = TaxMath.addExact(cur.grossSales, so.subtotal);
      cur.orders += 1;
      cur.commission = TaxMath.addExact(cur.commission, so.commissionAmount);
      cur.units += so.items.reduce((s, it) => s + (it.quantity || 0), 0);

      const st = String(so.status);
      if (st === 'DELIVERED') cur.delivered++;
      if (st.includes('CANCEL') || st.includes('REJECT')) cur.cancelled++;

      sellerAggMap.set(so.sellerId, cur);
    }

    const rows: SellerPerformanceRow[] = [];

    for (const s of sellers) {
      const stats = sellerAggMap.get(s.id) || {
        grossSales: new Prisma.Decimal(0),
        orders: 0,
        units: 0,
        commission: new Prisma.Decimal(0),
        delivered: 0,
        cancelled: 0,
      };

      const grossSales = stats.grossSales;
      const totalOrders = stats.orders;
      const unitsSold = stats.units;
      const aov = totalOrders > 0 ? TaxMath.divide(grossSales, totalOrders) : 0;
      const cancellationRate = totalOrders > 0 ? Number(((stats.cancelled / totalOrders) * 100).toFixed(1)) : 0;
      const refundCount = refundCounts.get(s.id) || 0;
      const refundRate = totalOrders > 0 ? Number(((refundCount / totalOrders) * 100).toFixed(1)) : 0;
      const fulfillmentRate = totalOrders > 0 ? Number(((stats.delivered / totalOrders) * 100).toFixed(1)) : 0;
      const customerRating = s.stores?.[0]?.rating || 5.0;
      const settlementVolume = settlementVolumeMap.get(s.id) ?? new Prisma.Decimal(0);

      const storeName = s.stores?.[0]?.name || 'متجر غير معنون';
      const ownerName = `${s.user?.firstName || ''} ${s.user?.lastName || ''}`.trim() || 'تاجر';

      rows.push({
        sellerId: s.id,
        storeName,
        ownerName,
        grossSales: TaxMath.toNumber(grossSales),
        totalOrders,
        ordersCount: totalOrders,
        unitsSold,
        aov,
        cancellationRate,
        refundRate,
        customerRating,
        averageRating: customerRating,
        fulfillmentRate,
        commissionGenerated: TaxMath.toNumber(stats.commission),
        commissionAmount: TaxMath.toNumber(stats.commission),
        settlementVolume: TaxMath.toNumber(settlementVolume),
      });
    }

    rows.sort((a, b) => {
      switch (sortBy) {
        case 'orders':
          return b.totalOrders - a.totalOrders;
        case 'units':
          return b.unitsSold - a.unitsSold;
        case 'aov':
          return b.aov - a.aov;
        case 'cancellationRate':
          return b.cancellationRate - a.cancellationRate;
        case 'refundRate':
          return b.refundRate - a.refundRate;
        case 'rating':
          return b.customerRating - a.customerRating;
        case 'commission':
          return b.commissionGenerated - a.commissionGenerated;
        case 'settlement':
          return b.settlementVolume - a.settlementVolume;
        case 'sales':
        default:
          return b.grossSales - a.grossSales;
      }
    });

    return rows.slice(0, limit);
  }
}

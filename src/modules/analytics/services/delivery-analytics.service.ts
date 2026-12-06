import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { DateRange } from '../types/analytics.types';
import { TaxMath } from '../../tax/tax.math';

export interface DeliveryAnalyticsReport {
  totalDeliveries: number;
  deliveryCompletionRate: number;
  totalDeliveryFees: number;
  averageDeliveryFee: number;
  byMethod: {
    method: string;
    labelAr: string;
    ordersCount: number;
    totalFee: number;
    percentage: number;
  }[];
}

export class DeliveryAnalyticsService {
  /**
   * Analyzes delivery methods, fees, and fulfillment performance using authoritative order data.
   */
  public static async getDeliveryAnalytics(
    range: DateRange,
    sellerId?: string
  ): Promise<DeliveryAnalyticsReport> {
    const orders = await prisma.order.findMany({
      where: {
        createdAt: { gte: range.startDate, lte: range.endDate },
        ...(sellerId ? { sellerOrders: { some: { sellerId } } } : {}),
      },
      select: {
        deliveryFee: true,
        deliveryMethodId: true,
        status: true,
      },
    });

    const totalDeliveries = orders.length;
    let completedCount = 0;
    let totalDeliveryFees = new Prisma.Decimal(0);

    const methodMap = new Map<string, { count: number; fee: Prisma.Decimal }>();

    for (const o of orders) {
      const fee = TaxMath.toDecimal(o.deliveryFee);
      totalDeliveryFees = TaxMath.addExact(totalDeliveryFees, fee);
      if (o.status === 'DELIVERED') completedCount++;

      const methodKey = o.deliveryMethodId || 'STANDARD';
      const cur = methodMap.get(methodKey) || { count: 0, fee: new Prisma.Decimal(0) };
      cur.count++;
      cur.fee = TaxMath.addExact(cur.fee, fee);
      methodMap.set(methodKey, cur);
    }

    const deliveryCompletionRate =
      totalDeliveries > 0 ? Number(((completedCount / totalDeliveries) * 100).toFixed(1)) : 0;
    const averageDeliveryFee =
      totalDeliveries > 0 ? TaxMath.divide(totalDeliveryFees, totalDeliveries) : 0;

    const methodNamesAr: Record<string, string> = {
      STANDARD: 'توصيل قياسي موثوق',
      EXPRESS: 'توصيل سريع فوري',
      SCHEDULED: 'توصيل مجدول بوقت محدد',
      FREE_CAMPAIGN: 'توصيل مجاني ضمن حملة',
    };

    const byMethod = Array.from(methodMap.entries()).map(([method, d]) => ({
      method,
      labelAr: methodNamesAr[method] || method,
      ordersCount: d.count,
      totalFee: TaxMath.toNumber(d.fee),
      percentage: totalDeliveries > 0 ? Number(((d.count / totalDeliveries) * 100).toFixed(1)) : 0,
    })).sort((a, b) => b.ordersCount - a.ordersCount);

    return {
      totalDeliveries,
      deliveryCompletionRate,
      totalDeliveryFees: TaxMath.toNumber(totalDeliveryFees),
      averageDeliveryFee,
      byMethod,
    };
  }
}

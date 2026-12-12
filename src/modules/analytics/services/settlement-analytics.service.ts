import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { DateRange } from '../types/analytics.types';
import { TaxMath } from '../../tax/tax.math';

export interface SettlementAnalyticsReport {
  pendingCount: number;
  pendingVolume: number;
  pendingVolumeExact: string;
  processingCount: number;
  processingVolume: number;
  processingVolumeExact: string;
  completedCount: number;
  completedVolume: number;
  completedVolumeExact: string;
  failedCount: number;
  failedVolume: number;
  failedVolumeExact: string;
  totalSettlementValue: number;
  totalSettlementValueExact: string;
  recentSettlements: {
    id: string;
    settlementNumber: string;
    sellerId: string;
    sellerName?: string;
    status: string;
    netPayout: number;
    netPayoutExact: string;
    periodStart: Date;
    periodEnd: Date;
    createdAt: Date;
  }[];
  authoritativeSource: 'SETTLEMENT_ENGINE';
}

export class SettlementAnalyticsService {
  /**
   * Consumes authoritative Settlement Engine records without modifying status.
   */
  public static async getSettlementAnalytics(
    range: DateRange,
    sellerId?: string
  ): Promise<SettlementAnalyticsReport> {
    const where: any = {
      createdAt: { gte: range.startDate, lte: range.endDate },
    };
    if (sellerId) {
      where.sellerId = sellerId;
    }

    const settlements = await prisma.settlement.findMany({
      where,
      include: {
        seller: {
          select: {
            stores: { select: { name: true } },
            user: { select: { firstName: true, lastName: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    let pendingCount = 0;
    let pendingVolume = new Prisma.Decimal(0);
    let processingCount = 0;
    let processingVolume = new Prisma.Decimal(0);
    let completedCount = 0;
    let completedVolume = new Prisma.Decimal(0);
    let failedCount = 0;
    let failedVolume = new Prisma.Decimal(0);
    let totalSettlementValue = new Prisma.Decimal(0);

    for (const s of settlements) {
      const payout = TaxMath.toDecimal(s.netSettlementAmount);
      totalSettlementValue = TaxMath.addExact(totalSettlementValue, payout);
      const st = String(s.status);

      if (st === 'PENDING') {
        pendingCount++;
        pendingVolume = TaxMath.addExact(pendingVolume, payout);
      } else if (st === 'PROCESSING') {
        processingCount++;
        processingVolume = TaxMath.addExact(processingVolume, payout);
      } else if (st === 'COMPLETED' || st === 'PAID') {
        completedCount++;
        completedVolume = TaxMath.addExact(completedVolume, payout);
      } else if (st === 'FAILED' || st === 'REJECTED') {
        failedCount++;
        failedVolume = TaxMath.addExact(failedVolume, payout);
      }
    }

    const recentSettlements = settlements.slice(0, 15).map((s) => ({
      id: s.id,
      settlementNumber: s.settlementNumber,
      sellerId: s.sellerId,
      sellerName:
        s.seller?.stores?.[0]?.name ||
        `${s.seller?.user?.firstName || ''} ${s.seller?.user?.lastName || ''}`.trim() ||
        'تاجر',
      status: s.status,
      netPayout: TaxMath.toNumber(s.netSettlementAmount),
      netPayoutExact: TaxMath.toDecimal(s.netSettlementAmount).toFixed(2),
      periodStart: s.periodStart,
      periodEnd: s.periodEnd,
      createdAt: s.createdAt,
    }));

    return {
      pendingCount,
      pendingVolume: TaxMath.toNumber(pendingVolume),
      pendingVolumeExact: pendingVolume.toFixed(2),
      processingCount,
      processingVolume: TaxMath.toNumber(processingVolume),
      processingVolumeExact: processingVolume.toFixed(2),
      completedCount,
      completedVolume: TaxMath.toNumber(completedVolume),
      completedVolumeExact: completedVolume.toFixed(2),
      failedCount,
      failedVolume: TaxMath.toNumber(failedVolume),
      failedVolumeExact: failedVolume.toFixed(2),
      totalSettlementValue: TaxMath.toNumber(totalSettlementValue),
      totalSettlementValueExact: totalSettlementValue.toFixed(2),
      recentSettlements,
      authoritativeSource: 'SETTLEMENT_ENGINE',
    };
  }
}

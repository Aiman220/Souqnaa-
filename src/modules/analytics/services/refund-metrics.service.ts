import { Prisma, RefundStatus, WalletTxType } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { TaxMath } from '../../tax/tax.math';

const COMPLETED_REFUND_STATUSES = [
  RefundStatus.REFUND_COMPLETED,
  RefundStatus.REFUNDED,
];

type RefundMetricRange = {
  startDate?: Date;
  endDate?: Date;
  sellerId?: string;
};

/**
 * Totals completed refund money from immutable wallet credits and completed
 * refund requests for non-wallet destinations. Direct cancellation/return
 * wallet credits are included, while a request completed by the legacy
 * return flow is skipped when the same order was credited at that time.
 */
export class RefundMetricsService {
  public static async getCompletedRefundAmount(
    range: RefundMetricRange = {}
  ): Promise<Prisma.Decimal> {
    const dateRange = range.startDate || range.endDate
      ? { gte: range.startDate, lte: range.endDate }
      : undefined;
    const requestWhere: Prisma.RefundRequestWhereInput = {
      status: { in: COMPLETED_REFUND_STATUSES },
      currency: 'YER',
      ...(range.sellerId ? { sellerId: range.sellerId } : {}),
      ...(dateRange ? { resolvedAt: dateRange } : {}),
    };
    const refundRequests = await prisma.refundRequest.findMany({
      where: requestWhere,
      select: {
        id: true,
        orderId: true,
        approvedAmount: true,
        requestedAmount: true,
        resolvedAt: true,
      },
    });

    const ledgerWhere: Prisma.WalletLedgerEntryWhereInput = {
      type: range.sellerId
        ? WalletTxType.REFUND_CREDIT
        : { in: [WalletTxType.ORDER_REFUND, WalletTxType.REFUND_CREDIT] },
      direction: 'CREDIT',
      status: 'COMPLETED',
      currency: 'YER',
      ...(range.sellerId
        ? {
            referenceType: 'REFUND',
            referenceId: { in: refundRequests.map((refund) => refund.id) },
          }
        : {}),
      ...(dateRange ? { createdAt: dateRange } : {}),
    };

    const refundLedgerEntries = await prisma.walletLedgerEntry.findMany({
      where: ledgerWhere,
      select: {
        type: true,
        amount: true,
        referenceType: true,
        referenceId: true,
        createdAt: true,
      },
    });

    const total = TaxMath.sumExact(refundLedgerEntries.map((entry) => entry.amount));
    const creditedRefundIds = new Set(
      refundLedgerEntries
        .filter((entry) => entry.type === WalletTxType.REFUND_CREDIT && entry.referenceType === 'REFUND')
        .map((entry) => entry.referenceId)
        .filter((id): id is string => id !== null)
    );
    const orderRefundEntries = refundLedgerEntries.filter(
      (entry) => entry.type === WalletTxType.ORDER_REFUND
    );

    let requestBasedAmount = new Prisma.Decimal(0);
    for (const refund of refundRequests) {
      if (creditedRefundIds.has(refund.id)) continue;

      const completedAlongsideDirectWalletRefund = !range.sellerId && refund.resolvedAt !== null &&
        orderRefundEntries.some((entry) =>
          entry.referenceId === refund.orderId &&
          Math.abs(entry.createdAt.getTime() - refund.resolvedAt!.getTime()) <= 5 * 60 * 1000
        );
      if (completedAlongsideDirectWalletRefund) continue;

      requestBasedAmount = TaxMath.addExact(
        requestBasedAmount,
        refund.approvedAmount ?? refund.requestedAmount
      );
    }

    return TaxMath.addExact(total, requestBasedAmount);
  }

  public static async getCompletedRefundAmountsByDay(
    range: Required<Pick<RefundMetricRange, 'startDate' | 'endDate'>> & Pick<RefundMetricRange, 'sellerId'>
  ): Promise<Map<string, Prisma.Decimal>> {
    const requestWhere: Prisma.RefundRequestWhereInput = {
      status: { in: COMPLETED_REFUND_STATUSES },
      currency: 'YER',
      resolvedAt: { gte: range.startDate, lte: range.endDate },
      ...(range.sellerId ? { sellerId: range.sellerId } : {}),
    };
    const refundRequests = await prisma.refundRequest.findMany({
      where: requestWhere,
      select: {
        id: true,
        orderId: true,
        approvedAmount: true,
        requestedAmount: true,
        resolvedAt: true,
      },
    });
    const ledgerWhere: Prisma.WalletLedgerEntryWhereInput = {
      type: range.sellerId
        ? WalletTxType.REFUND_CREDIT
        : { in: [WalletTxType.ORDER_REFUND, WalletTxType.REFUND_CREDIT] },
      direction: 'CREDIT',
      status: 'COMPLETED',
      currency: 'YER',
      ...(range.sellerId
        ? {
            referenceType: 'REFUND',
            referenceId: { in: refundRequests.map((refund) => refund.id) },
          }
        : {}),
      createdAt: { gte: range.startDate, lte: range.endDate },
    };
    const refundLedgerEntries = await prisma.walletLedgerEntry.findMany({
      where: ledgerWhere,
      select: {
        type: true,
        amount: true,
        referenceType: true,
        referenceId: true,
        createdAt: true,
      },
    });

    const amountByDay = new Map<string, Prisma.Decimal>();
    const addAmount = (date: Date, amount: Prisma.Decimal) => {
      const key = date.toISOString().slice(0, 10);
      amountByDay.set(key, TaxMath.addExact(amountByDay.get(key) ?? 0, amount));
    };
    const creditedRefundIds = new Set(
      refundLedgerEntries
        .filter((entry) => entry.type === WalletTxType.REFUND_CREDIT && entry.referenceType === 'REFUND')
        .map((entry) => entry.referenceId)
        .filter((id): id is string => id !== null)
    );
    const orderRefundEntries = refundLedgerEntries.filter(
      (entry) => entry.type === WalletTxType.ORDER_REFUND
    );

    for (const entry of refundLedgerEntries) addAmount(entry.createdAt, entry.amount);
    for (const refund of refundRequests) {
      if (!refund.resolvedAt || creditedRefundIds.has(refund.id)) continue;
      const completedAlongsideDirectWalletRefund = !range.sellerId && orderRefundEntries.some((entry) =>
        entry.referenceId === refund.orderId &&
        Math.abs(entry.createdAt.getTime() - refund.resolvedAt!.getTime()) <= 5 * 60 * 1000
      );
      if (completedAlongsideDirectWalletRefund) continue;
      addAmount(refund.resolvedAt, TaxMath.toDecimal(refund.approvedAmount ?? refund.requestedAmount));
    }

    return amountByDay;
  }
}

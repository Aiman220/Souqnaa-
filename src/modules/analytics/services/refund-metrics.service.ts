import {
  FinancialTransactionType,
  ManualTransferStatus,
  Prisma,
  WalletTxType,
} from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { TaxMath } from '../../tax/tax.math';

type RefundMetricRange = {
  startDate?: Date;
  endDate?: Date;
  sellerId?: string;
};

const FINANCIAL_ADJUSTMENT_TYPES = [
  FinancialTransactionType.ORDER_CANCELLED,
  FinancialTransactionType.FULL_REFUND_COMPLETED,
  FinancialTransactionType.PARTIAL_REFUND_COMPLETED,
  FinancialTransactionType.REFUND_REVERSED,
];

type CompletedRefundEntry = {
  amount: Prisma.Decimal;
  createdAt: Date;
  direction: string;
  referenceId: string | null;
};

/**
 * Reads completed refund cash movements from the canonical adjustment journal,
 * with immutable wallet and verified manual-transfer ledgers as legacy sources.
 * Request status alone is never treated as proof that money was refunded.
 */
export class RefundMetricsService {
  public static async getCompletedRefundAmount(
    range: RefundMetricRange = {}
  ): Promise<Prisma.Decimal> {
    const entries = await this.getCompletedRefundEntries(range);
    let total = new Prisma.Decimal(0);
    for (const entry of entries) {
      const signedAmount = entry.direction === 'DEBIT'
        ? TaxMath.toDecimal(entry.amount).negated()
        : TaxMath.toDecimal(entry.amount);
      total = TaxMath.addExact(total, signedAmount);
    }
    return total;
  }

  public static async getCompletedRefundAmountsByDay(
    range: Required<Pick<RefundMetricRange, 'startDate' | 'endDate'>> &
      Pick<RefundMetricRange, 'sellerId'>
  ): Promise<Map<string, Prisma.Decimal>> {
    const entries = await this.getCompletedRefundEntries(range);
    const amountByDay = new Map<string, Prisma.Decimal>();
    for (const entry of entries) {
      const key = entry.createdAt.toISOString().slice(0, 10);
      const signedAmount = entry.direction === 'DEBIT'
        ? TaxMath.toDecimal(entry.amount).negated()
        : TaxMath.toDecimal(entry.amount);
      amountByDay.set(key, TaxMath.addExact(amountByDay.get(key) ?? 0, signedAmount));
    }
    return amountByDay;
  }

  private static async getCompletedRefundEntries(
    range: RefundMetricRange
  ): Promise<CompletedRefundEntry[]> {
    const dateRange = range.startDate || range.endDate
      ? { gte: range.startDate, lte: range.endDate }
      : undefined;
    const centralEntries = await prisma.financialTransaction.findMany({
      where: {
        type: { in: FINANCIAL_ADJUSTMENT_TYPES },
        currency: 'YER',
        ...(range.sellerId ? { sellerId: range.sellerId } : {}),
        ...(dateRange ? { createdAt: dateRange } : {}),
      },
      select: { amount: true, createdAt: true, direction: true, referenceId: true },
    });
    const deduplicatedCentralEntries: CompletedRefundEntry[] = [];
    const centralByMovement = new Map<string, CompletedRefundEntry>();
    for (const entry of centralEntries) {
      if (!entry.referenceId) {
        deduplicatedCentralEntries.push(entry);
        continue;
      }
      const movementKey = `${entry.direction}:${entry.referenceId}`;
      const prior = centralByMovement.get(movementKey);
      if (!prior || TaxMath.toDecimal(entry.amount).greaterThan(prior.amount)) {
        centralByMovement.set(movementKey, entry);
      }
    }
    deduplicatedCentralEntries.push(...centralByMovement.values());
    const centralReferenceIds = new Set(
      deduplicatedCentralEntries.map((entry) => entry.referenceId).filter((id): id is string => Boolean(id))
    );

    const sellerRefundIds = range.sellerId
      ? (await prisma.refundRequest.findMany({
          where: { sellerId: range.sellerId },
          select: { id: true },
        })).map((refund) => refund.id)
      : undefined;

    const legacyLedgerEntries = await prisma.walletLedgerEntry.findMany({
      where: {
        type: range.sellerId
          ? WalletTxType.REFUND_CREDIT
          : { in: [WalletTxType.ORDER_REFUND, WalletTxType.REFUND_CREDIT] },
        direction: 'CREDIT',
        status: 'COMPLETED',
        currency: 'YER',
        ...(range.sellerId
          ? {
              referenceType: 'REFUND',
              referenceId: { in: sellerRefundIds || [] },
            }
          : {}),
        ...(dateRange ? { createdAt: dateRange } : {}),
      },
      select: { id: true, amount: true, createdAt: true },
    });

    const legacyManualTransfers = await prisma.manualWalletTransferRequest.findMany({
      where: {
        status: ManualTransferStatus.COMPLETED,
        currency: 'YER',
        ...(range.sellerId ? { refund: { sellerId: range.sellerId } } : {}),
        ...(dateRange ? { completedAt: dateRange } : {}),
      },
      select: { id: true, amount: true, completedAt: true },
    });

    return [
      ...deduplicatedCentralEntries.map((entry) => ({ ...entry, amount: TaxMath.toDecimal(entry.amount) })),
      ...legacyLedgerEntries
        .filter((entry) => !centralReferenceIds.has(entry.id))
        .map((entry) => ({
          amount: TaxMath.toDecimal(entry.amount),
          createdAt: entry.createdAt,
          direction: 'CREDIT',
          referenceId: entry.id,
        })),
      ...legacyManualTransfers
        .filter((transfer) => transfer.completedAt && !centralReferenceIds.has(transfer.id))
        .map((transfer) => ({
          amount: TaxMath.toDecimal(transfer.amount),
          createdAt: transfer.completedAt!,
          direction: 'CREDIT',
          referenceId: transfer.id,
        })),
    ];
  }
}

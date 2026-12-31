/**
 * SOUQNAA — Seller Pending Balance & Reserve Reconciliation / Idempotent Recovery Script
 *
 * SAFETY:
 * - Default mode is strictly READ-ONLY (--dry-run).
 * - Never deletes or modifies historical SellerTransaction ledger entries.
 * - Never credits availableBalance for unverified pendingBalance drift.
 * - Recovery (--apply) requires BOTH --confirm-recovery AND --actor <adminId>.
 * - All recovery steps are atomic, row-locked, audited, and idempotent.
 *
 * Usage:
 *   npx ts-node src/scripts/reconcile_pending_and_reserves.ts
 *   npx ts-node src/scripts/reconcile_pending_and_reserves.ts --apply --confirm-recovery --actor <adminUserId>
 */

import dotenv from 'dotenv';
dotenv.config();

import { Prisma, TransactionType } from '@prisma/client';
import { prisma } from '../database/prisma';
import { TaxMath } from '../modules/tax/tax.math';
import { SellerReserveService } from '../modules/commission/seller-reserve.service';

export const ACTIVE_UNDELIVERED_STATUSES = new Set([
  'PENDING',
  'CONFIRMED',
  'PROCESSING',
  'READY_TO_SHIP',
  'SHIPPED',
  'CANCELLATION_REQUESTED',
]);

export interface SellerReconciliationReportRow {
  sellerId: string;
  storeName: string;
  dbAvailableBalance: number;
  ledgerNetExcludingLegacyPrepaidComm: number;
  legacyPrepaidCommissionRowsCount: number;
  legacyPrepaidCommissionTotal: number;
  availableBalanceDrift: number;
  dbPendingBalance: number;
  expectedPendingFromActiveOrders: number;
  pendingBalanceDrift: number;
  activeUndeliveredOrders: Array<{
    id: string;
    orderNumber: string;
    status: string;
    paymentMethod: string;
    sellerPayout: number;
  }>;
  uncreditedDeliveredPrepaidOrders: Array<{
    id: string;
    orderNumber: string;
    deliveredAt: string | null;
    paymentMethod: string;
    paymentStatus: string | null;
    sellerPayout: number;
    hasOpenDispute: boolean;
    hasCompletedRefund: boolean;
  }>;
  dbProfileReservedBalance: number;
  sumActiveReserves: number;
  reservedBalanceDrift: number;
  overdueReserves: Array<{
    id: string;
    amount: number;
    status: string;
    releaseEligibleAt: string;
    originatingSellerOrderId: string | null;
    blockedByOpenDispute: boolean;
  }>;
  openDebtsTotal: number;
  openDisputesCount: number;
}

export async function buildReadOnlyReconciliationReport(): Promise<{
  generatedAt: string;
  sellersChecked: number;
  sellersWithPendingDrift: number;
  sellersWithUncreditedDeliveredPrepaid: number;
  totalOverdueReserves: number;
  rows: SellerReconciliationReportRow[];
}> {
  const now = new Date();
  const sellers = await prisma.seller.findMany({
    include: {
      stores: { select: { name: true }, take: 1 },
      balance: { include: { transactions: true } },
      riskProfile: true,
      reserveAllocations: true,
      outstandings: { where: { status: { in: ['OPEN', 'PARTIALLY_PAID'] } } },
      disputes: { where: { status: { in: ['OPEN', 'UNDER_REVIEW'] } } },
      codObligations: { select: { sellerOrderId: true } },
      sellerOrders: {
        include: {
          order: {
            select: {
              orderNumber: true,
              payment: { select: { method: true, status: true } },
            },
          },
          settlementItems: { select: { id: true } },
          refundRequests: { select: { id: true, status: true } },
        },
      },
    },
  });

  const rows: SellerReconciliationReportRow[] = [];

  for (const seller of sellers) {
    const txs = seller.balance?.transactions || [];
    const creditRefIds = new Set(txs.filter((t) => t.type === 'CREDIT' && t.referenceId).map((t) => t.referenceId!));
    const codOrderIds = new Set((seller.codObligations || []).map((c) => c.sellerOrderId).filter(Boolean) as string[]);
    const prepaidOrderIds = new Set(
      seller.sellerOrders
        .filter((so) => so.order?.payment?.method && so.order.payment.method !== 'CASH_ON_DELIVERY')
        .map((so) => so.id)
    );

    let legacyPrepaidCommCount = 0;
    let legacyPrepaidCommTotalDec = new Prisma.Decimal(0);
    let ledgerNetDec = new Prisma.Decimal(0);

    for (const tx of txs) {
      if (tx.type === 'COMMISSION') {
        const isLegacyInformational =
          Boolean(tx.referenceId) &&
          prepaidOrderIds.has(tx.referenceId!) &&
          !codOrderIds.has(tx.referenceId!) &&
          creditRefIds.has(tx.referenceId!);
        if (isLegacyInformational) {
          legacyPrepaidCommCount++;
          legacyPrepaidCommTotalDec = TaxMath.addExact(legacyPrepaidCommTotalDec, tx.amount);
          continue;
        }
      }
      if (['CREDIT', 'REFUND', 'WITHDRAWAL', 'DEBIT', 'COMMISSION'].includes(tx.type)) {
        ledgerNetDec = TaxMath.addExact(ledgerNetDec, tx.amount);
      }
    }

    const dbAvailableDec = TaxMath.toDecimal(seller.balance?.availableBalance ?? 0);
    const dbPendingDec = TaxMath.toDecimal(seller.balance?.pendingBalance ?? 0);

    const activeUndelivered = seller.sellerOrders.filter((so) => ACTIVE_UNDELIVERED_STATUSES.has(so.status));
    const expectedPendingDec = activeUndelivered.reduce(
      (sum, so) => TaxMath.addExact(sum, so.sellerPayout ?? 0),
      new Prisma.Decimal(0)
    );

    const openDisputesCount = seller.disputes.length;
    const uncreditedDeliveredPrepaid = seller.sellerOrders.filter((so) => {
      if (so.status !== 'DELIVERED') return false;
      const method = so.order?.payment?.method;
      const payStatus = so.order?.payment?.status;
      if (!method || method === 'CASH_ON_DELIVERY') return false;
      if (payStatus !== 'PAID' && payStatus !== 'PARTIALLY_REFUNDED') return false;
      if (so.settlementItems.length > 0) return false;
      if (creditRefIds.has(so.id)) return false;
      if (txs.some((t) => t.type === 'REFUND' && t.referenceId === so.id)) return false;
      if (
        (so.refundRequests || []).some((r) =>
          ['SUBMITTED', 'UNDER_SELLER_REVIEW', 'ADMIN_REVIEW', 'APPROVED', 'FUNDING_PENDING', 'REFUND_PROCESSING', 'REFUND_COMPLETED'].includes(r.status)
        )
      ) {
        return false;
      }
      if (TaxMath.toDecimal(so.sellerPayout ?? 0).lte(0)) return false;
      return true;
    });

    const activeReserves = seller.reserveAllocations.filter((r) =>
      ['RESERVED', 'EXTENDED', 'DISPUTED'].includes(r.status)
    );
    const sumActiveReservesDec = activeReserves.reduce(
      (sum, r) => TaxMath.addExact(sum, r.amount ?? 0),
      new Prisma.Decimal(0)
    );
    const dbProfileReservedDec = TaxMath.toDecimal(seller.riskProfile?.totalReservedBalance ?? 0);

    const overdueReserves = activeReserves.filter((r) => r.releaseEligibleAt <= now);
    const openDebtsDec = seller.outstandings.reduce(
      (sum, o) => TaxMath.addExact(sum, o.remainingAmount ?? 0),
      new Prisma.Decimal(0)
    );

    rows.push({
      sellerId: seller.id,
      storeName: seller.stores[0]?.name || seller.id,
      dbAvailableBalance: TaxMath.toNumber(dbAvailableDec),
      ledgerNetExcludingLegacyPrepaidComm: TaxMath.toNumber(ledgerNetDec),
      legacyPrepaidCommissionRowsCount: legacyPrepaidCommCount,
      legacyPrepaidCommissionTotal: TaxMath.toNumber(legacyPrepaidCommTotalDec),
      availableBalanceDrift: TaxMath.toNumber(TaxMath.subtractExact(dbAvailableDec, ledgerNetDec)),
      dbPendingBalance: TaxMath.toNumber(dbPendingDec),
      expectedPendingFromActiveOrders: TaxMath.toNumber(expectedPendingDec),
      pendingBalanceDrift: TaxMath.toNumber(TaxMath.subtractExact(dbPendingDec, expectedPendingDec)),
      activeUndeliveredOrders: activeUndelivered.map((so) => ({
        id: so.id,
        orderNumber: so.order?.orderNumber || '',
        status: so.status,
        paymentMethod: so.order?.payment?.method || 'NONE',
        sellerPayout: TaxMath.toNumber(so.sellerPayout ?? 0),
      })),
      uncreditedDeliveredPrepaidOrders: uncreditedDeliveredPrepaid.map((so) => ({
        id: so.id,
        orderNumber: so.order?.orderNumber || '',
        deliveredAt: so.deliveredAt ? so.deliveredAt.toISOString() : null,
        paymentMethod: so.order?.payment?.method || 'NONE',
        paymentStatus: so.order?.payment?.status || null,
        sellerPayout: TaxMath.toNumber(so.sellerPayout ?? 0),
        hasOpenDispute: openDisputesCount > 0,
        hasCompletedRefund: (so.refundRequests || []).some((r) => r.status === 'REFUND_COMPLETED'),
      })),
      dbProfileReservedBalance: TaxMath.toNumber(dbProfileReservedDec),
      sumActiveReserves: TaxMath.toNumber(sumActiveReservesDec),
      reservedBalanceDrift: TaxMath.toNumber(TaxMath.subtractExact(dbProfileReservedDec, sumActiveReservesDec)),
      overdueReserves: overdueReserves.map((r) => ({
        id: r.id,
        amount: TaxMath.toNumber(r.amount),
        status: r.status,
        releaseEligibleAt: r.releaseEligibleAt.toISOString(),
        originatingSellerOrderId: r.originatingSellerOrderId,
        blockedByOpenDispute: openDisputesCount > 0,
      })),
      openDebtsTotal: TaxMath.toNumber(openDebtsDec),
      openDisputesCount,
    });
  }

  return {
    generatedAt: now.toISOString(),
    sellersChecked: rows.length,
    sellersWithPendingDrift: rows.filter((r) => Math.abs(r.pendingBalanceDrift) > 0.05).length,
    sellersWithUncreditedDeliveredPrepaid: rows.filter((r) => r.uncreditedDeliveredPrepaidOrders.length > 0).length,
    totalOverdueReserves: rows.reduce((s, r) => s + r.overdueReserves.length, 0),
    rows,
  };
}

export async function applyIdempotentRecovery(
  actorId: string,
  options?: {
    sellerId?: string;
    includePrepaidCredits?: boolean;
    includeReserves?: boolean;
  }
): Promise<{
  pendingBalancesReconciled: number;
  prepaidOrdersCredited: number;
  reservesProcessed: number;
  reservesReleasedAmount: number;
}> {
  if (!actorId || !actorId.trim()) {
    throw new Error('Recovery requires a non-empty --actor <adminUserId>');
  }
  if (options?.sellerId && options?.includeReserves) {
    throw new Error('Refusing --include-reserves with --seller: reserve release runs globally across all sellers.');
  }

  // Verify actor exists in User table so AuditLog.userId FK is always authoritative and immutable
  const actorUser = await prisma.user.findUnique({
    where: { id: actorId },
    select: { id: true, role: true },
  });
  if (!actorUser) {
    throw new Error(`Recovery actor user not found: ${actorId}`);
  }

  const report = await buildReadOnlyReconciliationReport();
  const targetRows = options?.sellerId
    ? report.rows.filter((r) => r.sellerId === options.sellerId)
    : report.rows;
  let pendingBalancesReconciled = 0;
  let prepaidOrdersCredited = 0;

  for (const row of targetRows) {
    // 1. Credit verified uncredited delivered prepaid orders ONLY when explicitly opted in
    if (options?.includePrepaidCredits) {
      for (const ord of row.uncreditedDeliveredPrepaidOrders) {
      if (ord.hasOpenDispute || ord.hasCompletedRefund) {
        continue;
      }
      if (ord.paymentStatus !== 'PAID' && ord.paymentStatus !== 'PARTIALLY_REFUNDED') {
        continue;
      }

      await prisma.$transaction(async (tx) => {
        const idempotencyKey = `seller-order:payout:${ord.id}`;
        const existingTx = await tx.sellerTransaction.findUnique({ where: { idempotencyKey } });
        if (existingTx) return;

        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "SellerBalance" WHERE "sellerId" = ${row.sellerId} FOR UPDATE
        `;
        if (!lockedRows?.length) return;

        const so = await tx.sellerOrder.findUnique({
          where: { id: ord.id },
          include: {
            order: { select: { orderNumber: true, payment: { select: { method: true, status: true, paidAt: true } } } },
            settlementItems: true,
            refundRequests: { select: { id: true, status: true } },
          },
        });
        if (!so || so.status !== 'DELIVERED' || so.settlementItems.length > 0) return;
        if (!so.order?.payment?.method || so.order.payment.method === 'CASH_ON_DELIVERY') return;
        if (!so.order.payment.paidAt || !['PAID', 'PARTIALLY_REFUNDED'].includes(so.order.payment.status)) return;
        if (
          (so.refundRequests || []).some((r) =>
            ['SUBMITTED', 'UNDER_SELLER_REVIEW', 'ADMIN_REVIEW', 'APPROVED', 'FUNDING_PENDING', 'REFUND_PROCESSING', 'REFUND_COMPLETED'].includes(r.status)
          )
        ) {
          return;
        }
        const priorRefundTx = await tx.sellerTransaction.findFirst({
          where: { sellerBalanceId: lockedRows[0].id, type: TransactionType.REFUND, referenceId: so.id },
          select: { id: true },
        });
        if (priorRefundTx) return;

        const payout = TaxMath.toDecimal(so.sellerPayout ?? 0);
        if (payout.lte(0)) return;

        const policy = await SellerReserveService.resolveEffectiveReservePolicy(tx, row.sellerId);
        const reserveAmount =
          policy.enabled && policy.reservePercentage > 0
            ? TaxMath.multiply(payout, policy.reservePercentage)
            : 0;
        const liquidPayout = TaxMath.subtract(payout, reserveAmount);

        if (reserveAmount > 0) {
          await SellerReserveService.allocateReserveFromDeliveredOrder(tx, {
            sellerId: row.sellerId,
            sellerOrderId: so.id,
            orderNumber: so.order.orderNumber,
            payoutAmount: TaxMath.toNumber(payout),
            reserveAmount,
            reservePercentage: policy.reservePercentage,
            holdingDays: policy.holdingDays,
          });
        }

        if (liquidPayout > 0) {
          await tx.sellerBalance.update({
            where: { id: lockedRows[0].id },
            data: { availableBalance: { increment: liquidPayout } },
          });
          await tx.sellerTransaction.create({
            data: {
              sellerBalanceId: lockedRows[0].id,
              amount: liquidPayout,
              type: TransactionType.CREDIT,
              referenceId: so.id,
              idempotencyKey,
              description: `تسوية استردادية للطلب المسلّم المدفوع مسبقاً #${so.order.orderNumber}`,
            },
          });
          prepaidOrdersCredited++;
        }

        await tx.auditLog.create({
          data: {
            userId: actorId,
            action: 'HISTORICAL_PREPAID_PAYOUT_RECOVERED',
            resource: 'finance',
            details: JSON.stringify({
              idempotencyKey,
              sellerId: row.sellerId,
              sellerOrderId: so.id,
              orderNumber: so.order.orderNumber,
              payout: TaxMath.toNumber(payout),
              reserveAmount,
              liquidPayout,
              timestamp: new Date().toISOString(),
            }),
          },
        });
      });
      }
    }

    // 2. Reconcile pendingBalance ONLY to exact active undelivered orders (never touches availableBalance)
    if (Math.abs(row.pendingBalanceDrift) > 0.05) {
      await prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "SellerBalance" WHERE "sellerId" = ${row.sellerId} FOR UPDATE
        `;
        if (!lockedRows?.length) return;

        const freshBal = await tx.sellerBalance.findUnique({ where: { id: lockedRows[0].id } });
        if (!freshBal) return;

        const activeOrders = await tx.sellerOrder.findMany({
          where: {
            sellerId: row.sellerId,
            status: { in: Array.from(ACTIVE_UNDELIVERED_STATUSES) as any },
          },
          select: { id: true, sellerPayout: true },
        });
        const expectedPending = activeOrders.reduce(
          (sum, so) => TaxMath.addExact(sum, so.sellerPayout ?? 0),
          new Prisma.Decimal(0)
        );
        const currentPending = TaxMath.toDecimal(freshBal.pendingBalance);
        if (TaxMath.subtractExact(currentPending, expectedPending).abs().lte(0.05)) return;

        // Snapshot-drift guard: reject if live pendingBalance or active orders changed since read-only snapshot
        const snapshotPending = TaxMath.toDecimal(row.dbPendingBalance);
        const snapshotExpected = TaxMath.toDecimal(row.expectedPendingFromActiveOrders);
        if (
          TaxMath.subtractExact(currentPending, snapshotPending).abs().gt(0.01) ||
          TaxMath.subtractExact(expectedPending, snapshotExpected).abs().gt(0.01)
        ) {
          throw new Error(
            `STALE_RECONCILIATION_SNAPSHOT for seller ${row.sellerId}: live (${currentPending.toFixed(2)} -> ${expectedPending.toFixed(2)}) diverged from snapshot (${snapshotPending.toFixed(2)} -> ${snapshotExpected.toFixed(2)}). Re-run dry-run before applying.`
          );
        }

        await tx.sellerBalance.update({
          where: { id: freshBal.id },
          data: { pendingBalance: expectedPending },
        });

        const recoveryKey = `pending-reconcile:${row.sellerId}:${currentPending.toFixed(2)}->${expectedPending.toFixed(2)}`;
        await tx.auditLog.create({
          data: {
            userId: actorId,
            action: 'SELLER_PENDING_BALANCE_RECONCILED',
            resource: 'finance',
            details: JSON.stringify({
              idempotencyKey: recoveryKey,
              sellerId: row.sellerId,
              previousPendingBalance: TaxMath.toNumber(currentPending),
              reconciledPendingBalance: TaxMath.toNumber(expectedPending),
              drift: TaxMath.toNumber(TaxMath.subtractExact(currentPending, expectedPending)),
              activeOrderIds: activeOrders.map((o) => o.id),
              reason: 'Idempotent reconciliation to match verified active undelivered SellerOrders',
              timestamp: new Date().toISOString(),
            }),
          },
        });
        pendingBalancesReconciled++;
      });
    }
  }

  // 3. Process eligible mature reserves ONLY when explicitly opted in (and never with --seller scoping)
  const reserveResult = options?.includeReserves
    ? await SellerReserveService.processEligibleReserveReleases(actorId)
    : { processedCount: 0, releasedAmount: 0 };

  return {
    pendingBalancesReconciled,
    prepaidOrdersCredited,
    reservesProcessed: reserveResult.processedCount,
    reservesReleasedAmount: reserveResult.releasedAmount,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const confirmed = args.includes('--confirm-recovery');
  const includePrepaidCredits = args.includes('--include-prepaid-credits');
  const includeReserves = args.includes('--include-reserves');
  const actorIdx = args.indexOf('--actor');
  const actorId = actorIdx >= 0 ? (args[actorIdx + 1] || '').trim() : '';
  const sellerIdx = args.indexOf('--seller');
  const sellerId = sellerIdx >= 0 ? (args[sellerIdx + 1] || '').trim() : undefined;

  if (!apply) {
    const report = await buildReadOnlyReconciliationReport();
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (!confirmed || !actorId) {
    console.error('Refusing to mutate balances: --apply requires BOTH --confirm-recovery AND --actor <adminUserId>');
    process.exitCode = 1;
    return;
  }

  const result = await applyIdempotentRecovery(actorId, {
    sellerId,
    includePrepaidCredits,
    includeReserves,
  });
  console.log(JSON.stringify({ mode: 'APPLY', result }, null, 2));
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error('[reconcile_pending_and_reserves] Error:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}

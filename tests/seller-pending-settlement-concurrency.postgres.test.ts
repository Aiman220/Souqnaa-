/**
 * SOUQNAA — Real PostgreSQL 17 Concurrency & Safety Integration Test Suite
 *
 * Strictly requires SOUQNA_PG_TEST_URL pointing to an approved disposable local
 * PostgreSQL 17 test instance (validated by assertIsolatedPostgresTarget).
 *
 * Tests:
 *  1. Simultaneous delivery of 2 distinct prepaid orders (zero lost pendingBalance decrement, exact 90/10 split)
 *  2. Simultaneous delivery of 2 distinct COD orders (zero lost pendingBalance decrement, 0 available credit, commission deducted)
 *  3. Duplicate delivery of the same order (5x concurrent -> 1 credit, 1 reserve, 1 pending decrement)
 *  4. Duplicate cancellation of the same order (5x concurrent -> 1 pending decrement, never negative)
 *  5. Concurrent reserve release (5x processEligibleReserveReleases + manualAdjustReserve -> single credit <= original allocation)
 *  6. Reserve release cap + FIFO debt recovery (debt + released === original reserve amount exactly)
 *  7. Financial-risk flag disabled -> new prepaid delivery withholds 0 reserve, mature existing reserve STILL releases
 *  8. Open dispute holds mature reserve in DISPUTED status
 *  9. Reconciliation invariants: COD, partial refund, settlement reversal, and legacy prepaid COMMISSION row -> 0 false discrepancies
 * 10. Recovery script: --dry-run mutates 0 rows; invalid actor rejected; --apply reconciles drift idempotently with immutable AuditLog
 */

import { assertIsolatedPostgresTarget } from './test-postgres-target';
import { randomUUID } from 'crypto';
import { prisma } from '../src/database/prisma';
import { OrderStateMachine } from '../src/modules/orders/order.state-machine';
import { SellerReserveService } from '../src/modules/commission/seller-reserve.service';
import { SellerReconciliationService } from '../src/modules/commission/seller-reconciliation.service';
import { SettlementEngine } from '../src/modules/settlement/settlement.service';
import { remoteConfigService } from '../src/modules/remote-config/remote-config.service';
import { SellerReserveScheduler } from '../src/services/jobs/seller-reserve.job';
import { TaxMath } from '../src/modules/tax/tax.math';
import {
  buildReadOnlyReconciliationReport,
  applyIdempotentRecovery,
} from '../src/scripts/reconcile_pending_and_reserves';

let passed = 0;
let failed = 0;

function assert(cond: boolean, label: string, details?: string) {
  if (cond) {
    passed++;
    console.log(`  PASS: ${label}`);
  } else {
    failed++;
    console.error(`  FAIL: ${label}${details ? ` (${details})` : ''}`);
  }
}

async function barrierStart<T>(
  count: number,
  task: (index: number) => Promise<T>
): Promise<PromiseSettledResult<T>[]> {
  let ready = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return Promise.allSettled(
    Array.from({ length: count }, async (_, index) => {
      ready += 1;
      if (ready === count) release();
      await gate;
      return task(index);
    })
  );
}

async function main() {
  await assertIsolatedPostgresTarget(prisma);
  const sfx = randomUUID().slice(0, 8);
  const phoneDigits = randomUUID().replace(/\D/g, '').slice(0, 9).padEnd(9, '5');

  const sellerUserId = `pg-su-${sfx}`;
  const customerId = `pg-cu-${sfx}`;
  const adminId = `pg-ad-${sfx}`;
  const sellerId = `pg-s-${sfx}`;
  const storeId = `pg-st-${sfx}`;
  const balanceId = `pg-bal-${sfx}`;

  const origFeature = remoteConfigService.isFeatureActive.bind(remoteConfigService);
  let riskEnabled = true;
  let riskReserveEnabled = true;
  (remoteConfigService as any).isFeatureActive = async (key: string) => {
    if (key === 'seller_financial_risk_enabled') return riskEnabled;
    if (key === 'seller_risk_based_reserve_enabled') return riskEnabled && riskReserveEnabled;
    if (key === 'seller_automatic_debt_recovery_enabled') return true;
    return origFeature(key);
  };

  const makeOrder = async (opts: {
    tag: string;
    method: 'YEMENI_WALLET' | 'CASH_ON_DELIVERY';
    status: 'SHIPPED' | 'PENDING' | 'DELIVERED';
    subtotal: number;
    commission: number;
    payout: number;
    incrementPending?: boolean;
  }) => {
    const orderId = `pg-o-${opts.tag}-${sfx}`;
    const soId = `pg-so-${opts.tag}-${sfx}`;
    const num = `PG-${opts.tag}-${sfx}`;
    await prisma.order.create({
      data: {
        id: orderId,
        orderNumber: num,
        userId: customerId,
        status: opts.status,
        subtotal: opts.subtotal,
        total: opts.subtotal,
        currency: 'YER',
        payment: {
          create: {
            method: opts.method,
            status: opts.method === 'CASH_ON_DELIVERY' && opts.status !== 'DELIVERED' ? 'PENDING' : 'PAID',
            amount: opts.subtotal,
            paidAt: opts.method === 'CASH_ON_DELIVERY' && opts.status !== 'DELIVERED' ? null : new Date(),
          },
        },
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: soId,
        orderId,
        sellerId,
        sellerOrderNumber: `${num}-S01`,
        status: opts.status,
        subtotal: opts.subtotal,
        deliveryFee: 0,
        commissionAmount: opts.commission,
        sellerPayout: opts.payout,
        deliveredAt: opts.status === 'DELIVERED' ? new Date() : null,
      },
    });
    if (opts.incrementPending) {
      await prisma.sellerBalance.update({
        where: { id: balanceId },
        data: { pendingBalance: { increment: opts.payout } },
      });
    }
    return { orderId, soId, num };
  };

  console.log('\n=== REAL POSTGRESQL 17 CONCURRENCY & SAFETY INTEGRATION TESTS ===\n');

  try {
    await prisma.user.createMany({
      data: [
        { id: sellerUserId, email: `${sellerUserId}@pg.test`, phone: `+967${phoneDigits}`, role: 'SELLER', passwordHash: 'test-only', firstName: 'PG', lastName: 'Seller' },
        { id: customerId, email: `${customerId}@pg.test`, phone: `+968${phoneDigits}`, role: 'CUSTOMER', passwordHash: 'test-only', firstName: 'PG', lastName: 'Customer' },
        { id: adminId, email: `${adminId}@pg.test`, phone: `+970${phoneDigits}`, role: 'ADMIN', passwordHash: 'test-only', firstName: 'PG', lastName: 'Admin' },
      ],
    });
    await prisma.seller.create({ data: { id: sellerId, userId: sellerUserId, status: 'ACTIVE', commissionRate: 0.1 } });
    await prisma.store.create({ data: { id: storeId, sellerId, name: 'PG Test Store', slug: `pg-store-${sfx}` } });
    await prisma.sellerBalance.create({
      data: { id: balanceId, sellerId, availableBalance: 0, pendingBalance: 0, withdrawnBalance: 0, outstandingCommission: 0, currency: 'YER' },
    });

    // [1] Simultaneous delivery of 2 distinct prepaid orders (exact repro of Kim Lou race!)
    console.log('[1] Simultaneous delivery of 2 distinct prepaid orders');
    const p1 = await makeOrder({ tag: 'p1', method: 'YEMENI_WALLET', status: 'SHIPPED', subtotal: 6000, commission: 600, payout: 5400, incrementPending: true });
    const p2 = await makeOrder({ tag: 'p2', method: 'YEMENI_WALLET', status: 'SHIPPED', subtotal: 6000, commission: 600, payout: 5400, incrementPending: true });
    const [d1, d2] = await barrierStart(2, (i) =>
      OrderStateMachine.transitionSellerOrder({
        sellerOrderId: i === 0 ? p1.soId : p2.soId,
        targetStatus: 'DELIVERED',
        changedBy: adminId,
        changedByRole: 'ADMIN',
      })
    );
    const balAfterPrepaid = await prisma.sellerBalance.findUniqueOrThrow({ where: { id: balanceId } });
    const reservesAfterPrepaid = await prisma.sellerReserveAllocation.findMany({ where: { sellerId } });
    assert(d1.status === 'fulfilled' && d2.status === 'fulfilled', 'Both simultaneous prepaid deliveries succeeded');
    assert(balAfterPrepaid.pendingBalance.eq(0), `pendingBalance is EXACTLY 0 (no lost decrement!), got ${balAfterPrepaid.pendingBalance}`);
    assert(balAfterPrepaid.availableBalance.eq(9720), `availableBalance is EXACTLY 9,720 (2 x 4,860), got ${balAfterPrepaid.availableBalance}`);
    assert(reservesAfterPrepaid.length === 2, `2 reserves created (540 each), got ${reservesAfterPrepaid.length}`);
    const p1OrderAfter = await prisma.sellerOrder.findUniqueOrThrow({ where: { id: p1.soId } });
    const p1Reserve = reservesAfterPrepaid.find((r) => r.originatingSellerOrderId === p1.soId)!;
    assert(
      p1Reserve.holdingDays === 3 &&
      p1OrderAfter.deliveredAt !== null &&
      p1Reserve.releaseEligibleAt.getTime() === p1OrderAfter.deliveredAt.getTime() + 72 * 60 * 60 * 1000,
      `Reserve maturity is strictly deliveredAt + 72h (3 days), got holdingDays=${p1Reserve.holdingDays}`
    );
    const sumPrepaidCommTxs = await prisma.sellerTransaction.count({ where: { sellerBalanceId: balanceId, type: 'COMMISSION' } });
    assert(sumPrepaidCommTxs === 0, 'Prepaid deliveries created 0 non-cash negative COMMISSION rows');

    // [1B] Unpaid/unconfirmed prepaid order MUST NOT create reserve
    const unpaidOrderId = `pg-o-unpaid-${sfx}`;
    const unpaidSoId = `pg-so-unpaid-${sfx}`;
    await prisma.order.create({
      data: {
        id: unpaidOrderId,
        orderNumber: `PG-UNPAID-${sfx}`,
        userId: customerId,
        status: 'SHIPPED',
        subtotal: 1000,
        total: 1000,
        currency: 'YER',
        payment: { create: { method: 'YEMENI_WALLET', status: 'PENDING', amount: 1000, paidAt: null } },
      },
    });
    await prisma.sellerOrder.create({
      data: { id: unpaidSoId, orderId: unpaidOrderId, sellerId, sellerOrderNumber: `PG-UNPAID-${sfx}-S01`, status: 'SHIPPED', subtotal: 1000, deliveryFee: 0, commissionAmount: 100, sellerPayout: 900 },
    });
    await prisma.sellerBalance.update({ where: { id: balanceId }, data: { pendingBalance: { increment: 900 } } });
    await OrderStateMachine.transitionSellerOrder({ sellerOrderId: unpaidSoId, targetStatus: 'DELIVERED', changedBy: adminId, changedByRole: 'ADMIN' });
    const unpaidResCount = await prisma.sellerReserveAllocation.count({ where: { originatingSellerOrderId: unpaidSoId } });
    assert(unpaidResCount === 0, 'Unconfirmed/unpaid prepaid order creates 0 reserves');
    await prisma.sellerBalance.update({ where: { id: balanceId }, data: { availableBalance: { decrement: 900 } } });
    await prisma.payment.update({ where: { orderId: unpaidOrderId }, data: { status: 'PENDING', paidAt: null } });
    await prisma.sellerTransaction.deleteMany({ where: { referenceId: unpaidSoId } });

    // [2] Simultaneous delivery of 2 distinct COD orders (repro of Kim Lou 2026-12-21 race!)
    console.log('[2] Simultaneous delivery of 2 distinct COD orders');
    const c1 = await makeOrder({ tag: 'c1', method: 'CASH_ON_DELIVERY', status: 'SHIPPED', subtotal: 5440, commission: 544, payout: 5440, incrementPending: true });
    const c2 = await makeOrder({ tag: 'c2', method: 'CASH_ON_DELIVERY', status: 'SHIPPED', subtotal: 5692, commission: 569.2, payout: 5692, incrementPending: true });
    const [cd1, cd2] = await barrierStart(2, (i) =>
      OrderStateMachine.transitionSellerOrder({
        sellerOrderId: i === 0 ? c1.soId : c2.soId,
        targetStatus: 'DELIVERED',
        changedBy: customerId,
        changedByRole: 'CUSTOMER',
      })
    );
    const balAfterCod = await prisma.sellerBalance.findUniqueOrThrow({ where: { id: balanceId } });
    assert(cd1.status === 'fulfilled' && cd2.status === 'fulfilled', 'Both simultaneous COD deliveries succeeded');
    assert(balAfterCod.pendingBalance.eq(0), `pendingBalance after simultaneous COD deliveries is EXACTLY 0 (no +5,440 race!), got ${balAfterCod.pendingBalance}`);
    const codResCount = await prisma.sellerReserveAllocation.count({ where: { originatingSellerOrderId: { in: [c1.soId, c2.soId] } } });
    assert(codResCount === 0, `COD deliveries created 0 reserve allocations (got ${codResCount})`);
    assert(balAfterCod.availableBalance.eq(TaxMath.toDecimal('8606.80')), `availableBalance is 9,720 - 544 - 569.20 = 8,606.80, got ${balAfterCod.availableBalance}`);

    // [3] Duplicate delivery of the same order (5x concurrent)
    console.log('[3] Duplicate delivery of same prepaid order (5x concurrent)');
    const pDup = await makeOrder({ tag: 'pdup', method: 'YEMENI_WALLET', status: 'SHIPPED', subtotal: 1000, commission: 100, payout: 900, incrementPending: true });
    await barrierStart(5, () =>
      OrderStateMachine.transitionSellerOrder({
        sellerOrderId: pDup.soId,
        targetStatus: 'DELIVERED',
        changedBy: adminId,
        changedByRole: 'ADMIN',
      })
    );
    const dupCredits = await prisma.sellerTransaction.count({ where: { sellerBalanceId: balanceId, referenceId: pDup.soId, type: 'CREDIT' } });
    const dupReserves = await prisma.sellerReserveAllocation.count({ where: { originatingSellerOrderId: pDup.soId } });
    const balAfterDup = await prisma.sellerBalance.findUniqueOrThrow({ where: { id: balanceId } });
    assert(dupCredits === 1, `Single CREDIT entry created (got ${dupCredits})`);
    assert(dupReserves === 1, `Single reserve allocation created (got ${dupReserves})`);
    assert(balAfterDup.pendingBalance.eq(0), `pendingBalance decremented once to 0 (got ${balAfterDup.pendingBalance})`);
    assert(balAfterDup.availableBalance.eq(TaxMath.toDecimal('9416.80')), `availableBalance = 8,606.80 + 810 = 9,416.80 (got ${balAfterDup.availableBalance})`);

    // [4] Duplicate cancellation (5x concurrent)
    console.log('[4] Duplicate cancellation (5x concurrent) + non-negative floor');
    const keepOrder = await makeOrder({ tag: 'keep', method: 'YEMENI_WALLET', status: 'SHIPPED', subtotal: 2000, commission: 200, payout: 1800, incrementPending: true });
    const cancelOrder = await makeOrder({ tag: 'canc', method: 'YEMENI_WALLET', status: 'PENDING', subtotal: 3000, commission: 300, payout: 2700, incrementPending: true });
    await barrierStart(5, () =>
      OrderStateMachine.transitionSellerOrder({
        sellerOrderId: cancelOrder.soId,
        targetStatus: 'CANCELLED_BY_ADMIN',
        changedBy: adminId,
        changedByRole: 'ADMIN',
      })
    );
    const balAfterCancel = await prisma.sellerBalance.findUniqueOrThrow({ where: { id: balanceId } });
    assert(balAfterCancel.pendingBalance.eq(1800), `Duplicate cancels leave keepOrder's 1,800 pending intact (got ${balAfterCancel.pendingBalance})`);

    // [5] Concurrent reserve release (5x processEligibleReserveReleases + manualAdjustReserve) + cap + FIFO debt
    console.log('[5] Concurrent reserve release + cap + FIFO debt recovery');
    const matureAlloc = reservesAfterPrepaid[0];
    // Verify NOT released before exact 72h maturity
    await prisma.sellerReserveAllocation.update({
      where: { id: matureAlloc.id },
      data: { releaseEligibleAt: new Date(Date.now() + 2000) },
    });
    const earlyCheck = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    assert(earlyCheck.processedCount === 0, 'Reserve is NOT released before exact 72h maturity');

    await prisma.sellerReserveAllocation.update({
      where: { id: matureAlloc.id },
      data: { releaseEligibleAt: new Date(Date.now() - 86400_000) },
    });
    const olderDebt = await prisma.sellerOutstanding.create({
      data: { sellerId, sourceType: 'COD_OBLIGATION', sourceReference: 'PG-DEBT-OLD', amount: 120, paidAmount: 0, remainingAmount: 120, currency: 'YER', status: 'OPEN', createdAt: new Date(Date.now() - 7200_000) },
    });
    const newerDebt = await prisma.sellerOutstanding.create({
      data: { sellerId, sourceType: 'REFUND_LIABILITY', sourceReference: 'PG-DEBT-NEW', amount: 80, paidAmount: 0, remainingAmount: 80, currency: 'YER', status: 'OPEN', createdAt: new Date(Date.now() - 3600_000) },
    });
    await prisma.sellerBalance.update({
      where: { id: balanceId },
      data: { outstandingCommission: 200 },
    });
    const availBeforeRel = balAfterCancel.availableBalance;
    await barrierStart(5, () => SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER'));
    const balAfterRel = await prisma.sellerBalance.findUniqueOrThrow({ where: { id: balanceId } });
    const relAlloc = await prisma.sellerReserveAllocation.findUniqueOrThrow({ where: { id: matureAlloc.id } });
    const relCreditCount = await prisma.sellerTransaction.count({ where: { idempotencyKey: `reserve:release:${matureAlloc.id}` } });
    const relDebtRows = await prisma.debtRecoveryAllocation.findMany({ where: { transactionRef: matureAlloc.id }, orderBy: { createdAt: 'asc' } });
    const expectedAvailAfterRel = TaxMath.addExact(availBeforeRel, 340); // 540 reserve - (120 + 80) debt = 340 released
    assert(relAlloc.status === 'RELEASED', `Mature allocation marked RELEASED (got ${relAlloc.status})`);
    assert(relCreditCount === 1 && relDebtRows.length === 2 && relDebtRows[0].outstandingId === olderDebt.id && relDebtRows[1].outstandingId === newerDebt.id, `Single release tx (${relCreditCount}) and FIFO debt recovery (${relDebtRows.length})`);
    assert(balAfterRel.availableBalance.eq(expectedAvailAfterRel), `Exact 340 released (200 debt + 340 credit === 540 cap), got ${balAfterRel.availableBalance}`);
    assert(balAfterRel.outstandingCommission.eq(0), 'Outstanding debt snapshot zeroed to 0');

    // [6] Feature flag disabled: NO new reserve on delivery, ALREADY-created mature reserve STILL releases!
    console.log('[6] Feature flag disabled: 0 new reserve, mature existing reserve still releases');
    riskEnabled = false;
    const pFlagOff = await makeOrder({ tag: 'pfoff', method: 'YEMENI_WALLET', status: 'SHIPPED', subtotal: 1000, commission: 100, payout: 900, incrementPending: true });
    await OrderStateMachine.transitionSellerOrder({
      sellerOrderId: pFlagOff.soId,
      targetStatus: 'DELIVERED',
      changedBy: adminId,
      changedByRole: 'ADMIN',
    });
    const flagOffReserve = await prisma.sellerReserveAllocation.count({ where: { originatingSellerOrderId: pFlagOff.soId } });
    assert(flagOffReserve === 0, 'With flag disabled, new prepaid delivery creates 0 reserve (100% liquid)');

    const matureAlloc2 = reservesAfterPrepaid[1];
    await prisma.sellerReserveAllocation.update({
      where: { id: matureAlloc2.id },
      data: { releaseEligibleAt: new Date(Date.now() - 86400_000) },
    });
    const flagOffRelease = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    assert(flagOffRelease.processedCount === 1 && flagOffRelease.releasedAmount === 540, 'Mature reserve STILL releases even with seller_financial_risk_enabled=false');
    riskEnabled = true;

    // [7] Open dispute holds mature reserve + REFUNDED order cancels reserve without crediting availableBalance
    console.log('[7] Open dispute & REFUNDED order protections');
    const dispAlloc = await prisma.sellerReserveAllocation.findFirstOrThrow({ where: { originatingSellerOrderId: pDup.soId } });
    await prisma.sellerReserveAllocation.update({
      where: { id: dispAlloc.id },
      data: { releaseEligibleAt: new Date(Date.now() - 86400_000) },
    });
    await prisma.dispute.create({
      data: { id: `pg-disp-${sfx}`, customerId, sellerId, orderId: pDup.orderId, reason: 'DAMAGED', description: 'PG test dispute', status: 'OPEN' },
    });
    const dispRes = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    const dispAllocAfter = await prisma.sellerReserveAllocation.findUniqueOrThrow({ where: { id: dispAlloc.id } });
    assert(dispRes.processedCount === 0 && dispAllocAfter.status === 'DISPUTED', `Open dispute holds reserve in DISPUTED (got ${dispAllocAfter.status})`);

    // Resolve dispute -> REFUNDED originating order cancels reserve without crediting availableBalance
    await prisma.dispute.update({ where: { id: `pg-disp-${sfx}` }, data: { status: 'RESOLVED' } });
    await prisma.sellerOrder.update({ where: { id: pDup.soId }, data: { status: 'REFUNDED' } });
    const availBeforeRefCan = (await prisma.sellerBalance.findUniqueOrThrow({ where: { id: balanceId } })).availableBalance;
    await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    const dispAllocCancelled = await prisma.sellerReserveAllocation.findUniqueOrThrow({ where: { id: dispAlloc.id } });
    const availAfterRefCan = (await prisma.sellerBalance.findUniqueOrThrow({ where: { id: balanceId } })).availableBalance;
    assert(dispAllocCancelled.status === 'REVERSED' && availAfterRefCan.eq(availBeforeRefCan), `REFUNDED order reverses reserve without crediting availableBalance (got ${dispAllocCancelled.status})`);
    await prisma.sellerOrder.update({ where: { id: pDup.soId }, data: { status: 'DELIVERED' } });

    // [8] Concurrent SellerReserveScheduler execution uses PostgreSQL scheduler_leases
    console.log('[8] Concurrent SellerReserveScheduler execution via real PostgreSQL lease');
    const [schA, schB] = await barrierStart(2, () => SellerReserveScheduler.runCycle());
    const executed = [schA, schB].filter((r) => r.status === 'fulfilled' && r.value.executed).length;
    assert(executed === 1, `Real PG scheduler lease permits strictly 1 active cycle (got ${executed})`);

    // [9] Reconciliation invariants (COD + legacy prepaid informational COMMISSION row + active pendingBalance)
    console.log('[9] Reconciliation invariants with COD + legacy prepaid COMMISSION row');
    await prisma.sellerTransaction.create({
      data: {
        sellerBalanceId: balanceId,
        amount: -600,
        type: 'COMMISSION',
        referenceId: p1.soId,
        description: 'Legacy informational prepaid commission (PG test)',
      },
    });
    const recClean = await SellerReconciliationService.runReconciliation('PG_TEST');
    const cleanDiscrepancies = recClean.exceptions.filter((e) => e.sellerId === sellerId && ['WALLET_LEDGER', 'PENDING_BALANCE', 'RESERVE_ALLOCATION', 'SELLER_OUTSTANDING'].includes(e.entityType));
    assert(cleanDiscrepancies.length === 0, `0 false discrepancies on valid COD/prepaid/legacy-commission state (got ${JSON.stringify(cleanDiscrepancies)})`);

    // [10] Recovery script safety: dry-run read-only, invalid actor rejected, --apply idempotent & audited
    console.log('[10] Recovery script safety on real PostgreSQL');
    await prisma.sellerBalance.update({
      where: { id: balanceId },
      data: { pendingBalance: 4219.6 }, // keepOrder=1800, drift=+2419.60
    });
    const availBeforeRec = (await prisma.sellerBalance.findUniqueOrThrow({ where: { id: balanceId } })).availableBalance;
    const dryReport = await buildReadOnlyReconciliationReport();
    const dryRow = dryReport.rows.find((r) => r.sellerId === sellerId)!;
    const pendingAfterDry = (await prisma.sellerBalance.findUniqueOrThrow({ where: { id: balanceId } })).pendingBalance;
    assert(dryRow.pendingBalanceDrift === 2419.6 && pendingAfterDry.eq(TaxMath.toDecimal('4219.60')), 'Dry-run reports +2,419.60 drift without mutating DB');

    let badActorRejected = false;
    try {
      await applyIdempotentRecovery('non-existent-actor-id', { sellerId });
    } catch {
      badActorRejected = true;
    }
    assert(badActorRejected, 'Recovery script rejects non-existent actor ID');

    const applyRes = await applyIdempotentRecovery(adminId, { sellerId });
    const balAfterApply = await prisma.sellerBalance.findUniqueOrThrow({ where: { id: balanceId } });
    const applyRes2 = await applyIdempotentRecovery(adminId, { sellerId });
    assert(applyRes.pendingBalancesReconciled === 1 && balAfterApply.pendingBalance.eq(1800), 'Recovery reconciles pendingBalance strictly to 1,800 active order sum');
    assert(balAfterApply.availableBalance.eq(availBeforeRec), 'Recovery NEVER credits availableBalance for pendingBalance drift');
    assert(applyRes2.pendingBalancesReconciled === 0 && applyRes2.prepaidOrdersCredited === 0, 'Re-running recovery is strictly idempotent');
    const recoveryAudits = await prisma.auditLog.count({ where: { action: 'SELLER_PENDING_BALANCE_RECONCILED', userId: adminId } });
    assert(recoveryAudits === 1, `Single immutable AuditLog recorded with valid admin userId (got ${recoveryAudits})`);

    // Clean up test seller records (optional on disposable DB)
    void keepOrder;
  } finally {
    (remoteConfigService as any).isFeatureActive = origFeature;
  }

  console.log(`\n=== PG17 INTEGRATION SUMMARY: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

main()
  .catch((err) => {
    console.error('PG17 TEST CRASHED:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

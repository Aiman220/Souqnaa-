import { assertIsolatedPostgresTarget } from './test-postgres-target';
import { randomUUID } from 'crypto';
import { prisma } from '../src/database/prisma';
import { SettlementEngine } from '../src/modules/settlement/settlement.service';
import { SellerReserveService } from '../src/modules/commission/seller-reserve.service';
import { remoteConfigService } from '../src/modules/remote-config/remote-config.service';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`PASS: ${message}`);
}

async function barrierStart<T>(count: number, task: (index: number) => Promise<T>): Promise<PromiseSettledResult<T>[]> {
  let ready = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return Promise.allSettled(Array.from({ length: count }, async (_, index) => {
    ready += 1;
    if (ready === count) release();
    await gate;
    return task(index);
  }));
}

async function run(): Promise<void> {
  await assertIsolatedPostgresTarget(prisma);
  const suffix = randomUUID();
  const sellerUserId = `phase4-seller-user-${suffix}`;
  const customerId = `phase4-customer-${suffix}`;
  const adminId = `phase4-admin-${suffix}`;
  const sellerId = `phase4-seller-${suffix}`;
  const orderId = `phase4-order-${suffix}`;
  const sellerOrderId = `phase4-seller-order-${suffix}`;
  const settlementId: { value?: string } = {};
  const originalFeatureCheck = remoteConfigService.isFeatureActive.bind(remoteConfigService);
  remoteConfigService.isFeatureActive = async (key: string) => {
    if (key === 'seller_automatic_debt_recovery_enabled') return true;
    if (key === 'seller_risk_based_reserve_enabled') return false;
    return originalFeatureCheck(key);
  };

  try {
    const phones = suffix.replace(/\D/g, '').slice(0, 9).padEnd(9, '1');
    await prisma.user.createMany({
      data: [
        { id: sellerUserId, email: `${sellerUserId}@phase4.test`, phone: `+967${phones}`, role: 'SELLER', passwordHash: 'phase4-test-only', firstName: 'Phase4', lastName: 'Seller' },
        { id: customerId, email: `${customerId}@phase4.test`, phone: `+968${phones}`, role: 'CUSTOMER', passwordHash: 'phase4-test-only', firstName: 'Phase4', lastName: 'Customer' },
        { id: adminId, email: `${adminId}@phase4.test`, phone: `+970${phones}`, role: 'ADMIN', passwordHash: 'phase4-test-only', firstName: 'Phase4', lastName: 'Admin' },
      ],
    });
    await prisma.seller.create({ data: { id: sellerId, userId: sellerUserId, status: 'ACTIVE', commissionRate: 0.1 } });
    await prisma.store.create({ data: { id: `phase4-store-${suffix}`, sellerId, name: 'Phase 4 Test Store', slug: `phase4-${suffix}` } });
    await prisma.sellerBalance.create({ data: { id: `phase4-balance-${suffix}`, sellerId, availableBalance: 0, outstandingCommission: 1000, currency: 'YER' } });
    await prisma.order.create({
      data: { id: orderId, orderNumber: `P4-${suffix}`, userId: customerId, status: 'DELIVERED', subtotal: 10000, total: 10000, currency: 'YER' },
    });
    await prisma.sellerOrder.create({
      data: { id: sellerOrderId, orderId, sellerId, sellerOrderNumber: `P4-SO-${suffix}`, status: 'DELIVERED', subtotal: 10000, deliveryFee: 0, commissionAmount: 1000, sellerPayout: 9000 },
    });
    const debt = await prisma.sellerOutstanding.create({
      data: { sellerId, sourceType: 'REFUND_LIABILITY', sourceReference: orderId, amount: 1000, paidAmount: 0, remainingAmount: 1000, currency: 'YER', status: 'OPEN' },
    });

    const settlement = await SettlementEngine.createSettlement({
      sellerId,
      periodStart: new Date(Date.now() - 86400000),
      periodEnd: new Date(Date.now() + 86400000),
      orderIds: [sellerOrderId],
    });
    settlementId.value = settlement.id;
    await SettlementEngine.transitionStatus({ settlementId: settlement.id, targetStatus: 'PROCESSING' as any });

    const completions = await barrierStart(5, () => SettlementEngine.transitionStatus({
      settlementId: settlement.id,
      targetStatus: 'COMPLETED' as any,
    }));
    const completionSuccesses = completions.filter((attempt) => attempt.status === 'fulfilled').length;
    const persistedSettlement = await prisma.settlement.findUniqueOrThrow({ where: { id: settlement.id } });
    const persistedBalance = await prisma.sellerBalance.findUniqueOrThrow({ where: { sellerId } });
    const payoutEntries = await prisma.sellerTransaction.findMany({ where: { settlementId: settlement.id, type: 'CREDIT' } });
    const debtEntries = await prisma.debtRecoveryAllocation.findMany({ where: { settlementId: settlement.id } });
    const recoveredDebt = await prisma.sellerOutstanding.findUniqueOrThrow({ where: { id: debt.id } });
    assert(completionSuccesses === 1, 'Five simultaneous settlement completions allow one state transition');
    assert(persistedSettlement.status === 'COMPLETED' && persistedBalance.availableBalance === 8000, 'Persisted settlement and wallet reflect the single 8,000 YER payout');
    assert(payoutEntries.length === 1 && payoutEntries[0].amount === 8000, 'One payout ledger entry persists');
    assert(debtEntries.length === 1 && debtEntries[0].amount === 1000, 'Debt recovery is recorded exactly once');
    assert(recoveredDebt.status === 'PAID' && recoveredDebt.remainingAmount === 0 && persistedBalance.outstandingCommission === 0, 'Persisted debt and liability snapshot close together');
    await SettlementEngine.transitionStatus({ settlementId: settlement.id, targetStatus: 'COMPLETED' as any }).then(
      () => { throw new Error('Completed settlement replay unexpectedly succeeded'); },
      () => undefined,
    );
    assert((await prisma.sellerTransaction.count({ where: { settlementId: settlement.id, type: 'CREDIT' } })) === 1, 'Settlement retry after commit creates no second payout');

    // Same seller order is a single reserve source. Distinct simultaneous
    // requests must be stopped by the unique originating-order/idempotency keys.
    const allocationAttempts = await barrierStart(5, (index) => prisma.$transaction((tx) =>
      SellerReserveService.allocateReserveFromDeliveredOrder(tx, {
        sellerId,
        sellerOrderId,
        orderNumber: `P4-SO-${suffix}`,
        payoutAmount: 100,
        reserveAmount: 10,
        reservePercentage: 0.1,
        currency: 'YER',
      }),
    ));
    const allocations = await prisma.sellerReserveAllocation.findMany({ where: { originatingSellerOrderId: sellerOrderId } });
    const riskProfile = await prisma.sellerRiskProfile.findUniqueOrThrow({ where: { sellerId } });
    assert(allocationAttempts.some((attempt) => attempt.status === 'fulfilled'), 'At least one simultaneous reserve allocation request completes');
    assert(allocations.length === 1 && allocations[0].amount === 10, 'Concurrent reserve allocation creates one source-linked allocation');
    assert(riskProfile.totalReservedBalance === 10, 'Reserved-balance snapshot increments once');

    const releaseAttempts = await barrierStart(5, (index) => SellerReserveService.manualAdjustReserve(adminId, {
      allocationId: allocations[0].id,
      action: 'RELEASE',
      reason: `Phase 4 concurrent reserve release ${index}`,
    }));
    const successfulReleases = releaseAttempts.filter((attempt) => attempt.status === 'fulfilled').length;
    const releasedAllocation = await prisma.sellerReserveAllocation.findUniqueOrThrow({ where: { id: allocations[0].id } });
    const releaseTransactions = await prisma.sellerTransaction.findMany({ where: { sellerBalanceId: persistedBalance.id, referenceId: allocations[0].id, idempotencyKey: `reserve:release:${allocations[0].id}` } });
    const afterReleaseBalance = await prisma.sellerBalance.findUniqueOrThrow({ where: { sellerId } });
    const afterReleaseRisk = await prisma.sellerRiskProfile.findUniqueOrThrow({ where: { sellerId } });
    assert(successfulReleases === 1, 'Five simultaneous reserve releases permit one state transition');
    assert(releasedAllocation.status === 'RELEASED' && releaseTransactions.length === 1 && releaseTransactions[0].amount === 10, 'One persisted release credit is source-linked and idempotent');
    assert(afterReleaseBalance.availableBalance === 8010 && afterReleaseRisk.totalReservedBalance === 0, 'Persisted wallet and reserve snapshots reconcile after release');
    console.log(`Settlement: ${completionSuccesses}/5 succeeded. Reserve allocation requests: ${allocationAttempts.filter((attempt) => attempt.status === 'fulfilled').length}/5 returned; one row persisted. Reserve release: ${successfulReleases}/5 succeeded.`);
  } finally {
    await prisma.sellerTransaction.deleteMany({ where: { sellerBalance: { sellerId } } });
    await prisma.sellerReserveAllocation.deleteMany({ where: { sellerId } });
    await prisma.debtRecoveryAllocation.deleteMany({ where: { sellerId } });
    await prisma.sellerOutstanding.deleteMany({ where: { sellerId } });
    await prisma.settlementItem.deleteMany({ where: { settlementId: settlementId.value } });
    await prisma.settlement.deleteMany({ where: { sellerId } });
    await prisma.sellerBalance.deleteMany({ where: { sellerId } });
    await prisma.sellerRiskProfile.deleteMany({ where: { sellerId } });
    await prisma.financialRestriction.deleteMany({ where: { sellerId } });
    await prisma.sellerOrder.deleteMany({ where: { id: sellerOrderId } });
    await prisma.order.deleteMany({ where: { id: orderId } });
    await prisma.store.deleteMany({ where: { sellerId } });
    await prisma.seller.deleteMany({ where: { id: sellerId } });
    await prisma.user.deleteMany({ where: { id: { in: [sellerUserId, customerId, adminId] } } });
    await prisma.$disconnect();
  }
}

run().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});

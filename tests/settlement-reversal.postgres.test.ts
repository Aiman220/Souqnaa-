import { assertIsolatedPostgresTarget } from './test-postgres-target';
import { prisma } from '../src/database/prisma';
import { SettlementEngine } from '../src/modules/settlement/settlement.service';
import { randomUUID } from 'crypto';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`  PASS: ${message}`);
}

async function createFixture(options: {
  availableBalance?: number;
  maxExposureLimit?: number;
  reserveStatus?: 'RESERVED' | 'RELEASED';
  includeDebt?: boolean;
  withdrawalAmount?: number;
} = {}) {
  const id = () => randomUUID();
  const userId = id();
  const sellerId = id();
  const balanceId = id();
  const settlementId = id();
  const settlementNumber = `TEST-REV-${id()}`;
  const debtId = options.includeDebt === false ? undefined : id();
  const reserveId = options.reserveStatus ? id() : undefined;

  await prisma.user.create({
    data: {
      id: userId,
      email: `${userId}@phase2.test`,
      passwordHash: 'test-only-not-a-credential',
      firstName: 'Phase2',
      lastName: 'Reversal',
      role: 'SELLER',
    },
  });
  await prisma.seller.create({ data: { id: sellerId, userId } });
  await prisma.sellerBalance.create({
    data: {
      id: balanceId,
      sellerId,
      availableBalance: options.availableBalance ?? 40,
      outstandingCommission: options.includeDebt === false ? 0 : 30,
    },
  });
  await prisma.sellerRiskProfile.create({
    data: {
      sellerId,
      maxExposureLimit: options.maxExposureLimit ?? 1000,
      totalReservedBalance: options.reserveStatus ? 10 : 0,
    },
  });
  await prisma.settlement.create({
    data: {
      id: settlementId,
      settlementNumber,
      sellerId,
      periodStart: new Date('2026-11-01T00:00:00.000Z'),
      periodEnd: new Date('2026-11-30T23:59:59.000Z'),
      status: 'COMPLETED',
      currency: 'YER',
      grossSales: 100,
      netSettlementAmount: 100,
      reserveAmount: options.reserveStatus ? 10 : 0,
      debtRecoveredAmount: options.includeDebt === false ? 0 : 20,
      payableSettlementAmount: options.includeDebt === false ? 50 : 70,
      processedAt: new Date(),
    },
  });
  const payoutAmount = options.includeDebt === false ? 50 : 70;
  await prisma.sellerTransaction.create({
    data: {
      sellerBalanceId: balanceId,
      settlementId,
      amount: payoutAmount,
      type: 'CREDIT',
      referenceId: settlementId,
      idempotencyKey: `settlement:payout:${settlementId}`,
      description: 'Test fixture original payout',
    },
  });

  if (options.withdrawalAmount !== undefined) {
    const withdrawalId = id();
    const createdAt = new Date(Date.now() + 1000);
    await prisma.withdrawal.create({
      data: {
        id: withdrawalId,
        sellerId,
        amount: options.withdrawalAmount,
        currency: 'YER',
        status: 'COMPLETED',
        createdAt,
        completedAt: createdAt,
      },
    });
    await prisma.sellerTransaction.create({
      data: {
        sellerBalanceId: balanceId,
        amount: -options.withdrawalAmount,
        type: 'WITHDRAWAL',
        referenceId: withdrawalId,
        idempotencyKey: `withdrawal:request:${withdrawalId}`,
        description: 'Test fixture completed seller withdrawal',
        createdAt,
      },
    });
  }

  if (debtId) {
    await prisma.sellerOutstanding.create({
      data: {
        id: debtId,
        sellerId,
        sourceType: 'ORDER_COMMISSION',
        sourceReference: `${settlementId}-debt`,
        amount: 50,
        paidAmount: 20,
        remainingAmount: 30,
        status: 'PARTIALLY_PAID',
      },
    });
    await prisma.debtRecoveryAllocation.create({
      data: {
        sellerId,
        settlementId,
        outstandingId: debtId,
        amount: 20,
        currency: 'YER',
        recoveredFrom: 'SETTLEMENT',
        transactionRef: settlementNumber,
        idempotencyKey: `settlement:debt:${settlementId}:${debtId}`,
      },
    });
    await prisma.sellerTransaction.create({
      data: {
        sellerBalanceId: balanceId,
        settlementId,
        amount: 20,
        type: 'OUTSTANDING_PAYMENT',
        referenceId: settlementId,
        idempotencyKey: `settlement:debt:${settlementId}:${debtId}`,
        description: 'Test fixture original debt recovery',
      },
    });
  }

  if (reserveId) {
    await prisma.sellerReserveAllocation.create({
      data: {
        id: reserveId,
        sellerId,
        settlementId,
        amount: 10,
        currency: 'YER',
        reservePercentage: 0.1,
        releaseEligibleAt: new Date('2027-01-01T00:00:00.000Z'),
        status: options.reserveStatus,
        idempotencyKey: `reserve:settlement:${settlementId}`,
      },
    });
  }

  return { userId, sellerId, balanceId, settlementId, settlementNumber, debtId, reserveId };
}

async function cleanupFixture(fixture: Awaited<ReturnType<typeof createFixture>>): Promise<void> {
  await prisma.settlementItem.deleteMany({ where: { settlementId: fixture.settlementId } });
  await prisma.sellerTransaction.deleteMany({ where: { sellerBalanceId: fixture.balanceId } });
  await prisma.sellerReserveAllocation.deleteMany({ where: { sellerId: fixture.sellerId } });
  await prisma.debtRecoveryAllocation.deleteMany({ where: { sellerId: fixture.sellerId } });
  await prisma.sellerOutstanding.deleteMany({ where: { sellerId: fixture.sellerId } });
  await prisma.settlementReversal.deleteMany({ where: { sellerId: fixture.sellerId } });
  await prisma.settlement.deleteMany({ where: { id: fixture.settlementId } });
  await prisma.sellerBalance.deleteMany({ where: { id: fixture.balanceId } });
  await prisma.sellerRiskProfile.deleteMany({ where: { sellerId: fixture.sellerId } });
  await prisma.financialRestriction.deleteMany({ where: { sellerId: fixture.sellerId } });
  await prisma.seller.deleteMany({ where: { id: fixture.sellerId } });
  await prisma.user.deleteMany({ where: { id: fixture.userId } });
}

async function expectRejection(action: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await action();
  } catch (error: any) {
    assert(error?.code === code, `Rejected with ${code}`);
    return;
  }
  throw new Error(`Expected reversal rejection ${code}`);
}

async function run(): Promise<void> {
  await assertIsolatedPostgresTarget(prisma);
  console.log('Verified dedicated local PostgreSQL 17 target before fixture writes.');

  const funded = await createFixture({ availableBalance: 70, includeDebt: true, reserveStatus: 'RESERVED' });
  try {
    const originalTransactions = await prisma.sellerTransaction.findMany({ where: { settlementId: funded.settlementId }, orderBy: { createdAt: 'asc' } });
    const result = await SettlementEngine.reverseCompletedSettlement({
      settlementId: funded.settlementId,
      actorId: funded.userId,
      reason: 'Finance correction approved',
    });
    assert(result.settlement.status === 'REVERSED', 'Settlement status and compensation commit atomically');
    assert(result.reversal.payoutDebited === 70 && result.reversal.payoutLiability === 0, 'Full unwithdrawn payout is debited without creating a liability');
    assert(originalTransactions.length === 2, 'Original posted payout and debt ledger rows are preserved');
    const balance = await prisma.sellerBalance.findUniqueOrThrow({ where: { id: funded.balanceId } });
    assert(balance.availableBalance === 0 && balance.outstandingCommission === 50, 'Wallet and restored seller liability balances reflect the compensating entries');
    const persistedLedger = await prisma.$queryRaw<Array<{
      payout_debit: number;
      payout_liability: number;
      debt_reversal: number;
    }>>`
      SELECT
        COALESCE(SUM(CASE WHEN "type" = 'DEBIT' AND "settlementReversalId" = ${result.reversal.id} THEN "amount" ELSE 0 END), 0)::float8 AS payout_debit,
        COALESCE(SUM(CASE WHEN "type" = 'SETTLEMENT_REVERSAL_LIABILITY' AND "settlementReversalId" = ${result.reversal.id} THEN "amount" ELSE 0 END), 0)::float8 AS payout_liability,
        COALESCE(SUM(CASE WHEN "type" = 'OUTSTANDING_PAYMENT_REVERSAL' AND "settlementReversalId" = ${result.reversal.id} THEN "amount" ELSE 0 END), 0)::float8 AS debt_reversal
      FROM "SellerTransaction"
      WHERE "sellerBalanceId" = ${funded.balanceId}
    `;
    assert(
      persistedLedger[0].payout_debit === 70 && persistedLedger[0].payout_liability === 0 && persistedLedger[0].debt_reversal === 20,
      'Independent SQL reconciliation matches persisted wallet debits and restored liabilities'
    );
    const debt = await prisma.sellerOutstanding.findUniqueOrThrow({ where: { id: funded.debtId! } });
    assert(debt.paidAmount === 0 && debt.remainingAmount === 50 && debt.status === 'OPEN', 'Original recovered liability is restored without rewriting its amount');
    const reserve = await prisma.sellerReserveAllocation.findUniqueOrThrow({ where: { id: funded.reserveId! } });
    assert(reserve.status === 'REVERSED', 'Active reserve is reversed and its immutable compensation is linked');
    assert(result.reversal.transactions.length === 2 && result.reversal.debtEntries.length === 1 && result.reversal.reserveEntries.length === 1, 'Compensating ledger, debt, and reserve entries persist with source links');
    const replay = await SettlementEngine.reverseCompletedSettlement({ settlementId: funded.settlementId, actorId: funded.userId, reason: 'Finance correction approved' });
    assert(replay.idempotent && replay.reversal.id === result.reversal.id, 'Repeated request returns the single database-unique reversal');
  } finally {
    await cleanupFixture(funded);
  }

  const unsupported = await createFixture({ availableBalance: 0, maxExposureLimit: 20, includeDebt: false });
  try {
    await expectRejection(() => SettlementEngine.reverseCompletedSettlement({
      settlementId: unsupported.settlementId,
      actorId: unsupported.userId,
      reason: 'Unsupported payout recovery',
    }), 'SETTLEMENT_REVERSAL_EXPOSURE_LIMIT');
    const persisted = await prisma.settlement.findUniqueOrThrow({ where: { id: unsupported.settlementId } });
    const reversalCount = await prisma.settlementReversal.count({ where: { settlementId: unsupported.settlementId } });
    assert(persisted.status === 'COMPLETED' && reversalCount === 0, 'Unsupported reversal rolls back every status and accounting change');
  } finally {
    await cleanupFixture(unsupported);
  }

  const consumedReserve = await createFixture({ availableBalance: 70, reserveStatus: 'RELEASED', includeDebt: false });
  try {
    await expectRejection(() => SettlementEngine.reverseCompletedSettlement({
      settlementId: consumedReserve.settlementId,
      actorId: consumedReserve.userId,
      reason: 'Reserve already released',
    }), 'SETTLEMENT_RESERVE_ALREADY_CONSUMED');
    const persisted = await prisma.settlement.findUniqueOrThrow({ where: { id: consumedReserve.settlementId } });
    assert(persisted.status === 'COMPLETED', 'Already released reserve blocks and rolls back reversal');
  } finally {
    await cleanupFixture(consumedReserve);
  }

  for (const scenario of [
    { name: 'partially withdrawn payout', withdrawalAmount: 10, availableBalance: 40 },
    { name: 'fully withdrawn payout', withdrawalAmount: 50, availableBalance: 0 },
  ]) {
    const withdrawn = await createFixture({
      availableBalance: scenario.availableBalance,
      withdrawalAmount: scenario.withdrawalAmount,
      includeDebt: false,
    });
    try {
      await expectRejection(() => SettlementEngine.reverseCompletedSettlement({
        settlementId: withdrawn.settlementId,
        actorId: withdrawn.userId,
        reason: `Reject ${scenario.name} reversal`,
      }), 'SETTLEMENT_REVERSAL_WITHDRAWAL_ACTIVITY');
      const persisted = await prisma.settlement.findUniqueOrThrow({ where: { id: withdrawn.settlementId } });
      const withdrawal = await prisma.withdrawal.findFirstOrThrow({ where: { sellerId: withdrawn.sellerId } });
      const balance = await prisma.sellerBalance.findUniqueOrThrow({ where: { id: withdrawn.balanceId } });
      const reversalCount = await prisma.settlementReversal.count({ where: { settlementId: withdrawn.settlementId } });
      assert(persisted.status === 'COMPLETED' && reversalCount === 0, `${scenario.name}: reversal and status remain untouched`);
      assert(withdrawal.amount === scenario.withdrawalAmount && withdrawal.status === 'COMPLETED', `${scenario.name}: actual completed Withdrawal row is preserved`);
      assert(balance.availableBalance === scenario.availableBalance, `${scenario.name}: seller balance remains unchanged`);
    } finally {
      await cleanupFixture(withdrawn);
    }
  }

  const concurrent = await createFixture({ availableBalance: 50, includeDebt: false });
  try {
    const requestCount = 5;
    let arrivals = 0;
    let release!: () => void;
    const startBarrier = new Promise<void>((resolve) => { release = resolve; });
    const attempt = async () => {
      arrivals += 1;
      if (arrivals === requestCount) release();
      await startBarrier;
      return SettlementEngine.reverseCompletedSettlement({ settlementId: concurrent.settlementId, actorId: concurrent.userId, reason: 'Concurrent reversal test' });
    };
    const attempts = await Promise.allSettled(Array.from({ length: requestCount }, () => attempt()));
    const reversalCount = await prisma.settlementReversal.count({ where: { settlementId: concurrent.settlementId } });
    const compensations = await prisma.sellerTransaction.count({ where: { settlementReversal: { settlementId: concurrent.settlementId } } });
    assert(attempts.some((attempt) => attempt.status === 'fulfilled'), 'At least one concurrent reversal completes');
    assert(reversalCount === 1 && compensations === 1, 'Barrier-started five-way PostgreSQL contention creates one reversal and one compensation');
  } finally {
    await cleanupFixture(concurrent);
  }

  await prisma.$disconnect();
  console.log('Settlement reversal PostgreSQL integration/concurrency tests passed.');
}

run().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});

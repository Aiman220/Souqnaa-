import { assertIsolatedPostgresTarget } from './test-postgres-target';
import { randomUUID } from 'crypto';
import { prisma } from '../src/database/prisma';
import { SellerWithdrawalService } from '../src/modules/withdrawals/seller-withdrawal.service';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`PASS: ${message}`);
}

async function simultaneous<T>(count: number, fn: (index: number) => Promise<T>): Promise<PromiseSettledResult<T>[]> {
  let ready = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return Promise.allSettled(Array.from({ length: count }, async (_, index) => {
    if (++ready === count) release();
    await gate;
    return fn(index);
  }));
}

async function run(): Promise<void> {
  await assertIsolatedPostgresTarget(prisma);
  const suffix = randomUUID();
  const userId = `phase4-withdraw-user-${suffix}`;
  const sellerId = `phase4-withdraw-seller-${suffix}`;
  const withdrawalId = `phase4-withdrawal-${suffix}`;
  try {
    const phone = suffix.replace(/\D/g, '').slice(0, 9).padEnd(9, '1');
    await prisma.user.create({ data: {
      id: userId, email: `${userId}@phase4.test`, phone: `+976${phone}`,
      role: 'SELLER', passwordHash: 'phase4-test-only', firstName: 'Phase4', lastName: 'Withdrawal',
    } });
    await prisma.seller.create({ data: { id: sellerId, userId, status: 'ACTIVE', commissionRate: 0.1 } });
    await prisma.sellerBalance.create({ data: {
      id: `phase4-withdraw-balance-${suffix}`, sellerId, availableBalance: 60, withdrawnBalance: 0, currency: 'YER',
    } });
    await prisma.withdrawal.create({ data: { id: withdrawalId, sellerId, amount: 40, currency: 'YER', status: 'PENDING' } });

    const attempts = await simultaneous(5, (index) => SellerWithdrawalService.complete({
      withdrawalId,
      externalRef: `phase4-ref-${index}-${suffix}`,
    }));
    const successes = attempts.filter((attempt) => attempt.status === 'fulfilled').length;
    const withdrawal = await prisma.withdrawal.findUniqueOrThrow({ where: { id: withdrawalId } });
    const balance = await prisma.sellerBalance.findUniqueOrThrow({ where: { sellerId } });
    assert(successes === 1, 'Five simultaneous withdrawal completion requests permit one completion');
    assert(withdrawal.status === 'COMPLETED' && withdrawal.completedAt !== null, 'One completed withdrawal status is persisted');
    assert(balance.withdrawnBalance === 40 && balance.availableBalance === 60, 'Payout is recorded once without a second available-balance debit');
    console.log(`Withdrawal completion: ${successes}/5 simultaneous requests committed.`);
  } finally {
    await prisma.withdrawal.deleteMany({ where: { id: withdrawalId } });
    await prisma.sellerBalance.deleteMany({ where: { sellerId } });
    await prisma.seller.deleteMany({ where: { id: sellerId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
}

run().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});

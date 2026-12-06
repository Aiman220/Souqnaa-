import { assertIsolatedPostgresTarget } from './test-postgres-target';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../src/database/prisma';
import { CustomerWalletService } from '../src/modules/wallet/customer-wallet.service';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`PASS: ${message}`);
}

async function run(): Promise<void> {
  await assertIsolatedPostgresTarget(prisma);
  const suffix = randomUUID();
  const targetUserId = `phase4-adjust-customer-${suffix}`;
  const adminUserId = `phase4-adjust-admin-${suffix}`;
  const walletAccountId = `phase4-adjust-wallet-${suffix}`;

  try {
    await prisma.user.createMany({
      data: [
        { id: targetUserId, email: `${targetUserId}@phase4.test`, phone: `+967${suffix.replace(/\D/g, '').slice(0, 9).padEnd(9, '1')}`, role: 'CUSTOMER', passwordHash: 'phase4-test-only', firstName: 'Phase4', lastName: 'Customer' },
        { id: adminUserId, email: `${adminUserId}@phase4.test`, phone: `+968${suffix.replace(/\D/g, '').slice(0, 9).padEnd(9, '2')}`, role: 'ADMIN', passwordHash: 'phase4-test-only', firstName: 'Phase4', lastName: 'Admin' },
      ],
    });
    await prisma.walletAccount.create({
      data: { id: walletAccountId, userId: targetUserId, currency: 'YER', availableBalance: 100, pendingBalance: 0 },
    });

    const requestCount = 5;
    let arrivals = 0;
    let release!: () => void;
    const startBarrier = new Promise<void>((resolve) => { release = resolve; });
    const debit = async (index: number) => {
      arrivals += 1;
      if (arrivals === requestCount) release();
      await startBarrier;
      return CustomerWalletService.manualAdjustment({
        adminUserId,
        targetUserId,
        amount: '60.00',
        direction: 'DEBIT',
        reason: `Phase 4 concurrent debit ${index}`,
        reference: `phase4-concurrent-debit-${suffix}-${index}`,
      });
    };
    const attempts = await Promise.allSettled(Array.from({ length: requestCount }, (_, index) => debit(index)));
    const successful = attempts.filter((attempt) => attempt.status === 'fulfilled');
    const account = await prisma.walletAccount.findUniqueOrThrow({ where: { id: walletAccountId } });
    const ledger = await prisma.walletLedgerEntry.findMany({
      where: { walletAccountId, referenceType: 'ADJUSTMENT', direction: 'DEBIT' },
    });
    const transactions = await prisma.walletTransaction.findMany({
      where: { walletAccountId, type: 'ADJUSTMENT_DEBIT', status: 'COMPLETED' },
    });

    assert(successful.length === 1, 'Five simultaneous $60 debits against $100 permit exactly one');
    assert(account.availableBalance.eq(40), 'Persisted wallet remains non-negative at 40 YER');
    assert(ledger.length === 1 && ledger[0].amount.eq(60), 'One persisted immutable debit ledger entry exists');
    assert(transactions.length === 1 && transactions[0].amount.eq(60), 'One completed adjustment transaction exists');
    assert(ledger[0].balanceBefore.eq(100) && ledger[0].balanceAfter.eq(40), 'Persisted ledger snapshot matches the serialized account balance');
    console.log(`Concurrent admin debit: ${successful.length} succeeded, ${attempts.length - successful.length} rejected.`);
  } finally {
    const targetExists = await prisma.walletAccount.findUnique({ where: { id: walletAccountId } });
    if (targetExists) {
      await prisma.walletTransaction.deleteMany({ where: { walletAccountId } });
      await prisma.walletLedgerEntry.deleteMany({ where: { walletAccountId } });
      await prisma.auditLog.deleteMany({ where: { userId: adminUserId, action: 'WALLET_ADJUSTMENT_DEBIT' } });
      await prisma.walletAccount.delete({ where: { id: walletAccountId } });
    }
    await prisma.user.deleteMany({ where: { id: { in: [targetUserId, adminUserId] } } });
    await prisma.$disconnect();
  }
}

run().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});

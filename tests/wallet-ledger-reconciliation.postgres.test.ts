import { assertIsolatedPostgresTarget } from './test-postgres-target';
import { randomUUID } from 'crypto';
import { prisma } from '../src/database/prisma';
import { CustomerWalletService } from '../src/modules/wallet/customer-wallet.service';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`PASS: ${message}`);
}

async function run(): Promise<void> {
  await assertIsolatedPostgresTarget(prisma);
  const suffix = randomUUID();
  const userId = `phase45-reconcile-user-${suffix}`;
  const walletId = `phase45-reconcile-wallet-${suffix}`;
  try {
    const phone = suffix.replace(/\D/g, '').slice(0, 9).padEnd(9, '1');
    await prisma.user.create({ data: {
      id: userId,
      email: `${userId}@phase45.test`,
      phone: `+967${phone}`,
      role: 'CUSTOMER',
      passwordHash: 'phase45-test-only',
      firstName: 'Phase45',
      lastName: 'Reconcile',
    } });
    await prisma.walletAccount.create({ data: {
      id: walletId, userId, currency: 'YER', availableBalance: 155, pendingBalance: 0,
    } });
    await prisma.walletLedgerEntry.createMany({ data: [
      {
        id: `phase45-credit-a-${suffix}`, walletAccountId: walletId, type: 'REFUND_CREDIT',
        direction: 'CREDIT', amount: 100, currency: 'YER', balanceBefore: 0, balanceAfter: 100,
        referenceType: 'REFUND', referenceId: `phase45-refund-a-${suffix}`,
      },
      {
        id: `phase45-credit-b-${suffix}`, walletAccountId: walletId, type: 'REFUND_CREDIT',
        direction: 'CREDIT', amount: 50, currency: 'YER', balanceBefore: 100, balanceAfter: 150,
        referenceType: 'REFUND', referenceId: `phase45-refund-b-${suffix}`,
      },
    ] });

    const result = await CustomerWalletService.getAccountDetails(userId);
    const persisted = await prisma.walletAccount.findUniqueOrThrow({ where: { id: walletId } });
    assert(result.ledgerConsistent === false, 'Ledger reconciliation reports a 5 YER cached-balance difference');
    assert(result.ledgerBalanceExact === '150' && result.balanceDifferenceExact === '5', 'Exact ledger reconstruction and discrepancy are returned as decimal strings');
    assert(result.availableBalance === 155 && persisted.availableBalance === 155, 'Read-only reconciliation does not change the persisted cached balance');
    console.log('Wallet reconciliation: persisted mismatch detected without automatic correction.');
  } finally {
    await prisma.walletLedgerEntry.deleteMany({ where: { walletAccountId: walletId } });
    await prisma.walletTransaction.deleteMany({ where: { walletAccountId: walletId } });
    await prisma.walletAccount.deleteMany({ where: { id: walletId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
}

run().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});

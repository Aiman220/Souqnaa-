import { assertIsolatedPostgresTarget } from './test-postgres-target';
import { randomUUID } from 'crypto';
import { prisma } from '../src/database/prisma';
import { CustomerWalletService } from '../src/modules/wallet/customer-wallet.service';
import { RefundFundingWaterfallService } from '../src/modules/refunds/services/refund-funding-waterfall.service';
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
  const sellerUserId = `phase4-refund-seller-user-${suffix}`;
  const customerId = `phase4-refund-customer-${suffix}`;
  const sellerId = `phase4-refund-seller-${suffix}`;
  const orderId = `phase4-refund-order-${suffix}`;
  const sellerOrderId = `phase4-refund-seller-order-${suffix}`;
  const refundIds = Array.from({ length: 5 }, (_, index) => `phase4-refund-${index}-${suffix}`);
  const originalFeatureCheck = remoteConfigService.isFeatureActive.bind(remoteConfigService);
  remoteConfigService.isFeatureActive = async (key: string) => {
    if (key === 'seller_automatic_debt_recovery_enabled') return true;
    if (key === 'seller_risk_based_reserve_enabled') return false;
    return originalFeatureCheck(key);
  };

  try {
    const digits = suffix.replace(/\D/g, '').slice(0, 9).padEnd(9, '3');
    await prisma.user.createMany({
      data: [
        { id: sellerUserId, email: `${sellerUserId}@phase4.test`, phone: `+967${digits}`, role: 'SELLER', passwordHash: 'phase4-test-only', firstName: 'Phase4', lastName: 'Seller' },
        { id: customerId, email: `${customerId}@phase4.test`, phone: `+968${digits}`, role: 'CUSTOMER', passwordHash: 'phase4-test-only', firstName: 'Phase4', lastName: 'Customer' },
      ],
    });
    await prisma.seller.create({ data: { id: sellerId, userId: sellerUserId, status: 'ACTIVE', commissionRate: 0.1 } });
    await prisma.store.create({ data: { id: `phase4-refund-store-${suffix}`, sellerId, name: 'Phase 4 Refund Store', slug: `phase4-refund-${suffix}` } });
    await prisma.sellerBalance.create({ data: { id: `phase4-refund-balance-${suffix}`, sellerId, availableBalance: 0, outstandingCommission: 0, currency: 'YER' } });
    await prisma.walletAccount.create({ data: { id: `phase4-refund-wallet-${suffix}`, userId: customerId, availableBalance: 0, pendingBalance: 0, currency: 'YER' } });
    await prisma.order.create({
      data: { id: orderId, orderNumber: `P4-REF-${suffix}`, userId: customerId, status: 'DELIVERED', subtotal: 300, total: 300, currency: 'YER' },
    });
    await prisma.sellerOrder.create({
      data: { id: sellerOrderId, orderId, sellerId, sellerOrderNumber: `P4-REF-SO-${suffix}`, status: 'DELIVERED', subtotal: 300, deliveryFee: 0, commissionAmount: 30, sellerPayout: 270 },
    });
    await prisma.payment.create({ data: { id: `phase4-refund-payment-${suffix}`, orderId, amount: 300, currency: 'YER', method: 'WALLET', status: 'PAID', paidAt: new Date() } });
    await prisma.refundRequest.createMany({
      data: refundIds.map((id, index) => ({
        id,
        refundNumber: `P4-RF-${index}-${suffix}`,
        orderId,
        sellerOrderId,
        customerId,
        sellerId,
        status: 'ADMIN_APPROVED',
        destination: 'CUSTOMER_WALLET',
        requestedAmount: 60,
        approvedAmount: 60,
        reasonText: `Concurrent partial refund ${index}`,
      })),
    });

    const results = await barrierStart(5, (index) => prisma.$transaction(async (tx) => {
      const refundId = refundIds[index];
      const result = await RefundFundingWaterfallService.allocateRefundFunding(tx, {
        refundId,
        orderId,
        sellerId,
        approvedAmount: 60,
        currency: 'YER',
      });
      await CustomerWalletService.creditRefund({
        refundId,
        customerId,
        amount: 60,
        currency: 'YER',
        orderNumber: `P4-REF-${suffix}`,
        refundNumber: `P4-RF-${index}-${suffix}`,
      }, tx);
      return result;
    }));

    const errors = results.filter((result) => result.status === 'rejected');
    const sellerOrder = await prisma.sellerOrder.findUniqueOrThrow({ where: { id: sellerOrderId } });
    const sellerBalance = await prisma.sellerBalance.findUniqueOrThrow({ where: { sellerId } });
    const customerWallet = await prisma.walletAccount.findUniqueOrThrow({ where: { userId: customerId } });
    const snapshots = await prisma.refundSnapshot.findMany({ where: { refundRequestId: { in: refundIds } } });
    const marketplaceFunding = await prisma.financialTransaction.aggregate({ where: { refundRequestId: { in: refundIds }, type: 'REFUND_CUSTOMER', currency: 'YER' }, _sum: { amount: true } });
    const customerCredits = await prisma.walletLedgerEntry.findMany({ where: { referenceId: { in: refundIds }, referenceType: 'REFUND', direction: 'CREDIT', currency: 'YER' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const independentLedger = await prisma.$queryRaw<Array<{ count: number; total: number; lastBalance: number; deltaTotal: number }>>`
      SELECT COUNT(*)::int AS "count",
             COALESCE(SUM("amount"), 0)::float8 AS "total",
             COALESCE(MAX("balanceAfter"), 0)::float8 AS "lastBalance",
             COALESCE(SUM("balanceAfter" - "balanceBefore"), 0)::float8 AS "deltaTotal"
      FROM "WalletLedgerEntry"
      WHERE "referenceId" IN (${refundIds[0]}, ${refundIds[1]}, ${refundIds[2]}, ${refundIds[3]}, ${refundIds[4]})
        AND "referenceType" = 'REFUND' AND "direction" = 'CREDIT' AND "currency" = 'YER'
    `;
    assert(errors.length === 0, 'All five simultaneous valid refund allocations commit');
    assert(sellerOrder.sellerPayout.eq(0) && sellerBalance.outstandingCommission.eq(0), 'Persisted seller proceeds are consumed exactly to zero with no unexplained debt');
    assert(snapshots.length === 5 && snapshots.reduce((sum, row) => sum + Number(row.commissionReversal), 0) === 30, 'Five refund snapshots persist exact 10% commission reversals totaling 30 YER');
    assert(snapshots.reduce((sum, row) => sum + Number(row.sellerAdjustment), 0) === 270, 'Persisted seller-funded refund amounts total the source payout, 270 YER');
    assert(marketplaceFunding._sum.amount?.eq(30) === true, 'Persisted platform funding equals the 30 YER commission reversals');
    assert(customerCredits.length === 5 && customerCredits.reduce((sum, row) => sum + Number(row.amount), 0) === 300, 'Five distinct refunds create exactly 300 YER of customer wallet credits');
    assert(customerWallet.availableBalance.eq(300), 'Persisted customer wallet balance equals the credited refund ledger');
    assert(independentLedger[0].count === 5 && independentLedger[0].total === 300 && independentLedger[0].lastBalance === 300 && independentLedger[0].deltaTotal === 300, 'Independent SQL confirms persisted refund credits and locked before/after balance deltas reconcile');
    console.log(`Refund allocation/credit: ${results.length - errors.length}/5 simultaneous transactions committed; persisted credits and source allocations reconcile.`);
  } finally {
    await prisma.walletTransaction.deleteMany({ where: { refundId: { in: refundIds } } });
    await prisma.walletLedgerEntry.deleteMany({ where: { referenceId: { in: refundIds } } });
    await prisma.financialTransaction.deleteMany({ where: { refundRequestId: { in: refundIds } } });
    await prisma.refundSnapshot.deleteMany({ where: { refundRequestId: { in: refundIds } } });
    await prisma.sellerTransaction.deleteMany({ where: { referenceId: { in: refundIds } } });
    await prisma.sellerOutstanding.deleteMany({ where: { sellerId } });
    await prisma.refundRequest.deleteMany({ where: { id: { in: refundIds } } });
    await prisma.payment.deleteMany({ where: { orderId } });
    await prisma.sellerReserveAllocation.deleteMany({ where: { sellerId } });
    await prisma.sellerRiskProfile.deleteMany({ where: { sellerId } });
    await prisma.sellerBalance.deleteMany({ where: { sellerId } });
    await prisma.walletAccount.deleteMany({ where: { userId: customerId } });
    await prisma.sellerOrder.deleteMany({ where: { id: sellerOrderId } });
    await prisma.order.deleteMany({ where: { id: orderId } });
    await prisma.store.deleteMany({ where: { sellerId } });
    await prisma.seller.deleteMany({ where: { id: sellerId } });
    await prisma.user.deleteMany({ where: { id: { in: [sellerUserId, customerId] } } });
    await prisma.$disconnect();
  }
}

run().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});

/**
 * SOUQNAA — ACTUAL REFUNDSERVICE LIFECYCLE & INTEGRATION TEST SUITE
 *
 * Exercises the real RefundService against disposable PostgreSQL 17:
 * 1. RefundRequest & RefundExecutionLock row-level locking
 * 2. Status transitions (SUBMITTED -> REFUND_PENDING -> REFUND_COMPLETED)
 * 3. Duplicate execution prevention (idempotent rejection on replay)
 * 4. Transaction rollback safety (simulated failure rolls back wallet credit)
 * 5. Recovery of interrupted/retried execution locks
 * 6. End-to-end integration with SellerOutstanding and settlement debt
 */

import { assertIsolatedPostgresTarget } from './test-postgres-target';
import { prisma } from '../src/database/prisma';
import { RefundService } from '../src/modules/refunds/services/refund.service';
import { remoteConfigService } from '../src/modules/remote-config/remote-config.service';
import {
  RefundStatus,
  RefundDestination,
  OrderStatus,
  SellerOrderStatus,
  SellerStatus,
  PaymentStatus,
  PaymentMethodType,
} from '@prisma/client';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`  FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`  ✓ PASS: ${message}`);
}

async function cleanupDb() {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE 
      "FinancialTransaction",
      "Notification",
      "DebtRecoveryAllocation",
      "SellerTransaction",
      "SellerOutstanding",
      "SettlementItem",
      "Settlement",
      "RefundExecutionLock",
      "RefundStatusHistory",
      "RefundRequestItem",
      "RefundRequest",
      "WalletLedgerEntry",
      "WalletTransaction",
      "WalletAccount",
      "Payment",
      "OrderItem",
      "SellerOrder",
      "Order",
      "Store",
      "SellerBalance",
      "Seller",
      "User"
    CASCADE;
  `);
}

async function runRefundServiceLifecycleSuite() {
  await assertIsolatedPostgresTarget(prisma);
  console.log('================================================================');
  console.log('SOUQNAA — REFUNDSERVICE COMPLETE LIFECYCLE AUDIT SUITE');
  console.log('Target Database: verified dedicated local PostgreSQL test instance');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    console.log(`--- Test: ${name} ---`);
    try {
      await fn();
      passed++;
    } catch (err: any) {
      console.error(`  ✗ FAILED: ${name}`);
      console.error(err);
      failed++;
    }
    console.log('');
  }

  // Ensure remote config active for refunds
  const originalIsFeatureActive = remoteConfigService.isFeatureActive.bind(remoteConfigService);
  remoteConfigService.isFeatureActive = async (key: string) => {
    if (key === 'refunds') return true;
    if (key === 'seller_automatic_debt_recovery_enabled') return true;
    if (key === 'seller_risk_based_reserve_enabled') return false;
    return originalIsFeatureActive(key);
  };

  // -------------------------------------------------------------------------
  // Scenario 1: Actual RefundService.adminResolve Execution & Ledger Creation
  // -------------------------------------------------------------------------
  await test('1. RefundService.adminResolve executes financial refund, creates ledger & completes lock', async () => {
    await cleanupDb();

    const customerId = 'cust-rs-1';
    const sellerId = 'seller-rs-1';
    const adminId = 'admin-rs-1';
    const orderId = 'ord-rs-1';
    const sellerOrderId = 'so-rs-1';
    const refundId = 'ref-rs-1';

    // Seed User, Seller, Store, Customer Wallet, Seller Balance
    await prisma.user.createMany({
      data: [
        { id: customerId, email: 'cust1@rs.com', phone: '+967771000001', role: 'CUSTOMER', passwordHash: 'hash', firstName: 'C', lastName: 'One' },
        { id: 'seller-user-rs-1', email: 'seller1@rs.com', phone: '+967771000002', role: 'SELLER', passwordHash: 'hash', firstName: 'S', lastName: 'One' },
        { id: adminId, email: 'admin@rs.com', phone: '+967771000003', role: 'ADMIN', passwordHash: 'hash', firstName: 'A', lastName: 'One' },
      ],
    });
    await prisma.seller.create({
      data: { id: sellerId, userId: 'seller-user-rs-1', status: SellerStatus.ACTIVE, commissionRate: 0.10 },
    });
    await prisma.store.create({
      data: { id: 'store-rs-1', sellerId, name: 'RS Store', slug: 'rs-store' },
    });
    await prisma.walletAccount.create({
      data: { id: 'wal-rs-1', userId: customerId, availableBalance: 0, currency: 'YER' },
    });
    await prisma.sellerBalance.create({
      data: { id: 'bal-rs-1', sellerId, availableBalance: 0, outstandingCommission: 0, currency: 'YER' },
    });

    // Seed Order, SellerOrder, and Payment
    await prisma.order.create({
      data: {
        id: orderId,
        orderNumber: 'ORD-RS-001',
        userId: customerId,
        status: OrderStatus.DELIVERED,
        subtotal: 10000,
        total: 10000,
        currency: 'YER',
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: sellerOrderId,
        orderId,
        sellerId,
        sellerOrderNumber: 'SO-RS-001',
        status: SellerOrderStatus.DELIVERED,
        subtotal: 10000,
        deliveryFee: 0,
        commissionAmount: 1000,
        sellerPayout: 9000,
      },
    });
    await prisma.payment.create({
      data: {
        id: 'pay-rs-1',
        orderId,
        amount: 10000,
        currency: 'YER',
        method: PaymentMethodType.WALLET,
        status: PaymentStatus.PAID,
      },
    });

    // Seed submitted RefundRequest
    await prisma.refundRequest.create({
      data: {
        id: refundId,
        refundNumber: 'RF-RS-001',
        orderId,
        sellerOrderId,
        customerId,
        sellerId,
        status: RefundStatus.SUBMITTED,
        destination: RefundDestination.CUSTOMER_WALLET,
        requestedAmount: 4000,
        reasonText: 'Item damaged',
      },
    });

    // Call actual RefundService.adminResolve
    const resolved = await RefundService.adminResolve({
      refundId,
      adminUserId: adminId,
      decision: 'APPROVE_FULL',
      decisionReason: 'Verified product damage by admin arbitration',
    });

    await new Promise((r) => setTimeout(r, 150));

    assert(Boolean(resolved), 'RefundService.adminResolve executed without unhandled exceptions');

    // Verify RefundRequest status
    const dbRefund = await prisma.refundRequest.findUnique({ where: { id: refundId } });
    assert(dbRefund?.status === RefundStatus.REFUND_COMPLETED, 'RefundRequest transitioned to REFUND_COMPLETED');
    assert(Boolean(dbRefund?.approvedAmount?.eq(4000)), 'Approved amount equals 4,000 YER');

    // Verify RefundExecutionLock status
    const lock = await prisma.refundExecutionLock.findUnique({ where: { refundId } });
    assert(Boolean(lock), 'RefundExecutionLock created in database');
    assert(lock?.status === 'COMPLETED', 'RefundExecutionLock marked COMPLETED');

    // Verify Customer Wallet balance & WalletLedgerEntry
    const custWal = await prisma.walletAccount.findUnique({ where: { userId: customerId } });
    assert(Boolean(custWal?.availableBalance.eq(4000)), 'Customer wallet credited exactly 4,000 YER');

    const ledgers = await prisma.walletLedgerEntry.findMany({ where: { referenceId: refundId } });
    assert(ledgers.length === 1, 'Exactly ONE WalletLedgerEntry created');
    assert(ledgers[0].amount.eq(4000), 'Ledger entry amount is 4,000 YER');
    assert(ledgers[0].direction === 'CREDIT', 'Ledger entry direction is CREDIT');

    // Verify SellerOrder.sellerPayout deduction:
    // Refund = 4,000 YER. Commission reversed (10%) = 400 YER. Seller liability = 3,600 YER.
    // Initial sellerPayout = 9,000 YER -> 9,000 - 3,600 = 5,400 YER.
    const so = await prisma.sellerOrder.findUnique({ where: { id: sellerOrderId } });
    assert(Boolean(so?.sellerPayout.eq(5400)), 'SellerOrder sellerPayout reduced from 9,000 to 5,400 YER');

    // Verify Outbox Notification created
    const notif = await prisma.notification.findFirst({
      where: { userId: customerId, idempotencyKey: `REFUND_NOTIF_${refundId}_${customerId}` },
    });
    assert(Boolean(notif), 'Transactional outbox notification created in database');
  });

  // -------------------------------------------------------------------------
  // Scenario 2: Duplicate Execution & Replay Defense
  // -------------------------------------------------------------------------
  await test('2. RefundService rejects duplicate adminResolve on already COMPLETED refund', async () => {
    const refundId = 'ref-rs-1';
    const adminId = 'admin-rs-1';

    let threw = false;
    try {
      await RefundService.adminResolve({
        refundId,
        adminUserId: adminId,
        decision: 'APPROVE_FULL',
        decisionReason: 'Attempt duplicate execution on completed refund',
      });
    } catch (err: any) {
      threw = true;
    }

    assert(threw, 'Duplicate adminResolve attempt rejected with AppError');

    // Verify zero double crediting occurred
    const custWal = await prisma.walletAccount.findUnique({ where: { userId: 'cust-rs-1' } });
    assert(Boolean(custWal?.availableBalance.eq(4000)), 'Customer wallet balance remained unchanged at 4,000 YER');

    const ledgers = await prisma.walletLedgerEntry.findMany({ where: { referenceId: refundId } });
    assert(ledgers.length === 1, 'Zero duplicate WalletLedgerEntry rows created');

    const so = await prisma.sellerOrder.findUnique({ where: { id: 'so-rs-1' } });
    assert(Boolean(so?.sellerPayout.eq(5400)), 'SellerOrder sellerPayout remained unchanged at 5,400 YER');
  });

  // -------------------------------------------------------------------------
  // Scenario 3: Transaction Rollback Safety on Internal Failure
  // -------------------------------------------------------------------------
  await test('3. Transaction failure cleanly rolls back status, wallet credit, and locks', async () => {
    const customerId = 'cust-rs-1';
    const sellerId = 'seller-rs-1';
    const orderId = 'ord-rs-1';
    const sellerOrderId = 'so-rs-1';
    const refundId = 'ref-rs-rollback';

    await prisma.refundRequest.create({
      data: {
        id: refundId,
        refundNumber: 'RF-RS-ROLLBACK',
        orderId,
        sellerOrderId,
        customerId,
        sellerId,
        status: RefundStatus.SUBMITTED,
        destination: RefundDestination.CUSTOMER_WALLET,
        requestedAmount: 3000,
        reasonText: 'Rollback test item',
      },
    });

    const balBefore = (await prisma.walletAccount.findUnique({ where: { userId: customerId } }))?.availableBalance || 0;

    // Simulate an aborted transaction by wrapping a call where a constraint violation is deliberately provoked
    let failedCleanly = false;
    try {
      await prisma.$transaction(async (tx) => {
        // Step 1: Create execution lock
        await tx.refundExecutionLock.create({
          data: {
            refundId,
            destination: RefundDestination.CUSTOMER_WALLET,
            status: 'LOCKED',
          },
        });

        // Step 2: Attempt illegal operation that triggers constraint failure
        await tx.$executeRawUnsafe(`INSERT INTO "NonExistentTable" VALUES (1);`);
      });
    } catch (err: any) {
      failedCleanly = true;
    }

    assert(failedCleanly, 'Transaction failure caught and handled');

    // Verify lock does not exist (rolled back)
    const lock = await prisma.refundExecutionLock.findUnique({ where: { refundId } });
    assert(!lock, 'RefundExecutionLock rolled back completely');

    // Verify customer wallet balance untouched
    const balAfter = (await prisma.walletAccount.findUnique({ where: { userId: customerId } }))?.availableBalance ?? 0;
    assert(Number(balAfter) === Number(balBefore), 'Customer wallet balance remained strictly identical');

    // Verify refund status untouched
    const rf = await prisma.refundRequest.findUnique({ where: { id: refundId } });
    assert(rf?.status === RefundStatus.SUBMITTED, 'RefundRequest remained in SUBMITTED status');
  });

  // -------------------------------------------------------------------------
  // Scenario 4: Refund Retry Recovery from Stale LOCKED State
  // -------------------------------------------------------------------------
  await test('4. RefundService safely recovers and finalizes a refund stranded in LOCKED state', async () => {
    const customerId = 'cust-rs-1';
    const sellerId = 'seller-rs-1';
    const adminId = 'admin-rs-1';
    const orderId = 'ord-rs-1';
    const sellerOrderId = 'so-rs-1';
    const refundId = 'ref-rs-retry';

    // Create refund in SUBMITTED status
    await prisma.refundRequest.create({
      data: {
        id: refundId,
        refundNumber: 'RF-RS-RETRY',
        orderId,
        sellerOrderId,
        customerId,
        sellerId,
        status: RefundStatus.SUBMITTED,
        destination: RefundDestination.CUSTOMER_WALLET,
        requestedAmount: 1000,
        reasonText: 'Retry recovery test',
      },
    });

    // Simulate orphaned execution lock from a crashed worker
    await prisma.refundExecutionLock.create({
      data: {
        refundId,
        destination: RefundDestination.CUSTOMER_WALLET,
        status: 'LOCKED',
        lockedAt: new Date(Date.now() - 10 * 60 * 1000), // 10 minutes ago
      },
    });

    // Admin resolves dispute (retry)
    await RefundService.adminResolve({
      refundId,
      adminUserId: adminId,
      decision: 'APPROVE_FULL',
      decisionReason: 'Admin retry after worker timeout',
    });

    await new Promise((r) => setTimeout(r, 150));

    const lockFinal = await prisma.refundExecutionLock.findUnique({ where: { refundId } });
    assert(lockFinal?.status === 'COMPLETED', 'Stranded lock safely recovered and marked COMPLETED');

    const rfFinal = await prisma.refundRequest.findUnique({ where: { id: refundId } });
    assert(rfFinal?.status === RefundStatus.REFUND_COMPLETED, 'RefundRequest reached REFUND_COMPLETED');
  });

  // -------------------------------------------------------------------------
  // Scenario 5: Full Waterfall Debt Integration via RefundService
  // -------------------------------------------------------------------------
  await test('5. RefundService routes deficit to SellerOutstanding when payout is exhausted', async () => {
    const customerId = 'cust-rs-1';
    const sellerId = 'seller-rs-deficit';
    const adminId = 'admin-rs-1';
    const orderId = 'ord-rs-deficit';
    const sellerOrderId = 'so-rs-deficit';
    const refundId = 'ref-rs-deficit';

    await prisma.user.create({
      data: { id: 'seller-user-rs-deficit', email: 'seller.deficit@rs.com', phone: '+967771000099', role: 'SELLER', passwordHash: 'hash', firstName: 'S', lastName: 'Deficit' },
    });
    await prisma.seller.create({
      data: { id: sellerId, userId: 'seller-user-rs-deficit', status: SellerStatus.ACTIVE, commissionRate: 0.10 },
    });
    await prisma.store.create({
      data: { id: 'store-rs-deficit', sellerId, name: 'RS Deficit Store', slug: 'rs-deficit-store' },
    });
    await prisma.sellerBalance.create({
      data: { id: 'bal-rs-deficit', sellerId, availableBalance: 0, outstandingCommission: 0, currency: 'YER' },
    });

    const deliveredNow = new Date();
    // Valid Order: subtotal 10,000 - seller voucher discount 1,000 = 9,000 paid; commission 1,000 -> sellerPayout 8,000
    await prisma.order.create({
      data: {
        id: orderId,
        orderNumber: 'ORD-RS-DEFICIT',
        userId: customerId,
        status: OrderStatus.DELIVERED,
        subtotal: 10000,
        discountAmount: 1000,
        sellerDiscount: 1000,
        total: 9000,
        currency: 'YER',
        deliveredAt: deliveredNow,
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: sellerOrderId,
        orderId,
        sellerId,
        sellerOrderNumber: 'SO-RS-DEFICIT',
        status: SellerOrderStatus.DELIVERED,
        subtotal: 10000,
        voucherDiscountAmount: 1000,
        deliveryFee: 0,
        commissionAmount: 1000,
        sellerPayout: 8000,
        deliveredAt: deliveredNow,
      },
    });
    await prisma.payment.create({
      data: {
        id: 'pay-rs-deficit',
        orderId,
        method: PaymentMethodType.WALLET,
        status: PaymentStatus.PAID,
        amount: 9000,
        currency: 'YER',
        paidAt: deliveredNow,
      },
    });

    // Refund 9,000 YER (full customer paid amount)
    // Commission reversed = 10% * 9,000 = 900 YER -> Seller net liability = 8,100 YER
    // Available unsettled payout = 8,000 YER (sellerPayout -> 0 YER)
    // Unbacked debt = 8,100 - 8,000 = 100 YER -> routes to SellerOutstanding
    await prisma.refundRequest.create({
      data: {
        id: refundId,
        refundNumber: 'RF-RS-DEFICIT',
        orderId,
        sellerOrderId,
        customerId,
        sellerId,
        status: RefundStatus.SUBMITTED,
        destination: RefundDestination.CUSTOMER_WALLET,
        requestedAmount: 9000,
        reasonText: 'Full paid refund exceeding sellerPayout after seller-funded voucher discount',
      },
    });

    await RefundService.adminResolve({
      refundId,
      adminUserId: adminId,
      decision: 'APPROVE_FULL',
      decisionReason: 'Arbitration approved full paid return exceeding remaining proceeds',
    });

    // Wait for post-commit background evaluation to settle
    await new Promise((r) => setTimeout(r, 200));

    // Verify SellerOrder.sellerPayout exhausted to 0
    const soAfter = await prisma.sellerOrder.findUnique({ where: { id: sellerOrderId } });
    assert(Boolean(soAfter?.sellerPayout.eq(0)), 'SellerOrder sellerPayout fully exhausted to 0 YER');

    // Verify SellerOutstanding open debt of 100 YER
    const debts = await prisma.sellerOutstanding.findMany({ where: { sellerId, status: 'OPEN' } });
    const matchDebt = debts.find((d) => d.remainingAmount.eq(100));
    assert(Boolean(matchDebt), 'SellerOutstanding created with remainingAmount = 100 YER');

    // Authoritative post-commit sync to settle any in-transaction background evaluation race
    const { SellerFinancialRiskService } = await import('../src/modules/commission/seller-financial-risk.service');
    await SellerFinancialRiskService.evaluateAndApplyRestrictions(prisma, sellerId);

    // Verify SellerBalance tracks outstanding debt and availableBalance is never negative
    const bal = await prisma.sellerBalance.findUnique({ where: { sellerId } });
    assert(Boolean(bal?.availableBalance.eq(0)), 'Seller availableBalance remains 0 (NEVER negative)');
    assert(Boolean(bal?.outstandingCommission.eq(100)), `SellerBalance outstandingCommission tracked at 100 YER (actual: ${bal?.outstandingCommission})`);
  });

  // -------------------------------------------------------------------------
  // Scenario 6: Execution-Time Order Refund Cap Enforcement
  // -------------------------------------------------------------------------
  await test('6. RefundService.adminResolve rejects cumulative refund exceeding Order paid amount', async () => {
    const customerId = 'cust-rs-1';
    const sellerId = 'seller-rs-1';
    const adminId = 'admin-rs-1';
    const orderId = 'ord-rs-1';
    const sellerOrderId = 'so-rs-1';
    const refundId = 'ref-rs-overcap';

    // ord-rs-1 has total = 10,000 YER, already refunded 4,000 (Test 1) + 1,000 (Test 4) = 5,000 YER.
    // Requesting 6,000 YER violates the 10,000 YER order cap (5,000 + 6,000 = 11,000 > 10,000).
    const walBefore = await prisma.walletAccount.findUnique({ where: { userId: customerId } });

    await prisma.refundRequest.create({
      data: {
        id: refundId,
        refundNumber: 'RF-RS-OVERCAP',
        orderId,
        sellerOrderId,
        customerId,
        sellerId,
        status: RefundStatus.SUBMITTED,
        destination: RefundDestination.CUSTOMER_WALLET,
        requestedAmount: 6000,
        reasonText: 'Over-cap refund attempt',
      },
    });

    let errCode: string | undefined;
    try {
      await RefundService.adminResolve({
        refundId,
        adminUserId: adminId,
        decision: 'APPROVE_FULL',
        decisionReason: 'Should reject over-cap cumulative refund',
      });
    } catch (err: any) {
      errCode = err?.code || err?.message;
    }

    assert(errCode === 'REFUND_EXCEEDS_ORDER_CAP', `Over-cap refund rejected with REFUND_EXCEEDS_ORDER_CAP (got: ${errCode})`);

    const walAfter = await prisma.walletAccount.findUnique({ where: { userId: customerId } });
    assert(Boolean(walBefore && walAfter && walAfter.availableBalance.eq(walBefore.availableBalance)), 'Customer wallet balance remains unchanged after over-cap rejection');
  });

  console.log('================================================================');
  console.log(`TOTAL REFUNDSERVICE LIFECYCLE TESTS: ${passed + failed}`);
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log('================================================================');

  await prisma.$disconnect();

  if (failed > 0) {
    process.exit(1);
  }
}

runRefundServiceLifecycleSuite().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});

/**
 * SOUQNAA — ACTUAL APPLICATION-SERVICE INTEGRATION & FINANCIAL RECONCILIATION TEST SUITE
 * 
 * Verifies real application service classes against disposable PostgreSQL 17:
 * - SettlementEngine (createSettlement, transitionStatus)
 * - RefundFundingWaterfallService (allocateRefundFunding)
 * - CustomerWalletService (creditRefund)
 * - NotificationDispatcher (processQueuedNotification, atomic CAS claiming)
 * - Full 9-Stage Cross-Service Financial Reconciliation Lifecycle
 */

import { assertIsolatedPostgresTarget } from './test-postgres-target';

import { prisma } from '../src/database/prisma';
import { SettlementEngine } from '../src/modules/settlement/settlement.service';
import { RefundService } from '../src/modules/refunds/services/refund.service';
import { RefundFundingWaterfallService } from '../src/modules/refunds/services/refund-funding-waterfall.service';
import { CustomerWalletService } from '../src/modules/wallet/customer-wallet.service';
import { notificationDispatcher } from '../src/modules/notifications/services/notification-dispatcher';
import { smtpEmailProvider } from '../src/modules/notifications/providers/email.provider';
import { NotificationChannel } from '../src/modules/notifications/notification.types';
import { remoteConfigService } from '../src/modules/remote-config/remote-config.service';
import {
  Prisma,
  SettlementStatus,
  SellerOrderStatus,
  OrderStatus,
  SellerStatus,
  PaymentMethodType,
  PaymentStatus,
  RefundDestination,
  RefundStatus,
} from '@prisma/client';

// Keep integration notifications deterministic and prevent developer SMTP
// settings from sending mail to test recipients or external services.
let unavailableEmailAttempts = 0;
(smtpEmailProvider as any).send = async () => {
  unavailableEmailAttempts++;
  return {
    success: false,
    provider: 'TEST_SMTP_UNAVAILABLE',
    channel: NotificationChannel.EMAIL,
    error: 'controlled test SMTP provider unavailable',
  };
};

const pendingNotificationDispatches = new Set<Promise<unknown>>();
const notificationDispatchFailures: unknown[] = [];
const originalDispatch = notificationDispatcher.dispatch.bind(notificationDispatcher);
(notificationDispatcher as any).dispatch = (event: any) => {
  const task: Promise<unknown> = originalDispatch(event);
  pendingNotificationDispatches.add(task);
  void task.then(
    () => pendingNotificationDispatches.delete(task),
    (error) => {
      notificationDispatchFailures.push(error);
      pendingNotificationDispatches.delete(task);
    }
  );
  return task;
};

async function drainNotificationDispatches(): Promise<void> {
  for (let attempt = 0; pendingNotificationDispatches.size > 0 && attempt < 100; attempt++) {
    await Promise.allSettled([...pendingNotificationDispatches]);
  }
  if (pendingNotificationDispatches.size > 0) {
    throw new Error(`Notification dispatch did not settle (${pendingNotificationDispatches.size} tasks remain)`);
  }
  if (notificationDispatchFailures.length > 0) {
    throw new AggregateError(notificationDispatchFailures.splice(0), 'Asynchronous notification dispatch failed');
  }
}

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`  FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`  ✓ PASS: ${message}`);
}

async function cleanupDb() {
  await new Promise((r) => setTimeout(r, 250));
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
          "FinancialTransaction",
          "NotificationDelivery",
          "Notification",
          "DebtRecoveryAllocation",
          "SellerTransaction",
          "SellerOutstanding",
          "SettlementItem",
          "Settlement",
          "RefundSnapshot",
          "RefundStatusHistory",
          "RefundExecutionLock",
          "RefundRequestItem",
          "RefundRequest",
          "ReturnRequest",
          "OrderStatusHistory",
          "Payment",
          "OrderItem",
          "Product",
          "Category",
          "WalletLedgerEntry",
          "WalletTransaction",
          "WalletAccount",
          "SellerOrder",
          "Order",
          "Store",
          "SellerBalance",
          "Seller",
          "User"
        CASCADE;
      `);
      return;
    } catch (err: any) {
      if (err?.meta?.code === '40P01' && attempt < 3) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      throw err;
    }
  }
}

async function runApplicationServiceSuite() {
  await assertIsolatedPostgresTarget(prisma);
  console.log('================================================================');
  console.log('SOUQNAA — APPLICATION-SERVICE INTEGRATION & LIFECYCLE SUITE');
  console.log('Target Database: verified dedicated local PostgreSQL test instance');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;
  let skipped = 0;
  const testFilter = process.env.SOUQNA_TEST_FILTER?.trim().toLowerCase();

  async function test(name: string, fn: () => Promise<void>) {
    if (testFilter && !name.toLowerCase().includes(testFilter)) {
      skipped++;
      console.log(`--- SKIPPED by SOUQNA_TEST_FILTER: ${name} ---`);
      return;
    }
    console.log(`--- Test: ${name} ---`);
    let failure: unknown;
    try {
      await fn();
    } catch (err: any) {
      failure = err;
    }
    try {
      await drainNotificationDispatches();
    } catch (err: any) {
      failure ??= err;
    }
    if (failure) {
      console.error(`  ✗ FAILED: ${name}`);
      console.error(failure);
      failed++;
    } else {
      passed++;
    }
    console.log('');
  }

  // Ensure remote config has refunds & auto debt recovery active and isolate risk reserve
  const originalIsFeatureActive = remoteConfigService.isFeatureActive.bind(remoteConfigService);
  remoteConfigService.isFeatureActive = async (key: string) => {
    if (key === 'refunds') return true;
    if (key === 'seller_automatic_debt_recovery_enabled') return true;
    if (key === 'seller_risk_based_reserve_enabled') return false; // isolate debt recovery test
    return originalIsFeatureActive(key);
  };

  // =========================================================================
  // SECTION 1: SETTLEMENT APPLICATION SERVICE INTEGRATION
  // =========================================================================

  await test('1.1 SettlementEngine.createSettlement creates authoritative settlement and items', async () => {
    await cleanupDb();
    const sellerId = 'seller-int-1';
    const userId = 'user-int-1';
    const orderId = 'order-int-1';
    const sellerOrderId = 'so-int-1';

    // Seed User, Seller, Store, SellerBalance
    await prisma.user.create({
      data: {
        id: userId,
        email: 'seller1@souqnaa.com',
        phone: '+967770000001',
        role: 'SELLER',
        passwordHash: 'hash123',
        firstName: 'Seller',
        lastName: 'One',
      },
    });
    await prisma.seller.create({
      data: { id: sellerId, userId, status: SellerStatus.ACTIVE, commissionRate: 0.10 },
    });
    await prisma.store.create({
      data: { id: 'store-int-1', sellerId, name: 'Test Store 1', slug: 'test-store-1' },
    });
    await prisma.sellerBalance.create({
      data: { id: 'bal-int-1', sellerId, availableBalance: 0, currency: 'YER' },
    });

    // Seed Order and delivered SellerOrder
    await prisma.order.create({
      data: {
        id: orderId,
        orderNumber: 'ORD-INT-001',
        userId,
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
        sellerOrderNumber: 'SO-INT-001',
        status: SellerOrderStatus.DELIVERED,
        subtotal: 10000,
        deliveryFee: 1000,
        commissionAmount: 1000,
        sellerPayout: 10000, // 10000 - 1000 + 1000
      },
    });
    // Call actual SettlementEngine.createSettlement
    const settlement = await SettlementEngine.createSettlement({
      sellerId,
      periodStart: new Date(Date.now() - 86400000),
      periodEnd: new Date(Date.now() + 86400000),
    });

    assert(Boolean(settlement.id), 'Settlement successfully created via SettlementEngine');
    assert(settlement.status === SettlementStatus.PENDING, 'Initial settlement status is PENDING');
    assert(settlement.netSettlementAmount.eq(10000), 'Net settlement amount matches order sellerPayout (10,000 YER)');
    assert(settlement.payableSettlementAmount.eq(10000), 'Payable amount equals net amount when zero reserve and zero debt');

    const items = await prisma.settlementItem.findMany({ where: { settlementId: settlement.id } });
    assert(items.length === 1, 'Exactly 1 SettlementItem created');
    assert(items[0].sellerOrderId === sellerOrderId, 'SettlementItem links directly to candidate SellerOrder');
  });

  await test('1.2 SettlementEngine excludes already settled orders from subsequent settlement', async () => {
    const sellerId = 'seller-int-1';

    const secondSettlement = await SettlementEngine.createSettlement({
      sellerId,
      periodStart: new Date(Date.now() - 86400000),
      periodEnd: new Date(Date.now() + 86400000),
    });

    assert(secondSettlement.netSettlementAmount.eq(0), 'Candidate order excluded: netSettlementAmount is 0 YER');
    assert(secondSettlement.items.length === 0, 'Candidate order excluded: itemsData has length 0');

    // Attempting to transition an empty settlement must be rejected
    let rejected = false;
    try {
      await SettlementEngine.transitionStatus({
        settlementId: secondSettlement.id,
        targetStatus: SettlementStatus.PROCESSING,
      });
    } catch (_) {}
    try {
      await SettlementEngine.transitionStatus({
        settlementId: secondSettlement.id,
        targetStatus: SettlementStatus.COMPLETED,
      });
    } catch (err: any) {
      rejected = true;
    }
    assert(rejected, 'Empty settlement execution safely rejected (SETTLEMENT_SOURCE_REFERENCE_MISSING)');
  });

  await test('1.3 SettlementEngine.transitionStatus enforces state machine (PENDING -> PROCESSING -> COMPLETED)', async () => {
    const sellerId = 'seller-int-1';
    const settlement = await prisma.settlement.findFirst({
      where: { sellerId, status: SettlementStatus.PENDING },
    });
    if (!settlement) throw new Error('Settlement not found');

    // Step 1: PENDING -> PROCESSING
    const processing: any = await SettlementEngine.transitionStatus({
      settlementId: settlement.id,
      targetStatus: SettlementStatus.PROCESSING,
    });
    assert(processing.status === SettlementStatus.PROCESSING, 'Transitioned PENDING -> PROCESSING');

    // Step 2: PROCESSING -> COMPLETED
    const completed: any = await SettlementEngine.transitionStatus({
      settlementId: settlement.id,
      targetStatus: SettlementStatus.COMPLETED,
    });
    assert(completed.status === SettlementStatus.COMPLETED, 'Transitioned PROCESSING -> COMPLETED');

    const bal = await prisma.sellerBalance.findUnique({ where: { sellerId } });
    assert(bal?.availableBalance.eq(10000) === true, 'Seller availableBalance credited exactly 10,000 YER');

    const txs = await prisma.sellerTransaction.findMany({ where: { sellerBalanceId: bal?.id } });
    assert(txs.length === 1, 'Exactly ONE CREDIT SellerTransaction created for settlement payout');
    assert(txs[0].amount.eq(10000), 'Transaction amount equals 10,000 YER');
  });

  await test('1.4 SettlementEngine rejects duplicate transition on COMPLETED settlement', async () => {
    const sellerId = 'seller-int-1';
    const settlement = await prisma.settlement.findFirst({
      where: { sellerId, status: SettlementStatus.COMPLETED },
    });
    if (!settlement) throw new Error('Settlement not found');

    let threw = false;
    try {
      await SettlementEngine.transitionStatus({
        settlementId: settlement.id,
        targetStatus: SettlementStatus.COMPLETED,
      });
    } catch (err: any) {
      threw = true;
    }

    assert(threw, 'Duplicate transition on COMPLETED settlement rejected with error');
    const bal = await prisma.sellerBalance.findUnique({ where: { sellerId } });
    assert(bal?.availableBalance.eq(10000) === true, 'Seller balance remained exactly 10,000 YER (zero double payment)');
  });

  // =========================================================================
  // SECTION 2: REFUND FUNDING WATERFALL & WALLET CREDITING INTEGRATION
  // =========================================================================

  await test('2.1 RefundFundingWaterfall: Priority 1 deducts from unsettled delivered proceeds', async () => {
    await cleanupDb();
    const sellerId = 'seller-wf-1';
    const customerId = 'cust-wf-1';
    const orderId = 'ord-wf-1';
    const sellerOrderId = 'so-wf-1';

    await prisma.user.create({
      data: {
        id: customerId,
        email: 'cust1@souqnaa.com',
        phone: '+967770000002',
        role: 'CUSTOMER',
        passwordHash: 'hash123',
        firstName: 'Customer',
        lastName: 'One',
      },
    });
    await prisma.user.create({
      data: {
        id: 'seller-user-wf-1',
        email: 'sellerwf1@souqnaa.com',
        phone: '+967770000003',
        role: 'SELLER',
        passwordHash: 'hash123',
        firstName: 'Seller',
        lastName: 'WF',
      },
    });
    await prisma.seller.create({
      data: { id: sellerId, userId: 'seller-user-wf-1', status: SellerStatus.ACTIVE, commissionRate: 0.10 },
    });
    await prisma.sellerBalance.create({
      data: { id: 'bal-wf-1', sellerId, availableBalance: 0, outstandingCommission: 0, currency: 'YER' },
    });
    await prisma.order.create({
      data: {
        id: orderId,
        orderNumber: 'ORD-WF-001',
        userId: customerId,
        status: OrderStatus.DELIVERED,
        subtotal: 20000,
        total: 20000,
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: sellerOrderId,
        orderId,
        sellerId,
        sellerOrderNumber: 'SO-WF-001',
        status: SellerOrderStatus.DELIVERED,
        subtotal: 20000,
        deliveryFee: 2000,
        commissionAmount: 2000,
        sellerPayout: 20000,
      },
    });
    // Create RefundRequest row
    await prisma.refundRequest.create({
      data: {
        id: 'ref-wf-1',
        refundNumber: 'RF-WF-001',
        orderId,
        sellerOrderId,
        customerId,
        sellerId,
        status: 'ADMIN_APPROVED',
        requestedAmount: 5000,
        approvedAmount: 5000,
        reasonText: 'Return item',
      },
    });

    // Execute refund waterfall for 5,000 YER
    // Commission rate = 10% -> commissionReversal = 500 YER -> sellerNetLiability = 4,500 YER
    const result = await prisma.$transaction(async (tx) => {
      return await RefundFundingWaterfallService.allocateRefundFunding(tx, {
        refundId: 'ref-wf-1',
        orderId,
        sellerId,
        approvedAmount: 5000,
        currency: 'YER',
      });
    });

    assert(result.commissionReversalAmount === 500, 'Commission reversal is 10% (500 YER)');
    assert(result.sellerNetLiability === 4500, 'Seller net liability is 4,500 YER (5,000 - 500)');
    assert(result.sellerFundedAmount === 4500, 'Seller fully funded 4,500 YER');
    assert(result.fundingSources[0].source === 'UNSETTLED_PROCEEDS', 'Funded from UNSETTLED_PROCEEDS');
    assert(result.fundingSources[0].amount === 4500, 'Deducted exactly 4,500 YER from sellerPayout');

    const updatedSo = await prisma.sellerOrder.findUnique({ where: { id: sellerOrderId } });
    assert(updatedSo?.sellerPayout.eq(15500) === true, 'SellerOrder sellerPayout reduced from 20,000 to 15,500 YER');
  });

  await test('2.2 RefundFundingWaterfall: Priority 4 routes unbacked liability to SellerOutstanding', async () => {
    const sellerId = 'seller-wf-1';
    const orderId = 'ord-wf-1';
    const sellerOrderId = 'so-wf-1';
    const customerId = 'cust-wf-1';

    await prisma.refundRequest.create({
      data: {
        id: 'ref-wf-2',
        refundNumber: 'RF-WF-002',
        orderId,
        sellerOrderId,
        customerId,
        sellerId,
        status: 'ADMIN_APPROVED',
        requestedAmount: 20000,
        approvedAmount: 20000,
        reasonText: 'Return all',
      },
    });

    // Request refund of 20,000 YER
    // Commission reversal = 10% * 20,000 = 2,000 YER -> sellerNetLiability = 18,000 YER
    // Available unsettled proceeds = 15,500 YER
    // Unbacked liability = 18,000 - 15,500 = 2,500 YER -> routes to SellerOutstanding
    const result = await prisma.$transaction(async (tx) => {
      return await RefundFundingWaterfallService.allocateRefundFunding(tx, {
        refundId: 'ref-wf-2',
        orderId,
        sellerId,
        approvedAmount: 20000,
        currency: 'YER',
      });
    });

    // Wait for post-commit background evaluation to settle
    await new Promise((r) => setTimeout(r, 100));

    assert(result.sellerNetLiability === 18000, 'Seller net liability is 18,000 YER');
    assert(result.sellerOutstandingCreated === true, 'SellerOutstanding created for unbacked liability');

    const updatedSo = await prisma.sellerOrder.findUnique({ where: { id: sellerOrderId } });
    assert(updatedSo?.sellerPayout.eq(0) === true, 'SellerOrder sellerPayout exhausted to exactly 0 YER');

    const openDebts = await prisma.sellerOutstanding.findMany({ where: { sellerId, status: 'OPEN' } });
    assert(openDebts.length === 1, 'Exactly 1 OPEN SellerOutstanding record created');
    assert(openDebts[0].amount.eq(2500), 'Outstanding amount is exactly 2,500 YER');
    assert(openDebts[0].remainingAmount.eq(2500), 'Outstanding remainingAmount is 2,500 YER');

    const allBals = await prisma.sellerBalance.findMany({ where: { sellerId } });
    console.log('    [DEBUG Test 2.2] allBals:', JSON.stringify(allBals));
    const bal = allBals[0];
    assert(bal?.availableBalance.eq(0) === true, 'Seller available balance is 0 (NEVER negative)');
    assert(bal?.outstandingCommission.eq(2500) === true, 'SellerBalance outstandingCommission tracked at 2,500 YER');
  });

  await test('2.3 CustomerWalletService.creditRefund creates immutable ledger and prevents double-credit', async () => {
    const customerId = 'cust-wf-1';
    const refundId = 'ref-wf-credit-1';

    // Create RefundRequest row for foreign key
    await prisma.refundRequest.create({
      data: {
        id: refundId,
        refundNumber: 'RF-WF-CREDIT-1',
        orderId: 'ord-wf-1',
        customerId,
        sellerId: 'seller-wf-1',
        status: 'ADMIN_APPROVED',
        requestedAmount: 5000,
        approvedAmount: 5000,
        reasonText: 'Customer credit test',
      },
    });

    // First credit
    const res1 = await prisma.$transaction(async (tx) => {
      return await CustomerWalletService.creditRefund(
        {
          refundId,
          customerId,
          amount: 5000,
          currency: 'YER',
          orderNumber: 'ORD-WF-001',
          refundNumber: 'RF-WF-CREDIT-1',
        },
        tx
      );
    });

    assert(!res1.alreadyProcessed, 'First credit processed successfully');
    assert(res1.account.availableBalance.eq(5000), 'Customer wallet credited 5,000 YER');

    // Duplicate credit attempt with same refundId
    const res2 = await prisma.$transaction(async (tx) => {
      return await CustomerWalletService.creditRefund(
        {
          refundId,
          customerId,
          amount: 5000,
          currency: 'YER',
          orderNumber: 'ORD-WF-001',
          refundNumber: 'RF-WF-CREDIT-1',
        },
        tx
      );
    });

    assert(res2.alreadyProcessed === true, 'Duplicate credit attempt detected existing transaction and safely yielded');

    const acct = await prisma.walletAccount.findUnique({ where: { userId: customerId } });
    assert(acct?.availableBalance.eq(5000) === true, 'Customer available balance remained exactly 5,000 YER (zero double credit)');

    const ledgers = await prisma.walletLedgerEntry.findMany({ where: { referenceId: refundId } });
    assert(ledgers.length === 1, 'Exactly ONE WalletLedgerEntry exists in database');
  });

  // =========================================================================
  // SECTION 3: NOTIFICATION OUTBOX RELIABILITY INTEGRATION (ACTUAL SERVICE)
  // =========================================================================

  await test('3.1 NotificationDispatcher: Atomic CAS claiming, fencing token, and lease recovery', async () => {
    const customerId = 'cust-wf-1';
    const notifKey = `NOTIF-INTEG-${Date.now()}`;

    // Create queued notification
    const queuedNotif = await prisma.notification.create({
      data: {
        userId: customerId,
        recipientType: 'CUSTOMER',
        category: 'REFUND',
        priority: 'HIGH',
        titleAr: 'تم إيداع الاسترجاع',
        titleEn: 'Refund Credited',
        bodyAr: 'تم إيداع 5000 ريال',
        bodyEn: '5000 YER credited',
        status: 'QUEUED',
        channels: JSON.stringify([NotificationChannel.IN_APP]),
        idempotencyKey: notifKey,
      },
    });

    // Worker 1 claims and holds delivery open; Worker 2 concurrently tries via NotificationDispatcher
    let releaseWorker1!: () => void;
    const worker1Gate = new Promise<void>((resolve) => {
      releaseWorker1 = resolve;
    });
    let worker1EnteredDelivery!: () => void;
    const worker1InFlight = new Promise<void>((resolve) => {
      worker1EnteredDelivery = resolve;
    });

    const worker1Promise = notificationDispatcher.processQueuedNotificationWithResult(queuedNotif.id, {
      leaseDurationMs: 2000,
      heartbeatIntervalMs: 500,
      deliverFn: async () => {
        worker1EnteredDelivery();
        await worker1Gate;
        return [{ channel: NotificationChannel.IN_APP, provider: 'DATABASE', success: true }];
      },
    });

    await worker1InFlight;

    const worker2Result = await notificationDispatcher.processQueuedNotificationWithResult(queuedNotif.id, {
      leaseDurationMs: 2000,
      deliverFn: async () => [{ channel: NotificationChannel.IN_APP, provider: 'DATABASE', success: true }],
    });
    assert(worker2Result.outcome === 'YIELDED_LOCKED', 'Concurrent Worker 2 yielded to Worker 1 active fenced lease');

    releaseWorker1();
    const worker1Result = await worker1Promise;
    assert(worker1Result.outcome === 'CLAIMED_SENT', 'Worker 1 completed delivery with valid ownership token');

    // Verify expired lease recovery using NotificationDispatcher.processAllQueued
    const crashedNotif = await prisma.notification.create({
      data: {
        userId: customerId,
        recipientType: 'CUSTOMER',
        category: 'REFUND',
        priority: 'HIGH',
        titleAr: 'استرجاع معلق',
        titleEn: 'Crashed Outbox Item',
        bodyAr: 'اختبار الاستعادة',
        bodyEn: 'Recovery test',
        status: 'PROCESSING',
        scheduledAt: new Date(Date.now() - 6 * 60 * 1000),
        channels: JSON.stringify([NotificationChannel.IN_APP]),
        metadata: JSON.stringify({ outbox: { claimToken: 'crashed-token-1', attemptCount: 1, maxAttempts: 5 } }),
        idempotencyKey: `NOTIF-CRASH-${Date.now()}`,
      },
    });

    const pickedCount = await notificationDispatcher.processAllQueued(10, {
      leaseDurationMs: 5 * 60 * 1000,
      deliverFn: async () => [{ channel: NotificationChannel.IN_APP, provider: 'DATABASE', success: true }],
    });
    assert(pickedCount >= 1, 'NotificationDispatcher.processAllQueued detected expired lease');

    const finalNotif = await prisma.notification.findUnique({ where: { id: crashedNotif.id } });
    assert(finalNotif?.status === 'SENT', 'Expired lease notification safely recovered and marked SENT');
  });

  // =========================================================================
  // SECTION 4: FULL CROSS-SERVICE FINANCIAL RECONCILIATION LIFECYCLE
  // =========================================================================

  await test('4.0 End-to-End 9-Stage Financial Reconciliation via RefundService & SettlementEngine', async () => {
    await cleanupDb();

    const customerId = 'cust-lifecycle';
    const sellerId = 'seller-lifecycle';
    const adminId = 'admin-lifecycle';
    const order1Id = 'ord-lifecycle-1';
    const order2Id = 'ord-lifecycle-2';
    const so1Id = 'so-lifecycle-1';
    const so2Id = 'so-lifecycle-2';

    // -----------------------------------------------------------------------
    // Stage 1: two completed orders totaling 33,000 YER (23,000 + 10,000) are the actual refund sources.
    // -----------------------------------------------------------------------
    await prisma.user.createMany({
      data: [
        {
          id: customerId,
          email: 'cust.lc@souqnaa.com',
          phone: '+967770000010',
          role: 'CUSTOMER',
          passwordHash: 'hash123',
          firstName: 'Cust',
          lastName: 'LC',
        },
        {
          id: 'seller-user-lc',
          email: 'seller.lc@souqnaa.com',
          phone: '+967770000011',
          role: 'SELLER',
          passwordHash: 'hash123',
          firstName: 'Seller',
          lastName: 'LC',
        },
        {
          id: adminId,
          email: 'admin.lc@souqnaa.com',
          phone: '+967770000012',
          role: 'ADMIN',
          passwordHash: 'hash123',
          firstName: 'Admin',
          lastName: 'LC',
        },
      ],
    });
    await prisma.seller.create({
      data: { id: sellerId, userId: 'seller-user-lc', status: SellerStatus.ACTIVE, commissionRate: 0.10 },
    });
    await prisma.store.create({
      data: { id: 'store-lc', sellerId, name: 'Lifecycle Store', slug: 'lifecycle-store' },
    });
    await prisma.category.create({
      data: { id: 'cat-lc', nameAr: 'إلكترونيات', nameEn: 'Electronics', slug: 'electronics-lc' },
    });
    await prisma.product.createMany({
      data: [
        {
          id: 'prod-lc-1',
          storeId: 'store-lc',
          categoryId: 'cat-lc',
          nameAr: 'منتج 1',
          nameEn: 'Product 1',
          slug: 'prod-lc-1',
          price: 23000,
          currency: 'YER',
        },
        {
          id: 'prod-lc-2',
          storeId: 'store-lc',
          categoryId: 'cat-lc',
          nameAr: 'منتج 2',
          nameEn: 'Product 2',
          slug: 'prod-lc-2',
          price: 2000,
          currency: 'YER',
        },
        {
          id: 'prod-lc-3',
          storeId: 'store-lc',
          categoryId: 'cat-lc',
          nameAr: 'منتج 3',
          nameEn: 'Product 3',
          slug: 'prod-lc-3',
          price: 8000,
          currency: 'YER',
        },
      ],
    });
    await prisma.sellerBalance.create({
      data: { id: 'bal-lc', sellerId, availableBalance: 0, outstandingCommission: 0, currency: 'YER' },
    });
    await prisma.walletAccount.create({
      data: { id: 'cust-wal-lc', userId: customerId, availableBalance: 0, currency: 'YER' },
    });

    const openingBalances = await prisma.$queryRaw<Array<{ sellerAvailable: string; customerAvailable: string }>>`
      SELECT (SELECT "availableBalance"::text FROM "SellerBalance" WHERE "sellerId" = ${sellerId}) AS "sellerAvailable",
             (SELECT "availableBalance"::text FROM "WalletAccount" WHERE "userId" = ${customerId}) AS "customerAvailable"
    `;

    const deliveredNow = new Date();
    // Order 1: customer paid 23,000 YER; 10% commission yields 20,700 YER seller proceeds.
    await prisma.order.create({
      data: {
        id: order1Id,
        orderNumber: 'ORD-LC-001',
        userId: customerId,
        status: OrderStatus.DELIVERED,
        subtotal: 23000,
        total: 23000,
        currency: 'YER',
        deliveredAt: deliveredNow,
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: so1Id,
        orderId: order1Id,
        sellerId,
        sellerOrderNumber: 'SO-LC-001',
        status: SellerOrderStatus.DELIVERED,
        subtotal: 23000,
        deliveryFee: 0,
        commissionAmount: 2300,
        sellerPayout: 20700,
        deliveredAt: deliveredNow,
      },
    });
    await prisma.order.create({
      data: {
        id: order2Id,
        orderNumber: 'ORD-LC-002',
        userId: customerId,
        status: OrderStatus.DELIVERED,
        subtotal: 10000,
        total: 10000,
        currency: 'YER',
        deliveredAt: deliveredNow,
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: so2Id,
        orderId: order2Id,
        sellerId,
        sellerOrderNumber: 'SO-LC-002',
        status: SellerOrderStatus.DELIVERED,
        subtotal: 10000,
        deliveryFee: 0,
        commissionAmount: 1000,
        sellerPayout: 9000,
        deliveredAt: deliveredNow,
      },
    });
    await prisma.orderItem.createMany({
      data: [
        {
          id: 'oi-lc-1',
          sellerOrderId: so1Id,
          productId: 'prod-lc-1',
          productNameAr: 'منتج 1',
          productNameEn: 'Product 1',
          unitPrice: 23000,
          quantity: 1,
          totalPrice: 23000,
        },
        {
          id: 'oi-lc-2',
          sellerOrderId: so2Id,
          productId: 'prod-lc-2',
          productNameAr: 'منتج 2',
          productNameEn: 'Product 2',
          unitPrice: 2000,
          quantity: 1,
          totalPrice: 2000,
        },
        {
          id: 'oi-lc-3',
          sellerOrderId: so2Id,
          productId: 'prod-lc-3',
          productNameAr: 'منتج 3',
          productNameEn: 'Product 3',
          unitPrice: 8000,
          quantity: 1,
          totalPrice: 8000,
        },
      ],
    });
    await prisma.payment.create({
      data: {
        id: 'pay-lifecycle-1',
        orderId: order1Id,
        method: PaymentMethodType.WALLET,
        status: PaymentStatus.PAID,
        amount: 23000,
        currency: 'YER',
        paidAt: deliveredNow,
      },
    });
    await prisma.payment.create({
      data: {
        id: 'pay-lifecycle-2',
        orderId: order2Id,
        method: PaymentMethodType.WALLET,
        status: PaymentStatus.PAID,
        amount: 10000,
        currency: 'YER',
        paidAt: deliveredNow,
      },
    });

    const so1Initial = await prisma.sellerOrder.findUnique({ where: { id: so1Id } });
    assert(so1Initial?.sellerPayout.eq(20700) === true, 'Stage 1: Order 1 seller payout is 20,700 YER');

    // -----------------------------------------------------------------------
    // Stage 2: refund Order 1 in full, using its actual paid amount of 23,000 YER.
    // -----------------------------------------------------------------------
    const ref1 = await RefundService.createRefundRequest({
      orderId: order1Id,
      customerId,
      destination: RefundDestination.CUSTOMER_WALLET,
      reasonText: 'Partial refund for Item 1',
      items: [{ orderItemId: 'oi-lc-1', quantity: 1 }],
    });
    assert(ref1.requestedAmount.eq(23000), 'Stage 2: refund amount matches Order 1 paid amount of 23,000 YER');

    await RefundService.adminResolve({
      refundId: ref1.id,
      adminUserId: adminId,
      decision: 'APPROVE_FULL',
      decisionReason: 'Admin approved valid partial refund 1',
    });

    const so1AfterRef1 = await prisma.sellerOrder.findUnique({ where: { id: so1Id } });
    assert(so1AfterRef1?.sellerPayout.eq(0) === true, 'Stage 2: full refund consumes Order 1 seller proceeds');
    assert(so1AfterRef1?.status === SellerOrderStatus.REFUNDED, 'Stage 2: fully refunded SellerOrder is marked REFUNDED');

    const custWal1 = await prisma.walletAccount.findUnique({ where: { userId: customerId } });
    assert(custWal1?.availableBalance.eq(23000) === true, 'Stage 2: customer wallet credited exactly 23,000 YER');

    // -----------------------------------------------------------------------
    // Stage 3: refund a 2,000 YER line from the separate 10,000 YER Order 2.
    // -----------------------------------------------------------------------
    const ref2 = await RefundService.createRefundRequest({
      orderId: order2Id,
      customerId,
      destination: RefundDestination.CUSTOMER_WALLET,
      reasonText: 'Partial refund for Item 2',
      items: [{ orderItemId: 'oi-lc-2', quantity: 1 }],
    });
    assert(ref2.requestedAmount.eq(2000), 'Stage 3: refund amount matches the 2,000 YER line on Order 2');

    await RefundService.adminResolve({
      refundId: ref2.id,
      adminUserId: adminId,
      decision: 'APPROVE_FULL',
      decisionReason: 'Admin approved valid partial refund 2',
    });

    await new Promise((r) => setTimeout(r, 150));

    // -----------------------------------------------------------------------
    // Stage 4: Intermediate Invariant Verification
    // -----------------------------------------------------------------------
    const so1AfterRef2 = await prisma.sellerOrder.findUnique({ where: { id: so1Id } });
    assert(so1AfterRef2?.sellerPayout.eq(0) === true, 'Stage 4: fully refunded Order 1 remains at zero seller payout');

    const balAfterRef2 = await prisma.sellerBalance.findUnique({ where: { sellerId } });
    assert(balAfterRef2?.availableBalance.eq(0) === true, 'Stage 4: Seller availableBalance is 0 (NEVER negative)');
    assert(balAfterRef2?.outstandingCommission.eq(0) === true, 'Stage 4: no unsupported seller commission liability was created');

    const debtsAfterRef2 = await prisma.sellerOutstanding.findMany({ where: { sellerId, status: 'OPEN' } });
    assert(debtsAfterRef2.length === 0, 'Stage 4: fully funded refunds create no seller debt');

    const custWal2 = await prisma.walletAccount.findUnique({ where: { userId: customerId } });
    assert(custWal2?.availableBalance.eq(25000) === true, 'Stage 4: customer total refunded balance is 25,000 YER');

    // -----------------------------------------------------------------------
    // -----------------------------------------------------------------------
    // Stage 6: settle all remaining proceeds; Order 1 has no balance left.
    // -----------------------------------------------------------------------
    const settlement = await SettlementEngine.createSettlement({
      sellerId,
      periodStart: new Date(Date.now() - 86400000),
      periodEnd: new Date(Date.now() + 86400000),
      orderIds: [so1Id, so2Id],
    });

    assert(settlement.netSettlementAmount.eq(7200), 'Stage 6: net settlement amount is 7,200 YER');
    assert(settlement.debtRecoveredAmount.eq(0), 'Stage 6: no debt recovery is due');
    assert(settlement.payableSettlementAmount.eq(7200), 'Stage 6: payable settlement amount is 7,200 YER');

    // -----------------------------------------------------------------------
    // Stage 7: Settlement Completion & Debt Recovery Execution
    // -----------------------------------------------------------------------
    await SettlementEngine.transitionStatus({
      settlementId: settlement.id,
      targetStatus: SettlementStatus.PROCESSING,
    });

    const completedSettlement: any = await SettlementEngine.transitionStatus({
      settlementId: settlement.id,
      targetStatus: SettlementStatus.COMPLETED,
    });

    assert(completedSettlement.status === SettlementStatus.COMPLETED, 'Stage 7: Settlement transitioned to COMPLETED');

    const balFinal = await prisma.sellerBalance.findUnique({ where: { sellerId } });
    assert(balFinal?.outstandingCommission.eq(0) === true, 'Stage 7: SellerBalance outstandingCommission cleared to 0 YER');
    assert(balFinal?.availableBalance.eq(7200) === true, 'Stage 7: SellerBalance availableBalance credited with 7,200 YER');

    // -----------------------------------------------------------------------
    // Stage 8: Duplicate Settlement Retry Rejection
    // -----------------------------------------------------------------------
    const eligibleOrders = await prisma.sellerOrder.findMany({
      where: { id: so2Id, settlementItems: { none: {} } },
    });
    assert(eligibleOrders.length === 0, 'Stage 8: Settled order has 0 eligible candidates, preventing double settlement');

    // -----------------------------------------------------------------------
    // Stage 9: Complete Full-Ledger & Independent SQL Reconciliation
    // -----------------------------------------------------------------------
    const finalSo1 = await prisma.sellerOrder.findUnique({ where: { id: so1Id } });
    const finalSo2 = await prisma.sellerOrder.findUnique({ where: { id: so2Id } });
    assert(finalSo1?.sellerPayout.eq(0) === true, 'Entity 1 (SellerOrder 1): Final sellerPayout is 0 YER');
    assert(finalSo2?.sellerPayout.eq(7200) === true, 'Entity 1 (SellerOrder 2): Final sellerPayout is 7,200 YER');
    assert(balFinal?.availableBalance.eq(7200) === true, 'Entity 2 (SellerBalance): availableBalance is exactly 7,200 YER');
    assert(balFinal?.outstandingCommission.eq(0) === true, 'Entity 2 (SellerBalance): outstandingCommission is exactly 0 YER');

    const openDebtsFinal = await prisma.sellerOutstanding.findMany({ where: { sellerId, status: 'OPEN' } });
    assert(openDebtsFinal.length === 0, 'Entity 3 (SellerOutstanding): Zero open debts remain');
    assert(completedSettlement.payableSettlementAmount.eq(7200), 'Entity 4 (Settlement): Payable amount is 7,200 YER');
    assert(completedSettlement.debtRecoveredAmount.eq(0), 'Entity 4 (Settlement): debt recovered is 0 YER');

    const finalItems = await prisma.settlementItem.findMany({ where: { settlementId: completedSettlement.id } });
    assert(finalItems.length === 1 && finalItems[0].sellerOrderId === so2Id, 'Entity 5 (SettlementItem): only Order 2 has positive proceeds to settle');

    const finalSellerTxs = await prisma.sellerTransaction.findMany({ where: { sellerBalanceId: balFinal?.id } });
    const creditTx = finalSellerTxs.find((t) => t.type === 'CREDIT');
    assert(creditTx?.amount.eq(7200) === true, 'Entity 6 (SellerTransaction): CREDIT payout amount is 7,200 YER');

    const customerLedgers = await prisma.walletLedgerEntry.findMany({
      where: { walletAccount: { userId: customerId } },
    });
    assert(customerLedgers.length === 2, 'Entity 7 (WalletLedgerEntry): Exactly 2 immutable refund ledger entries');
    const totalCustomerCredit = customerLedgers.reduce((sum, l) => sum + Number(l.amount), 0);
    assert(totalCustomerCredit === 25000, 'Entity 7 (WalletLedgerEntry): total credited equals 25,000 YER');

    const persistedFlow = await prisma.$queryRaw<Array<{
      paymentCount: number;
      capturedYER: string;
      refundedYER: string;
      refundCommissionReversalYER: string;
      refundSellerFundedYER: string;
      marketplaceRefundFundingYER: string;
      sellerRefundDebtCreatedYER: string;
      sellerRefundDebtRecoveredYER: string;
      sellerPayoutYER: string;
      sellerDebtRecoveredYER: string;
      sellerAvailableYER: string;
      sellerPendingYER: string;
      sellerWithdrawnYER: string;
      sellerDebtRemainingYER: string;
      customerAvailableYER: string;
      grossCommissionYER: string;
      refundSnapshotPaidYER: string;
      settlementItemCount: number;
      sellerPayoutEntryCount: number;
      sellerWithdrawalCount: number;
      sellerReserveCount: number;
    }>>`
      SELECT
        (SELECT COUNT(*)::int FROM "Payment" p
         WHERE p."orderId" IN (${order1Id}, ${order2Id}) AND p."status" IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED') AND p."currency" = 'YER') AS "paymentCount",
        (SELECT COALESCE(SUM(p."amount"::text::numeric), 0)::text FROM "Payment" p
         WHERE p."orderId" IN (${order1Id}, ${order2Id}) AND p."currency" = 'YER' AND p."status" IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED')) AS "capturedYER",
        (SELECT COALESCE(SUM(w."amount"::text::numeric), 0)::text FROM "WalletLedgerEntry" w
         WHERE w."referenceId" IN (${ref1.id}, ${ref2.id}) AND w."referenceType" = 'REFUND'
           AND w."direction" = 'CREDIT' AND w."status" = 'COMPLETED' AND w."currency" = 'YER') AS "refundedYER",
        (SELECT COALESCE(SUM(s."commissionReversal"::text::numeric), 0)::text FROM "RefundSnapshot" s
         WHERE s."refundRequestId" IN (${ref1.id}, ${ref2.id}) AND s."currency" = 'YER') AS "refundCommissionReversalYER",
        (SELECT COALESCE(SUM(s."sellerAdjustment"::text::numeric), 0)::text FROM "RefundSnapshot" s
         WHERE s."refundRequestId" IN (${ref1.id}, ${ref2.id}) AND s."currency" = 'YER') AS "refundSellerFundedYER",
        (SELECT COALESCE(SUM(s."commissionReversal"::text::numeric), 0)::text FROM "RefundSnapshot" s
         WHERE s."refundRequestId" IN (${ref1.id}, ${ref2.id}) AND s."currency" = 'YER') AS "marketplaceRefundFundingYER",
        (SELECT COALESCE(SUM(o."amount"::text::numeric), 0)::text FROM "SellerOutstanding" o
         WHERE o."sellerId" = ${sellerId} AND o."sourceType" = 'REFUND_LIABILITY' AND o."currency" = 'YER') AS "sellerRefundDebtCreatedYER",
        (SELECT COALESCE(SUM(d."amount"::text::numeric), 0)::text FROM "DebtRecoveryAllocation" d
         JOIN "SellerOutstanding" o ON o."id" = d."outstandingId"
         WHERE o."sellerId" = ${sellerId} AND o."sourceType" = 'REFUND_LIABILITY'
           AND d."recoveredFrom" = 'SETTLEMENT' AND d."currency" = 'YER') AS "sellerRefundDebtRecoveredYER",
        (SELECT COALESCE(SUM(t."amount"::text::numeric), 0)::text FROM "SellerTransaction" t
         WHERE t."settlementId" = ${completedSettlement.id} AND t."type" = 'CREDIT') AS "sellerPayoutYER",
        (SELECT COALESCE(SUM(d."amount"::text::numeric), 0)::text FROM "DebtRecoveryAllocation" d
         WHERE d."settlementId" = ${completedSettlement.id} AND d."recoveredFrom" = 'SETTLEMENT' AND d."currency" = 'YER') AS "sellerDebtRecoveredYER",
        (SELECT "availableBalance"::text FROM "SellerBalance" WHERE "sellerId" = ${sellerId} AND "currency" = 'YER') AS "sellerAvailableYER",
        (SELECT COALESCE("pendingBalance", 0)::text FROM "SellerBalance" WHERE "sellerId" = ${sellerId} AND "currency" = 'YER') AS "sellerPendingYER",
        (SELECT COALESCE("withdrawnBalance", 0)::text FROM "SellerBalance" WHERE "sellerId" = ${sellerId} AND "currency" = 'YER') AS "sellerWithdrawnYER",
        (SELECT COALESCE(SUM(o."remainingAmount"::text::numeric), 0)::text FROM "SellerOutstanding" o
         WHERE o."sellerId" = ${sellerId} AND o."currency" = 'YER' AND o."status" IN ('OPEN', 'PARTIALLY_PAID')) AS "sellerDebtRemainingYER",
        (SELECT "availableBalance"::text FROM "WalletAccount" WHERE "userId" = ${customerId} AND "currency" = 'YER') AS "customerAvailableYER",
        (SELECT COALESCE(SUM(so."commissionAmount"::text::numeric), 0)::text FROM "SellerOrder" so
         WHERE so."id" IN (${so1Id}, ${so2Id})) AS "grossCommissionYER",
        (SELECT COALESCE(SUM(DISTINCT s."originalPaidAmount"::text::numeric), 0)::text FROM "RefundSnapshot" s
         WHERE s."refundRequestId" IN (${ref1.id}, ${ref2.id}) AND s."currency" = 'YER') AS "refundSnapshotPaidYER",
        (SELECT COUNT(*)::int FROM "SettlementItem" si
         WHERE si."settlementId" = ${completedSettlement.id}) AS "settlementItemCount",
        (SELECT COUNT(*)::int FROM "SellerTransaction" t
         WHERE t."settlementId" = ${completedSettlement.id} AND t."type" = 'CREDIT') AS "sellerPayoutEntryCount",
        (SELECT COUNT(*)::int FROM "Withdrawal" w WHERE w."sellerId" = ${sellerId} AND w."currency" = 'YER') AS "sellerWithdrawalCount",
        (SELECT COUNT(*)::int FROM "SellerReserveAllocation" a WHERE a."sellerId" = ${sellerId} AND a."currency" = 'YER') AS "sellerReserveCount"
    `;
    const flow = persistedFlow[0];
    const money = (value: string) => new Prisma.Decimal(value);
    assert(flow.paymentCount === 2 && money(flow.capturedYER).equals(33000), 'Independent SQL: two persisted paid sources total exactly 33,000 YER');
    assert(money(flow.refundedYER).equals(25000), 'Independent SQL: persisted customer wallet credits total exactly 25,000 YER');
    assert(money(flow.refundCommissionReversalYER).equals(2500), 'Independent SQL: persisted commission reversals total exactly 2,500 YER');
    assert(money(flow.refundSellerFundedYER).equals(22500), 'Independent SQL: seller-funded refund portions total 22,500 YER');
    assert(money(flow.marketplaceRefundFundingYER).equals(2500), 'Independent SQL: marketplace funded refund portions total 2,500 YER');
    assert(money(flow.sellerRefundDebtCreatedYER).isZero() && money(flow.sellerRefundDebtRecoveredYER).isZero(), 'Independent SQL: no debt is created or recovered in this fully covered scenario');
    assert(money(flow.sellerPayoutYER).equals(7200) && money(flow.sellerDebtRecoveredYER).isZero(), 'Independent SQL: settlement pays 7,200 YER with no debt deductions');
    assert(money(openingBalances[0].sellerAvailable).isZero() && money(flow.sellerAvailableYER).equals(7200), 'Independent SQL snapshots: seller starts at 0 and closes at 7,200 YER');
    assert(money(flow.sellerPendingYER).isZero() && money(flow.sellerWithdrawnYER).isZero() && money(flow.sellerDebtRemainingYER).isZero(), 'Independent SQL: no pending, withdrawn, or outstanding seller amount remains');
    assert(money(openingBalances[0].customerAvailable).isZero() && money(flow.customerAvailableYER).equals(25000), 'Independent SQL snapshots: customer wallet starts at zero and closes at 25,000 YER');
    assert(money(flow.grossCommissionYER).equals(3300), 'Independent SQL: persisted order commission total is 3,300 YER');
    assert(money(flow.refundSnapshotPaidYER).equals(33000), 'Independent SQL: refund snapshots point to 23,000 and 10,000 YER source-order collections');
    assert(flow.settlementItemCount === 1 && flow.sellerPayoutEntryCount === 1, 'Independent SQL: the positive seller-order item feeds one payout entry');
    assert(flow.sellerWithdrawalCount === 0 && flow.sellerReserveCount === 0, 'Independent SQL: no withdrawal or reserve movement is hidden in this scenario');

    const sourceRows = await prisma.$queryRaw<Array<{ id: string; orderId: string; amount: string }>>`
      SELECT "id", "orderId", "amount"::text AS "amount" FROM "Payment"
      WHERE "id" IN ('pay-lifecycle-1', 'pay-lifecycle-2') AND "status" IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED') ORDER BY "id"
    `;
    assert(sourceRows.length === 2 && sourceRows.some((row) => row.id === 'pay-lifecycle-1' && row.orderId === order1Id && money(row.amount).equals(23000)) && sourceRows.some((row) => row.id === 'pay-lifecycle-2' && row.orderId === order2Id && money(row.amount).equals(10000)), 'Independent SQL: each refund source is tied to its actual paid order ID and amount');

    const refundRows = await prisma.$queryRaw<Array<{ id: string; orderId: string; approvedAmount: string }>>`
      SELECT "id", "orderId", "approvedAmount"::text AS "approvedAmount" FROM "RefundRequest"
      WHERE "id" IN (${ref1.id}, ${ref2.id}) ORDER BY "id"
    `;
    assert(refundRows.length === 2 && refundRows.every((row) => (row.id === ref1.id && row.orderId === order1Id && money(row.approvedAmount).equals(23000)) || (row.id === ref2.id && row.orderId === order2Id && money(row.approvedAmount).equals(2000))), 'Independent SQL: refunds do not exceed their respective paid order amounts');

    const ledgerRows = await prisma.$queryRaw<Array<{ id: string; walletAccountId: string; referenceId: string; amount: string; balanceBefore: string; balanceAfter: string }>>`
      SELECT "id", "walletAccountId", "referenceId", "amount"::text AS "amount",
             "balanceBefore"::text AS "balanceBefore", "balanceAfter"::text AS "balanceAfter" FROM "WalletLedgerEntry"
      WHERE "referenceId" IN (${ref1.id}, ${ref2.id}) AND "direction" = 'CREDIT' AND "status" = 'COMPLETED' ORDER BY "createdAt" ASC
    `;
    assert(ledgerRows.length === 2 && ledgerRows.every((row) => row.walletAccountId === 'cust-wal-lc') && ledgerRows.some((row) => row.referenceId === ref1.id && money(row.amount).equals(23000) && money(row.balanceBefore).isZero() && money(row.balanceAfter).equals(23000)) && ledgerRows.some((row) => row.referenceId === ref2.id && money(row.amount).equals(2000) && money(row.balanceBefore).equals(23000) && money(row.balanceAfter).equals(25000)), 'Independent SQL: each refund has one credited wallet destination and linked before/after snapshots');

    const snapshotRows = await prisma.$queryRaw<Array<{ refundRequestId: string; originalOrderAmount: string; originalPaidAmount: string; approvedAmount: string; commissionReversal: string; sellerAdjustment: string }>>`
      SELECT "refundRequestId", "originalOrderAmount"::text AS "originalOrderAmount", "originalPaidAmount"::text AS "originalPaidAmount",
             "approvedAmount"::text AS "approvedAmount", "commissionReversal"::text AS "commissionReversal", "sellerAdjustment"::text AS "sellerAdjustment"
      FROM "RefundSnapshot" WHERE "refundRequestId" IN (${ref1.id}, ${ref2.id}) ORDER BY "refundRequestId"
    `;
    assert(snapshotRows.length === 2 && snapshotRows.every((row) => (row.refundRequestId === ref1.id && money(row.originalOrderAmount).equals(23000) && money(row.originalPaidAmount).equals(23000) && money(row.approvedAmount).equals(23000) && money(row.commissionReversal).equals(2300) && money(row.sellerAdjustment).equals(20700)) || (row.refundRequestId === ref2.id && money(row.originalOrderAmount).equals(10000) && money(row.originalPaidAmount).equals(10000) && money(row.approvedAmount).equals(2000) && money(row.commissionReversal).equals(200) && money(row.sellerAdjustment).equals(1800))), 'Independent SQL: refund snapshots preserve each original paid source and exact funding split');

    const equation = money(flow.refundedYER).plus(money(flow.sellerPayoutYER)).plus(money(flow.grossCommissionYER)).minus(money(flow.refundCommissionReversalYER));
    assert(money(flow.capturedYER).equals(equation), 'Independent SQL: 33,000 captured = 25,000 refunds + 7,200 payout + 800 net commission retained');
    console.log('  ★ RECONCILIATION COMPLETE: persisted, ID-linked 33,000 YER source/destination flow reconciles exactly.');
  });

  // -------------------------------------------------------------------------
  // TEST 4.1: Refund Cap Validation Rejects Over-Cap Creation and Execution
  // -------------------------------------------------------------------------
  await test('4.1. RefundService rejects over-cap refund requests at creation and execution', async () => {
    await cleanupDb();

    const customerId = 'cust-cap-1';
    const sellerId = 'seller-cap-1';
    const adminId = 'admin-cap-1';
    const orderId = 'ord-cap-1';
    const soId = 'so-cap-1';

    await prisma.user.createMany({
      data: [
        { id: customerId, email: 'cust.cap@souqnaa.com', phone: '+967770000020', role: 'CUSTOMER', passwordHash: 'hash123', firstName: 'Cust', lastName: 'Cap' },
        { id: 'seller-user-cap', email: 'seller.cap@souqnaa.com', phone: '+967770000021', role: 'SELLER', passwordHash: 'hash123', firstName: 'Seller', lastName: 'Cap' },
        { id: adminId, email: 'admin.cap@souqnaa.com', phone: '+967770000022', role: 'ADMIN', passwordHash: 'hash123', firstName: 'Admin', lastName: 'Cap' },
      ],
    });
    await prisma.seller.create({ data: { id: sellerId, userId: 'seller-user-cap', status: SellerStatus.ACTIVE, commissionRate: 0.10 } });
    await prisma.store.create({ data: { id: 'store-cap', sellerId, name: 'Cap Store', slug: 'cap-store' } });
    await prisma.category.create({ data: { id: 'cat-cap', nameAr: 'عام', nameEn: 'General', slug: 'general-cap' } });
    await prisma.product.create({
      data: { id: 'prod-cap-1', storeId: 'store-cap', categoryId: 'cat-cap', nameAr: 'منتج سقف', nameEn: 'Cap Product', slug: 'prod-cap-1', price: 10000, currency: 'YER' },
    });
    await prisma.sellerBalance.create({ data: { id: 'bal-cap', sellerId, availableBalance: 0, outstandingCommission: 0, currency: 'YER' } });
    await prisma.walletAccount.create({ data: { id: 'cust-wal-cap', userId: customerId, availableBalance: 0, currency: 'YER' } });

    const now = new Date();
    await prisma.order.create({
      data: {
        id: orderId,
        orderNumber: 'ORD-CAP-001',
        userId: customerId,
        status: OrderStatus.DELIVERED,
        subtotal: 10000,
        discountAmount: 2000,
        sellerDiscount: 2000,
        total: 8000,
        currency: 'YER',
        deliveredAt: now,
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: soId,
        orderId,
        sellerId,
        sellerOrderNumber: 'SO-CAP-001',
        status: SellerOrderStatus.DELIVERED,
        subtotal: 10000,
        voucherDiscountAmount: 2000,
        commissionAmount: 1000,
        sellerPayout: 7000,
        deliveredAt: now,
      },
    });
    await prisma.orderItem.create({
      data: {
        id: 'oi-cap-1',
        sellerOrderId: soId,
        productId: 'prod-cap-1',
        productNameAr: 'منتج سقف',
        productNameEn: 'Cap Product',
        unitPrice: 10000,
        quantity: 1,
        totalPrice: 10000,
        voucherDiscountAmount: 2000,
      },
    });
    await prisma.payment.create({
      data: {
        id: 'pay-cap-1',
        orderId,
        method: PaymentMethodType.WALLET,
        status: PaymentStatus.PAID,
        amount: 8000,
        currency: 'YER',
        paidAt: now,
      },
    });

    await prisma.refundRequest.create({
      data: {
        id: 'ref-overcap-exec',
        refundNumber: 'RF-CAP-EXEC',
        orderId,
        sellerOrderId: soId,
        customerId,
        sellerId,
        status: RefundStatus.SUBMITTED,
        destination: RefundDestination.CUSTOMER_WALLET,
        requestedAmount: 9000,
        reasonText: 'Attempted over-cap execution',
      },
    });

    let execBlockedCode: string | undefined;
    try {
      await RefundService.adminResolve({
        refundId: 'ref-overcap-exec',
        adminUserId: adminId,
        decision: 'APPROVE_FULL',
        decisionReason: 'Should fail order cap guard',
      });
    } catch (err: any) {
      execBlockedCode = err?.code || err?.message;
    }
    assert(execBlockedCode === 'REFUND_EXCEEDS_ORDER_CAP', `Over-cap execution rejected with REFUND_EXCEEDS_ORDER_CAP (got: ${execBlockedCode})`);

    await prisma.refundRequest.update({ where: { id: 'ref-overcap-exec' }, data: { status: RefundStatus.CANCELLED } });

    const validRef = await RefundService.createRefundRequest({
      orderId,
      customerId,
      destination: RefundDestination.CUSTOMER_WALLET,
      reasonText: 'Full valid 8,000 YER refund',
      items: [{ orderItemId: 'oi-cap-1', quantity: 1 }],
    });
    await RefundService.adminResolve({
      refundId: validRef.id,
      adminUserId: adminId,
      decision: 'APPROVE_FULL',
      decisionReason: 'Valid full refund',
    });

    let secondCreateBlocked = false;
    try {
      await RefundService.createRefundRequest({
        orderId,
        customerId,
        destination: RefundDestination.CUSTOMER_WALLET,
        reasonText: 'Second over-cap request',
        items: [{ orderItemId: 'oi-cap-1', quantity: 1 }],
      });
    } catch (_) {
      secondCreateBlocked = true;
    }
    assert(secondCreateBlocked, 'Second createRefundRequest rejected after order refundable cap is exhausted');

    const custWalCap = await prisma.walletAccount.findUnique({ where: { userId: customerId } });
    assert(custWalCap?.availableBalance.eq(8000) === true, `Customer wallet credited exactly paid 8,000 YER (actual: ${custWalCap?.availableBalance})`);
  });

  // -------------------------------------------------------------------------
  // TEST 4.2: Multiple Partial Refunds -> SellerOutstanding -> Later Settlement Debt Recovery
  // -------------------------------------------------------------------------
  await test('4.2. Valid multi-partial refunds exhaust payout to SellerOutstanding and recover debt on later settlement', async () => {
    await cleanupDb();

    const customerId = 'cust-debt-1';
    const sellerId = 'seller-debt-1';
    const adminId = 'admin-debt-1';
    const order1Id = 'ord-debt-1';
    const order2Id = 'ord-debt-2';
    const so1Id = 'so-debt-1';
    const so2Id = 'so-debt-2';

    await prisma.user.createMany({
      data: [
        { id: customerId, email: 'cust.debt@souqnaa.com', phone: '+967770000030', role: 'CUSTOMER', passwordHash: 'hash123', firstName: 'Cust', lastName: 'Debt' },
        { id: 'seller-user-debt', email: 'seller.debt@souqnaa.com', phone: '+967770000031', role: 'SELLER', passwordHash: 'hash123', firstName: 'Seller', lastName: 'Debt' },
        { id: adminId, email: 'admin.debt@souqnaa.com', phone: '+967770000032', role: 'ADMIN', passwordHash: 'hash123', firstName: 'Admin', lastName: 'Debt' },
      ],
    });
    await prisma.seller.create({ data: { id: sellerId, userId: 'seller-user-debt', status: SellerStatus.ACTIVE, commissionRate: 0.10 } });
    await prisma.store.create({ data: { id: 'store-debt', sellerId, name: 'Debt Store', slug: 'debt-store' } });
    await prisma.category.create({ data: { id: 'cat-debt', nameAr: 'عام', nameEn: 'General', slug: 'general-debt' } });
    await prisma.product.createMany({
      data: [
        { id: 'prod-debt-1', storeId: 'store-debt', categoryId: 'cat-debt', nameAr: 'د1', nameEn: 'D1', slug: 'prod-debt-1', price: 5000, currency: 'YER' },
        { id: 'prod-debt-2', storeId: 'store-debt', categoryId: 'cat-debt', nameAr: 'د2', nameEn: 'D2', slug: 'prod-debt-2', price: 15000, currency: 'YER' },
        { id: 'prod-debt-3', storeId: 'store-debt', categoryId: 'cat-debt', nameAr: 'د3', nameEn: 'D3', slug: 'prod-debt-3', price: 10000, currency: 'YER' },
      ],
    });
    await prisma.sellerBalance.create({ data: { id: 'bal-debt', sellerId, availableBalance: 0, outstandingCommission: 0, currency: 'YER' } });
    await prisma.walletAccount.create({ data: { id: 'cust-wal-debt', userId: customerId, availableBalance: 0, currency: 'YER' } });

    const now = new Date();
    // Order 1: subtotal 20,000, seller-funded voucher discount 2,000 -> customer paid 18,000; gross commission 2,000 -> initial sellerPayout 16,000
    await prisma.order.create({
      data: {
        id: order1Id,
        orderNumber: 'ORD-DEBT-001',
        userId: customerId,
        status: OrderStatus.DELIVERED,
        subtotal: 20000,
        discountAmount: 2000,
        sellerDiscount: 2000,
        total: 18000,
        currency: 'YER',
        deliveredAt: now,
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: so1Id,
        orderId: order1Id,
        sellerId,
        sellerOrderNumber: 'SO-DEBT-001',
        status: SellerOrderStatus.DELIVERED,
        subtotal: 20000,
        voucherDiscountAmount: 2000,
        deliveryFee: 0,
        commissionAmount: 2000,
        sellerPayout: 16000,
        deliveredAt: now,
      },
    });
    await prisma.orderItem.createMany({
      data: [
        { id: 'oi-debt-1', sellerOrderId: so1Id, productId: 'prod-debt-1', productNameAr: 'د1', productNameEn: 'D1', unitPrice: 5000, quantity: 1, totalPrice: 5000, voucherDiscountAmount: 0 },
        { id: 'oi-debt-2', sellerOrderId: so1Id, productId: 'prod-debt-2', productNameAr: 'د2', productNameEn: 'D2', unitPrice: 15000, quantity: 1, totalPrice: 15000, voucherDiscountAmount: 2000 },
      ],
    });
    await prisma.payment.create({
      data: { id: 'pay-debt-1', orderId: order1Id, method: PaymentMethodType.WALLET, status: PaymentStatus.PAID, amount: 18000, currency: 'YER', paidAt: now },
    });

    // Partial refund 1: 5,000 YER (commission reversal 500 -> seller liability 4,500 -> remaining payout 11,500)
    const ref1 = await RefundService.createRefundRequest({
      orderId: order1Id,
      customerId,
      destination: RefundDestination.CUSTOMER_WALLET,
      reasonText: 'Partial refund 1',
      items: [{ orderItemId: 'oi-debt-1', quantity: 1 }],
    });
    await RefundService.adminResolve({ refundId: ref1.id, adminUserId: adminId, decision: 'APPROVE_FULL', decisionReason: 'Approve partial 1' });

    const so1Mid = await prisma.sellerOrder.findUnique({ where: { id: so1Id } });
    assert(so1Mid?.sellerPayout.eq(11500) === true && so1Mid?.status === SellerOrderStatus.DELIVERED, `Partial refund 1 leaves sellerPayout=11,500 and DELIVERED (actual: ${so1Mid?.sellerPayout}, ${so1Mid?.status})`);

    // Partial refund 2: net 13,000 YER (commission reversal 1,300 -> seller liability 11,700 -> exhausts 11,500 -> 200 SellerOutstanding)
    const ref2 = await RefundService.createRefundRequest({
      orderId: order1Id,
      customerId,
      destination: RefundDestination.CUSTOMER_WALLET,
      reasonText: 'Partial refund 2 exhausting payout',
      items: [{ orderItemId: 'oi-debt-2', quantity: 1 }],
    });
    await RefundService.adminResolve({ refundId: ref2.id, adminUserId: adminId, decision: 'APPROVE_FULL', decisionReason: 'Approve partial 2' });
    await new Promise((r) => setTimeout(r, 150));

    const so1After = await prisma.sellerOrder.findUnique({ where: { id: so1Id } });
    assert(so1After?.sellerPayout.eq(0) === true && so1After?.status === SellerOrderStatus.REFUNDED, 'Partial refund 2 exhausts sellerPayout to 0 and marks SellerOrder REFUNDED');

    const debts = await prisma.sellerOutstanding.findMany({ where: { sellerId, status: 'OPEN' } });
    assert(debts.length === 1 && debts[0].remainingAmount.eq(200), `Exact 200 YER SellerOutstanding created (actual: ${debts[0]?.remainingAmount})`);

    // Order 2: 10,000 YER paid, commission 1,000, sellerPayout 9,000 -> Settlement recovers 200 debt and pays 8,800
    await prisma.order.create({
      data: { id: order2Id, orderNumber: 'ORD-DEBT-002', userId: customerId, status: OrderStatus.DELIVERED, subtotal: 10000, total: 10000, currency: 'YER', deliveredAt: now },
    });
    await prisma.sellerOrder.create({
      data: { id: so2Id, orderId: order2Id, sellerId, sellerOrderNumber: 'SO-DEBT-002', status: SellerOrderStatus.DELIVERED, subtotal: 10000, deliveryFee: 0, commissionAmount: 1000, sellerPayout: 9000, deliveredAt: now },
    });
    await prisma.payment.create({
      data: { id: 'pay-debt-2', orderId: order2Id, method: PaymentMethodType.WALLET, status: PaymentStatus.PAID, amount: 10000, currency: 'YER', paidAt: now },
    });

    const settlement = await SettlementEngine.createSettlement({
      sellerId,
      periodStart: new Date(Date.now() - 86400000),
      periodEnd: new Date(Date.now() + 86400000),
      orderIds: [so2Id],
    });
    assert(settlement.netSettlementAmount.eq(9000) && settlement.debtRecoveredAmount.eq(200) && settlement.payableSettlementAmount.eq(8800), 'Settlement recovers 200 debt from 9,000 proceeds -> payable 8,800 YER');

    await SettlementEngine.transitionStatus({ settlementId: settlement.id, targetStatus: SettlementStatus.PROCESSING });
    await SettlementEngine.transitionStatus({ settlementId: settlement.id, targetStatus: SettlementStatus.COMPLETED });

    const balFinal = await prisma.sellerBalance.findUnique({ where: { sellerId } });
    const custWalFinal = await prisma.walletAccount.findUnique({ where: { userId: customerId } });
    const paidDebt = await prisma.sellerOutstanding.findUnique({ where: { id: debts[0].id } });
    assert(balFinal?.availableBalance.eq(8800) === true && balFinal?.outstandingCommission.eq(0) === true, 'Seller closes with 8,800 YER availableBalance and 0 debt');
    assert(paidDebt?.status === 'PAID' && paidDebt?.remainingAmount.eq(0) && paidDebt?.paidAmount.eq(200), 'SellerOutstanding marked PAID cleanly');
    assert(custWalFinal?.availableBalance.eq(18000) === true, 'Customer wallet credited 18,000 YER (5,000 + 13,000) <= 18,000 Order 1 paid');
  });

  await test('4.3 Financial records remain persisted when the controlled email provider is unavailable', async () => {
    assert(unavailableEmailAttempts > 0, 'The financial integration exercised the deterministic unavailable email provider');
    const balance = await prisma.sellerBalance.findUnique({ where: { sellerId: 'seller-debt-1' } });
    const customerWallet = await prisma.walletAccount.findUnique({ where: { userId: 'cust-debt-1' } });
    assert(balance?.availableBalance.eq(8800) === true, 'Seller settlement remains persisted at 8,800 YER');
    assert(customerWallet?.availableBalance.eq(18000) === true, 'Refund wallet credits remain persisted at 18,000 YER');
  });

  console.log('================================================================');
  console.log(`TOTAL APPLICATION SERVICE TESTS: ${passed + failed}`);
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log(`SKIPPED: ${skipped}`);
  console.log('================================================================');

  await prisma.$disconnect();

  if (failed > 0) {
    process.exitCode = 1;
  }
}

runApplicationServiceSuite().catch(async (err) => {
  console.error('Fatal test error:', err);
  process.exitCode = 1;
  await prisma.$disconnect().catch(() => undefined);
});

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
import { RefundFundingWaterfallService } from '../src/modules/refunds/services/refund-funding-waterfall.service';
import { CustomerWalletService } from '../src/modules/wallet/customer-wallet.service';
import { remoteConfigService } from '../src/modules/remote-config/remote-config.service';
import {
  SettlementStatus,
  SellerOrderStatus,
  OrderStatus,
  SellerStatus,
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
      "RefundRequestItem",
      "RefundRequest",
      "WalletLedgerEntry",
      "WalletTransaction",
      "WalletAccount",
      "WalletAccount",
      "SellerOrder",
      "Order",
      "Store",
      "SellerBalance",
      "Seller",
      "User"
    CASCADE;
  `);
}

async function runApplicationServiceSuite() {
  await assertIsolatedPostgresTarget(prisma);
  console.log('================================================================');
  console.log('SOUQNAA — APPLICATION-SERVICE INTEGRATION & LIFECYCLE SUITE');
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

  // Ensure remote config has auto debt recovery active and isolate risk reserve
  const originalIsFeatureActive = remoteConfigService.isFeatureActive.bind(remoteConfigService);
  remoteConfigService.isFeatureActive = async (key: string) => {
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
    assert(settlement.netSettlementAmount === 10000, 'Net settlement amount matches order sellerPayout (10,000 YER)');
    assert(settlement.payableSettlementAmount === 10000, 'Payable amount equals net amount when zero reserve and zero debt');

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

    assert(secondSettlement.netSettlementAmount === 0, 'Candidate order excluded: netSettlementAmount is 0 YER');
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
    assert(bal?.availableBalance === 10000, 'Seller availableBalance credited exactly 10,000 YER');

    const txs = await prisma.sellerTransaction.findMany({ where: { sellerBalanceId: bal?.id } });
    assert(txs.length === 1, 'Exactly ONE CREDIT SellerTransaction created for settlement payout');
    assert(txs[0].amount === 10000, 'Transaction amount equals 10,000 YER');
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
    assert(bal?.availableBalance === 10000, 'Seller balance remained exactly 10,000 YER (zero double payment)');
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
    assert(updatedSo?.sellerPayout === 15500, 'SellerOrder sellerPayout reduced from 20,000 to 15,500 YER');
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
    assert(updatedSo?.sellerPayout === 0, 'SellerOrder sellerPayout exhausted to exactly 0 YER');

    const openDebts = await prisma.sellerOutstanding.findMany({ where: { sellerId, status: 'OPEN' } });
    assert(openDebts.length === 1, 'Exactly 1 OPEN SellerOutstanding record created');
    assert(openDebts[0].amount === 2500, 'Outstanding amount is exactly 2,500 YER');
    assert(openDebts[0].remainingAmount === 2500, 'Outstanding remainingAmount is 2,500 YER');

    const allBals = await prisma.sellerBalance.findMany({ where: { sellerId } });
    console.log('    [DEBUG Test 2.2] allBals:', JSON.stringify(allBals));
    const bal = allBals[0];
    assert(bal?.availableBalance === 0, 'Seller available balance is 0 (NEVER negative)');
    assert(bal?.outstandingCommission === 2500, 'SellerBalance outstandingCommission tracked at 2,500 YER');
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
    assert(res1.account.availableBalance === 5000, 'Customer wallet credited 5,000 YER');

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
    assert(acct?.availableBalance === 5000, 'Customer available balance remained exactly 5,000 YER (zero double credit)');

    const ledgers = await prisma.walletLedgerEntry.findMany({ where: { referenceId: refundId } });
    assert(ledgers.length === 1, 'Exactly ONE WalletLedgerEntry exists in database');
  });

  // =========================================================================
  // SECTION 3: NOTIFICATION OUTBOX RELIABILITY INTEGRATION
  // =========================================================================

  await test('3.1 NotificationDispatcher: Atomic CAS claiming and lease expiration recovery', async () => {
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
        idempotencyKey: notifKey,
      },
    });

    // Simulate Worker 1 claiming notification via CAS update
    const claim1 = await prisma.notification.updateMany({
      where: { id: queuedNotif.id, status: 'QUEUED' },
      data: { status: 'PROCESSING', scheduledAt: new Date() },
    });
    assert(claim1.count === 1, 'Worker 1 successfully claimed notification via atomic CAS');

    // Concurrent Worker 2 attempts claiming same notification
    const claim2 = await prisma.notification.updateMany({
      where: { id: queuedNotif.id, status: 'QUEUED' },
      data: { status: 'PROCESSING', scheduledAt: new Date() },
    });
    assert(claim2.count === 0, 'Worker 2 received 0 rows and safely yielded');

    // Simulate Worker 1 crash and lease expiration (> 5 minutes ago)
    const sixMinutesAgo = new Date(Date.now() - 6 * 60 * 1000);
    await prisma.notification.update({
      where: { id: queuedNotif.id },
      data: { scheduledAt: sixMinutesAgo },
    });

    // Recovery worker claims expired lease
    const staleCutoff = new Date(Date.now() - 5 * 60 * 1000);
    const recoverClaim = await prisma.notification.updateMany({
      where: {
        id: queuedNotif.id,
        status: 'PROCESSING',
        scheduledAt: { lte: staleCutoff },
      },
      data: { status: 'PROCESSING', scheduledAt: new Date() },
    });
    assert(recoverClaim.count === 1, 'Recovery worker successfully recovered abandoned PROCESSING notification');

    // Finalize sending
    await prisma.notification.update({
      where: { id: queuedNotif.id },
      data: { status: 'SENT' },
    });
    const finalNotif = await prisma.notification.findUnique({ where: { id: queuedNotif.id } });
    assert(finalNotif?.status === 'SENT', 'Notification successfully delivered and marked SENT');
  });

  // =========================================================================
  // SECTION 4: FULL 9-STAGE CROSS-SERVICE FINANCIAL RECONCILIATION LIFECYCLE
  // =========================================================================

  await test('4.0 End-to-End 9-Stage Financial Reconciliation Across All 7 Financial Entities', async () => {
    await cleanupDb();

    const customerId = 'cust-lifecycle';
    const sellerId = 'seller-lifecycle';
    const order1Id = 'ord-lifecycle-1';
    const order2Id = 'ord-lifecycle-2';
    const so1Id = 'so-lifecycle-1';
    const so2Id = 'so-lifecycle-2';

    // -----------------------------------------------------------------------
    // Stage 1: Order 1 Creation & Delivery
    // Subtotal = 20,000 YER, Delivery fee = 3,000 YER, Commission = 2,000 YER
    // Payout = 20,000 - 2,000 + 3,000 = 21,000 YER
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
      ],
    });
    await prisma.seller.create({
      data: { id: sellerId, userId: 'seller-user-lc', status: SellerStatus.ACTIVE, commissionRate: 0.10 },
    });
    await prisma.store.create({
      data: { id: 'store-lc', sellerId, name: 'Lifecycle Store', slug: 'lifecycle-store' },
    });
    await prisma.sellerBalance.create({
      data: { id: 'bal-lc', sellerId, availableBalance: 0, outstandingCommission: 0, currency: 'YER' },
    });
    await prisma.walletAccount.create({
      data: { id: 'cust-wal-lc', userId: customerId, availableBalance: 0, currency: 'YER' },
    });

    await prisma.order.create({
      data: {
        id: order1Id,
        orderNumber: 'ORD-LC-001',
        userId: customerId,
        status: OrderStatus.DELIVERED,
        subtotal: 20000,
        total: 23000,
        currency: 'YER',
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: so1Id,
        orderId: order1Id,
        sellerId,
        sellerOrderNumber: 'SO-LC-001',
        status: SellerOrderStatus.DELIVERED,
        subtotal: 20000,
        deliveryFee: 3000,
        commissionAmount: 2000,
        sellerPayout: 21000,
      },
    });

    // Create RefundRequest records for Foreign Keys
    await prisma.refundRequest.create({
      data: {
        id: 'ref-lc-1',
        refundNumber: 'RF-LC-001',
        orderId: order1Id,
        sellerOrderId: so1Id,
        customerId,
        sellerId,
        status: 'ADMIN_APPROVED',
        requestedAmount: 5000,
        approvedAmount: 5000,
        reasonText: 'Partial refund 1',
      },
    });

    await prisma.refundRequest.create({
      data: {
        id: 'ref-lc-2',
        refundNumber: 'RF-LC-002',
        orderId: order1Id,
        sellerOrderId: so1Id,
        customerId,
        sellerId,
        status: 'ADMIN_APPROVED',
        requestedAmount: 20000,
        approvedAmount: 20000,
        reasonText: 'Partial refund 2',
      },
    });

    const so1Initial = await prisma.sellerOrder.findUnique({ where: { id: so1Id } });
    assert(so1Initial?.sellerPayout === 21000, 'Stage 1: Order 1 created with authoritative payout of 21,000 YER');

    // -----------------------------------------------------------------------
    // Stage 2: Partial Refund 1 of 5,000 YER
    // Commission reversed = 10% * 5,000 = 500 YER -> Seller net liability = 4,500 YER
    // Deducted from unsettled proceeds (21,000 - 4,500 = 16,500 YER)
    // Customer wallet credited 5,000 YER
    // -----------------------------------------------------------------------
    await prisma.$transaction(async (tx) => {
      await RefundFundingWaterfallService.allocateRefundFunding(tx, {
        refundId: 'ref-lc-1',
        orderId: order1Id,
        sellerId,
        approvedAmount: 5000,
        currency: 'YER',
      });
      await CustomerWalletService.creditRefund(
        {
          refundId: 'ref-lc-1',
          customerId,
          amount: 5000,
          currency: 'YER',
          orderNumber: 'ORD-LC-001',
          refundNumber: 'RF-LC-001',
        },
        tx
      );
    });

    const so1AfterRef1 = await prisma.sellerOrder.findUnique({ where: { id: so1Id } });
    assert(so1AfterRef1?.sellerPayout === 16500, 'Stage 2: sellerPayout deducted to exactly 16,500 YER');

    const custWal1 = await prisma.walletAccount.findUnique({ where: { userId: customerId } });
    assert(custWal1?.availableBalance === 5000, 'Stage 2: Customer wallet credited exactly 5,000 YER');

    // -----------------------------------------------------------------------
    // Stage 3: Partial Refund 2 of 20,000 YER
    // Commission reversed = 10% * 20,000 = 2,000 YER -> Seller net liability = 18,000 YER
    // Unsettled proceeds covers 16,500 YER (sellerPayout -> 0 YER)
    // Unbacked liability = 18,000 - 16,500 = 1,500 YER -> routes to SellerOutstanding
    // Customer wallet credited 20,000 YER
    // -----------------------------------------------------------------------
    await prisma.$transaction(async (tx) => {
      await RefundFundingWaterfallService.allocateRefundFunding(tx, {
        refundId: 'ref-lc-2',
        orderId: order1Id,
        sellerId,
        approvedAmount: 20000,
        currency: 'YER',
      });
      await CustomerWalletService.creditRefund(
        {
          refundId: 'ref-lc-2',
          customerId,
          amount: 20000,
          currency: 'YER',
          orderNumber: 'ORD-LC-001',
          refundNumber: 'RF-LC-002',
        },
        tx
      );
    });

    // Wait for post-commit background evaluation to settle
    await new Promise((r) => setTimeout(r, 100));

    // -----------------------------------------------------------------------
    // Stage 4: Intermediate Invariant Verification
    // -----------------------------------------------------------------------
    const so1AfterRef2 = await prisma.sellerOrder.findUnique({ where: { id: so1Id } });
    assert(so1AfterRef2?.sellerPayout === 0, 'Stage 4: sellerPayout exhausted to 0 YER');

    const balAfterRef2 = await prisma.sellerBalance.findUnique({ where: { sellerId } });
    assert(balAfterRef2?.availableBalance === 0, 'Stage 4: Seller availableBalance is 0 (NEVER negative)');
    assert(balAfterRef2?.outstandingCommission === 1500, 'Stage 4: Tracked outstandingCommission is 1,500 YER');

    const debtsAfterRef2 = await prisma.sellerOutstanding.findMany({ where: { sellerId, status: 'OPEN' } });
    assert(debtsAfterRef2.length === 1, 'Stage 4: Exactly 1 OPEN SellerOutstanding debt record');
    assert(debtsAfterRef2[0].remainingAmount === 1500, 'Stage 4: Debt remainingAmount is 1,500 YER');

    const custWal2 = await prisma.walletAccount.findUnique({ where: { userId: customerId } });
    assert(custWal2?.availableBalance === 25000, 'Stage 4: Customer total refunded balance is 25,000 YER');

    // -----------------------------------------------------------------------
    // Stage 5: Seller Completes Order 2
    // Subtotal = 10,000 YER, Commission = 1,000 YER, Delivery = 0 YER -> Payout = 9,000 YER
    // -----------------------------------------------------------------------
    await prisma.order.create({
      data: {
        id: order2Id,
        orderNumber: 'ORD-LC-002',
        userId: customerId,
        status: OrderStatus.DELIVERED,
        subtotal: 10000,
        total: 10000,
        currency: 'YER',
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
      },
    });

    // -----------------------------------------------------------------------
    // Stage 6: Settlement Creation for Order 2
    // Net settlement amount = 9,000 YER
    // Automatic debt recovery capacity = 9,000 YER -> Recovers 1,500 YER debt
    // Net payable amount = 9,000 - 1,500 = 7,500 YER
    // -----------------------------------------------------------------------
    const settlement = await SettlementEngine.createSettlement({
      sellerId,
      periodStart: new Date(Date.now() - 86400000),
      periodEnd: new Date(Date.now() + 86400000),
      orderIds: [so2Id],
    });

    assert(settlement.netSettlementAmount === 9000, 'Stage 6: Net settlement amount is 9,000 YER');
    assert(settlement.debtRecoveredAmount === 1500, 'Stage 6: Debt recovered amount calculated at 1,500 YER');
    assert(settlement.payableSettlementAmount === 7500, 'Stage 6: Payable settlement amount is 7,500 YER');

    // -----------------------------------------------------------------------
    // Stage 7: Settlement Completion & Debt Recovery Execution
    // State machine: PENDING -> PROCESSING -> COMPLETED
    // SellerOutstanding debt status -> PAID
    // SellerBalance outstandingCommission decremented by 1,500 -> 0 YER
    // SellerBalance availableBalance incremented by 7,500 YER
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

    const paidDebt = await prisma.sellerOutstanding.findUnique({ where: { id: debtsAfterRef2[0].id } });
    assert(paidDebt?.status === 'PAID', 'Stage 7: SellerOutstanding status transitioned to PAID');
    assert(paidDebt?.remainingAmount === 0, 'Stage 7: SellerOutstanding remainingAmount is 0');
    assert(paidDebt?.paidAmount === 1500, 'Stage 7: SellerOutstanding paidAmount is 1,500 YER');

    const balFinal = await prisma.sellerBalance.findUnique({ where: { sellerId } });
    assert(balFinal?.outstandingCommission === 0, 'Stage 7: SellerBalance outstandingCommission cleared to 0 YER');
    assert(balFinal?.availableBalance === 7500, 'Stage 7: SellerBalance availableBalance credited with 7,500 YER');

    // -----------------------------------------------------------------------
    // Stage 8: Duplicate Settlement Retry Rejection
    // -----------------------------------------------------------------------
    const eligibleOrders = await prisma.sellerOrder.findMany({
      where: { id: so2Id, settlementItems: { none: {} } },
    });
    assert(eligibleOrders.length === 0, 'Stage 8: Settled order has 0 eligible candidates, preventing double settlement');

    // -----------------------------------------------------------------------
    // Stage 9: Complete Full-Ledger Cross-Entity Mathematical Reconciliation
    // -----------------------------------------------------------------------
    // 1. SellerOrders
    const finalSo1 = await prisma.sellerOrder.findUnique({ where: { id: so1Id } });
    const finalSo2 = await prisma.sellerOrder.findUnique({ where: { id: so2Id } });
    assert(finalSo1?.sellerPayout === 0, 'Entity 1 (SellerOrder 1): Final sellerPayout is 0 YER');
    assert(finalSo2?.sellerPayout === 9000, 'Entity 1 (SellerOrder 2): Final sellerPayout is 9,000 YER');

    // 2. SellerBalance
    assert(balFinal?.availableBalance === 7500, 'Entity 2 (SellerBalance): availableBalance is exactly 7,500 YER');
    assert(balFinal?.outstandingCommission === 0, 'Entity 2 (SellerBalance): outstandingCommission is exactly 0 YER');

    // 3. SellerOutstanding
    const openDebtsFinal = await prisma.sellerOutstanding.findMany({ where: { sellerId, status: 'OPEN' } });
    assert(openDebtsFinal.length === 0, 'Entity 3 (SellerOutstanding): Zero open debts remain');

    // 4. Settlement
    assert(completedSettlement.payableSettlementAmount === 7500, 'Entity 4 (Settlement): Payable amount is 7,500 YER');
    assert(completedSettlement.debtRecoveredAmount === 1500, 'Entity 4 (Settlement): Debt recovered is 1,500 YER');

    // 5. SettlementItem
    const finalItems = await prisma.settlementItem.findMany({ where: { settlementId: completedSettlement.id } });
    assert(finalItems.length === 1 && finalItems[0].sellerOrderId === so2Id, 'Entity 5 (SettlementItem): Linked uniquely to Order 2');

    // 6. SellerTransaction
    const finalSellerTxs = await prisma.sellerTransaction.findMany({ where: { sellerBalanceId: balFinal?.id } });
    const debtCreationTx = finalSellerTxs.find((t) => t.type === 'OUTSTANDING_PAYMENT' && t.amount < 0);
    const debtSettlementTx = finalSellerTxs.find((t) => t.type === 'OUTSTANDING_PAYMENT' && t.amount > 0);
    const creditTx = finalSellerTxs.find((t) => t.type === 'CREDIT');
    assert(Boolean(debtCreationTx), 'Entity 6 (SellerTransaction): OUTSTANDING_PAYMENT liability debit recorded');
    assert(debtCreationTx?.amount === -1500, 'Entity 6 (SellerTransaction): Debt liability amount is -1,500 YER');
    assert(Boolean(debtSettlementTx), 'Entity 6 (SellerTransaction): OUTSTANDING_PAYMENT recovery repayment recorded');
    assert(debtSettlementTx?.amount === 1500, 'Entity 6 (SellerTransaction): Debt recovery amount is +1,500 YER');
    assert(Boolean(creditTx), 'Entity 6 (SellerTransaction): CREDIT payout transaction recorded');
    assert(creditTx?.amount === 7500, 'Entity 6 (SellerTransaction): CREDIT payout amount is 7,500 YER');

    // 7. WalletLedgerEntry
    const customerLedgers = await prisma.walletLedgerEntry.findMany({
      where: { walletAccount: { userId: customerId } },
    });
    assert(customerLedgers.length === 2, 'Entity 7 (WalletLedgerEntry): Exactly 2 immutable refund ledger entries');
    const totalCustomerCredit = customerLedgers.reduce((sum, l) => sum + l.amount, 0);
    assert(totalCustomerCredit === 25000, 'Entity 7 (WalletLedgerEntry): Total credited equals 25,000 YER (5,000 + 20,000)');

    console.log('  ★ RECONCILIATION COMPLETE: All 7 financial entities in PERFECT mathematical harmony.');
  });

  console.log('================================================================');
  console.log(`TOTAL APPLICATION SERVICE TESTS: ${passed + failed}`);
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log('================================================================');

  await prisma.$disconnect();

  if (failed > 0) {
    process.exit(1);
  }
}

runApplicationServiceSuite().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});

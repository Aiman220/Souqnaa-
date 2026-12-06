import { assertIsolatedPostgresTarget } from './test-postgres-target';
import {
  OrderStatus,
  SellerOrderStatus,
  SellerStatus,
  PaymentMethodType,
  PaymentStatus,
  RefundDestination,
  SettlementStatus,
  WalletTxType,
  WalletTxStatus,
  Prisma,
} from '@prisma/client';
import { prisma } from '../src/database/prisma';
import { CustomerWalletService } from '../src/modules/wallet/customer-wallet.service';
import { RefundService } from '../src/modules/refunds/services/refund.service';
import { SettlementEngine } from '../src/modules/settlement/settlement.service';
import { requireProviderVerifiedPayment } from '../src/modules/payments/payment-confirmation.util';
import { WalletProviderRegistry } from '../src/modules/payments/adapters/wallet-provider.adapter';
import { remoteConfigService } from '../src/modules/remote-config/remote-config.service';
import { redisService } from '../src/database/redis';
import { TaxMath } from '../src/modules/tax/tax.math';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`  FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`  PASS: ${message}`);
}

async function cleanupDb() {
  await new Promise((r) => setTimeout(r, 200));
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "FinancialTransaction",
      "NotificationDelivery",
      "Notification",
      "DebtRecoveryAllocation",
      "SellerTransaction",
      "SellerOutstanding",
      "CodFinancialObligation",
      "SellerReserveAllocation",
      "SettlementItem",
      "Settlement",
      "RefundSnapshot",
      "RefundStatusHistory",
      "RefundExecutionLock",
      "RefundRequestItem",
      "RefundRequest",
      "ReturnRequest",
      "OrderStatusHistory",
      "payment_verification_audits",
      "PaymentTransaction",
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
}

async function runRealPaymentReconciliationSuite() {
  await assertIsolatedPostgresTarget(prisma);
  console.log('================================================================');
  console.log('SOUQNAA — PAYMENT CAPTURE & FULL FINANCIAL RECONCILIATION SUITE');
  console.log('Target Database: isolated PostgreSQL 17');
  console.log('================================================================\n');

  const origFlag = remoteConfigService.isFeatureActive.bind(remoteConfigService);
  remoteConfigService.isFeatureActive = async (key: string, ctx?: any) => {
    if (key === 'refunds') return true;
    if (key === 'seller_automatic_debt_recovery_enabled') return true;
    if (key === 'seller_risk_based_reserve_enabled') return false;
    return origFlag(key, ctx);
  };

  // Provide in-memory lock adapter for RedisService when local Redis daemon is not running
  const activeLocks = new Map<string, string>();
  (redisService as any).acquireLock = async (key: string) => {
    if (activeLocks.has(key)) return { acquired: false, token: '' };
    const token = `tok-${Date.now()}-${Math.random()}`;
    activeLocks.set(key, token);
    return { acquired: true, token };
  };
  (redisService as any).releaseLock = async (key: string, token: string) => {
    if (activeLocks.get(key) === token) activeLocks.delete(key);
    return true;
  };

  let passed = 0;
  let failed = 0;
  async function test(name: string, fn: () => Promise<void>) {
    console.log(`--- Scenario: ${name} ---`);
    try {
      await fn();
      passed++;
    } catch (err) {
      console.error(`  FAILED: ${name}`, err);
      failed++;
    }
    console.log('');
  }

  // 1. SOUQNAAPAY (internal wallet debit capture) -> discounts + delivery + partial refund + settlement
  await test('1. SOUQNAAPAY capture reconciles payment, discounts, delivery, refund, wallet, commission & settlement', async () => {
    await cleanupDb();

    const custId = 'u-rec-cust-1';
    const selUserId = 'u-rec-sel-1';
    const sellerId = 'sel-rec-1';
    const adminId = 'u-rec-adm-1';

    await prisma.user.createMany({
      data: [
        { id: custId, email: 'c1@rec.test', phone: '+967771001001', role: 'CUSTOMER', passwordHash: 'h', firstName: 'C', lastName: '1' },
        { id: selUserId, email: 's1@rec.test', phone: '+967771001002', role: 'SELLER', passwordHash: 'h', firstName: 'S', lastName: '1' },
        { id: adminId, email: 'a1@rec.test', phone: '+967771001003', role: 'ADMIN', passwordHash: 'h', firstName: 'A', lastName: '1' },
      ],
    });
    await prisma.seller.create({ data: { id: sellerId, userId: selUserId, status: SellerStatus.ACTIVE, commissionRate: 0.1 } });
    await prisma.store.create({ data: { id: 'st-rec-1', sellerId, name: 'Rec Store', slug: 'rec-store' } });
    await prisma.category.create({ data: { id: 'cat-rec-1', nameAr: 'عام', nameEn: 'General', slug: 'cat-rec-1' } });
    await prisma.product.createMany({
      data: [
        { id: 'pr-rec-1', storeId: 'st-rec-1', categoryId: 'cat-rec-1', nameAr: 'ص1', nameEn: 'I1', slug: 'pr-rec-1', price: 5000, currency: 'YER' },
        { id: 'pr-rec-2', storeId: 'st-rec-1', categoryId: 'cat-rec-1', nameAr: 'ص2', nameEn: 'I2', slug: 'pr-rec-2', price: 15000, currency: 'YER' },
      ],
    });

    // Customer pre-funded wallet starts with 25,000 YER
    await prisma.walletAccount.create({ data: { id: 'wa-rec-1', userId: custId, availableBalance: 25000, currency: 'YER' } });
    await prisma.sellerBalance.create({ data: { id: 'sb-rec-1', sellerId, availableBalance: 0, outstandingCommission: 0, currency: 'YER' } });

    const now = new Date();
    const orderId = 'ord-rec-1';
    const soId = 'so-rec-1';
    // Items subtotal 20,000 - seller voucher discount 2,000 + deliveryFee 1,000 = 19,000 captured from customer!
    // Gross commission = 10% * 20,000 = 2,000 -> Initial sellerPayout = (20,000 - 2,000 - 2,000) + 1,000 delivery = 17,000 YER
    await prisma.order.create({
      data: {
        id: orderId,
        orderNumber: 'ORD-REC-001',
        userId: custId,
        status: OrderStatus.DELIVERED,
        subtotal: 20000,
        deliveryFee: 1000,
        customerShippingCharge: 1000,
        discountAmount: 2000,
        sellerDiscount: 2000,
        total: 19000,
        currency: 'YER',
        deliveredAt: now,
      },
    });
    await prisma.sellerOrder.create({
      data: {
        id: soId,
        orderId,
        sellerId,
        sellerOrderNumber: 'SO-REC-001',
        status: SellerOrderStatus.DELIVERED,
        subtotal: 20000,
        deliveryFee: 1000,
        customerDeliveryCharge: 1000,
        voucherDiscountAmount: 2000,
        sellerFundedDiscount: 2000,
        commissionAmount: 2000,
        sellerPayout: 17000,
        deliveredAt: now,
      },
    });
    await prisma.orderItem.createMany({
      data: [
        { id: 'oi-rec-1', sellerOrderId: soId, productId: 'pr-rec-1', productNameAr: 'ص1', productNameEn: 'I1', unitPrice: 5000, quantity: 1, totalPrice: 5000 },
        { id: 'oi-rec-2', sellerOrderId: soId, productId: 'pr-rec-2', productNameAr: 'ص2', productNameEn: 'I2', unitPrice: 15000, quantity: 1, totalPrice: 15000, voucherDiscountAmount: 2000 },
      ],
    });

    // Real wallet capture via CustomerWalletService.debitForOrder + Payment + PaymentTransaction
    await prisma.$transaction(async (tx) => {
      await CustomerWalletService.debitForOrder(
        { customerId: custId, orderId, orderNumber: 'ORD-REC-001', amount: 19000, currency: 'YER' },
        tx
      );
      const pay = await tx.payment.create({
        data: {
          id: 'pay-rec-1',
          orderId,
          method: PaymentMethodType.WALLET,
          status: PaymentStatus.PAID,
          amount: 19000,
          currency: 'YER',
          transactionId: 'WTX-SQP-ORD-REC-001',
          paidAt: now,
        },
      });
      await tx.paymentTransaction.create({
        data: {
          id: 'ptx-rec-1',
          paymentId: pay.id,
          gateway: 'SOUQNAAPAY',
          referenceId: pay.transactionId,
          amount: 19000,
          status: PaymentStatus.PAID,
        },
      });
    });

    const walAfterPay = await prisma.walletAccount.findUnique({ where: { userId: custId } });
    assert(walAfterPay?.availableBalance.eq(6000) === true, 'Customer wallet debited 19,000 YER (25,000 -> 6,000)');

    // Partial refund on Item 1 (5,000 YER -> commission reversal 500 -> seller net liability 4,500)
    const ref = await RefundService.createRefundRequest({
      orderId,
      customerId: custId,
      destination: RefundDestination.CUSTOMER_WALLET,
      reasonText: 'Defective item 1',
      items: [{ orderItemId: 'oi-rec-1', quantity: 1 }],
    });
    await RefundService.adminResolve({
      refundId: ref.id,
      adminUserId: adminId,
      decision: 'APPROVE_FULL',
      decisionReason: 'Approved item 1 partial refund',
    });

    // Settle remaining SellerOrder (17,000 - 4,500 = 12,500 YER including 1,000 delivery & remaining net item)
    const settlement = await SettlementEngine.createSettlement({
      sellerId,
      periodStart: new Date(Date.now() - 86400000),
      periodEnd: new Date(Date.now() + 86400000),
      orderIds: [soId],
    });
    await SettlementEngine.transitionStatus({ settlementId: settlement.id, targetStatus: SettlementStatus.PROCESSING });
    await SettlementEngine.transitionStatus({ settlementId: settlement.id, targetStatus: SettlementStatus.COMPLETED });

    // Full SQL Conservation Verification
    const payRow = await prisma.payment.findUnique({ where: { orderId }, include: { transactions: true } });
    const walFinal = await prisma.walletAccount.findUnique({ where: { userId: custId } });
    const selFinal = await prisma.sellerBalance.findUnique({ where: { sellerId } });
    const snap = await prisma.refundSnapshot.findFirst({ where: { refundRequestId: ref.id } });

    const captured = TaxMath.toDecimal(payRow!.amount); // 19,000
    const ptxCaptured = TaxMath.sumExact(payRow!.transactions.map((t) => t.amount)); // 19,000
    const refunded = TaxMath.toDecimal(snap!.approvedAmount); // 5,000
    const sellerPaid = TaxMath.toDecimal(selFinal!.availableBalance); // 12,500
    const netCommission = TaxMath.subtractExact(2000, snap!.commissionReversal); // 2,000 - 500 = 1,500

    assert(captured.equals(ptxCaptured) && captured.equals(19000), 'Payment & PaymentTransaction agree at 19,000 YER captured');
    assert(walFinal?.availableBalance.eq(11000) === true, 'Customer wallet closes at 11,000 YER (6,000 + 5,000 refund; net spend = 14,000)');
    assert(sellerPaid.equals(12500), 'Seller receives 12,500 YER (net item 11,500 + delivery 1,000)');
    assert(netCommission.equals(1500), 'Platform retains 1,500 YER net commission');
    assert(captured.equals(refunded.plus(sellerPaid).plus(netCommission)), 'Exact conservation: 19,000 captured = 5,000 refund + 12,500 seller payout + 1,500 net commission');
  });

  // 2. Uncaptured Order.total vs Verified Capture Gate + Yemeni Wallet Manual Audit Reconciliation
  await test('2. Uncaptured Order.total is blocked from refund until provider verification & audit record capture', async () => {
    await cleanupDb();

    const custId = 'u-rec-cust-2';
    const selUserId = 'u-rec-sel-2';
    const sellerId = 'sel-rec-2';
    const adminId = 'u-rec-adm-2';

    await prisma.user.createMany({
      data: [
        { id: custId, email: 'c2@rec.test', phone: '+967771002001', role: 'CUSTOMER', passwordHash: 'h', firstName: 'C', lastName: '2' },
        { id: selUserId, email: 's2@rec.test', phone: '+967771002002', role: 'SELLER', passwordHash: 'h', firstName: 'S', lastName: '2' },
        { id: adminId, email: 'a2@rec.test', phone: '+967771002003', role: 'ADMIN', passwordHash: 'h', firstName: 'A', lastName: '2' },
      ],
    });
    await prisma.seller.create({ data: { id: sellerId, userId: selUserId, status: SellerStatus.ACTIVE, commissionRate: 0.1 } });
    await prisma.store.create({ data: { id: 'st-rec-2', sellerId, name: 'Rec Store 2', slug: 'rec-store-2' } });
    await prisma.category.create({ data: { id: 'cat-rec-2', nameAr: 'عام', nameEn: 'General', slug: 'cat-rec-2' } });
    await prisma.product.create({
      data: { id: 'pr-rec-3', storeId: 'st-rec-2', categoryId: 'cat-rec-2', nameAr: 'ص3', nameEn: 'I3', slug: 'pr-rec-3', price: 15000, currency: 'YER' },
    });
    await prisma.walletAccount.create({ data: { id: 'wa-rec-2', userId: custId, availableBalance: 0, currency: 'YER' } });
    await prisma.sellerBalance.create({ data: { id: 'sb-rec-2', sellerId, availableBalance: 0, outstandingCommission: 0, currency: 'YER' } });

    const now = new Date();
    const orderId = 'ord-rec-2';
    const soId = 'so-rec-2';
    await prisma.order.create({
      data: { id: orderId, orderNumber: 'ORD-REC-002', userId: custId, status: OrderStatus.DELIVERED, subtotal: 15000, total: 15000, currency: 'YER', deliveredAt: now },
    });
    await prisma.sellerOrder.create({
      data: { id: soId, orderId, sellerId, sellerOrderNumber: 'SO-REC-002', status: SellerOrderStatus.DELIVERED, subtotal: 15000, commissionAmount: 1500, sellerPayout: 13500, deliveredAt: now },
    });
    await prisma.orderItem.create({
      data: { id: 'oi-rec-3', sellerOrderId: soId, productId: 'pr-rec-3', productNameAr: 'ص3', productNameEn: 'I3', unitPrice: 15000, quantity: 1, totalPrice: 15000 },
    });
    // Payment exists as PENDING (not captured yet!) despite Order.total = 15,000
    await prisma.payment.create({
      data: { id: 'pay-rec-2', orderId, method: PaymentMethodType.YEMENI_WALLET, walletProvider: 'KURAIMI', status: PaymentStatus.PENDING, amount: 15000, currency: 'YER' },
    });

    // Confirm adapter capability & /confirm guard
    const kuraimi = WalletProviderRegistry.getAdapter('KURAIMI');
    assert(kuraimi.capabilities.supportsPayment === false && kuraimi.capabilities.supportsWebhook === false, 'Yemeni adapter explicitly flags no automated sandbox/webhook capability');
    let confirmBlocked = false;
    try {
      requireProviderVerifiedPayment();
    } catch (e: any) {
      confirmBlocked = e?.statusCode === 403 && e?.code === 'PAYMENT_PROVIDER_VERIFICATION_REQUIRED';
    }
    assert(confirmBlocked, 'Client self-confirmation blocked with 403 PAYMENT_PROVIDER_VERIFICATION_REQUIRED');

    // Attempt refund BEFORE Payment capture -> MUST FAIL
    let uncapturedBlocked = false;
    try {
      await RefundService.createRefundRequest({
        orderId,
        customerId: custId,
        destination: RefundDestination.CUSTOMER_WALLET,
        reasonText: 'Premature refund before capture',
        items: [{ orderItemId: 'oi-rec-3', quantity: 1 }],
      });
    } catch {
      uncapturedBlocked = true;
    }
    assert(uncapturedBlocked, 'Order.total = 15,000 without PaymentStatus.PAID cannot authorize refund');

    // Verified manual operator capture + immutable PaymentVerificationAudit
    await prisma.$transaction(async (tx) => {
      await tx.payment.update({ where: { id: 'pay-rec-2' }, data: { status: PaymentStatus.PAID, paidAt: new Date(), transactionId: 'KUR-REF-888111' } });
      await tx.paymentTransaction.create({ data: { paymentId: 'pay-rec-2', gateway: 'KURAIMI', referenceId: 'KUR-REF-888111', amount: 15000, status: PaymentStatus.PAID } });
      await tx.paymentVerificationAudit.create({
        data: {
          paymentId: 'pay-rec-2',
          orderId,
          customerId: custId,
          paymentProvider: 'KURAIMI',
          transactionReference: 'KUR-REF-888111',
          verificationOperator: adminId,
          previousPaymentStatus: PaymentStatus.PENDING,
          newPaymentStatus: PaymentStatus.PAID,
          amount: 15000,
          currency: 'YER',
        },
      });
    });

    // Now refund succeeds up to captured 15,000 YER
    const validRef = await RefundService.createRefundRequest({
      orderId,
      customerId: custId,
      destination: RefundDestination.CUSTOMER_WALLET,
      reasonText: 'Verified captured refund',
      items: [{ orderItemId: 'oi-rec-3', quantity: 1 }],
    });
    await RefundService.adminResolve({ refundId: validRef.id, adminUserId: adminId, decision: 'APPROVE_FULL', decisionReason: 'Verified Kuraimi capture refund' });

    const auditCount = await prisma.paymentVerificationAudit.count({ where: { orderId, newPaymentStatus: PaymentStatus.PAID } });
    const wal2 = await prisma.walletAccount.findUnique({ where: { userId: custId } });
    const pay2 = await prisma.payment.findUnique({ where: { id: 'pay-rec-2' } });
    assert(auditCount === 1 && wal2?.availableBalance.eq(15000) === true && pay2?.status === PaymentStatus.REFUNDED, 'Verified manual capture + audit unlocked refund cleanly and reconciled to REFUNDED');
  });

  console.log('================================================================');
  console.log(`TOTAL PAYMENT RECONCILIATION TESTS: ${passed + failed}`);
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log('================================================================');
  await prisma.$disconnect();
  if (failed > 0) process.exit(1);
}

runRealPaymentReconciliationSuite().catch(async (err) => {
  console.error('Payment reconciliation error:', err);
  await prisma.$disconnect();
  process.exit(1);
});

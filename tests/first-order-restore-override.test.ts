/**
 * SOUQNA — First-Order Free Shipping Admin Restoration Override & Config Normalization Tests
 *
 * Verifies:
 * 1. normalizeDeliveryMethods maps legacy uppercase codes to canonical lowercase codes
 * 2. restorePromotionUsage validates reason length (>= 5) and requires usageId or customerId
 * 3. restorePromotionUsage supports both explicit usageId and customerId (UUID / phone / email)
 * 4. restorePromotionUsage returns clear 404 when customer or consumed usage does not exist
 * 5. restorePromotionUsage never leaks passwordHash into PromotionConfigAuditLog
 * 6. restorePromotionUsage guards against concurrent double-restore (409)
 * 7. listPromotionUsages returns sanitized records with restoredByName resolved
 */

import { prisma } from '../src/database/prisma';
import { FirstOrderPromotionReservationService } from '../src/modules/promotions/services/first-order-reservation.service';
import { FirstOrderShippingConfigService } from '../src/modules/promotions/services/first-order-shipping-config.service';
import { AppError } from '../src/middleware/error.middleware';

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string, detail?: string) {
  if (condition) {
    console.log(`  ✓ PASS: ${testName}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${testName}${detail ? ` (${detail})` : ''}`);
    failed++;
  }
}

async function expectAppError(fn: () => Promise<any>, expectedStatus: number, testName: string) {
  try {
    await fn();
    assert(false, testName, `expected AppError(${expectedStatus}) but resolved`);
  } catch (err: any) {
    const ok = err instanceof AppError && err.statusCode === expectedStatus;
    assert(
      ok,
      testName,
      ok ? undefined : `got ${err?.constructor?.name} status=${err?.statusCode} msg=${err?.message}`
    );
  }
}

async function runTests() {
  console.log('================================================================');
  console.log('🧪 SOUQNA: FIRST-ORDER RESTORATION OVERRIDE & CONFIG TESTS');
  console.log('================================================================\n');

  // ── 1. Delivery Method Normalization ────────────────────────────────────────
  console.log('--- 1. Delivery Method Normalization ---');
  {
    const normalized = FirstOrderShippingConfigService.normalizeDeliveryMethods([
      'STANDARD_DELIVERY',
      'SCHEDULED_DELIVERY',
      'EXPRESS_DELIVERY',
      'standard',
      'ASAP',
      '  scheduled ',
      '',
    ]);
    assert(
      normalized.join(',') === 'standard,scheduled,express,asap',
      'Maps legacy uppercase aliases and deduplicates to canonical lowercase codes',
      `got: ${normalized.join(',')}`
    );
    assert(
      FirstOrderShippingConfigService.normalizeDeliveryMethods(null).length === 0,
      'Handles non-array input safely'
    );
  }

  // Save originals to restore cleanly
  const origUsageFindUnique = prisma.promotionUsage.findUnique;
  const origUsageFindFirst = prisma.promotionUsage.findFirst;
  const origUsageFindMany = prisma.promotionUsage.findMany;
  const origUserFindFirst = prisma.user.findFirst;
  const origUserFindMany = prisma.user.findMany;
  const origTransaction = prisma.$transaction;

  try {
    // ── 2. Validation Checks ──────────────────────────────────────────────────
    console.log('\n--- 2. Input Validation ---');
    await expectAppError(
      () =>
        FirstOrderPromotionReservationService.restorePromotionUsage({
          actorId: 'admin-1',
          reason: 'abc',
          customerId: 'user-1',
        }),
      400,
      'Rejects reason shorter than 5 chars'
    );

    await expectAppError(
      () =>
        FirstOrderPromotionReservationService.restorePromotionUsage({
          actorId: 'admin-1',
          reason: 'إلغاء الطلب من المتجر',
        }),
      400,
      'Rejects request with neither usageId nor customerId'
    );

    // ── 3. Customer Not Found ─────────────────────────────────────────────────
    console.log('\n--- 3. Lookup Errors ---');
    (prisma.user as any).findFirst = async () => null;

    await expectAppError(
      () =>
        FirstOrderPromotionReservationService.restorePromotionUsage({
          actorId: 'admin-1',
          customerId: '789456123',
          reason: 'إلغاء الطلب من المتجر',
        }),
      404,
      'Returns 404 when customerId/phone does not exist in DB'
    );

    // Customer exists but has no consumed usage
    (prisma.user as any).findFirst = async () => ({
      id: 'cust-1',
      firstName: 'أحمد',
      lastName: 'علي',
      phone: '+967771234567',
      email: 'ahmed@example.com',
    });
    (prisma.promotionUsage as any).findFirst = async () => null;

    await expectAppError(
      () =>
        FirstOrderPromotionReservationService.restorePromotionUsage({
          actorId: 'admin-1',
          customerId: '771234567',
          reason: 'إلغاء الطلب من المتجر',
        }),
      404,
      'Returns 404 when customer has no usage record'
    );

    // Customer exists but latest usage is already RESTORED
    let findFirstCall = 0;
    (prisma.promotionUsage as any).findFirst = async () => {
      findFirstCall++;
      if (findFirstCall === 1) return null; // no CONSUMED record
      return { id: 'usage-old', status: 'RESTORED' };
    };
    await expectAppError(
      () =>
        FirstOrderPromotionReservationService.restorePromotionUsage({
          actorId: 'admin-1',
          customerId: '771234567',
          reason: 'إلغاء الطلب من المتجر',
        }),
      400,
      'Returns 400 when latest usage is already RESTORED'
    );

    // ── 4. Restore by customerId (phone) + Sanitized Audit Log ───────────────
    console.log('\n--- 4. Restore by customerId & Audit Log Sanitization ---');
    const mockUsageRow = {
      id: 'usage-123',
      customerId: 'cust-1',
      promotionType: 'FIRST_ORDER_FREE_SHIPPING',
      orderId: 'order-1',
      reservationId: 'res-1',
      costBearer: 'PLATFORM',
      originalShippingAmount: '1500.00',
      discountAmount: '1500.00',
      platformSubsidy: '1500.00',
      sellerContribution: '0.00',
      sellerDeliveryReimbursement: '1500.00',
      status: 'CONSUMED',
      consumedAt: new Date('2026-12-20T10:00:00Z'),
      restoredAt: null,
      restoredBy: null,
      restorationReason: null,
      customer: {
        id: 'cust-1',
        firstName: 'أحمد',
        lastName: 'علي',
        phone: '+967771234567',
        email: 'ahmed@example.com',
        passwordHash: 'SUPER_SECRET_HASH_MUST_NOT_LEAK',
      },
      order: {
        id: 'order-1',
        orderNumber: 'SQ-1001',
        status: 'CANCELLED_BY_SELLER',
        subtotal: '12000.00',
        deliveryFee: '0.00',
        total: '12000.00',
      },
    };

    let capturedAuditData: any = null;
    let capturedPhoneQuery: any = null;

    (prisma.user as any).findFirst = async (args: any) => {
      capturedPhoneQuery = args?.where?.OR;
      return { id: 'cust-1', firstName: 'أحمد', lastName: 'علي', phone: '+967771234567', email: 'ahmed@example.com' };
    };
    (prisma.promotionUsage as any).findFirst = async () => mockUsageRow;
    (prisma as any).$transaction = async (cb: any) => {
      const tx = {
        promotionUsage: {
          updateMany: async () => ({ count: 1 }),
          findUniqueOrThrow: async () => ({
            ...mockUsageRow,
            status: 'RESTORED',
            restoredAt: new Date('2026-12-21T12:00:00Z'),
            restoredBy: 'admin-1',
            restorationReason: 'إلغاء الطلب بسبب نفاد المخزون',
          }),
        },
        promotionConfigAuditLog: {
          create: async (args: any) => {
            capturedAuditData = args.data;
            return args.data;
          },
        },
      };
      return cb(tx);
    };

    const restoredByPhone = await FirstOrderPromotionReservationService.restorePromotionUsage({
      actorId: 'admin-1',
      customerId: '771234567',
      reason: 'إلغاء الطلب بسبب نفاد المخزون',
    });

    assert(restoredByPhone.id === 'usage-123', 'Restores matching usage record by local phone number');
    assert(restoredByPhone.status === 'RESTORED', 'Returned status is RESTORED');
    assert(restoredByPhone.discountAmount === 1500, 'Decimal fields serialized as numbers');
    assert(
      Array.isArray(capturedPhoneQuery) &&
        capturedPhoneQuery.some((q: any) => q?.phone?.in?.includes('+967771234567')),
      'Builds Yemeni +967 phone candidate for lookup'
    );
    assert(
      capturedAuditData !== null &&
        !capturedAuditData.previousValue.includes('passwordHash') &&
        !capturedAuditData.newValue.includes('SUPER_SECRET_HASH_MUST_NOT_LEAK'),
      'Audit log is strictly sanitized and omits passwordHash'
    );

    // ── 5. Restore by explicit usageId & Concurrent Double-Restore Guard ─────
    console.log('\n--- 5. Restore by usageId & Race Condition Guard ---');
    (prisma.promotionUsage as any).findUnique = async () => mockUsageRow;
    (prisma as any).$transaction = async (cb: any) => {
      const tx = {
        promotionUsage: {
          updateMany: async () => ({ count: 0 }), // simulate another admin restored concurrently
        },
      };
      return cb(tx);
    };

    await expectAppError(
      () =>
        FirstOrderPromotionReservationService.restorePromotionUsage({
          actorId: 'admin-2',
          usageId: 'usage-123',
          reason: 'إعادة اختبار التزامن الإداري',
        }),
      409,
      'Returns 409 when concurrent update already changed status'
    );

    // ── 6. listPromotionUsages ────────────────────────────────────────────────
    console.log('\n--- 6. listPromotionUsages ---');
    (prisma.promotionUsage as any).findMany = async () => [
      {
        ...mockUsageRow,
        status: 'RESTORED',
        restoredBy: 'admin-1',
        restorationReason: 'تعويض استثنائي',
      },
    ];
    (prisma.user as any).findMany = async () => [
      { id: 'admin-1', firstName: 'مدير', lastName: 'النظام', email: 'admin@souqna.com' },
    ];

    const list = await FirstOrderPromotionReservationService.listPromotionUsages({
      status: 'RESTORED',
      search: 'SQ-1001',
    });
    assert(list.length === 1, 'Returns matching usage rows');
    assert(list[0].restoredByName === 'مدير النظام', 'Resolves restoredBy admin display name');
    assert(!('passwordHash' in (list[0].customer || {})), 'Does not expose passwordHash in list response');
  } finally {
    (prisma.promotionUsage as any).findUnique = origUsageFindUnique;
    (prisma.promotionUsage as any).findFirst = origUsageFindFirst;
    (prisma.promotionUsage as any).findMany = origUsageFindMany;
    (prisma.user as any).findFirst = origUserFindFirst;
    (prisma.user as any).findMany = origUserFindMany;
    (prisma as any).$transaction = origTransaction;
  }

  console.log('\n================================================================');
  console.log(`📊 TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================');
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});

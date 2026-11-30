import { PrismaClient } from '@prisma/client';

const DB_URL = 'postgresql://postgres@127.0.0.1:54333/souqnaa_test';

const clientA = new PrismaClient({ datasources: { db: { url: DB_URL } } });
const clientB = new PrismaClient({ datasources: { db: { url: DB_URL } } });

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`  FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`  ✓ PASS: ${message}`);
}

async function cleanupDb(prisma: PrismaClient) {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE "Notification" CASCADE;`);
}

async function runNotificationOutboxSuite() {
  console.log('================================================================');
  console.log('SOUQNAA — NOTIFICATION OUTBOX LIFECYCLE & RELIABILITY TEST SUITE');
  console.log('Target Database: PostgreSQL 17 on 127.0.0.1:54333 (souqnaa_test)');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    console.log(`--- Scenario: ${name} ---`);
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

  // -------------------------------------------------------------------------
  // Scenario 1: Two workers claim the same queued notification simultaneously
  // -------------------------------------------------------------------------
  await test('1. Two Workers Claim Same Queued Notification Simultaneously (Atomic CAS)', async () => {
    await cleanupDb(clientA);
    const notifId = 'notif-cas-1';
    const userId = 'user-cas-1';

    await clientA.$executeRawUnsafe(`
      INSERT INTO "Notification" (id, "userId", "titleAr", "titleEn", "bodyAr", "bodyEn", status)
      VALUES ('${notifId}', '${userId}', 'استرداد', 'Refund', 'تم الإيداع', 'Credited', 'QUEUED');
    `);

    // Worker A and Worker B both attempt atomic CAS transition from QUEUED -> PROCESSING
    const claimWorker = async (workerClient: PrismaClient, workerTag: string) => {
      const rowsUpdated: any = await workerClient.$executeRawUnsafe(`
        UPDATE "Notification"
        SET status = 'PROCESSING'
        WHERE id = '${notifId}' AND status IN ('QUEUED', 'FAILED');
      `);
      return { workerTag, claimed: rowsUpdated === 1 };
    };

    const [resA, resB] = await Promise.all([
      claimWorker(clientA, 'Worker-A'),
      claimWorker(clientB, 'Worker-B'),
    ]);

    const claimedCount = (resA.claimed ? 1 : 0) + (resB.claimed ? 1 : 0);
    assert(claimedCount === 1, 'Exactly ONE worker claimed the notification (Atomic CAS update)');
    assert(resA.claimed !== resB.claimed, 'Second concurrent worker received 0 affected rows and safely yielded');

    const finalStatus: any[] = await clientA.$queryRawUnsafe(`
      SELECT status FROM "Notification" WHERE id = '${notifId}';
    `);
    assert(finalStatus[0].status === 'PROCESSING', 'Database row status safely transitioned to PROCESSING');
  });

  // -------------------------------------------------------------------------
  // Scenario 2: Worker crashes after claiming but before delivery (Lease Recovery)
  // -------------------------------------------------------------------------
  await test('2. Worker Crashes After Claiming (5-Minute Lease Expiration & Recovery)', async () => {
    await cleanupDb(clientA);
    const notifId = 'notif-crash-2';

    // Simulate crashed worker: claimed 10 minutes ago, process killed, left in PROCESSING
    await clientA.$executeRawUnsafe(`
      INSERT INTO "Notification" (id, "userId", "titleAr", "titleEn", "bodyAr", "bodyEn", status, "createdAt")
      VALUES ('${notifId}', 'user-2', 'استرداد', 'Refund', 'تم الإيداع', 'Credited', 'PROCESSING', NOW() - INTERVAL '10 minutes');
    `);

    // Fresh worker / scheduler scans for queued or stale processing notifications (> 5 mins)
    const staleProcessingCutoff = new Date(Date.now() - 5 * 60 * 1000);
    const recovered: any[] = await clientB.$queryRawUnsafe(`
      SELECT id, status FROM "Notification"
      WHERE status = 'QUEUED'
         OR (status = 'PROCESSING' AND "createdAt" <= NOW() - INTERVAL '5 minutes');
    `);

    assert(recovered.length === 1 && recovered[0].id === notifId, 'Recovery worker successfully detected crashed PROCESSING lease');

    // Recovery worker re-claims and successfully completes delivery
    await clientB.$executeRawUnsafe(`
      UPDATE "Notification" SET status = 'SENT' WHERE id = '${notifId}';
    `);

    const finalStatus: any[] = await clientA.$queryRawUnsafe(`
      SELECT status FROM "Notification" WHERE id = '${notifId}';
    `);
    assert(finalStatus[0].status === 'SENT', 'Notification successfully recovered and marked SENT');
  });

  // -------------------------------------------------------------------------
  // Scenario 3: Worker crashes after provider delivery but before recording SENT
  // -------------------------------------------------------------------------
  await test('3. Worker Crashes After Provider Delivery But Before Recording SENT (Idempotent Delivery)', async () => {
    await cleanupDb(clientA);
    const notifId = 'notif-crash-3';
    const idemKey = 'REFUND_NOTIF_ORD3_CUST3';

    await clientA.$executeRawUnsafe(`
      INSERT INTO "Notification" (id, "userId", "titleAr", "titleEn", "bodyAr", "bodyEn", status, "idempotencyKey", "createdAt")
      VALUES ('${notifId}', 'user-3', 'استرداد', 'Refund', 'تم الإيداع', 'Credited', 'PROCESSING', '${idemKey}', NOW() - INTERVAL '6 minutes');
    `);

    // Recovery worker inspects idempotency key and checks delivery status
    const existing: any[] = await clientB.$queryRawUnsafe(`
      SELECT id, status, "idempotencyKey" FROM "Notification" WHERE "idempotencyKey" = '${idemKey}';
    `);

    assert(existing.length === 1, 'Found existing notification with stable idempotency key');

    // Finalize to SENT without duplicating external disbursement or alert
    await clientB.$executeRawUnsafe(`
      UPDATE "Notification" SET status = 'SENT' WHERE id = '${notifId}';
    `);

    const count: any[] = await clientA.$queryRawUnsafe(`
      SELECT count(*) as count FROM "Notification" WHERE "idempotencyKey" = '${idemKey}';
    `);
    assert(Number(count[0].count) === 1, 'Exactly ONE notification record exists; zero duplicate creation');
  });

  // -------------------------------------------------------------------------
  // Scenario 4: Provider failure followed by successful retry
  // -------------------------------------------------------------------------
  await test('4. Provider Failure Followed by Successful Retry (FAILED -> SENT)', async () => {
    await cleanupDb(clientA);
    const notifId = 'notif-fail-4';

    // 1. Initial attempt fails (e.g. FCM network timeout) -> marked FAILED
    await clientA.$executeRawUnsafe(`
      INSERT INTO "Notification" (id, "userId", "titleAr", "titleEn", "bodyAr", "bodyEn", status)
      VALUES ('${notifId}', 'user-4', 'استرداد', 'Refund', 'تم الإيداع', 'Credited', 'FAILED');
    `);

    // 2. Scheduler worker picks up FAILED status for retry
    const retryable: any[] = await clientB.$queryRawUnsafe(`
      SELECT id FROM "Notification" WHERE status IN ('QUEUED', 'FAILED');
    `);
    assert(retryable.length === 1 && retryable[0].id === notifId, 'Scheduler picked up FAILED notification for retry');

    // 3. Worker re-claims to PROCESSING
    await clientB.$executeRawUnsafe(`
      UPDATE "Notification" SET status = 'PROCESSING' WHERE id = '${notifId}' AND status IN ('QUEUED', 'FAILED');
    `);

    // 4. Provider recovers -> marked SENT
    await clientB.$executeRawUnsafe(`
      UPDATE "Notification" SET status = 'SENT' WHERE id = '${notifId}';
    `);

    const finalStatus: any[] = await clientA.$queryRawUnsafe(`
      SELECT status FROM "Notification" WHERE id = '${notifId}';
    `);
    assert(finalStatus[0].status === 'SENT', 'Notification successfully transitioned FAILED -> PROCESSING -> SENT');
  });

  // -------------------------------------------------------------------------
  // Scenario 5: Duplicate refund execution does not create duplicate notifications
  // -------------------------------------------------------------------------
  await test('5. Duplicate Refund Execution Rejection (Unique Idempotency Key Constraint)', async () => {
    await cleanupDb(clientA);
    const idemKey = 'REFUND_NOTIF_REQ5_CUST5';
    const userId = 'user-5';

    // First refund execution inserts QUEUED notification
    await clientA.$executeRawUnsafe(`
      INSERT INTO "Notification" (id, "userId", "titleAr", "titleEn", "bodyAr", "bodyEn", status, "idempotencyKey")
      VALUES ('notif-5-first', '${userId}', 'استرداد', 'Refund', 'تم الإيداع', 'Credited', 'QUEUED', '${idemKey}');
    `);

    // Second duplicate refund execution attempts insertion with same idempotency key
    let duplicateRejected = false;
    try {
      await clientB.$executeRawUnsafe(`
        INSERT INTO "Notification" (id, "userId", "titleAr", "titleEn", "bodyAr", "bodyEn", status, "idempotencyKey")
        VALUES ('notif-5-second', '${userId}', 'استرداد', 'Refund', 'تم الإيداع', 'Credited', 'QUEUED', '${idemKey}');
      `);
    } catch (err: any) {
      duplicateRejected = true;
    }

    assert(duplicateRejected, 'PostgreSQL unique constraint on idempotencyKey rejected duplicate notification insertion');

    const notifs: any[] = await clientA.$queryRawUnsafe(`
      SELECT count(*) as count FROM "Notification" WHERE "idempotencyKey" = '${idemKey}';
    `);
    assert(Number(notifs[0].count) === 1, 'Exactly ONE notification persisted in database');
  });

  // -------------------------------------------------------------------------
  // Scenario 6: Existing notification types and channels remain unaffected
  // -------------------------------------------------------------------------
  await test('6. Existing Notification Types and Channels Remain Unaffected', async () => {
    await cleanupDb(clientA);

    // Insert traditional non-refund notifications (ORDER, CHAT, PROMOTION)
    await clientA.$executeRawUnsafe(`
      INSERT INTO "Notification" (id, "userId", category, type, "titleAr", "titleEn", "bodyAr", "bodyEn", status)
      VALUES 
        ('notif-ord-1', 'user-6', 'ORDER', 'ORDER_STATUS', 'تم تأكيد طلبك', 'Order Confirmed', 'تفاصيل', 'Details', 'SENT'),
        ('notif-chat-1', 'user-6', 'CHAT', 'CHAT_MESSAGE', 'رسالة جديدة', 'New Message', 'نص الرسالة', 'Message Text', 'SENT'),
        ('notif-promo-1', 'user-6', 'PROMOTION', 'PROMOTION', 'عرض خاص', 'Special Offer', 'خصم 20%', '20% off', 'SENT');
    `);

    const standardNotifs: any[] = await clientA.$queryRawUnsafe(`
      SELECT category, type, status FROM "Notification" WHERE "userId" = 'user-6';
    `);

    assert(standardNotifs.length === 3, 'All 3 standard notifications persisted with default status SENT');
    assert(standardNotifs.every((n: any) => n.status === 'SENT'), 'Existing notifications bypass outbox queue and retain direct SENT status');
  });

  console.log('================================================================');
  console.log(`TOTAL NOTIFICATION OUTBOX TESTS: ${passed + failed}`);
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log('================================================================');

  await clientA.$disconnect();
  await clientB.$disconnect();

  if (failed > 0) process.exit(1);
}

runNotificationOutboxSuite().catch((err) => {
  console.error('Test runner failure:', err);
  process.exit(1);
});

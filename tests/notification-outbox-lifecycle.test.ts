import { assertIsolatedPostgresTarget } from './test-postgres-target';
import { NotificationType } from '@prisma/client';
import { prisma } from '../src/database/prisma';
import {
  NotificationDispatcher,
  notificationDispatcher,
} from '../src/modules/notifications/services/notification-dispatcher';
import { notificationScheduler } from '../src/modules/notifications/services/notification-scheduler';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`  FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`  PASS: ${message}`);
}

async function cleanupDb() {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE "NotificationDelivery", "Notification", "User" CASCADE;`);
}

async function seedNotification(params: {
  id: string;
  userId?: string;
  status?: string;
  idempotencyKey?: string;
  channels?: string[];
  scheduledAt?: Date | null;
  createdAt?: Date;
  metadata?: Record<string, any> | null;
  category?: string;
  type?: NotificationType;
}) {
  const userId = params.userId ?? `user-${params.id}`;
  await prisma.user.upsert({
    where: { id: userId },
    update: {},
    create: {
      id: userId,
      email: `${userId}@outbox.test`,
      phone: `+96777${Math.floor(100000 + Math.random() * 899999)}`,
      role: 'CUSTOMER',
      passwordHash: 'hash123',
      firstName: 'Outbox',
      lastName: 'User',
    },
  });
  return prisma.notification.create({
    data: {
      id: params.id,
      userId,
      recipientType: 'CUSTOMER',
      category: params.category ?? 'PAYMENT',
      type: params.type ?? NotificationType.PAYMENT,
      titleAr: 'استرداد',
      titleEn: 'Refund',
      bodyAr: 'تمت معالجة الاسترداد',
      bodyEn: 'Your refund has been processed',
      channels: JSON.stringify(params.channels ?? ['IN_APP']),
      status: params.status ?? 'QUEUED',
      idempotencyKey: params.idempotencyKey ?? null,
      scheduledAt: params.scheduledAt !== undefined ? params.scheduledAt : null,
      createdAt: params.createdAt ?? new Date(),
      metadata: params.metadata ? JSON.stringify(params.metadata) : null,
    },
  });
}

async function runNotificationOutboxSuite() {
  await assertIsolatedPostgresTarget(prisma);
  console.log('================================================================');
  console.log('SOUQNAA — NOTIFICATION OUTBOX REAL DISPATCHER & SCHEDULER SUITE');
  console.log('Target Database: isolated local PostgreSQL 17');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    console.log(`--- Scenario: ${name} ---`);
    try {
      await fn();
      passed++;
    } catch (err: any) {
      console.error(`  FAILED: ${name}`);
      console.error(err);
      failed++;
    }
    console.log('');
  }

  // (a) Concurrent workers cannot own the same active claim
  await test('1. Concurrent workers cannot own the same active claim (atomic CAS + single claimToken)', async () => {
    await cleanupDb();
    const notifId = 'notif-conc-1';
    await seedNotification({ id: notifId, idempotencyKey: 'KEY-CONC-1' });

    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let allowFirstFinish!: () => void;
    const holdFirst = new Promise<void>((resolve) => {
      allowFirstFinish = resolve;
    });

    let deliverCount = 0;

    const p1 = notificationDispatcher.processQueuedNotificationWithResult(notifId, {
      leaseDurationMs: 5000,
      deliverFn: async () => {
        deliverCount++;
        releaseFirst();
        await holdFirst;
        return [{ channel: 'IN_APP' as any, provider: 'TEST', success: true }];
      },
    });

    await firstEntered;

    // Second worker arrives while first holds active lease
    const p2 = await notificationDispatcher.processQueuedNotificationWithResult(notifId, {
      leaseDurationMs: 5000,
      deliverFn: async () => {
        deliverCount++;
        return [{ channel: 'IN_APP' as any, provider: 'TEST', success: true }];
      },
    });

    assert(p2.outcome === 'YIELDED_LOCKED', `Second concurrent worker yielded on active lease (got: ${p2.outcome})`);

    allowFirstFinish();
    const res1 = await p1;
    assert(res1.outcome === 'CLAIMED_SENT', `First worker completed with CLAIMED_SENT (got: ${res1.outcome})`);
    assert(deliverCount === 1, `External delivery invoked once across concurrent claimers (count=${deliverCount})`);

    const row = await prisma.notification.findUnique({ where: { id: notifId } });
    assert(row?.status === 'SENT', 'Notification persisted as SENT');
  });

  // (b) Expired lease recovery works via processAllQueued
  await test('2. Expired lease recovery reclaims stalled PROCESSING row via processAllQueued', async () => {
    await cleanupDb();
    const notifId = 'notif-lease-exp';
    const staleAt = new Date(Date.now() - 10 * 60 * 1000);

    await seedNotification({
      id: notifId,
      status: 'PROCESSING',
      scheduledAt: staleAt,
      createdAt: staleAt,
      metadata: {
        outbox: {
          claimToken: 'crashed-worker-token',
          attemptCount: 1,
          leaseUpdatedAt: staleAt.toISOString(),
        },
      },
    });

    let delivered = 0;
    const picked = await notificationDispatcher.processAllQueued(25, {
      leaseDurationMs: 5 * 60 * 1000,
      deliverFn: async () => {
        delivered++;
        return [{ channel: 'IN_APP' as any, provider: 'TEST', success: true }];
      },
    });

    assert(picked === 1 && delivered === 1, `Recovery worker reclaimed and delivered expired lease (picked=${picked}, delivered=${delivered})`);
    const row = await prisma.notification.findUnique({ where: { id: notifId } });
    const outbox = NotificationDispatcher.parseOutboxMetadata(row?.metadata);
    assert(row?.status === 'SENT', 'Recovered row reached SENT');
    assert(outbox.claimToken !== 'crashed-worker-token' && outbox.attemptCount === 2, 'New claimToken issued and attemptCount incremented to 2');
  });

  // (c) Stale worker cannot overwrite status updated by newer worker
  await test('3. Stale worker is FENCED_OUT and cannot overwrite status after lease expiry and reclaim', async () => {
    await cleanupDb();
    const notifId = 'notif-stale-fence';
    await seedNotification({ id: notifId });

    let worker1Started!: () => void;
    const w1StartedPromise = new Promise<void>((r) => (worker1Started = r));
    let allowWorker1Finish!: () => void;
    const w1Hold = new Promise<void>((r) => (allowWorker1Finish = r));

    // Worker 1 claims with short lease and heartbeat disabled (slow/stalled past lease)
    const w1Promise = notificationDispatcher.processQueuedNotificationWithResult(notifId, {
      leaseDurationMs: 120,
      heartbeatIntervalMs: 60000, // simulate hung process / GC pause not renewing heartbeat
      deliverFn: async () => {
        worker1Started();
        await w1Hold;
        return [{ channel: 'IN_APP' as any, provider: 'TEST', success: true }];
      },
    });

    await w1StartedPromise;
    await new Promise((r) => setTimeout(r, 220)); // exceed 120ms lease

    // Worker 2 reclaims expired lease and completes SENT
    const w2Res = await notificationDispatcher.processQueuedNotificationWithResult(notifId, {
      leaseDurationMs: 120,
      deliverFn: async () => [{ channel: 'IN_APP' as any, provider: 'TEST', success: true }],
    });
    assert(w2Res.outcome === 'CLAIMED_SENT', `Worker 2 reclaimed expired lease and finished SENT (got: ${w2Res.outcome})`);

    // Now stale Worker 1 wakes up and tries to finalize
    allowWorker1Finish();
    const w1Res = await w1Promise;
    assert(w1Res.outcome === 'FENCED_OUT', `Stale Worker 1 was FENCED_OUT instead of overwriting DB (got: ${w1Res.outcome})`);

    const finalRow = await prisma.notification.findUnique({ where: { id: notifId } });
    const finalOutbox = NotificationDispatcher.parseOutboxMetadata(finalRow?.metadata);
    assert(finalRow?.status === 'SENT' && finalOutbox.claimToken === w2Res.claimToken, 'DB status and ownership token remain Worker 2’s SENT claim');

    // Also test stale Worker 1 trying to mark FAILED against Worker 2's active PROCESSING claim
    const notifId2 = 'notif-stale-fence-fail';
    await seedNotification({ id: notifId2 });
    let s1Start!: () => void;
    const s1StartP = new Promise<void>((r) => (s1Start = r));
    let s1Release!: () => void;
    const s1Hold = new Promise<void>((r) => (s1Release = r));
    let s2HoldStart!: () => void;
    const s2HoldStartP = new Promise<void>((r) => (s2HoldStart = r));
    let s2Release!: () => void;
    const s2Hold = new Promise<void>((r) => (s2Release = r));

    const staleFailWorker = notificationDispatcher.processQueuedNotificationWithResult(notifId2, {
      leaseDurationMs: 100,
      heartbeatIntervalMs: 60000,
      deliverFn: async () => {
        s1Start();
        await s1Hold;
        throw new Error('Stale worker transient failure');
      },
    });
    await s1StartP;
    await new Promise((r) => setTimeout(r, 220));

    const activeWorker = notificationDispatcher.processQueuedNotificationWithResult(notifId2, {
      leaseDurationMs: 100,
      heartbeatIntervalMs: 30,
      deliverFn: async () => {
        s2HoldStart();
        await s2Hold;
        return [{ channel: 'IN_APP' as any, provider: 'TEST', success: true }];
      },
    });
    await s2HoldStartP;

    s1Release();
    const staleFailRes = await staleFailWorker;
    assert(staleFailRes.outcome === 'FENCED_OUT', `Stale failing Worker 1 cannot overwrite Worker 2 PROCESSING -> FAILED (got: ${staleFailRes.outcome})`);

    const midRow = await prisma.notification.findUnique({ where: { id: notifId2 } });
    assert(midRow?.status === 'PROCESSING', 'Worker 2 PROCESSING state untouched by stale Worker 1 failure');

    s2Release();
    const activeRes = await activeWorker;
    assert(activeRes.outcome === 'CLAIMED_SENT', 'Worker 2 cleanly finishes SENT');
  });

  // (d) Slow active worker keeps lease alive via heartbeat
  await test('4. Slow active worker renews lease via heartbeat so concurrent worker yields', async () => {
    await cleanupDb();
    const notifId = 'notif-slow-hb';
    await seedNotification({ id: notifId });

    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));

    const slowWorker = notificationDispatcher.processQueuedNotificationWithResult(notifId, {
      leaseDurationMs: 250,
      heartbeatIntervalMs: 60,
      deliverFn: async () => {
        started();
        await new Promise((r) => setTimeout(r, 480)); // longer than 250ms lease
        return [{ channel: 'IN_APP' as any, provider: 'TEST', success: true }];
      },
    });

    await startedP;
    await new Promise((r) => setTimeout(r, 320)); // past original leaseDurationMs, kept alive by heartbeat

    const challenger = await notificationDispatcher.processQueuedNotificationWithResult(notifId, {
      leaseDurationMs: 250,
      deliverFn: async () => [{ channel: 'IN_APP' as any, provider: 'TEST', success: true }],
    });
    assert(challenger.outcome === 'YIELDED_LOCKED', `Challenger yielded because slow worker renewed heartbeat (got: ${challenger.outcome})`);

    const slowRes = await slowWorker;
    assert(slowRes.outcome === 'CLAIMED_SENT', `Slow active worker completed SENT without fencing (got: ${slowRes.outcome})`);
  });

  // (e) Provider failures trigger backoff and recover on retry
  await test('5. Provider failures schedule exponential backoff and skip early retries until due', async () => {
    await cleanupDb();
    const notifId = 'notif-backoff-5';
    await seedNotification({ id: notifId, channels: ['PUSH'] });

    const beforeFail = Date.now();
    const attempt1 = await notificationDispatcher.processQueuedNotificationWithResult(notifId, {
      maxAttempts: 5,
      baseBackoffMs: 2000,
      maxBackoffMs: 10000,
      deliverFn: async () => [{ channel: 'PUSH' as any, provider: 'FCM', success: false, error: 'FCM timeout' }],
    });

    assert(attempt1.outcome === 'CLAIMED_FAILED' && attempt1.attemptCount === 1, 'Attempt 1 failed with attemptCount=1');

    const failedRow = await prisma.notification.findUnique({ where: { id: notifId } });
    assert(failedRow?.status === 'FAILED', 'Row transitioned to FAILED');
    assert(Boolean(failedRow?.scheduledAt && failedRow.scheduledAt.getTime() >= beforeFail + 1500), 'scheduledAt reflects ~2s backoff delay');

    // Scheduler/dispatcher running immediately must NOT retry before scheduledAt
    let earlyRetryCount = 0;
    const pickedEarly = await notificationScheduler.processOutboxQueue(25, {
      deliverFn: async () => {
        earlyRetryCount++;
        return [{ channel: 'PUSH' as any, provider: 'FCM', success: true }];
      },
    });
    assert(pickedEarly === 0 && earlyRetryCount === 0, 'Scheduler skips FAILED notification while within backoff window');

    // Simulate scheduledAt due now -> retry succeeds
    await prisma.notification.update({ where: { id: notifId }, data: { scheduledAt: new Date(Date.now() - 100) } });

    const pickedDue = await notificationScheduler.processOutboxQueue(25, {
      maxAttempts: 5,
      deliverFn: async () => [{ channel: 'PUSH' as any, provider: 'FCM', success: true }],
    });
    assert(pickedDue === 1, 'Scheduler picked up notification once backoff expired');

    const recoveredRow = await prisma.notification.findUnique({ where: { id: notifId } });
    const outbox = NotificationDispatcher.parseOutboxMetadata(recoveredRow?.metadata);
    assert(recoveredRow?.status === 'SENT' && outbox.attemptCount === 2, 'Notification recovered to SENT on attempt 2');
  });

  // (f) Retry limits stop endless retries & (g) Permanent failures remain observable
  await test('6. Bounded retry limit stops endless retries and preserves PERMANENT_FAILED observability', async () => {
    await cleanupDb();
    const notifId = 'notif-perm-fail';
    await seedNotification({ id: notifId, idempotencyKey: 'PERM-KEY-6', channels: ['PUSH'] });

    const opts = {
      maxAttempts: 3,
      baseBackoffMs: 5,
      maxBackoffMs: 20,
      deliverFn: async () => [
        { channel: 'PUSH' as any, provider: 'FCM', success: false, error: 'Invalid device token token=secret123' },
      ],
    };

    const r1 = await notificationDispatcher.processQueuedNotificationWithResult(notifId, opts);
    assert(r1.outcome === 'CLAIMED_FAILED' && r1.attemptCount === 1, 'Attempt 1/3 -> FAILED');
    await prisma.notification.update({ where: { id: notifId }, data: { scheduledAt: new Date(Date.now() - 10) } });

    const r2 = await notificationDispatcher.processQueuedNotificationWithResult(notifId, opts);
    assert(r2.outcome === 'CLAIMED_FAILED' && r2.attemptCount === 2, 'Attempt 2/3 -> FAILED');
    await prisma.notification.update({ where: { id: notifId }, data: { scheduledAt: new Date(Date.now() - 10) } });

    const r3 = await notificationDispatcher.processQueuedNotificationWithResult(notifId, opts);
    assert(r3.outcome === 'PERMANENT_FAILED' && r3.attemptCount === 3, 'Attempt 3/3 hits maxAttempts -> PERMANENT_FAILED');

    // Attempt 4 / scheduler sweep & concurrent direct calls must never retry PERMANENT_FAILED
    let extraDeliveries = 0;
    const pickedAfterPerm = await notificationScheduler.processOutboxQueue(25, {
      ...opts,
      deliverFn: async () => {
        extraDeliveries++;
        return [{ channel: 'PUSH' as any, provider: 'FCM', success: true }];
      },
    });
    const [r4a, r4b] = await Promise.all([
      notificationDispatcher.processQueuedNotificationWithResult(notifId, opts),
      notificationDispatcher.processQueuedNotificationWithResult(notifId, opts),
    ]);
    assert(
      pickedAfterPerm === 0 && extraDeliveries === 0 && r4a.outcome === 'SKIPPED' && r4b.outcome === 'SKIPPED',
      'PERMANENT_FAILED excluded from further automated or concurrent direct retries'
    );

    const deadLetters = await notificationDispatcher.getPermanentlyFailedNotifications(10);
    const found = deadLetters.find((d) => d.id === notifId);
    assert(Boolean(found), 'Dead-letter query returns PERMANENT_FAILED notification');
    assert(found?.attemptCount === 3 && found?.maxAttempts === 3, 'Attempt diagnostics preserved');
    assert(Boolean(found?.permanentlyFailedAt && found?.lastFailedAt), 'Failure timestamps preserved');
    assert(Boolean(found?.lastError?.includes('token=[REDACTED]')), `Sanitized error preserved for debugging (got: ${found?.lastError})`);
  });

  // Duplicate idempotencyKey + real deliverChannels IN_APP + legacy SENT preservation
  await test('7. Legacy SENT notifications remain unaffected and real IN_APP deliverChannels persists SENT', async () => {
    await cleanupDb();

    await seedNotification({ id: 'notif-legacy-ord', status: 'SENT', category: 'ORDER', type: NotificationType.ORDER_STATUS, idempotencyKey: 'LEGACY-ORD-1' });
    await seedNotification({ id: 'notif-legacy-chat', status: 'SENT', category: 'CHAT', type: NotificationType.CHAT_MESSAGE, idempotencyKey: 'LEGACY-CHAT-1' });

    const legacySkip = await notificationDispatcher.processQueuedNotificationWithResult('notif-legacy-ord');
    assert(legacySkip.outcome === 'SKIPPED', 'Legacy SENT notification skipped without modification');

    // Real IN_APP dispatch using production deliverChannels (IN_APP writes Notification SENT directly)
    await seedNotification({ id: 'notif-inapp-real', idempotencyKey: 'INAPP-REAL-1', channels: ['IN_APP'] });
    const realRes = await notificationDispatcher.processQueuedNotificationWithResult('notif-inapp-real');
    assert(realRes.outcome === 'CLAIMED_SENT', `Real NotificationDeliveryService IN_APP dispatch succeeded (got: ${realRes.outcome})`);

    const realRow = await prisma.notification.findUnique({ where: { id: 'notif-inapp-real' } });
    const realOutbox = NotificationDispatcher.parseOutboxMetadata(realRow?.metadata);
    assert(realRow?.status === 'SENT' && realOutbox.attemptCount === 1, 'Notification row transitioned to SENT on attempt 1 via real deliverChannels');

    const pickedLegacy = await notificationScheduler.processOutboxQueue(25);
    assert(pickedLegacy === 0, 'Scheduler finds zero pending items when all notifications are SENT');
  });

  console.log('================================================================');
  console.log(`TOTAL NOTIFICATION OUTBOX TESTS: ${passed + failed}`);
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log('================================================================');

  await prisma.$disconnect();
  if (failed > 0) process.exit(1);
}

runNotificationOutboxSuite().catch((err) => {
  console.error('Test runner failure:', err);
  process.exit(1);
});

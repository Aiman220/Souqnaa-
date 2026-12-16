import crypto from 'crypto';
import { prisma } from '../../database/prisma';

export const EMAIL_QUEUE_NAME = 'souqnaa-email-dispatch';

export interface EmailQueueJobOptions {
  priority?: number;
  delay?: number;
  attempts?: number;
  backoffMs?: number;
  backoff?: { type: 'exponential' | 'fixed'; delay: number };
  jobId?: string;
  removeOnComplete?: boolean | number;
  removeOnFail?: boolean | number;
}

export interface QueueWorkerOptions {
  concurrency?: number;
  maxPerSecond?: number;
  lockTtlSeconds?: number;
  pollIntervalMs?: number;
  dlqHandler?: (entry: DeadLetterJobEntry) => Promise<void> | void;
}

export interface DeadLetterJobEntry {
  queueName: string;
  jobName: string;
  jobId: string;
  data: any;
  attemptsMade: number;
  error: string;
  failedAt: string;
}

export interface QueueMetricsSnapshot {
  queueName: string;
  backend: 'postgres' | 'bullmq' | 'memory';
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  dlqCount: number;
  concurrency: number;
  maxPerSecond?: number;
}

export interface DurableJobSnapshot {
  id: string;
  queueName: string;
  jobName: string;
  data: any;
  priority: number;
  attemptsMade: number;
  maxAttempts: number;
  backoffMs: number;
  runAt: number;
  createdAt: number;
}

interface ClaimedJobRow {
  id: string;
  queueName: string;
  jobName: string;
  dedupKey: string | null;
  payloadJson: string;
  priority: number;
  status: string;
  attemptsMade: number;
  maxAttempts: number;
  backoffMs: number;
  runAt: Date;
  createdAt: Date;
}

interface WorkerRegistration {
  processor: (job: { id: string; name: string; data: any; attemptsMade: number }) => Promise<any>;
  options: Required<Pick<QueueWorkerOptions, 'concurrency' | 'lockTtlSeconds' | 'pollIntervalMs'>> &
    Pick<QueueWorkerOptions, 'maxPerSecond' | 'dlqHandler'>;
}

const DEFAULT_LOCK_TTL_SECONDS = 120;
const DEFAULT_POLL_INTERVAL_MS = 5000;
const DEFAULT_HOUSEKEEPING_INTERVAL_MS = 60 * 60 * 1000; // Hourly
const ERROR_LOG_THROTTLE_MS = 60_000;

/**
 * PostgreSQL-backed durable job queue (FOR UPDATE SKIP LOCKED).
 *
 * Replaces BullMQ / Redis queues to eliminate Upstash Free quota burn while providing:
 *   - Durable persistence across restarts
 *   - Multi-instance safe claiming via FOR UPDATE SKIP LOCKED
 *   - Idempotent enqueue via unique dedupKey
 *   - Exponential backoff retries
 *   - Dead-letter queue status (DEAD_LETTER) + requeue support
 *   - Automatic stale-lock crash recovery (lockExpiresAt <= NOW())
 *   - Reusable PostgreSQL scheduler leases for multi-instance cron jobs
 */
export class QueueService {
  private static workerId = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  private static handlers = new Map<string, WorkerRegistration>();
  private static rateState = new Map<string, { windowStart: number; count: number }>();
  private static drainPromises = new Map<string, Promise<number>>();
  private static pollTimers = new Map<string, NodeJS.Timeout>();
  private static housekeepingTimer: NodeJS.Timeout | null = null;
  private static workersRunning = false;
  private static dlqMirror = new Map<string, DeadLetterJobEntry[]>();
  private static lastErrorLogAt = 0;

  private static logThrottledError(context: string, err: any): void {
    const now = Date.now();
    if (now - this.lastErrorLogAt >= ERROR_LOG_THROTTLE_MS) {
      this.lastErrorLogAt = now;
      console.warn(`[QueueService] ${context}: ${err?.message || err}`);
    }
  }

  /**
   * Maps SOUQNA notification priority/category to numeric weight
   * (lower = dequeued first so marketing campaigns never delay transactional mail).
   */
  static resolvePriorityWeight(priority?: string, category?: string): number {
    const p = String(priority || '').toUpperCase();
    const c = String(category || '').toUpperCase();

    if (
      p === 'P0' ||
      p === 'URGENT' ||
      c === 'SECURITY' ||
      c === 'OTP' ||
      c === 'ACCOUNT' ||
      c === 'PASSWORD_RESET'
    ) {
      return 1;
    }

    if (
      p === 'P1' ||
      p === 'HIGH' ||
      c === 'ORDER' ||
      c === 'PAYMENT' ||
      c === 'REFUND' ||
      c === 'WALLET' ||
      c === 'PAYOUT' ||
      c === 'COMMISSION'
    ) {
      return 2;
    }

    if (
      p === 'P3' ||
      p === 'LOW' ||
      c === 'PROMOTION' ||
      c === 'CAMPAIGN' ||
      c === 'MEGA_CAMPAIGN' ||
      c === 'FLASH_SALE' ||
      c === 'CART_ABANDONMENT'
    ) {
      return 20;
    }

    return 5;
  }

  /**
   * Enqueues a job durably in PostgreSQL.
   * Deduplicates idempotently when opts.jobId is supplied via unique dedupKey.
   */
  static async addJob(
    queueName: string,
    jobName: string,
    data: any,
    opts?: EmailQueueJobOptions
  ): Promise<void> {
    const priority =
      typeof opts?.priority === 'number'
        ? opts.priority
        : this.resolvePriorityWeight(data?.priority, data?.category);
    const maxAttempts = Math.max(1, opts?.attempts ?? 4);
    const backoffMs = Math.max(
      250,
      opts?.backoff?.delay ?? opts?.backoffMs ?? 2000
    );
    const delayMs = Math.max(0, opts?.delay || 0);
    const runAt = new Date(Date.now() + delayMs);
    const dedupKey = opts?.jobId ? `${queueName}:${opts.jobId}` : null;
    const id = crypto.randomUUID();
    const payloadJson = JSON.stringify(data ?? {});

    if (dedupKey) {
      await prisma.$executeRaw`
        INSERT INTO "background_jobs" (
          "id", "queueName", "jobName", "dedupKey", "payloadJson",
          "priority", "status", "attemptsMade", "maxAttempts", "backoffMs",
          "runAt", "createdAt", "updatedAt"
        )
        VALUES (
          ${id}, ${queueName}, ${jobName}, ${dedupKey}, ${payloadJson},
          ${priority}, 'PENDING', 0, ${maxAttempts}, ${backoffMs},
          ${runAt}, NOW(), NOW()
        )
        ON CONFLICT ("dedupKey") DO NOTHING;
      `;
    } else {
      await prisma.backgroundJob.create({
        data: {
          id,
          queueName,
          jobName,
          dedupKey: null,
          payloadJson,
          priority,
          status: 'PENDING',
          attemptsMade: 0,
          maxAttempts,
          backoffMs,
          runAt,
        },
      });
    }

    // Immediate low-latency kick when this node hosts a worker for the queue
    if (this.handlers.has(queueName)) {
      if (delayMs === 0) {
        setImmediate(() => {
          void this.drainQueue(queueName).catch((err) =>
            this.logThrottledError(`drain error (${queueName})`, err)
          );
        });
      } else {
        const timer = setTimeout(() => {
          void this.drainQueue(queueName).catch((err) =>
            this.logThrottledError(`delayed drain error (${queueName})`, err)
          );
        }, Math.min(delayMs, 60_000));
        timer.unref?.();
      }
    }
  }

  /**
   * Registers a durable worker processor for queueName.
   * Automatically starts polling if startWorkers() has already been called.
   */
  static registerWorker(
    queueName: string,
    processor: (job: { id: string; name: string; data: any; attemptsMade: number }) => Promise<any>,
    options: QueueWorkerOptions = {}
  ): void {
    const normalized: WorkerRegistration = {
      processor,
      options: {
        concurrency: Math.max(1, options.concurrency ?? 5),
        maxPerSecond:
          options.maxPerSecond && options.maxPerSecond > 0 ? options.maxPerSecond : undefined,
        lockTtlSeconds: Math.max(15, options.lockTtlSeconds ?? DEFAULT_LOCK_TTL_SECONDS),
        pollIntervalMs: Math.max(500, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS),
        dlqHandler: options.dlqHandler,
      },
    };

    this.handlers.set(queueName, normalized);

    if (this.workersRunning && !this.pollTimers.has(queueName)) {
      this.startQueuePoller(queueName, normalized.options.pollIntervalMs);
    }
  }

  private static startQueuePoller(queueName: string, intervalMs: number): void {
    if (this.pollTimers.has(queueName)) return;
    const timer = setInterval(() => {
      void this.drainQueue(queueName).catch((err) =>
        this.logThrottledError(`poll error (${queueName})`, err)
      );
    }, intervalMs);
    timer.unref?.();
    this.pollTimers.set(queueName, timer);
  }

  /**
   * Starts polling timers for all registered durable workers plus hourly housekeeping.
   */
  static startWorkers(): void {
    this.workersRunning = true;
    for (const [queueName, reg] of this.handlers.entries()) {
      this.startQueuePoller(queueName, reg.options.pollIntervalMs);
      // Kick once on boot to immediately recover/process jobs left from a prior restart
      setImmediate(() => {
        void this.drainQueue(queueName).catch((err) =>
          this.logThrottledError(`boot drain error (${queueName})`, err)
        );
      });
    }

    if (!this.housekeepingTimer) {
      this.housekeepingTimer = setInterval(() => {
        void this.runHousekeeping().catch((err) =>
          this.logThrottledError('housekeeping error', err)
        );
      }, DEFAULT_HOUSEKEEPING_INTERVAL_MS);
      this.housekeepingTimer.unref?.();
    }
  }

  /**
   * Stops all worker pollers cleanly (used during graceful shutdown).
   */
  static async stopWorkers(): Promise<void> {
    this.workersRunning = false;
    for (const timer of this.pollTimers.values()) {
      clearInterval(timer);
    }
    this.pollTimers.clear();
    if (this.housekeepingTimer) {
      clearInterval(this.housekeepingTimer);
      this.housekeepingTimer = null;
    }
    if (this.drainPromises.size > 0) {
      await Promise.allSettled(Array.from(this.drainPromises.values()));
    }
  }

  /**
   * Returns list of queue names with active registered handlers on this instance.
   */
  static getRegisteredQueueNames(): string[] {
    return Array.from(this.handlers.keys());
  }

  /**
   * Claims and processes ready jobs (plus expired PROCESSING locks) using FOR UPDATE SKIP LOCKED.
   */
  static async drainQueue(queueName: string): Promise<number> {
    const existingDrain = this.drainPromises.get(queueName);
    if (existingDrain) {
      return existingDrain;
    }

    const reg = this.handlers.get(queueName);
    if (!reg) return 0;

    const runPromise = (async (): Promise<number> => {
      let processed = 0;
      const rate = this.rateState.get(queueName) || { windowStart: Date.now(), count: 0 };
      this.rateState.set(queueName, rate);

      while (true) {
        let batchLimit = reg.options.concurrency;
        if (reg.options.maxPerSecond) {
          const nowMs = Date.now();
          if (nowMs - rate.windowStart >= 1000) {
            rate.windowStart = nowMs;
            rate.count = 0;
          }
          const remainingBudget = reg.options.maxPerSecond - rate.count;
          if (remainingBudget <= 0) break;
          batchLimit = Math.min(batchLimit, remainingBudget);
        }

        const lockExpiresAt = new Date(Date.now() + reg.options.lockTtlSeconds * 1000);
        const claimed = await prisma.$queryRaw<ClaimedJobRow[]>`
          WITH candidate AS (
            SELECT "id"
            FROM "background_jobs"
            WHERE "queueName" = ${queueName}
              AND (
                ("status" = 'PENDING' AND "runAt" <= NOW())
                OR ("status" = 'PROCESSING' AND "lockExpiresAt" IS NOT NULL AND "lockExpiresAt" <= NOW())
              )
            ORDER BY "priority" ASC, "runAt" ASC, "createdAt" ASC
            LIMIT ${batchLimit}
            FOR UPDATE SKIP LOCKED
          )
          UPDATE "background_jobs" j
          SET "status" = 'PROCESSING',
              "attemptsMade" = j."attemptsMade" + 1,
              "lockedAt" = NOW(),
              "lockedBy" = ${this.workerId},
              "lockExpiresAt" = ${lockExpiresAt},
              "updatedAt" = NOW()
          FROM candidate
          WHERE j."id" = candidate."id"
          RETURNING j."id", j."queueName", j."jobName", j."dedupKey", j."payloadJson",
                    j."priority", j."status", j."attemptsMade", j."maxAttempts",
                    j."backoffMs", j."runAt", j."createdAt";
        `;

        if (!claimed || claimed.length === 0) {
          break;
        }

        if (reg.options.maxPerSecond) {
          rate.count += claimed.length;
        }

        await Promise.all(
          claimed.map(async (job) => {
            let parsedData: any = {};
            try {
              parsedData = JSON.parse(job.payloadJson || '{}');
            } catch {
              parsedData = {};
            }

            try {
              await reg.processor({
                id: job.id,
                name: job.jobName,
                data: parsedData,
                attemptsMade: job.attemptsMade,
              });

              await prisma.backgroundJob.updateMany({
                where: { id: job.id, lockedBy: this.workerId },
                data: {
                  status: 'COMPLETED',
                  completedAt: new Date(),
                  lockedAt: null,
                  lockedBy: null,
                  lockExpiresAt: null,
                  lastError: null,
                },
              });
              processed++;
            } catch (err: any) {
              const errMsg = String(err?.message || 'Queue job failed').slice(0, 500);
              const isNonRetryable = Boolean(err?.permanentError || err?.nonRetryable);

              if (!isNonRetryable && job.attemptsMade < job.maxAttempts) {
                const expDelay = Math.min(
                  60_000,
                  job.backoffMs * Math.pow(2, Math.max(0, job.attemptsMade - 1))
                );
                await prisma.backgroundJob.updateMany({
                  where: { id: job.id, lockedBy: this.workerId },
                  data: {
                    status: 'PENDING',
                    runAt: new Date(Date.now() + expDelay),
                    lastError: errMsg,
                    lockedAt: null,
                    lockedBy: null,
                    lockExpiresAt: null,
                  },
                });
              } else {
                const failedAt = new Date();
                await prisma.backgroundJob.updateMany({
                  where: { id: job.id, lockedBy: this.workerId },
                  data: {
                    status: 'DEAD_LETTER',
                    failedAt,
                    lastError: errMsg,
                    lockedAt: null,
                    lockedBy: null,
                    lockExpiresAt: null,
                  },
                });

                const entry: DeadLetterJobEntry = {
                  queueName,
                  jobName: job.jobName,
                  jobId: job.id,
                  data: parsedData,
                  attemptsMade: job.attemptsMade,
                  error: errMsg,
                  failedAt: failedAt.toISOString(),
                };
                const bucket = this.dlqMirror.get(queueName) || [];
                bucket.unshift(entry);
                if (bucket.length > 200) bucket.pop();
                this.dlqMirror.set(queueName, bucket);

                if (reg.options.dlqHandler) {
                  try {
                    await reg.options.dlqHandler(entry);
                  } catch (_) {}
                }
              }
            }
          })
        );
      }

      return processed;
    })();

    this.drainPromises.set(queueName, runPromise);
    try {
      return await runPromise;
    } finally {
      this.drainPromises.delete(queueName);
    }
  }

  /** Backward-compatible alias for drainQueue. */
  static async drainInMemoryQueue(queueName: string): Promise<number> {
    return this.drainQueue(queueName);
  }

  /**
   * Explicitly recovers any PROCESSING jobs whose worker lease has expired.
   */
  static async recoverStaleLocks(): Promise<number> {
    const res = await prisma.backgroundJob.updateMany({
      where: {
        status: 'PROCESSING',
        lockExpiresAt: { lte: new Date() },
      },
      data: {
        status: 'PENDING',
        lockedAt: null,
        lockedBy: null,
        lockExpiresAt: null,
      },
    });
    return res.count;
  }

  /**
   * Requeues a dead-lettered job back to PENDING for manual/admin retry.
   */
  static async requeueDeadLetterJob(jobId: string): Promise<boolean> {
    const res = await prisma.backgroundJob.updateMany({
      where: { id: jobId, status: 'DEAD_LETTER' },
      data: {
        status: 'PENDING',
        attemptsMade: 0,
        runAt: new Date(),
        failedAt: null,
        lastError: null,
        lockedAt: null,
        lockedBy: null,
        lockExpiresAt: null,
      },
    });
    return res.count === 1;
  }

  // ── Multi-Instance Scheduler Leases (PgBouncer-safe) ─────────────────────

  /**
   * Atomically acquires a row-level PostgreSQL lease for singleton recurring schedulers.
   * Safe under PgBouncer transaction pooling (holds zero idle open transactions).
   */
  static async acquireSchedulerLease(
    leaseKey: string,
    ttlSeconds: number,
    ownerId = this.workerId
  ): Promise<{ acquired: boolean; ownerId: string }> {
    const lockedUntil = new Date(Date.now() + ttlSeconds * 1000);
    const rows = await prisma.$queryRaw<Array<{ leaseKey: string; ownerId: string }>>`
      INSERT INTO "scheduler_leases" ("leaseKey", "ownerId", "lockedUntil", "updatedAt")
      VALUES (${leaseKey}, ${ownerId}, ${lockedUntil}, NOW())
      ON CONFLICT ("leaseKey") DO UPDATE SET
        "ownerId" = EXCLUDED."ownerId",
        "lockedUntil" = EXCLUDED."lockedUntil",
        "updatedAt" = NOW()
      WHERE "scheduler_leases"."lockedUntil" <= NOW()
      RETURNING "leaseKey", "ownerId";
    `;
    return {
      acquired: Boolean(rows && rows.length > 0 && rows[0].ownerId === ownerId),
      ownerId,
    };
  }

  static async releaseSchedulerLease(leaseKey: string, ownerId = this.workerId): Promise<void> {
    await prisma.schedulerLease.deleteMany({
      where: { leaseKey, ownerId },
    });
  }

  // ── Housekeeping & Expired Row Pruning (Phase 1 + Phase 2 tables) ──────────

  static async pruneCompletedJobs(olderThanDays = 7): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 3600 * 1000);
    const res = await prisma.backgroundJob.deleteMany({
      where: {
        status: 'COMPLETED',
        completedAt: { lt: cutoff },
      },
    });
    return res.count;
  }

  static async pruneExpiredSecurityState(): Promise<void> {
    const now = new Date();
    const expiredSessionCutoff = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    await Promise.allSettled([
      prisma.userSession.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: now } },
            { revokedAt: { lt: expiredSessionCutoff } },
          ],
        },
      }),
      prisma.authTemporaryToken.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.authRateLimitBucket.deleteMany({ where: { windowEndsAt: { lt: now } } }),
      prisma.paymentIdempotencyKey.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.integrityChallengeRecord.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.appAttestCredential.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.schedulerLease.deleteMany({ where: { lockedUntil: { lt: now } } }),
    ]);
  }

  static async runHousekeeping(): Promise<void> {
    await Promise.allSettled([
      this.recoverStaleLocks(),
      this.pruneCompletedJobs(7),
      this.pruneExpiredSecurityState(),
    ]);
  }

  // ── Monitoring & Administrative Visibility ─────────────────────────────────

  static async getQueueMetrics(queueName = EMAIL_QUEUE_NAME): Promise<QueueMetricsSnapshot> {
    const reg = this.handlers.get(queueName);
    const rows = await prisma.$queryRaw<
      Array<{
        waiting: bigint | number;
        delayed: bigint | number;
        active: bigint | number;
        completed: bigint | number;
        failed: bigint | number;
      }>
    >`
      SELECT
        COUNT(*) FILTER (WHERE "status" = 'PENDING' AND "runAt" <= NOW()) AS "waiting",
        COUNT(*) FILTER (WHERE "status" = 'PENDING' AND "runAt" > NOW()) AS "delayed",
        COUNT(*) FILTER (WHERE "status" = 'PROCESSING') AS "active",
        COUNT(*) FILTER (WHERE "status" = 'COMPLETED') AS "completed",
        COUNT(*) FILTER (WHERE "status" = 'DEAD_LETTER') AS "failed"
      FROM "background_jobs"
      WHERE "queueName" = ${queueName};
    `;
    const r = rows?.[0];
    const failed = Number(r?.failed || 0);
    return {
      queueName,
      backend: 'postgres',
      waiting: Number(r?.waiting || 0),
      active: Number(r?.active || 0),
      completed: Number(r?.completed || 0),
      failed,
      delayed: Number(r?.delayed || 0),
      dlqCount: failed,
      concurrency: reg?.options.concurrency || 1,
      maxPerSecond: reg?.options.maxPerSecond,
    };
  }

  static async getAllMetrics(): Promise<{
    queues: QueueMetricsSnapshot[];
    dlqSample: DeadLetterJobEntry[];
  }> {
    const dbQueues = await prisma.backgroundJob.findMany({
      distinct: ['queueName'],
      select: { queueName: true },
    });
    const names = new Set<string>([
      EMAIL_QUEUE_NAME,
      ...this.handlers.keys(),
      ...dbQueues.map((q) => q.queueName),
    ]);
    const [queues, dlqSample] = await Promise.all([
      Promise.all(Array.from(names).map((n) => this.getQueueMetrics(n))),
      this.listDeadLetterJobs(undefined, 50),
    ]);
    return { queues, dlqSample };
  }

  static async listPendingJobs(
    queueName = EMAIL_QUEUE_NAME,
    limit = 100
  ): Promise<DurableJobSnapshot[]> {
    const rows = await prisma.backgroundJob.findMany({
      where: {
        queueName,
        status: { in: ['PENDING', 'PROCESSING'] },
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      take: Math.min(500, Math.max(1, limit)),
    });
    return rows.map((j) => {
      let data: any = {};
      try {
        data = JSON.parse(j.payloadJson || '{}');
      } catch {}
      return {
        id: j.id,
        queueName: j.queueName,
        jobName: j.jobName,
        data,
        priority: j.priority,
        attemptsMade: j.attemptsMade,
        maxAttempts: j.maxAttempts,
        backoffMs: j.backoffMs,
        runAt: j.runAt.getTime(),
        createdAt: j.createdAt.getTime(),
      };
    });
  }

  static async listDeadLetterJobs(
    queueName?: string,
    limit = 50
  ): Promise<DeadLetterJobEntry[]> {
    const rows = await prisma.backgroundJob.findMany({
      where: {
        status: 'DEAD_LETTER',
        ...(queueName ? { queueName } : {}),
      },
      orderBy: { failedAt: 'desc' },
      take: Math.min(200, Math.max(1, limit)),
    });
    return rows.map((j) => {
      let data: any = {};
      try {
        data = JSON.parse(j.payloadJson || '{}');
      } catch {}
      return {
        queueName: j.queueName,
        jobName: j.jobName,
        jobId: j.id,
        data,
        attemptsMade: j.attemptsMade,
        error: j.lastError || 'Job failed permanently',
        failedAt: (j.failedAt ?? j.updatedAt).toISOString(),
      };
    });
  }

  /** Backward-compatible sync DLQ snapshot mirror. Prefer listDeadLetterJobs() for DB truth. */
  static getDeadLetterJobs(queueName = EMAIL_QUEUE_NAME, limit = 50): DeadLetterJobEntry[] {
    return (this.dlqMirror.get(queueName) || []).slice(0, limit);
  }

  /** Backward-compatible sync snapshot (empty — authoritative jobs live in PostgreSQL). */
  static getInMemoryJobsSnapshot(_queueName = EMAIL_QUEUE_NAME): DurableJobSnapshot[] {
    return [];
  }

  static resetInMemoryStateForTests(): void {
    this.handlers.clear();
    this.rateState.clear();
    this.dlqMirror.clear();
    this.drainPromises.clear();
    for (const timer of this.pollTimers.values()) clearInterval(timer);
    this.pollTimers.clear();
    if (this.housekeepingTimer) {
      clearInterval(this.housekeepingTimer);
      this.housekeepingTimer = null;
    }
    this.workersRunning = false;
  }
}

import { Queue, Worker, Job } from 'bullmq';
import { config } from '../../config';
import { redis } from '../../database/redis';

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
  backend: 'bullmq' | 'memory';
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  dlqCount: number;
  concurrency: number;
  maxPerSecond?: number;
}

interface InMemoryJob {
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

interface InMemoryWorkerRegistration {
  processor: (job: { id: string; name: string; data: any; attemptsMade: number }) => Promise<any>;
  options: QueueWorkerOptions;
}

export class QueueService {
  private static queues = new Map<string, Queue>();
  private static workers = new Map<string, Worker>();
  private static inMemoryJobs = new Map<string, InMemoryJob[]>();
  private static inMemoryHandlers = new Map<string, InMemoryWorkerRegistration>();
  private static inMemoryCounters = new Map<
    string,
    { active: number; completed: number; failed: number; rateWindowStart: number; rateWindowCount: number }
  >();
  private static dlqEntries = new Map<string, DeadLetterJobEntry[]>();
  private static drainPromises = new Map<string, Promise<void>>();

  private static getConnectionOptions(): any {
    return config.redis.url
      ? { url: config.redis.url, maxRetriesPerRequest: null }
      : {
          host: config.redis.host,
          port: config.redis.port,
          password: config.redis.password,
          tls: config.redis.tls
            ? { rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED !== 'false' }
            : undefined,
          maxRetriesPerRequest: null,
        };
  }

  /**
   * Maps SOUQNA notification priority/category to BullMQ numeric weight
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

  static getQueue(name: string): Queue {
    if (!this.queues.has(name)) {
      const q = new Queue(name, {
        connection: this.getConnectionOptions(),
      });
      this.queues.set(name, q);
    }
    return this.queues.get(name)!;
  }

  static async addJob(queueName: string, jobName: string, data: any, opts?: EmailQueueJobOptions): Promise<void> {
    const priority = typeof opts?.priority === 'number'
      ? opts.priority
      : this.resolvePriorityWeight(data?.priority, data?.category);
    const maxAttempts = Math.max(1, opts?.attempts ?? 4);
    const backoff = opts?.backoff || { type: 'exponential' as const, delay: opts?.backoffMs ?? 2000 };

    if (redis.isHealthy()) {
      try {
        const q = this.getQueue(queueName);
        await q.add(jobName, data, {
          ...opts,
          priority,
          attempts: maxAttempts,
          backoff,
          removeOnComplete: opts?.removeOnComplete ?? 200,
          removeOnFail: opts?.removeOnFail ?? false,
        });
        return;
      } catch (err: any) {
        console.warn(`[Queue: ${queueName}] BullMQ enqueue failed, falling back to in-memory priority queue: ${err?.message || 'error'}`);
      }
    }

    const list = this.inMemoryJobs.get(queueName) || [];
    if (opts?.jobId && list.some((j) => j.id === opts.jobId)) {
      return;
    }
    list.push({
      id: opts?.jobId || `${queueName}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      queueName,
      jobName,
      data,
      priority,
      attemptsMade: 0,
      maxAttempts,
      backoffMs: backoff.delay || 1000,
      runAt: Date.now() + Math.max(0, opts?.delay || 0),
      createdAt: Date.now(),
    });
    // Sort by numeric priority weight ascending, then FIFO createdAt
    list.sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt);
    this.inMemoryJobs.set(queueName, list);

    if (this.inMemoryHandlers.has(queueName)) {
      setTimeout(() => {
        void this.drainInMemoryQueue(queueName);
      }, Math.max(1, opts?.delay || 0));
    }
  }

  static registerWorker(
    queueName: string,
    processor: (job: { id: string; name: string; data: any; attemptsMade: number }) => Promise<any>,
    options: QueueWorkerOptions = {}
  ): void {
    const normalizedOpts: QueueWorkerOptions = {
      concurrency: Math.max(1, options.concurrency ?? 5),
      maxPerSecond: options.maxPerSecond && options.maxPerSecond > 0 ? options.maxPerSecond : undefined,
      dlqHandler: options.dlqHandler,
    };

    this.inMemoryHandlers.set(queueName, { processor, options: normalizedOpts });

    if (redis.isHealthy() && !this.workers.has(queueName)) {
      try {
        const worker = new Worker(
          queueName,
          async (job: Job) => {
            return processor({
              id: String(job.id || job.name),
              name: job.name,
              data: job.data,
              attemptsMade: job.attemptsMade,
            });
          },
          {
            connection: this.getConnectionOptions(),
            concurrency: normalizedOpts.concurrency,
            limiter: normalizedOpts.maxPerSecond
              ? { max: normalizedOpts.maxPerSecond, duration: 1000 }
              : undefined,
          }
        );

        worker.on('failed', async (job, err) => {
          if (!job) return;
          const maxAttempts = Number(job.opts?.attempts || 1);
          if (job.attemptsMade >= maxAttempts) {
            await this.recordDeadLetter(
              {
                queueName,
                jobName: job.name,
                jobId: String(job.id || job.name),
                data: job.data,
                attemptsMade: job.attemptsMade,
                error: String(err?.message || 'Queue job failed').slice(0, 500),
                failedAt: new Date().toISOString(),
              },
              normalizedOpts.dlqHandler
            );
          }
        });

        this.workers.set(queueName, worker);
      } catch (err: any) {
        console.warn(`[Queue: ${queueName}] BullMQ Worker init failed, using in-memory worker: ${err?.message || 'error'}`);
      }
    }
  }

  private static async recordDeadLetter(
    entry: DeadLetterJobEntry,
    dlqHandler?: QueueWorkerOptions['dlqHandler']
  ): Promise<void> {
    const bucket = this.dlqEntries.get(entry.queueName) || [];
    bucket.unshift(entry);
    if (bucket.length > 200) bucket.pop();
    this.dlqEntries.set(entry.queueName, bucket);
    if (dlqHandler) {
      try {
        await dlqHandler(entry);
      } catch (_) {}
    }
  }

  static async drainInMemoryQueue(queueName: string): Promise<number> {
    const existingDrain = this.drainPromises.get(queueName);
    if (existingDrain) {
      await existingDrain;
      return 0;
    }

    const reg = this.inMemoryHandlers.get(queueName);
    if (!reg) return 0;

    let processed = 0;
    const counters = this.inMemoryCounters.get(queueName) || {
      active: 0,
      completed: 0,
      failed: 0,
      rateWindowStart: Date.now(),
      rateWindowCount: 0,
    };
    this.inMemoryCounters.set(queueName, counters);

    const runPromise = (async () => {
      const concurrency = reg.options.concurrency || 5;
      while (true) {
        const list = this.inMemoryJobs.get(queueName) || [];
        const now = Date.now();
        list.sort((a, b) => a.priority - b.priority || a.runAt - b.runAt || a.createdAt - b.createdAt);
        const ready: InMemoryJob[] = [];

        for (let i = 0; i < list.length && ready.length < concurrency; i++) {
          if (list[i].runAt <= now) {
            if (reg.options.maxPerSecond) {
              if (now - counters.rateWindowStart >= 1000) {
                counters.rateWindowStart = now;
                counters.rateWindowCount = 0;
              }
              if (counters.rateWindowCount >= reg.options.maxPerSecond) {
                break;
              }
              counters.rateWindowCount++;
            }
            ready.push(list.splice(i, 1)[0]);
            i--;
          }
        }

        if (ready.length === 0) {
          break;
        }

        counters.active += ready.length;
        await Promise.all(
          ready.map(async (job) => {
            try {
              job.attemptsMade++;
              await reg.processor({
                id: job.id,
                name: job.jobName,
                data: job.data,
                attemptsMade: job.attemptsMade,
              });
              counters.completed++;
              processed++;
            } catch (err: any) {
              const isNonRetryable = Boolean(err?.permanentError || err?.nonRetryable);
              if (!isNonRetryable && job.attemptsMade < job.maxAttempts) {
                const expDelay = Math.min(60000, job.backoffMs * Math.pow(2, Math.max(0, job.attemptsMade - 1)));
                job.runAt = Date.now() + expDelay;
                const q = this.inMemoryJobs.get(queueName) || [];
                q.push(job);
                this.inMemoryJobs.set(queueName, q);
              } else {
                counters.failed++;
                await this.recordDeadLetter(
                  {
                    queueName,
                    jobName: job.jobName,
                    jobId: job.id,
                    data: job.data,
                    attemptsMade: job.attemptsMade,
                    error: String(err?.message || 'Queue job failed').slice(0, 500),
                    failedAt: new Date().toISOString(),
                  },
                  reg.options.dlqHandler
                );
              }
            } finally {
              counters.active = Math.max(0, counters.active - 1);
            }
          })
        );
      }
    })();

    this.drainPromises.set(queueName, runPromise);
    try {
      await runPromise;
    } finally {
      this.drainPromises.delete(queueName);
    }
    return processed;
  }

  static async getQueueMetrics(queueName = EMAIL_QUEUE_NAME): Promise<QueueMetricsSnapshot> {
    const reg = this.inMemoryHandlers.get(queueName);
    const dlq = this.dlqEntries.get(queueName) || [];

    if (redis.isHealthy() && this.queues.has(queueName)) {
      try {
        const q = this.queues.get(queueName)!;
        const counts = await q.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed');
        return {
          queueName,
          backend: 'bullmq',
          waiting: counts.waiting || 0,
          active: counts.active || 0,
          completed: counts.completed || 0,
          failed: counts.failed || 0,
          delayed: counts.delayed || 0,
          dlqCount: dlq.length,
          concurrency: reg?.options.concurrency || 1,
          maxPerSecond: reg?.options.maxPerSecond,
        };
      } catch (_) {}
    }

    const jobs = this.inMemoryJobs.get(queueName) || [];
    const now = Date.now();
    const counters = this.inMemoryCounters.get(queueName) || {
      active: 0,
      completed: 0,
      failed: 0,
      rateWindowStart: now,
      rateWindowCount: 0,
    };

    return {
      queueName,
      backend: 'memory',
      waiting: jobs.filter((j) => j.runAt <= now).length,
      active: counters.active,
      completed: counters.completed,
      failed: counters.failed,
      delayed: jobs.filter((j) => j.runAt > now).length,
      dlqCount: dlq.length,
      concurrency: reg?.options.concurrency || 1,
      maxPerSecond: reg?.options.maxPerSecond,
    };
  }

  static async getAllMetrics(): Promise<{
    queues: QueueMetricsSnapshot[];
    dlqSample: DeadLetterJobEntry[];
  }> {
    const names = new Set<string>([
      EMAIL_QUEUE_NAME,
      ...this.queues.keys(),
      ...this.inMemoryJobs.keys(),
      ...this.inMemoryHandlers.keys(),
    ]);
    const queues = await Promise.all(Array.from(names).map((n) => this.getQueueMetrics(n)));
    const dlqSample: DeadLetterJobEntry[] = [];
    for (const entries of this.dlqEntries.values()) {
      dlqSample.push(...entries.slice(0, 20));
    }
    return { queues, dlqSample: dlqSample.slice(0, 50) };
  }

  static getDeadLetterJobs(queueName = EMAIL_QUEUE_NAME, limit = 50): DeadLetterJobEntry[] {
    return (this.dlqEntries.get(queueName) || []).slice(0, limit);
  }

  static getInMemoryJobsSnapshot(queueName = EMAIL_QUEUE_NAME): InMemoryJob[] {
    return [...(this.inMemoryJobs.get(queueName) || [])];
  }

  static resetInMemoryStateForTests(): void {
    this.inMemoryJobs.clear();
    this.inMemoryHandlers.clear();
    this.inMemoryCounters.clear();
    this.dlqEntries.clear();
    this.drainPromises.clear();
  }
}

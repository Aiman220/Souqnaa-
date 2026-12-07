import crypto from 'crypto';
import { prisma } from '../../../database/prisma';
import { redis } from '../../../database/redis';
import { EmailProviderId, resolveEmailConfig } from '../../../config';
import { NotificationDeliveryStatus } from '../notification.types';
import { EmailErrorCode } from '../providers/email-adapter.types';
import { resendEmailAdapter } from '../providers/resend-email.adapter';
import { sesEmailAdapter } from '../providers/ses-email.adapter';
import { isPrivateOrReservedHost } from '../../../utils/url-security.util';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface ProviderHealthMetrics {
  provider: EmailProviderId;
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  rateLimitedCount: number;
  ambiguousTimeoutCount: number;
  bouncedCount: number;
  complainedCount: number;
  rejectedCount: number;
  openedCount: number;
  clickedCount: number;
  consecutiveFailures: number;
  circuitState: CircuitState;
  circuitOpenedAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  avgLatencyMs: number;
  p95LatencyMs: number;
}

export interface EmailIdempotencyRecord {
  idempotencyKey: string;
  state: 'PENDING' | 'SENT' | 'DELIVERED' | 'AMBIGUOUS' | 'FAILED' | 'SUPPRESSED';
  provider?: EmailProviderId;
  lockedProvider?: EmailProviderId;
  providerMessageId?: string;
  deliveryId?: string;
  notificationId?: string;
  recipientEmail?: string;
  errorCode?: EmailErrorCode;
  lastError?: string;
  updatedAt: string;
}

export interface EmailMessageRef {
  provider: EmailProviderId;
  providerMessageId: string;
  idempotencyKey: string;
  deliveryId?: string;
  notificationId?: string;
  recipientEmail?: string;
  subject?: string;
  eventType?: string;
  audience?: string;
  templateKey?: string;
  orderId?: string;
  status: string;
  createdAt: string;
}

export interface EmailSuppressionEntry {
  emailHash: string;
  maskedEmail: string;
  reason: string;
  eventType: 'BOUNCE' | 'COMPLAINT' | 'MANUAL';
  bounceType?: string;
  provider: string;
  suppressedAt: string;
}

export interface EmailWebhookProcessResult {
  accepted: boolean;
  deduplicated?: boolean;
  provider: 'RESEND' | 'SES';
  eventType: string;
  messageId?: string;
  suppressedRecipients?: string[];
  reason?: string;
}

const MAX_LATENCY_RESERVOIR = 200;
const IDEMPOTENCY_TTL_SECONDS = 7 * 24 * 3600;
const MESSAGE_REF_TTL_SECONDS = 30 * 24 * 3600;
const WEBHOOK_DEDUP_TTL_SECONDS = 7 * 24 * 3600;
const SUPPRESSION_TTL_SECONDS = 180 * 24 * 3600;

export class EmailTrackingService {
  private static instance: EmailTrackingService;

  private memoryIdempotency = new Map<string, EmailIdempotencyRecord>();
  private memoryMessageRefs = new Map<string, EmailMessageRef>();
  private memorySuppressions = new Map<string, EmailSuppressionEntry>();
  private memoryWebhooks = new Set<string>();
  private localRateBuckets = new Map<string, { count: number; expiresAt: number }>();

  private providerMetrics: Record<EmailProviderId, ProviderHealthMetrics & { latencies: number[] }> = {
    RESEND: this.createInitialProviderMetrics('RESEND'),
    SES: this.createInitialProviderMetrics('SES'),
    SMTP: this.createInitialProviderMetrics('SMTP'),
  };

  private engineCounters = {
    totalDispatched: 0,
    totalSucceeded: 0,
    totalFailed: 0,
    duplicatesPrevented: 0,
    suppressedSkips: 0,
    failoversTriggered: 0,
    failoversSucceeded: 0,
    ambiguousFallbacksBlocked: 0,
    webhooksProcessed: 0,
    webhooksDeduplicated: 0,
    bouncesProcessed: 0,
    complaintsProcessed: 0,
    rejectionsProcessed: 0,
    deliveriesConfirmed: 0,
    webhookFailures: 0,
  };

  public static get(): EmailTrackingService {
    if (!EmailTrackingService.instance) {
      EmailTrackingService.instance = new EmailTrackingService();
    }
    return EmailTrackingService.instance;
  }

  private createInitialProviderMetrics(provider: EmailProviderId) {
    return {
      provider,
      sentCount: 0,
      deliveredCount: 0,
      failedCount: 0,
      rateLimitedCount: 0,
      ambiguousTimeoutCount: 0,
      bouncedCount: 0,
      complainedCount: 0,
      rejectedCount: 0,
      openedCount: 0,
      clickedCount: 0,
      consecutiveFailures: 0,
      circuitState: 'CLOSED' as CircuitState,
      circuitOpenedAt: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastError: null,
      avgLatencyMs: 0,
      p95LatencyMs: 0,
      latencies: [],
    };
  }

  public resetInMemoryStateForTests(): void {
    this.memoryIdempotency.clear();
    this.memoryMessageRefs.clear();
    this.memorySuppressions.clear();
    this.memoryWebhooks.clear();
    this.localRateBuckets.clear();
    this.providerMetrics = {
      RESEND: this.createInitialProviderMetrics('RESEND'),
      SES: this.createInitialProviderMetrics('SES'),
      SMTP: this.createInitialProviderMetrics('SMTP'),
    };
    this.engineCounters = {
      totalDispatched: 0,
      totalSucceeded: 0,
      totalFailed: 0,
      duplicatesPrevented: 0,
      suppressedSkips: 0,
      failoversTriggered: 0,
      failoversSucceeded: 0,
      ambiguousFallbacksBlocked: 0,
      webhooksProcessed: 0,
      webhooksDeduplicated: 0,
      bouncesProcessed: 0,
      complaintsProcessed: 0,
      rejectionsProcessed: 0,
      deliveriesConfirmed: 0,
      webhookFailures: 0,
    };
  }

  public normalizeEmail(email: string): string {
    return String(email || '').trim().toLowerCase();
  }

  public hashEmail(email: string): string {
    return crypto.createHash('sha256').update(this.normalizeEmail(email)).digest('hex');
  }

  public maskEmail(email: string): string {
    const clean = this.normalizeEmail(email);
    const [local, domain] = clean.split('@');
    if (!local || !domain) return '***';
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}***@${domain}`;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 1. SUPPRESSION LIST (HARD BOUNCES & COMPLAINTS)
  // ───────────────────────────────────────────────────────────────────────────

  public async isSuppressed(email: string): Promise<EmailSuppressionEntry | null> {
    const emailHash = this.hashEmail(email);
    const cached = this.memorySuppressions.get(emailHash);
    if (cached) return cached;

    const redisKey = `email:suppression:${emailHash}`;
    try {
      const fromRedis = await redis.getJson<EmailSuppressionEntry>(redisKey);
      if (fromRedis) {
        this.memorySuppressions.set(emailHash, fromRedis);
        return fromRedis;
      }
    } catch (_) {}

    try {
      const setting = await prisma.systemSetting.findUnique({
        where: { key: `email_suppression:${emailHash}` },
      });
      if (setting?.value) {
        const parsed = JSON.parse(setting.value) as EmailSuppressionEntry;
        this.memorySuppressions.set(emailHash, parsed);
        await redis.setJson(redisKey, parsed, SUPPRESSION_TTL_SECONDS).catch(() => {});
        return parsed;
      }
    } catch (_) {}

    return null;
  }

  public async suppressRecipient(params: {
    email: string;
    reason: string;
    eventType: 'BOUNCE' | 'COMPLAINT' | 'MANUAL';
    bounceType?: string;
    provider: string;
  }): Promise<EmailSuppressionEntry> {
    const clean = this.normalizeEmail(params.email);
    const emailHash = this.hashEmail(clean);
    const entry: EmailSuppressionEntry = {
      emailHash,
      maskedEmail: this.maskEmail(clean),
      reason: params.reason.slice(0, 300),
      eventType: params.eventType,
      bounceType: params.bounceType,
      provider: params.provider,
      suppressedAt: new Date().toISOString(),
    };

    this.memorySuppressions.set(emailHash, entry);
    await redis.setJson(`email:suppression:${emailHash}`, entry, SUPPRESSION_TTL_SECONDS).catch(() => {});

    try {
      await prisma.systemSetting.upsert({
        where: { key: `email_suppression:${emailHash}` },
        update: {
          value: JSON.stringify(entry),
          type: 'json',
          group: 'email_suppression',
        },
        create: {
          key: `email_suppression:${emailHash}`,
          value: JSON.stringify(entry),
          type: 'json',
          group: 'email_suppression',
        },
      });
    } catch (_) {}

    try {
      await prisma.notificationAuditLog.create({
        data: {
          action: 'EMAIL_RECIPIENT_SUPPRESSED',
          targetType: 'EMAIL_SUPPRESSION',
          targetId: emailHash,
          details: JSON.stringify(entry),
        },
      });
    } catch (_) {}

    return entry;
  }

  public async unsuppressRecipient(email: string): Promise<boolean> {
    const emailHash = this.hashEmail(email);
    this.memorySuppressions.delete(emailHash);
    await redis.del(`email:suppression:${emailHash}`).catch(() => {});
    try {
      const deleted = await prisma.systemSetting.deleteMany({
        where: { key: `email_suppression:${emailHash}` },
      });
      return deleted.count > 0;
    } catch (_) {
      return true;
    }
  }

  public async listSuppressed(limit = 100): Promise<EmailSuppressionEntry[]> {
    try {
      const rows = await prisma.systemSetting.findMany({
        where: { group: 'email_suppression' },
        orderBy: { updatedAt: 'desc' },
        take: limit,
      });
      const parsed: EmailSuppressionEntry[] = [];
      for (const r of rows) {
        try {
          parsed.push(JSON.parse(r.value));
        } catch (_) {}
      }
      if (parsed.length > 0) return parsed;
    } catch (_) {}
    return Array.from(this.memorySuppressions.values()).slice(0, limit);
  }

  public recordSuppressedSkip(): void {
    this.engineCounters.suppressedSkips++;
  }

  public recordDuplicatePrevented(): void {
    this.engineCounters.duplicatesPrevented++;
  }

  public recordFailoverTriggered(succeeded: boolean): void {
    this.engineCounters.failoversTriggered++;
    if (succeeded) {
      this.engineCounters.failoversSucceeded++;
    }
  }

  public recordAmbiguousFallbackBlocked(): void {
    this.engineCounters.ambiguousFallbacksBlocked++;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 2. IDEMPOTENCY & AMBIGUOUS DELIVERY RECONCILIATION STORE
  // ───────────────────────────────────────────────────────────────────────────

  public async getIdempotencyRecord(idempotencyKey: string): Promise<EmailIdempotencyRecord | null> {
    const mem = this.memoryIdempotency.get(idempotencyKey);
    if (mem) return mem;

    try {
      const fromRedis = await redis.getJson<EmailIdempotencyRecord>(`email:idemp:${idempotencyKey}`);
      if (fromRedis) {
        this.memoryIdempotency.set(idempotencyKey, fromRedis);
        return fromRedis;
      }
    } catch (_) {}

    // Fallback check against NotificationAuditLog if Redis restarted
    try {
      const audit = await prisma.notificationAuditLog.findFirst({
        where: {
          targetType: 'EMAIL_IDEMPOTENCY',
          targetId: idempotencyKey,
        },
        orderBy: { createdAt: 'desc' },
      });
      if (audit?.details) {
        const parsed = JSON.parse(audit.details) as EmailIdempotencyRecord;
        this.memoryIdempotency.set(idempotencyKey, parsed);
        return parsed;
      }
    } catch (_) {}

    return null;
  }

  public async saveIdempotencyRecord(record: EmailIdempotencyRecord, persistAudit = false): Promise<void> {
    const updated: EmailIdempotencyRecord = {
      ...record,
      updatedAt: new Date().toISOString(),
    };
    if (this.memoryIdempotency.size > 10000) {
      const firstKey = this.memoryIdempotency.keys().next().value;
      if (firstKey) this.memoryIdempotency.delete(firstKey);
    }
    this.memoryIdempotency.set(updated.idempotencyKey, updated);
    await redis.setJson(`email:idemp:${updated.idempotencyKey}`, updated, IDEMPOTENCY_TTL_SECONDS).catch(() => {});

    if (persistAudit) {
      try {
        await prisma.notificationAuditLog.create({
          data: {
            action: `EMAIL_IDEMPOTENCY_${updated.state}`,
            targetType: 'EMAIL_IDEMPOTENCY',
            targetId: updated.idempotencyKey,
            details: JSON.stringify({
              ...updated,
              recipientEmail: updated.recipientEmail ? this.maskEmail(updated.recipientEmail) : undefined,
            }),
          },
        });
      } catch (_) {}
    }
  }

  public scrubSensitiveSubject(subject?: string, templateKey?: string): string | undefined {
    if (!subject) return undefined;
    let safe = String(subject).trim().slice(0, 200);
    if (
      templateKey === 'EMAIL_VERIFICATION' ||
      templateKey === 'PASSWORD_RESET' ||
      /otp|verification|كود|رمز/i.test(safe)
    ) {
      safe = safe.replace(/\b\d{4,8}\b/g, '******');
    }
    return safe;
  }

  public async recordMessageReference(ref: EmailMessageRef): Promise<void> {
    const cacheKey = `${ref.provider}:${ref.providerMessageId}`;
    if (this.memoryMessageRefs.size > 10000) {
      const firstKey = this.memoryMessageRefs.keys().next().value;
      if (firstKey) this.memoryMessageRefs.delete(firstKey);
    }
    this.memoryMessageRefs.set(cacheKey, ref);
    await redis.setJson(`email:msg:${cacheKey}`, ref, MESSAGE_REF_TTL_SECONDS).catch(() => {});

    try {
      await prisma.notificationAuditLog.create({
        data: {
          action: 'EMAIL_DISPATCHED',
          targetType: 'EMAIL_MESSAGE',
          targetId: ref.providerMessageId,
          details: JSON.stringify({
            provider: ref.provider,
            providerMessageId: ref.providerMessageId,
            idempotencyKey: ref.idempotencyKey,
            deliveryId: ref.deliveryId,
            notificationId: ref.notificationId,
            recipientMasked: ref.recipientEmail ? this.maskEmail(ref.recipientEmail) : undefined,
            subject: this.scrubSensitiveSubject(ref.subject, ref.templateKey),
            eventType: ref.eventType,
            audience: ref.audience,
            templateKey: ref.templateKey,
            orderId: ref.orderId,
            status: ref.status,
            createdAt: ref.createdAt,
          }),
        },
      });
    } catch (_) {}
  }

  public async findMessageReference(
    provider: EmailProviderId,
    providerMessageId: string
  ): Promise<EmailMessageRef | null> {
    const cacheKey = `${provider}:${providerMessageId}`;
    const mem = this.memoryMessageRefs.get(cacheKey);
    if (mem) return mem;

    try {
      const fromRedis = await redis.getJson<EmailMessageRef>(`email:msg:${cacheKey}`);
      if (fromRedis) {
        this.memoryMessageRefs.set(cacheKey, fromRedis);
        return fromRedis;
      }
    } catch (_) {}

    try {
      const audit = await prisma.notificationAuditLog.findFirst({
        where: {
          targetType: 'EMAIL_MESSAGE',
          targetId: providerMessageId,
        },
        orderBy: { createdAt: 'desc' },
      });
      if (audit?.details) {
        const parsed = JSON.parse(audit.details);
        const ref: EmailMessageRef = {
          provider: parsed.provider || provider,
          providerMessageId,
          idempotencyKey: parsed.idempotencyKey || '',
          deliveryId: parsed.deliveryId,
          notificationId: parsed.notificationId,
          status: parsed.status || 'SENT',
          createdAt: parsed.createdAt || audit.createdAt.toISOString(),
        };
        this.memoryMessageRefs.set(cacheKey, ref);
        return ref;
      }
    } catch (_) {}

    return null;
  }

  /**
   * Reconciles an ambiguous primary timeout before any cross-provider fallback is considered.
   * Checks local webhook/delivery reconciliation state first, and optionally queries Resend GET /emails/:id.
   */
  public async reconcileAmbiguousDelivery(params: {
    idempotencyKey: string;
    primaryProvider: EmailProviderId;
    providerMessageId?: string;
    waitMs?: number;
  }): Promise<{
    outcome: 'CONFIRMED_ACCEPTED' | 'CONFIRMED_NOT_ACCEPTED' | 'STILL_AMBIGUOUS';
    messageId?: string;
    status?: string;
  }> {
    const checkLocal = async () => {
      const idemp = await this.getIdempotencyRecord(params.idempotencyKey);
      if (idemp) {
        if (idemp.state === 'SENT' || idemp.state === 'DELIVERED') {
          return {
            outcome: 'CONFIRMED_ACCEPTED' as const,
            messageId: idemp.providerMessageId,
            status: idemp.state,
          };
        }
        if (idemp.state === 'FAILED' && idemp.errorCode && idemp.errorCode !== 'AMBIGUOUS_TIMEOUT') {
          return {
            outcome: 'CONFIRMED_NOT_ACCEPTED' as const,
            status: idemp.state,
          };
        }
      }
      return null;
    };

    const immediate = await checkLocal();
    if (immediate) return immediate;

    if (params.primaryProvider === 'RESEND' && params.providerMessageId) {
      const remote = await resendEmailAdapter.reconcileDelivery({
        messageId: params.providerMessageId,
        idempotencyKey: params.idempotencyKey,
      });
      if (remote.acceptedByProvider === true) {
        return {
          outcome: 'CONFIRMED_ACCEPTED',
          messageId: remote.messageId,
          status: remote.status,
        };
      }
      if (remote.acceptedByProvider === false) {
        return {
          outcome: 'CONFIRMED_NOT_ACCEPTED',
          status: remote.status,
        };
      }
    }

    // Brief wait window for async webhook arrival (e.g. SNS Send event) when configured
    const waitMs = Math.min(3000, Math.max(0, params.waitMs ?? 0));
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
      const postWait = await checkLocal();
      if (postWait) return postWait;
    }

    return { outcome: 'STILL_AMBIGUOUS' };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 3. PER-PROVIDER RATE LIMITER & CIRCUIT BREAKER
  // ───────────────────────────────────────────────────────────────────────────

  public async acquireProviderSendSlot(
    provider: EmailProviderId,
    maxPerSecond: number
  ): Promise<{ allowed: boolean; waitMs?: number }> {
    const limit = Math.max(1, maxPerSecond);
    const epochSec = Math.floor(Date.now() / 1000);
    const key = `email:rl:${provider}:${epochSec}`;

    try {
      const client = redis.getClient();
      if (redis.isHealthy() && client) {
        const count = await client.incr(key);
        if (count === 1) {
          await client.pexpire(key, 1500);
        }
        if (count <= limit) {
          return { allowed: true };
        }
        const msIntoSec = Date.now() % 1000;
        return { allowed: false, waitMs: Math.max(25, 1000 - msIntoSec) };
      }
    } catch (_) {}

    // Local sliding 1s bucket fallback
    const now = Date.now();
    for (const [k, v] of this.localRateBuckets.entries()) {
      if (v.expiresAt <= now) this.localRateBuckets.delete(k);
    }
    const existing = this.localRateBuckets.get(key);
    const current = existing && existing.expiresAt > now ? existing.count : 0;
    if (current < limit) {
      this.localRateBuckets.set(key, { count: current + 1, expiresAt: now + 1200 });
      return { allowed: true };
    }
    const msIntoSec = now % 1000;
    return { allowed: false, waitMs: Math.max(25, 1000 - msIntoSec) };
  }

  public isCircuitOpen(provider: EmailProviderId): boolean {
    const m = this.providerMetrics[provider];
    if (m.circuitState === 'CLOSED') return false;
    if (m.circuitState === 'HALF_OPEN') return false;

    const cfg = resolveEmailConfig();
    const openedAtMs = m.circuitOpenedAt ? new Date(m.circuitOpenedAt).getTime() : 0;
    if (Date.now() - openedAtMs >= cfg.queue.circuitCooldownMs) {
      m.circuitState = 'HALF_OPEN';
      return false;
    }
    return true;
  }

  public getCircuitState(provider: EmailProviderId): 'CLOSED' | 'OPEN' | 'HALF_OPEN' {
    return this.providerMetrics[provider].circuitState;
  }

  public recordProviderSuccess(provider: EmailProviderId, latencyMs: number): void {
    const m = this.providerMetrics[provider];
    m.sentCount++;
    m.consecutiveFailures = 0;
    m.circuitState = 'CLOSED';
    m.circuitOpenedAt = null;
    m.lastSuccessAt = new Date().toISOString();
    if (m.latencies.length >= MAX_LATENCY_RESERVOIR) {
      m.latencies.shift();
    }
    m.latencies.push(latencyMs);
    this.recomputeLatencies(m);
    this.engineCounters.totalDispatched++;
    this.engineCounters.totalSucceeded++;
  }

  public recordProviderFailure(
    provider: EmailProviderId,
    errorCode: EmailErrorCode,
    errorMsg: string,
    latencyMs: number
  ): { circuitTripped: boolean } {
    const m = this.providerMetrics[provider];
    m.failedCount++;
    m.lastFailureAt = new Date().toISOString();
    m.lastError = `${errorCode}: ${errorMsg}`.slice(0, 300);

    if (errorCode === 'RATE_LIMITED' || errorCode === 'QUOTA_EXCEEDED') {
      m.rateLimitedCount++;
    }
    if (errorCode === 'AMBIGUOUS_TIMEOUT') {
      m.ambiguousTimeoutCount++;
    }
    if (latencyMs > 0) {
      if (m.latencies.length >= MAX_LATENCY_RESERVOIR) m.latencies.shift();
      m.latencies.push(latencyMs);
      this.recomputeLatencies(m);
    }

    // Do NOT trip provider circuit on invalid recipient email addresses!
    const countsTowardOutage = errorCode !== 'INVALID_RECIPIENT' && errorCode !== 'SUPPRESSED_RECIPIENT' && errorCode !== 'VALIDATION_ERROR';
    let circuitTripped = false;
    if (countsTowardOutage) {
      m.consecutiveFailures++;
      const cfg = resolveEmailConfig();
      if (m.consecutiveFailures >= cfg.queue.circuitFailureThreshold && m.circuitState !== 'OPEN') {
        m.circuitState = 'OPEN';
        m.circuitOpenedAt = new Date().toISOString();
        circuitTripped = true;
      } else if (m.circuitState === 'HALF_OPEN') {
        m.circuitState = 'OPEN';
        m.circuitOpenedAt = new Date().toISOString();
      }
    }

    this.engineCounters.totalDispatched++;
    this.engineCounters.totalFailed++;
    return { circuitTripped };
  }

  private recomputeLatencies(m: ProviderHealthMetrics & { latencies: number[] }): void {
    if (m.latencies.length === 0) return;
    const sum = m.latencies.reduce((a, b) => a + b, 0);
    m.avgLatencyMs = Math.round(sum / m.latencies.length);
    const sorted = [...m.latencies].sort((a, b) => a - b);
    m.p95LatencyMs = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 4. WEBHOOK EVENT PROCESSING (RESEND SVIX + AMAZON SES SNS)
  // ───────────────────────────────────────────────────────────────────────────

  private async claimWebhookEventId(provider: 'RESEND' | 'SES', eventId: string): Promise<boolean> {
    const key = `email:webhook:${provider}:${eventId}`;
    if (this.memoryWebhooks.has(key)) {
      return false;
    }

    try {
      const client = redis.getClient();
      if (redis.isHealthy() && client) {
        const res = await client.set(key, '1', 'EX', WEBHOOK_DEDUP_TTL_SECONDS, 'NX');
        if (res !== 'OK') return false;
        this.memoryWebhooks.add(key);
        return true;
      }
    } catch (_) {}

    try {
      const existing = await prisma.notificationAuditLog.findFirst({
        where: {
          action: `EMAIL_WEBHOOK_${provider}`,
          targetId: eventId,
        },
        select: { id: true },
      });
      if (existing) {
        this.memoryWebhooks.add(key);
        return false;
      }
    } catch (_) {}

    if (this.memoryWebhooks.size > 20000) this.memoryWebhooks.clear();
    this.memoryWebhooks.add(key);
    return true;
  }

  public async processResendWebhook(params: {
    rawBody: string | Buffer;
    headers: Record<string, string | string[] | undefined>;
    payload?: any;
  }): Promise<EmailWebhookProcessResult> {
    const verification = resendEmailAdapter.verifyWebhookSignature({
      rawBody: params.rawBody,
      headers: params.headers,
    });
    if (!verification.valid) {
      this.engineCounters.webhookFailures++;
      return {
        accepted: false,
        provider: 'RESEND',
        eventType: 'SIGNATURE_INVALID',
        reason: verification.reason,
      };
    }

    let body = params.payload;
    if (!body || typeof body !== 'object') {
      try {
        const rawStr = Buffer.isBuffer(params.rawBody) ? params.rawBody.toString('utf8') : String(params.rawBody || '{}');
        body = JSON.parse(rawStr);
      } catch {
        return { accepted: false, provider: 'RESEND', eventType: 'INVALID_JSON', reason: 'Malformed JSON body' };
      }
    }

    const eventType = String(body.type || 'unknown');
    const eventId = verification.svixId || crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');

    const isNew = await this.claimWebhookEventId('RESEND', eventId);
    if (!isNew) {
      this.engineCounters.webhooksDeduplicated++;
      return { accepted: true, deduplicated: true, provider: 'RESEND', eventType };
    }

    this.engineCounters.webhooksProcessed++;
    const data = body.data || {};
    const messageId = data.email_id ? String(data.email_id) : undefined;
    const recipients: string[] = Array.isArray(data.to)
      ? data.to.map((e: any) => String(e))
      : data.to
        ? [String(data.to)]
        : [];
    const suppressedRecipients: string[] = [];

    const idempotencyKey =
      data.tags?.idempotency_key ||
      (Array.isArray(data.tags) ? data.tags.find((t: any) => t?.name === 'idempotency_key')?.value : undefined);

    if (eventType === 'email.delivered') {
      this.providerMetrics.RESEND.deliveredCount++;
      this.engineCounters.deliveriesConfirmed++;
      await this.applyWebhookStatusUpdate({
        provider: 'RESEND',
        providerMessageId: messageId,
        idempotencyKey,
        deliveryStatus: NotificationDeliveryStatus.DELIVERED,
        timestampField: 'deliveredAt',
      });
    } else if (eventType === 'email.sent') {
      await this.applyWebhookStatusUpdate({
        provider: 'RESEND',
        providerMessageId: messageId,
        idempotencyKey,
        deliveryStatus: NotificationDeliveryStatus.SENT,
        timestampField: 'sentAt',
      });
    } else if (eventType === 'email.opened') {
      this.providerMetrics.RESEND.openedCount++;
      await this.applyWebhookStatusUpdate({
        provider: 'RESEND',
        providerMessageId: messageId,
        idempotencyKey,
        deliveryStatus: NotificationDeliveryStatus.OPENED,
        timestampField: 'openedAt',
      });
    } else if (eventType === 'email.clicked') {
      this.providerMetrics.RESEND.clickedCount++;
      await this.applyWebhookStatusUpdate({
        provider: 'RESEND',
        providerMessageId: messageId,
        idempotencyKey,
        deliveryStatus: NotificationDeliveryStatus.CLICKED,
        timestampField: 'clickedAt',
      });
    } else if (eventType === 'email.bounced') {
      this.providerMetrics.RESEND.bouncedCount++;
      this.engineCounters.bouncesProcessed++;
      const bounceType = String(data.bounce?.type || data.bounce_type || 'Permanent');
      const bounceMsg = String(data.bounce?.message || 'Resend bounce');
      const isHardBounce = bounceType.toLowerCase() !== 'transient' && bounceType.toLowerCase() !== 'soft';
      if (isHardBounce) {
        for (const r of recipients) {
          await this.suppressRecipient({
            email: r,
            reason: bounceMsg,
            eventType: 'BOUNCE',
            bounceType,
            provider: 'RESEND',
          });
          suppressedRecipients.push(this.maskEmail(r));
        }
      }
      await this.applyWebhookStatusUpdate({
        provider: 'RESEND',
        providerMessageId: messageId,
        idempotencyKey,
        deliveryStatus: NotificationDeliveryStatus.FAILED,
        error: `Bounce (${bounceType}): ${bounceMsg}`,
      });
    } else if (eventType === 'email.complained') {
      this.providerMetrics.RESEND.complainedCount++;
      this.engineCounters.complaintsProcessed++;
      for (const r of recipients) {
        await this.suppressRecipient({
          email: r,
          reason: 'Recipient marked email as spam/complaint via Resend',
          eventType: 'COMPLAINT',
          provider: 'RESEND',
        });
        suppressedRecipients.push(this.maskEmail(r));
      }
      await this.applyWebhookStatusUpdate({
        provider: 'RESEND',
        providerMessageId: messageId,
        idempotencyKey,
        deliveryStatus: NotificationDeliveryStatus.FAILED,
        error: 'Spam complaint received from recipient',
      });
    } else if (eventType === 'email.failed') {
      const failReason = String(data.failed?.reason || data.reason || 'Delivery failed');
      await this.applyWebhookStatusUpdate({
        provider: 'RESEND',
        providerMessageId: messageId,
        idempotencyKey,
        deliveryStatus: NotificationDeliveryStatus.FAILED,
        error: failReason,
      });
    }

    await this.recordWebhookAudit('RESEND', eventId, eventType, messageId, suppressedRecipients);
    return {
      accepted: true,
      provider: 'RESEND',
      eventType,
      messageId,
      suppressedRecipients,
    };
  }

  public async processSesSnsWebhook(params: {
    rawBody: string | Buffer;
    headers: Record<string, string | string[] | undefined>;
    payload?: any;
  }): Promise<EmailWebhookProcessResult> {
    let snsMsg = params.payload;
    if (!snsMsg || typeof snsMsg !== 'object') {
      try {
        const rawStr = Buffer.isBuffer(params.rawBody) ? params.rawBody.toString('utf8') : String(params.rawBody || '{}');
        snsMsg = JSON.parse(rawStr);
      } catch {
        return { accepted: false, provider: 'SES', eventType: 'INVALID_JSON', reason: 'Malformed SNS JSON body' };
      }
    }

    const cfg = resolveEmailConfig();
    const webhookSecretHeader = (() => {
      for (const [k, v] of Object.entries(params.headers || {})) {
        if (k.toLowerCase() === 'x-souqnaa-webhook-token') {
          return Array.isArray(v) ? String(v[0] || '') : String(v || '');
        }
      }
      return '';
    })();

    const hasValidSharedToken = Boolean(
      cfg.ses.webhookSecret &&
      webhookSecretHeader &&
      webhookSecretHeader.length === cfg.ses.webhookSecret.length &&
      crypto.timingSafeEqual(Buffer.from(webhookSecretHeader), Buffer.from(cfg.ses.webhookSecret))
    );

    if (!hasValidSharedToken) {
      const snsVerification = await sesEmailAdapter.verifySnsSignature(snsMsg);
      if (!snsVerification.valid) {
        this.engineCounters.webhookFailures++;
        return {
          accepted: false,
          provider: 'SES',
          eventType: 'SIGNATURE_INVALID',
          reason: snsVerification.reason,
        };
      }
    }

    const snsType = String(snsMsg.Type || '');
    if (snsType === 'SubscriptionConfirmation') {
      const subscribeUrl = String(snsMsg.SubscribeURL || '');
      let confirmed = false;
      if (cfg.ses.autoConfirmSns && subscribeUrl) {
        try {
          const parsed = new URL(subscribeUrl);
          if (
            parsed.protocol === 'https:' &&
            !isPrivateOrReservedHost(parsed.hostname) &&
            /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/i.test(parsed.hostname)
          ) {
            const resp = await fetch(subscribeUrl, { method: 'GET', signal: AbortSignal.timeout(5000) });
            confirmed = resp.ok;
          }
        } catch (_) {}
      }
      return {
        accepted: true,
        provider: 'SES',
        eventType: confirmed ? 'SUBSCRIPTION_CONFIRMED' : 'SUBSCRIPTION_CONFIRMATION_RECEIVED',
      };
    }

    if (snsType !== 'Notification') {
      return {
        accepted: true,
        provider: 'SES',
        eventType: snsType || 'IGNORED',
      };
    }

    let inner: any;
    try {
      inner = typeof snsMsg.Message === 'string' ? JSON.parse(snsMsg.Message) : snsMsg.Message;
    } catch {
      return { accepted: false, provider: 'SES', eventType: 'INVALID_INNER_MESSAGE', reason: 'Malformed SES SNS Message JSON' };
    }

    const sesEventType = String(inner?.eventType || inner?.notificationType || 'unknown');
    const sesMessageId = inner?.mail?.messageId ? String(inner.mail.messageId) : undefined;
    const dedupId = String(snsMsg.MessageId || `${sesMessageId || 'none'}:${sesEventType}`);

    const isNew = await this.claimWebhookEventId('SES', dedupId);
    if (!isNew) {
      this.engineCounters.webhooksDeduplicated++;
      return { accepted: true, deduplicated: true, provider: 'SES', eventType: sesEventType, messageId: sesMessageId };
    }

    this.engineCounters.webhooksProcessed++;
    const idempotencyKey =
      inner?.mail?.tags?.souqnaa_idempotency_key?.[0] ||
      inner?.mail?.commonHeaders?.['X-Souqnaa-Idempotency-Key'] ||
      undefined;

    const suppressedRecipients: string[] = [];

    switch (sesEventType) {
      case 'Send': {
        await this.applyWebhookStatusUpdate({
          provider: 'SES',
          providerMessageId: sesMessageId,
          idempotencyKey,
          deliveryStatus: NotificationDeliveryStatus.SENT,
          timestampField: 'sentAt',
        });
        break;
      }
      case 'Delivery': {
        this.providerMetrics.SES.deliveredCount++;
        this.engineCounters.deliveriesConfirmed++;
        await this.applyWebhookStatusUpdate({
          provider: 'SES',
          providerMessageId: sesMessageId,
          idempotencyKey,
          deliveryStatus: NotificationDeliveryStatus.DELIVERED,
          timestampField: 'deliveredAt',
        });
        break;
      }
      case 'Open': {
        this.providerMetrics.SES.openedCount++;
        await this.applyWebhookStatusUpdate({
          provider: 'SES',
          providerMessageId: sesMessageId,
          idempotencyKey,
          deliveryStatus: NotificationDeliveryStatus.OPENED,
          timestampField: 'openedAt',
        });
        break;
      }
      case 'Click': {
        this.providerMetrics.SES.clickedCount++;
        await this.applyWebhookStatusUpdate({
          provider: 'SES',
          providerMessageId: sesMessageId,
          idempotencyKey,
          deliveryStatus: NotificationDeliveryStatus.CLICKED,
          timestampField: 'clickedAt',
        });
        break;
      }
      case 'Bounce': {
        this.providerMetrics.SES.bouncedCount++;
        this.engineCounters.bouncesProcessed++;
        const bounceType = String(inner?.bounce?.bounceType || 'Permanent');
        const bounceSubType = String(inner?.bounce?.bounceSubType || '');
        const bouncedRecipients: any[] = Array.isArray(inner?.bounce?.bouncedRecipients)
          ? inner.bounce.bouncedRecipients
          : [];
        const isPermanent = bounceType.toLowerCase() === 'permanent';

        if (isPermanent) {
          for (const rec of bouncedRecipients) {
            if (rec?.emailAddress) {
              await this.suppressRecipient({
                email: rec.emailAddress,
                reason: `SES Permanent Bounce (${bounceSubType || 'General'}): ${rec.diagnosticCode || ''}`.trim(),
                eventType: 'BOUNCE',
                bounceType: `${bounceType}/${bounceSubType}`,
                provider: 'SES',
              });
              suppressedRecipients.push(this.maskEmail(rec.emailAddress));
            }
          }
        }

        await this.applyWebhookStatusUpdate({
          provider: 'SES',
          providerMessageId: sesMessageId,
          idempotencyKey,
          deliveryStatus: NotificationDeliveryStatus.FAILED,
          error: `SES Bounce (${bounceType}/${bounceSubType})`,
        });
        break;
      }
      case 'Complaint': {
        this.providerMetrics.SES.complainedCount++;
        this.engineCounters.complaintsProcessed++;
        const complainedRecipients: any[] = Array.isArray(inner?.complaint?.complainedRecipients)
          ? inner.complaint.complainedRecipients
          : [];
        const feedbackType = String(inner?.complaint?.complaintFeedbackType || 'abuse');

        for (const rec of complainedRecipients) {
          if (rec?.emailAddress) {
            await this.suppressRecipient({
              email: rec.emailAddress,
              reason: `SES Spam Complaint (${feedbackType})`,
              eventType: 'COMPLAINT',
              provider: 'SES',
            });
            suppressedRecipients.push(this.maskEmail(rec.emailAddress));
          }
        }

        await this.applyWebhookStatusUpdate({
          provider: 'SES',
          providerMessageId: sesMessageId,
          idempotencyKey,
          deliveryStatus: NotificationDeliveryStatus.FAILED,
          error: `SES Complaint (${feedbackType})`,
        });
        break;
      }
      case 'Reject': {
        this.providerMetrics.SES.rejectedCount++;
        this.engineCounters.rejectionsProcessed++;
        const rejectReason = String(inner?.reject?.reason || 'Rejected by Amazon SES');
        await this.applyWebhookStatusUpdate({
          provider: 'SES',
          providerMessageId: sesMessageId,
          idempotencyKey,
          deliveryStatus: NotificationDeliveryStatus.FAILED,
          error: `SES Reject: ${rejectReason}`,
        });
        break;
      }
      default:
        break;
    }

    await this.recordWebhookAudit('SES', dedupId, sesEventType, sesMessageId, suppressedRecipients);
    return {
      accepted: true,
      provider: 'SES',
      eventType: sesEventType,
      messageId: sesMessageId,
      suppressedRecipients,
    };
  }

  private async applyWebhookStatusUpdate(params: {
    provider: EmailProviderId;
    providerMessageId?: string;
    idempotencyKey?: string;
    deliveryStatus: NotificationDeliveryStatus;
    timestampField?: 'sentAt' | 'deliveredAt' | 'openedAt' | 'clickedAt';
    error?: string;
  }): Promise<void> {
    let ref: EmailMessageRef | null = null;
    if (params.providerMessageId) {
      ref = await this.findMessageReference(params.provider, params.providerMessageId);
    }

    const effectiveKey = params.idempotencyKey || ref?.idempotencyKey;
    if (effectiveKey) {
      const prev = await this.getIdempotencyRecord(effectiveKey);
      const nextState: EmailIdempotencyRecord['state'] =
        params.deliveryStatus === NotificationDeliveryStatus.DELIVERED ||
        params.deliveryStatus === NotificationDeliveryStatus.OPENED ||
        params.deliveryStatus === NotificationDeliveryStatus.CLICKED
          ? 'DELIVERED'
          : params.deliveryStatus === NotificationDeliveryStatus.SENT
            ? 'SENT'
            : 'FAILED';

      await this.saveIdempotencyRecord({
        idempotencyKey: effectiveKey,
        state: nextState,
        provider: params.provider,
        lockedProvider: prev?.lockedProvider || params.provider,
        providerMessageId: params.providerMessageId || prev?.providerMessageId,
        deliveryId: ref?.deliveryId || prev?.deliveryId,
        notificationId: ref?.notificationId || prev?.notificationId,
        lastError: params.error,
        updatedAt: new Date().toISOString(),
      });
    }

    if (ref?.deliveryId) {
      try {
        const updateData: any = {
          status: params.deliveryStatus,
          ...(params.error ? { lastError: params.error.slice(0, 500) } : {}),
        };
        if (params.timestampField) {
          updateData[params.timestampField] = new Date();
        }
        await prisma.notificationDelivery.update({
          where: { id: ref.deliveryId },
          data: updateData,
        });
      } catch (_) {}
    }

    if (ref?.notificationId && params.deliveryStatus === NotificationDeliveryStatus.DELIVERED) {
      try {
        await prisma.notification.updateMany({
          where: { id: ref.notificationId, status: 'SENT' },
          data: { status: 'DELIVERED' },
        });
      } catch (_) {}
    }
  }

  private async recordWebhookAudit(
    provider: 'RESEND' | 'SES',
    eventId: string,
    eventType: string,
    messageId?: string,
    suppressedRecipients?: string[]
  ): Promise<void> {
    try {
      await prisma.notificationAuditLog.create({
        data: {
          action: `EMAIL_WEBHOOK_${provider}`,
          targetType: 'EMAIL_WEBHOOK',
          targetId: eventId,
          details: JSON.stringify({
            provider,
            eventId,
            eventType,
            messageId,
            suppressedRecipients,
            processedAt: new Date().toISOString(),
          }),
        },
      });
    } catch (_) {}
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 5. HEALTH, METRICS & DIAGNOSTICS SNAPSHOT
  // ───────────────────────────────────────────────────────────────────────────

  public getMetricsSnapshot() {
    const cfg = resolveEmailConfig();
    const providers = {
      RESEND: this.stripLatencies(this.providerMetrics.RESEND),
      SES: this.stripLatencies(this.providerMetrics.SES),
      SMTP: this.stripLatencies(this.providerMetrics.SMTP),
    };

    return {
      timestamp: new Date().toISOString(),
      mode: cfg.mode,
      primaryProvider: cfg.primaryProvider,
      fallbackProvider: cfg.fallbackProvider,
      failoverEnabled: cfg.failoverEnabled,
      sandboxEnabled: cfg.sandboxEnabled,
      counters: { ...this.engineCounters },
      suppressionCacheSize: this.memorySuppressions.size,
      providers,
    };
  }

  private stripLatencies(m: ProviderHealthMetrics & { latencies: number[] }): ProviderHealthMetrics {
    const { latencies: _ignored, ...rest } = m;
    return { ...rest };
  }
}

export const emailTrackingService = EmailTrackingService.get();

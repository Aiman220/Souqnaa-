import crypto from 'crypto';
import { prisma } from '../../../database/prisma';
import { redis } from '../../../database/redis';
import { SmsProviderId, resolveSmsConfig } from '../../../config';
import {
  SmsAppSource,
  SmsCarrierAttributionSource,
  SmsDeliveryState,
  SmsErrorCategory,
  SmsErrorCode,
  YemenCarrier,
  hashPhone,
  mapSmsErrorToCategory,
  maskPhone,
  normalizeVerifiedYemenCarrier,
  sanitizeSmsError,
} from '../providers/sms-adapter.types';
import { alawaelSmsProvider } from '../providers/alawael-sms.provider';
import { twilioSmsProvider } from '../providers/twilio-sms.provider';

export type SmsCircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface SmsProviderMetrics {
  provider: SmsProviderId;
  attempts: number;
  acceptedCount: number;
  deliveredCount: number;
  failedCount: number;
  rejectedCount: number;
  undeliveredCount: number;
  unknownStateCount: number;
  rateLimitedCount: number;
  consecutiveFailures: number;
  circuitState: SmsCircuitState;
  circuitOpenedAt: string | null;
  acceptanceRatePct: number;
  deliverySuccessRatePct: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  totalSegments: number;
  totalCostUsd: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
}

export interface CarrierPerformanceMetrics {
  carrier: YemenCarrier;
  attempts: number;
  acceptedCount: number;
  deliveredCount: number;
  failedCount: number;
  fallbackCount: number;
  avgLatencyMs: number;
  acceptanceRatePct: number;
  deliverySuccessRatePct: number;
}

export interface SmsIdempotencyRecord {
  idempotencyKey: string;
  challengeId?: string;
  appSource?: SmsAppSource;
  purpose?: string;
  state: SmsDeliveryState;
  provider?: SmsProviderId | 'SANDBOX';
  lockedProvider?: SmsProviderId;
  providerMessageId?: string;
  recipientHash: string;
  recipientMasked: string;
  carrier: YemenCarrier;
  carrierAttributionSource?: SmsCarrierAttributionSource;
  failoverAttempted?: boolean;
  failoverFrom?: SmsProviderId;
  failoverReason?: string;
  errorCode?: SmsErrorCode;
  errorCategory?: SmsErrorCategory;
  lastError?: string;
  costAmount?: number;
  costCurrency?: string;
  segments?: number;
  updatedAt: string;
}

export interface SmsWebhookProcessResult {
  accepted: boolean;
  deduplicated?: boolean;
  provider: SmsProviderId;
  eventType: string;
  messageId?: string;
  deliveryState?: SmsDeliveryState;
  reason?: string;
}

const MAX_LATENCY_RESERVOIR = 200;
const IDEMPOTENCY_TTL_SECONDS = 24 * 3600;
const MESSAGE_REF_TTL_SECONDS = 7 * 24 * 3600;
const WEBHOOK_DEDUP_TTL_SECONDS = 7 * 24 * 3600;

export class SmsTrackingService {
  private static instance: SmsTrackingService;

  private memoryIdempotency = new Map<string, SmsIdempotencyRecord>();
  private memoryMessageRefs = new Map<string, SmsIdempotencyRecord>();
  private memoryWebhooks = new Set<string>();
  private localRateBuckets = new Map<string, { count: number; expiresAt: number }>();

  private providerMetrics: Record<SmsProviderId, SmsProviderMetrics & { latencies: number[] }> = {
    ALAWAEL: this.createInitialProviderMetrics('ALAWAEL'),
    TWILIO: this.createInitialProviderMetrics('TWILIO'),
  };

  private carrierMetrics: Record<YemenCarrier, CarrierPerformanceMetrics & { latencies: number[] }> = {
    YEMEN_MOBILE: this.createInitialCarrierMetrics('YEMEN_MOBILE'),
    SABAFON: this.createInitialCarrierMetrics('SABAFON'),
    YOU: this.createInitialCarrierMetrics('YOU'),
    Y_TELECOM: this.createInitialCarrierMetrics('Y_TELECOM'),
    UNKNOWN: this.createInitialCarrierMetrics('UNKNOWN'),
    OTHER: this.createInitialCarrierMetrics('OTHER'),
  };

  private engineCounters = {
    totalOtpRequests: 0,
    totalAccepted: 0,
    totalDelivered: 0,
    totalFailed: 0,
    duplicatesPrevented: 0,
    unknownStatusHeld: 0,
    unknownFallbacksBlocked: 0,
    failoversTriggered: 0,
    failoversSucceeded: 0,
    webhooksProcessed: 0,
    webhooksDeduplicated: 0,
    webhookSignatureFailures: 0,
  };

  private recentFailures: Array<{
    timestamp: string;
    provider: string;
    carrier: YemenCarrier;
    recipientMasked: string;
    errorCode: string;
    error: string;
    challengeId?: string;
  }> = [];

  public static get(): SmsTrackingService {
    if (!SmsTrackingService.instance) {
      SmsTrackingService.instance = new SmsTrackingService();
    }
    return SmsTrackingService.instance;
  }

  private createInitialProviderMetrics(provider: SmsProviderId): SmsProviderMetrics & { latencies: number[] } {
    return {
      provider,
      attempts: 0,
      acceptedCount: 0,
      deliveredCount: 0,
      failedCount: 0,
      rejectedCount: 0,
      undeliveredCount: 0,
      unknownStateCount: 0,
      rateLimitedCount: 0,
      consecutiveFailures: 0,
      circuitState: 'CLOSED',
      circuitOpenedAt: null,
      acceptanceRatePct: 0,
      deliverySuccessRatePct: 0,
      avgLatencyMs: 0,
      p95LatencyMs: 0,
      totalSegments: 0,
      totalCostUsd: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastError: null,
      latencies: [],
    };
  }

  private createInitialCarrierMetrics(carrier: YemenCarrier): CarrierPerformanceMetrics & { latencies: number[] } {
    return {
      carrier,
      attempts: 0,
      acceptedCount: 0,
      deliveredCount: 0,
      failedCount: 0,
      fallbackCount: 0,
      avgLatencyMs: 0,
      acceptanceRatePct: 0,
      deliverySuccessRatePct: 0,
      latencies: [],
    };
  }

  public resetInMemoryStateForTests(): void {
    this.memoryIdempotency.clear();
    this.memoryMessageRefs.clear();
    this.memoryWebhooks.clear();
    this.localRateBuckets.clear();
    this.recentFailures = [];
    this.providerMetrics = {
      ALAWAEL: this.createInitialProviderMetrics('ALAWAEL'),
      TWILIO: this.createInitialProviderMetrics('TWILIO'),
    };
    this.carrierMetrics = {
      YEMEN_MOBILE: this.createInitialCarrierMetrics('YEMEN_MOBILE'),
      SABAFON: this.createInitialCarrierMetrics('SABAFON'),
      YOU: this.createInitialCarrierMetrics('YOU'),
      Y_TELECOM: this.createInitialCarrierMetrics('Y_TELECOM'),
      UNKNOWN: this.createInitialCarrierMetrics('UNKNOWN'),
      OTHER: this.createInitialCarrierMetrics('OTHER'),
    };
    this.engineCounters = {
      totalOtpRequests: 0,
      totalAccepted: 0,
      totalDelivered: 0,
      totalFailed: 0,
      duplicatesPrevented: 0,
      unknownStatusHeld: 0,
      unknownFallbacksBlocked: 0,
      failoversTriggered: 0,
      failoversSucceeded: 0,
      webhooksProcessed: 0,
      webhooksDeduplicated: 0,
      webhookSignatureFailures: 0,
    };
  }

  public getRecentIdempotencyRecords(limit = 500): SmsIdempotencyRecord[] {
    return Array.from(this.memoryIdempotency.values())
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, limit);
  }

  public async getIdempotencyRecord(idempotencyKey: string): Promise<SmsIdempotencyRecord | null> {
    const mem = this.memoryIdempotency.get(idempotencyKey);
    if (mem) return mem;

    try {
      const fromRedis = await redis.getJson<SmsIdempotencyRecord>(`sms:idemp:${idempotencyKey}`);
      if (fromRedis) {
        this.memoryIdempotency.set(idempotencyKey, fromRedis);
        return fromRedis;
      }
    } catch (_) {}

    try {
      const row = await prisma.smsDeliveryLog.findUnique({
        where: { idempotencyKey },
      });
      if (row) {
        const rec: SmsIdempotencyRecord = {
          idempotencyKey: row.idempotencyKey,
          challengeId: row.challengeId || undefined,
          appSource: (row.appSource as SmsAppSource) || 'CUSTOMER',
          purpose: row.purpose || 'OTP',
          state: row.deliveryState as SmsDeliveryState,
          provider: row.selectedProvider as SmsProviderId,
          lockedProvider: row.deliveryState === 'UNKNOWN' || row.deliveryState === 'PENDING'
            ? (row.selectedProvider as SmsProviderId)
            : undefined,
          providerMessageId: row.providerMessageId || undefined,
          recipientHash: row.recipientHash,
          recipientMasked: row.recipientMasked,
          carrier: (row.carrier as YemenCarrier) || 'UNKNOWN',
          carrierAttributionSource: (row.carrierAttributionSource as SmsCarrierAttributionSource) || 'UNKNOWN',
          failoverAttempted: row.failoverTriggered,
          failoverFrom: (row.failoverFrom as SmsProviderId) || undefined,
          failoverReason: row.failoverReason || undefined,
          errorCode: (row.errorCode as SmsErrorCode) || undefined,
          errorCategory: (row.errorCategory as SmsErrorCategory) || 'NONE',
          lastError: row.errorMessage || undefined,
          costAmount: row.costAmount ? Number(row.costAmount) : undefined,
          costCurrency: row.costCurrency || undefined,
          segments: row.segments,
          updatedAt: row.updatedAt.toISOString(),
        };
        this.memoryIdempotency.set(idempotencyKey, rec);
        return rec;
      }
    } catch (_) {}

    return null;
  }

  public async saveIdempotencyRecord(
    record: SmsIdempotencyRecord,
    metadata?: {
      correlationId?: string;
      primaryProvider?: SmsProviderId;
      attemptNumber?: number;
      rawStatus?: string;
      latencyMs?: number;
      webhookSignatureValid?: boolean;
    }
  ): Promise<void> {
    const updated: SmsIdempotencyRecord = {
      ...record,
      updatedAt: new Date().toISOString(),
    };
    if (this.memoryIdempotency.size > 10000) {
      const firstKey = this.memoryIdempotency.keys().next().value;
      if (firstKey) this.memoryIdempotency.delete(firstKey);
    }
    this.memoryIdempotency.set(updated.idempotencyKey, updated);

    if (updated.provider && updated.provider !== 'SANDBOX' && updated.providerMessageId) {
      const msgCacheKey = `${updated.provider}:${updated.providerMessageId}`;
      if (this.memoryMessageRefs.size > 10000) {
        const firstKey = this.memoryMessageRefs.keys().next().value;
        if (firstKey) this.memoryMessageRefs.delete(firstKey);
      }
      this.memoryMessageRefs.set(msgCacheKey, updated);
      await redis.setJson(`sms:msg:${msgCacheKey}`, updated, MESSAGE_REF_TTL_SECONDS).catch(() => {});
    }

    await redis.setJson(`sms:idemp:${updated.idempotencyKey}`, updated, IDEMPOTENCY_TTL_SECONDS).catch(() => {});

    try {
      const isSent = updated.state === 'ACCEPTED' || updated.state === 'SENT';
      const isDelivered = updated.state === 'DELIVERED';
      const isFailed = updated.state === 'FAILED' || updated.state === 'REJECTED' || updated.state === 'UNDELIVERED';

      const errorCat: SmsErrorCategory =
        updated.errorCategory || mapSmsErrorToCategory(updated.errorCode);
      const resolvedCarrier: YemenCarrier = updated.carrier || 'UNKNOWN';
      const resolvedAttribution: SmsCarrierAttributionSource =
        updated.carrierAttributionSource || 'UNKNOWN';

      await prisma.smsDeliveryLog.upsert({
        where: { idempotencyKey: updated.idempotencyKey },
        update: {
          challengeId: updated.challengeId || undefined,
          appSource: updated.appSource || undefined,
          carrier: resolvedCarrier,
          carrierAttributionSource: resolvedAttribution,
          selectedProvider: updated.provider || 'ALAWAEL',
          providerMessageId: updated.providerMessageId || undefined,
          providerAttemptNumber: metadata?.attemptNumber ?? undefined,
          failoverTriggered: updated.failoverAttempted ?? undefined,
          failoverFrom: updated.failoverFrom || undefined,
          failoverReason: updated.failoverReason || undefined,
          providerAccepted: isSent || isDelivered ? true : isFailed ? false : undefined,
          deliveryState: updated.state,
          rawProviderStatus: metadata?.rawStatus || undefined,
          errorCode: updated.errorCode || undefined,
          errorCategory: errorCat,
          errorMessage: updated.lastError ? sanitizeSmsError(updated.lastError) : undefined,
          latencyMs: metadata?.latencyMs ?? undefined,
          costAmount: updated.costAmount !== undefined ? updated.costAmount : undefined,
          costCurrency: updated.costCurrency || 'USD',
          segments: updated.segments || 1,
          webhookSignatureValid: metadata?.webhookSignatureValid,
          lastWebhookAt: metadata?.webhookSignatureValid !== undefined ? new Date() : undefined,
          sentAt: isSent ? new Date() : undefined,
          deliveredAt: isDelivered ? new Date() : undefined,
          failedAt: isFailed ? new Date() : undefined,
        },
        create: {
          challengeId: updated.challengeId || null,
          idempotencyKey: updated.idempotencyKey,
          correlationId: metadata?.correlationId || null,
          recipientMasked: updated.recipientMasked,
          recipientHash: updated.recipientHash,
          appSource: updated.appSource || 'CUSTOMER',
          carrier: resolvedCarrier,
          carrierAttributionSource: resolvedAttribution,
          purpose: updated.purpose || 'OTP',
          primaryProvider: metadata?.primaryProvider || 'ALAWAEL',
          selectedProvider: updated.provider || 'ALAWAEL',
          providerMessageId: updated.providerMessageId || null,
          providerAttemptNumber: metadata?.attemptNumber ?? 1,
          failoverTriggered: Boolean(updated.failoverAttempted),
          failoverFrom: updated.failoverFrom || null,
          failoverReason: updated.failoverReason || null,
          providerAccepted: isSent || isDelivered ? true : isFailed ? false : null,
          deliveryState: updated.state,
          rawProviderStatus: metadata?.rawStatus || null,
          errorCode: updated.errorCode || null,
          errorCategory: errorCat,
          errorMessage: updated.lastError ? sanitizeSmsError(updated.lastError) : null,
          latencyMs: metadata?.latencyMs ?? null,
          costAmount: updated.costAmount !== undefined ? updated.costAmount : null,
          costCurrency: updated.costCurrency || 'USD',
          segments: updated.segments || 1,
          sentAt: isSent ? new Date() : null,
          deliveredAt: isDelivered ? new Date() : null,
          failedAt: isFailed ? new Date() : null,
        },
      });
    } catch (_) {
      // Safe fallback when running isolated unit tests without DB connectivity
    }
  }

  public async findByProviderMessageId(
    provider: SmsProviderId,
    providerMessageId: string
  ): Promise<SmsIdempotencyRecord | null> {
    const cacheKey = `${provider}:${providerMessageId}`;
    const mem = this.memoryMessageRefs.get(cacheKey);
    if (mem) return mem;

    try {
      const fromRedis = await redis.getJson<SmsIdempotencyRecord>(`sms:msg:${cacheKey}`);
      if (fromRedis) {
        this.memoryMessageRefs.set(cacheKey, fromRedis);
        return fromRedis;
      }
    } catch (_) {}

    try {
      const row = await prisma.smsDeliveryLog.findFirst({
        where: { selectedProvider: provider, providerMessageId },
        orderBy: { createdAt: 'desc' },
      });
      if (row) {
        const rec: SmsIdempotencyRecord = {
          idempotencyKey: row.idempotencyKey,
          challengeId: row.challengeId || undefined,
          appSource: (row.appSource as SmsAppSource) || 'CUSTOMER',
          purpose: row.purpose || 'OTP',
          state: row.deliveryState as SmsDeliveryState,
          provider: row.selectedProvider as SmsProviderId,
          providerMessageId: row.providerMessageId || undefined,
          recipientHash: row.recipientHash,
          recipientMasked: row.recipientMasked,
          carrier: (row.carrier as YemenCarrier) || 'UNKNOWN',
          carrierAttributionSource: (row.carrierAttributionSource as SmsCarrierAttributionSource) || 'UNKNOWN',
          failoverAttempted: row.failoverTriggered,
          failoverFrom: (row.failoverFrom as SmsProviderId) || undefined,
          errorCategory: (row.errorCategory as SmsErrorCategory) || 'NONE',
          costAmount: row.costAmount ? Number(row.costAmount) : undefined,
          costCurrency: row.costCurrency || undefined,
          segments: row.segments,
          updatedAt: row.updatedAt.toISOString(),
        };
        this.memoryMessageRefs.set(cacheKey, rec);
        return rec;
      }
    } catch (_) {}

    return null;
  }

  public async acquireProviderSendSlot(
    provider: SmsProviderId,
    maxPerSecond: number
  ): Promise<{ allowed: boolean; waitMs?: number }> {
    const limit = Math.max(1, maxPerSecond);
    const epochSec = Math.floor(Date.now() / 1000);
    const key = `sms:rl:${provider}:${epochSec}`;

    try {
      const client = redis.getClient();
      if (redis.isHealthy() && client) {
        const count = await client.incr(key);
        if (count === 1) await client.pexpire(key, 1500);
        if (count <= limit) return { allowed: true };
        const msIntoSec = Date.now() % 1000;
        return { allowed: false, waitMs: Math.max(25, 1000 - msIntoSec) };
      }
    } catch (_) {}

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

  public isCircuitOpen(provider: SmsProviderId): boolean {
    const m = this.providerMetrics[provider];
    if (m.circuitState === 'CLOSED' || m.circuitState === 'HALF_OPEN') return false;
    const cfg = resolveSmsConfig().failover;
    const openedAtMs = m.circuitOpenedAt ? new Date(m.circuitOpenedAt).getTime() : 0;
    if (Date.now() - openedAtMs >= cfg.circuitCooldownMs) {
      m.circuitState = 'HALF_OPEN';
      return false;
    }
    return true;
  }

  public getCircuitState(provider: SmsProviderId): SmsCircuitState {
    return this.providerMetrics[provider].circuitState;
  }

  private recomputeProviderRates(m: SmsProviderMetrics & { latencies: number[] }): void {
    if (m.attempts > 0) {
      m.acceptanceRatePct = Number(((m.acceptedCount / m.attempts) * 100).toFixed(2));
      const confirmedSuccess = Math.max(m.deliveredCount, m.acceptedCount - m.failedCount - m.undeliveredCount);
      m.deliverySuccessRatePct = Number(((Math.max(0, confirmedSuccess) / m.attempts) * 100).toFixed(2));
    }
    if (m.latencies.length > 0) {
      const sum = m.latencies.reduce((a, b) => a + b, 0);
      m.avgLatencyMs = Math.round(sum / m.latencies.length);
      const sorted = [...m.latencies].sort((a, b) => a - b);
      m.p95LatencyMs = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    }
  }

  private recomputeCarrierRates(c: CarrierPerformanceMetrics & { latencies: number[] }): void {
    if (c.attempts > 0) {
      c.acceptanceRatePct = Number(((c.acceptedCount / c.attempts) * 100).toFixed(2));
      const confirmedSuccess = Math.max(c.deliveredCount, c.acceptedCount - c.failedCount);
      c.deliverySuccessRatePct = Number(((Math.max(0, confirmedSuccess) / c.attempts) * 100).toFixed(2));
    }
    if (c.latencies.length > 0) {
      c.avgLatencyMs = Math.round(c.latencies.reduce((a, b) => a + b, 0) / c.latencies.length);
    }
  }

  public recordOtpRequest(): void {
    this.engineCounters.totalOtpRequests++;
  }

  public recordDuplicatePrevented(): void {
    this.engineCounters.duplicatesPrevented++;
  }

  public recordUnknownStatusHeld(): void {
    this.engineCounters.unknownStatusHeld++;
  }

  public recordUnknownFallbackBlocked(): void {
    this.engineCounters.unknownFallbacksBlocked++;
  }

  public recordFailoverTriggered(succeeded: boolean, carrier: YemenCarrier): void {
    this.engineCounters.failoversTriggered++;
    if (succeeded) {
      this.engineCounters.failoversSucceeded++;
    }
    const cm = this.carrierMetrics[carrier];
    if (cm) {
      cm.fallbackCount++;
    }
  }

  public recordProviderAccepted(params: {
    provider: SmsProviderId;
    carrier: YemenCarrier;
    latencyMs: number;
    segments: number;
    costAmount?: number;
    state: SmsDeliveryState;
  }): void {
    const pm = this.providerMetrics[params.provider];
    pm.attempts++;
    pm.acceptedCount++;
    if (params.state === 'DELIVERED') {
      pm.deliveredCount++;
      this.engineCounters.totalDelivered++;
    }
    pm.consecutiveFailures = 0;
    pm.circuitState = 'CLOSED';
    pm.circuitOpenedAt = null;
    pm.lastSuccessAt = new Date().toISOString();
    pm.totalSegments += Math.max(1, params.segments);
    if (params.costAmount && params.costAmount > 0) {
      pm.totalCostUsd = Number((pm.totalCostUsd + params.costAmount).toFixed(6));
    }
    if (pm.latencies.length >= MAX_LATENCY_RESERVOIR) pm.latencies.shift();
    pm.latencies.push(params.latencyMs);
    this.recomputeProviderRates(pm);

    const cm = this.carrierMetrics[params.carrier];
    cm.attempts++;
    cm.acceptedCount++;
    if (params.state === 'DELIVERED') cm.deliveredCount++;
    if (cm.latencies.length >= MAX_LATENCY_RESERVOIR) cm.latencies.shift();
    cm.latencies.push(params.latencyMs);
    this.recomputeCarrierRates(cm);

    this.engineCounters.totalAccepted++;
  }

  public recordProviderFailure(params: {
    provider: SmsProviderId;
    carrier: YemenCarrier;
    errorCode: SmsErrorCode;
    errorMsg: string;
    latencyMs: number;
    recipientMasked: string;
    challengeId?: string;
    unknownOrPending?: boolean;
    confirmedRejection?: boolean;
  }): { circuitTripped: boolean } {
    const pm = this.providerMetrics[params.provider];
    pm.attempts++;
    pm.lastFailureAt = new Date().toISOString();
    pm.lastError = `${params.errorCode}: ${sanitizeSmsError(params.errorMsg)}`.slice(0, 300);

    if (params.unknownOrPending) {
      pm.unknownStateCount++;
    } else {
      pm.failedCount++;
      if (params.confirmedRejection) pm.rejectedCount++;
      if (params.errorCode === 'RATE_LIMITED') pm.rateLimitedCount++;
    }

    if (params.latencyMs > 0) {
      if (pm.latencies.length >= MAX_LATENCY_RESERVOIR) pm.latencies.shift();
      pm.latencies.push(params.latencyMs);
    }

    const countsTowardOutage =
      !params.unknownOrPending &&
      params.errorCode !== 'INVALID_RECIPIENT' &&
      params.errorCode !== 'OTP_ONLY_POLICY_VIOLATION';
    let circuitTripped = false;
    if (countsTowardOutage) {
      pm.consecutiveFailures++;
      const threshold = resolveSmsConfig().failover.circuitFailureThreshold;
      if (pm.consecutiveFailures >= threshold && pm.circuitState !== 'OPEN') {
        pm.circuitState = 'OPEN';
        pm.circuitOpenedAt = new Date().toISOString();
        circuitTripped = true;
      } else if (pm.circuitState === 'HALF_OPEN') {
        pm.circuitState = 'OPEN';
        pm.circuitOpenedAt = new Date().toISOString();
      }
    }
    this.recomputeProviderRates(pm);

    const cm = this.carrierMetrics[params.carrier];
    cm.attempts++;
    if (!params.unknownOrPending) cm.failedCount++;
    if (params.latencyMs > 0) {
      if (cm.latencies.length >= MAX_LATENCY_RESERVOIR) cm.latencies.shift();
      cm.latencies.push(params.latencyMs);
    }
    this.recomputeCarrierRates(cm);

    if (!params.unknownOrPending) {
      this.engineCounters.totalFailed++;
      this.recentFailures.unshift({
        timestamp: new Date().toISOString(),
        provider: params.provider,
        carrier: params.carrier,
        recipientMasked: params.recipientMasked,
        errorCode: params.errorCode,
        error: sanitizeSmsError(params.errorMsg),
        challengeId: params.challengeId,
      });
      if (this.recentFailures.length > 50) this.recentFailures.pop();
    }

    return { circuitTripped };
  }

  private async claimWebhookEventId(provider: SmsProviderId, eventKey: string): Promise<boolean> {
    const key = `sms:webhook:${provider}:${eventKey}`;
    if (this.memoryWebhooks.has(key)) return false;

    try {
      const client = redis.getClient();
      if (redis.isHealthy() && client) {
        const res = await client.set(key, '1', 'EX', WEBHOOK_DEDUP_TTL_SECONDS, 'NX');
        if (res !== 'OK') return false;
        this.memoryWebhooks.add(key);
        return true;
      }
    } catch (_) {}

    if (this.memoryWebhooks.size > 20000) this.memoryWebhooks.clear();
    this.memoryWebhooks.add(key);
    return true;
  }

  public async processTwilioWebhook(params: {
    url?: string;
    rawBody: string | Buffer;
    headers: Record<string, string | string[] | undefined>;
    bodyParams?: Record<string, any>;
    authToken?: string;
  }): Promise<SmsWebhookProcessResult> {
    const verification = twilioSmsProvider.verifyWebhookSignature({
      url: params.url,
      rawBody: params.rawBody,
      headers: params.headers,
      bodyParams: params.bodyParams,
      authToken: params.authToken,
    });

    if (!verification.valid) {
      this.engineCounters.webhookSignatureFailures++;
      return {
        accepted: false,
        provider: 'TWILIO',
        eventType: 'SIGNATURE_INVALID',
        reason: verification.reason,
      };
    }

    const body = params.bodyParams || {};
    const messageId = body.MessageSid || body.SmsSid ? String(body.MessageSid || body.SmsSid) : undefined;
    const rawStatus = String(body.MessageStatus || body.SmsStatus || 'unknown').toLowerCase();
    const seq = body.SequenceNumber !== undefined ? String(body.SequenceNumber) : '';
    const dedupKey = `${messageId || 'unknown'}:${rawStatus}:${seq}`;

    const isNew = await this.claimWebhookEventId('TWILIO', dedupKey);
    if (!isNew) {
      this.engineCounters.webhooksDeduplicated++;
      return { accepted: true, deduplicated: true, provider: 'TWILIO', eventType: rawStatus, messageId };
    }

    this.engineCounters.webhooksProcessed++;
    const nextState = twilioSmsProvider.mapTwilioStatus(rawStatus);
    const ref = messageId ? await this.findByProviderMessageId('TWILIO', messageId) : null;

    const verifiedCarrier = normalizeVerifiedYemenCarrier(
      body.carrier || body.network || body.mccMnc || body.Carrier
    );
    const resolvedCarrier: YemenCarrier = verifiedCarrier || ref?.carrier || 'UNKNOWN';
    const resolvedAttribution: SmsCarrierAttributionSource =
      verifiedCarrier ? 'PROVIDER_DLR' : (ref?.carrierAttributionSource || 'UNKNOWN');

    if (nextState === 'DELIVERED') {
      this.providerMetrics.TWILIO.deliveredCount++;
      this.engineCounters.totalDelivered++;
      if (this.carrierMetrics[resolvedCarrier]) {
        this.carrierMetrics[resolvedCarrier].deliveredCount++;
        this.recomputeCarrierRates(this.carrierMetrics[resolvedCarrier]);
      }
      this.recomputeProviderRates(this.providerMetrics.TWILIO);
    } else if (nextState === 'UNDELIVERED' || nextState === 'FAILED') {
      if (nextState === 'UNDELIVERED') this.providerMetrics.TWILIO.undeliveredCount++;
      this.providerMetrics.TWILIO.failedCount++;
      this.recomputeProviderRates(this.providerMetrics.TWILIO);
    }

    if (ref) {
      await this.saveIdempotencyRecord(
        {
          ...ref,
          carrier: resolvedCarrier,
          carrierAttributionSource: resolvedAttribution,
          state: nextState,
          errorCode: body.ErrorCode ? ('DELIVERY_FAILED' as SmsErrorCode) : ref.errorCode,
          errorCategory: body.ErrorCode ? 'CARRIER_FAILURE' : ref.errorCategory,
          lastError: body.ErrorMessage ? sanitizeSmsError(body.ErrorMessage) : ref.lastError,
        },
        {
          rawStatus,
          webhookSignatureValid: true,
        }
      );
    }

    return {
      accepted: true,
      provider: 'TWILIO',
      eventType: rawStatus,
      messageId,
      deliveryState: nextState,
    };
  }

  public async processAlawaelWebhook(params: {
    rawBody: string | Buffer;
    headers: Record<string, string | string[] | undefined>;
    payload?: any;
    secret?: string;
  }): Promise<SmsWebhookProcessResult> {
    const verification = alawaelSmsProvider.verifyWebhookSignature({
      rawBody: params.rawBody,
      headers: params.headers,
      secret: params.secret,
    });

    if (!verification.valid) {
      this.engineCounters.webhookSignatureFailures++;
      return {
        accepted: false,
        provider: 'ALAWAEL',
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
        return { accepted: false, provider: 'ALAWAEL', eventType: 'INVALID_JSON', reason: 'Malformed JSON payload' };
      }
    }

    const messageId = body.messageId || body.message_id || body.id ? String(body.messageId || body.message_id || body.id) : undefined;
    const rawStatus = String(body.status || body.state || 'unknown');
    const eventId = String(body.eventId || `${messageId || 'none'}:${rawStatus}:${crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 8)}`);

    const isNew = await this.claimWebhookEventId('ALAWAEL', eventId);
    if (!isNew) {
      this.engineCounters.webhooksDeduplicated++;
      return { accepted: true, deduplicated: true, provider: 'ALAWAEL', eventType: rawStatus, messageId };
    }

    this.engineCounters.webhooksProcessed++;
    const nextState = alawaelSmsProvider.normalizeDeliveryState(rawStatus);
    const ref = messageId ? await this.findByProviderMessageId('ALAWAEL', messageId) : null;

    const verifiedCarrier = normalizeVerifiedYemenCarrier(
      body.carrier || body.network || body.operator || body.mccMnc
    );
    const resolvedCarrier: YemenCarrier = verifiedCarrier || ref?.carrier || 'UNKNOWN';
    const resolvedAttribution: SmsCarrierAttributionSource =
      verifiedCarrier ? 'PROVIDER_DLR' : (ref?.carrierAttributionSource || 'UNKNOWN');

    if (nextState === 'DELIVERED') {
      this.providerMetrics.ALAWAEL.deliveredCount++;
      this.engineCounters.totalDelivered++;
      if (this.carrierMetrics[resolvedCarrier]) {
        this.carrierMetrics[resolvedCarrier].deliveredCount++;
        this.recomputeCarrierRates(this.carrierMetrics[resolvedCarrier]);
      }
      this.recomputeProviderRates(this.providerMetrics.ALAWAEL);
    } else if (nextState === 'FAILED' || nextState === 'REJECTED' || nextState === 'UNDELIVERED') {
      if (nextState === 'UNDELIVERED') this.providerMetrics.ALAWAEL.undeliveredCount++;
      this.providerMetrics.ALAWAEL.failedCount++;
      this.recomputeProviderRates(this.providerMetrics.ALAWAEL);
    }

    if (ref) {
      await this.saveIdempotencyRecord(
        {
          ...ref,
          carrier: resolvedCarrier,
          carrierAttributionSource: resolvedAttribution,
          state: nextState,
          errorCategory:
            nextState === 'FAILED' || nextState === 'REJECTED' || nextState === 'UNDELIVERED'
              ? 'CARRIER_FAILURE'
              : ref.errorCategory,
          lastError: body.errorMessage || body.error ? sanitizeSmsError(body.errorMessage || body.error) : ref.lastError,
        },
        {
          rawStatus,
          webhookSignatureValid: true,
        }
      );
    }

    return {
      accepted: true,
      provider: 'ALAWAEL',
      eventType: rawStatus,
      messageId,
      deliveryState: nextState,
    };
  }

  public getMetricsSnapshot() {
    const cfg = resolveSmsConfig();
    const strip = <T extends { latencies: number[] }>(m: T): Omit<T, 'latencies'> => {
      const { latencies: _ignored, ...rest } = m;
      return rest;
    };

    const totalAttempts = this.providerMetrics.ALAWAEL.attempts + this.providerMetrics.TWILIO.attempts;
    const overallAcceptanceRatePct =
      totalAttempts > 0 ? Number(((this.engineCounters.totalAccepted / totalAttempts) * 100).toFixed(2)) : 0;
    const totalCostUsd = Number(
      (this.providerMetrics.ALAWAEL.totalCostUsd + this.providerMetrics.TWILIO.totalCostUsd).toFixed(6)
    );

    return {
      timestamp: new Date().toISOString(),
      otpOnly: cfg.otpOnly,
      mode: cfg.mode,
      primaryProvider: cfg.primaryProvider,
      fallbackProvider: cfg.fallbackProvider,
      twilioEnabled: cfg.twilioEnabled,
      failoverEnabled: cfg.failoverEnabled,
      sandboxEnabled: cfg.sandboxEnabled,
      counters: {
        ...this.engineCounters,
        overallAcceptanceRatePct,
        fallbackFrequencyPct:
          this.engineCounters.totalOtpRequests > 0
            ? Number(((this.engineCounters.failoversTriggered / this.engineCounters.totalOtpRequests) * 100).toFixed(2))
            : 0,
        totalCostUsd,
      },
      providers: {
        ALAWAEL: strip(this.providerMetrics.ALAWAEL),
        TWILIO: strip(this.providerMetrics.TWILIO),
      },
      carriers: {
        YEMEN_MOBILE: strip(this.carrierMetrics.YEMEN_MOBILE),
        SABAFON: strip(this.carrierMetrics.SABAFON),
        YOU: strip(this.carrierMetrics.YOU),
        Y_TELECOM: strip(this.carrierMetrics.Y_TELECOM),
        UNKNOWN: strip(this.carrierMetrics.UNKNOWN),
        OTHER: strip(this.carrierMetrics.OTHER),
      },
      recentFailures: [...this.recentFailures],
    };
  }
}

export const smsTrackingService = SmsTrackingService.get();

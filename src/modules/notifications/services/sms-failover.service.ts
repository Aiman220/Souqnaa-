import crypto from 'crypto';
import { prisma } from '../../../database/prisma';
import { redis } from '../../../database/redis';
import { SmsProviderId, resolveSmsConfig } from '../../../config';
import {
  SmsAdapterSendResult,
  SmsAppSource,
  SmsCarrierAttributionSource,
  SmsDeliveryState,
  SmsErrorCode,
  SmsProviderAdapter,
  SmsSendPayload,
  YemenCarrier,
  estimateSmsSegments,
  hashPhone,
  isValidYemenMobileE164,
  mapSmsErrorToCategory,
  maskPhone,
  normalizeYemenPhone,
  resolveCarrierAttribution,
  sanitizeSmsError,
} from '../providers/sms-adapter.types';
import { SmsProviderFactory, smsProviderFactory } from '../providers/sms-provider.factory';
import { smsTrackingService } from './sms-tracking.service';

export interface DispatchOtpSmsParams {
  phone: string;
  otpCode: string;
  locale?: 'ar' | 'en';
  challengeId?: string;
  idempotencyKey?: string;
  correlationId?: string;
  purpose?: 'OTP' | 'ACCOUNT_VERIFICATION' | 'ORDER_UPDATE' | 'MARKETING';
  appSource?: SmsAppSource;
  verifiedCarrier?: string;
  carrierAttributionSource?: SmsCarrierAttributionSource;
  customBody?: string;
  expiryMinutes?: number;
}

export interface DispatchOtpSmsResult {
  success: boolean;
  provider: string;
  selectedProvider?: SmsProviderId | 'SANDBOX';
  primaryProvider: SmsProviderId;
  messageId?: string;
  challengeId?: string;
  idempotencyKey: string;
  deliveryState: SmsDeliveryState;
  carrier: YemenCarrier;
  carrierAttributionSource?: SmsCarrierAttributionSource;
  appSource?: SmsAppSource;
  failoverAttempted: boolean;
  failoverFrom?: SmsProviderId;
  failoverReason?: string;
  unknownStatus?: boolean;
  deduplicated?: boolean;
  error?: string;
  errorCode?: SmsErrorCode;
  statusCode?: number;
  latencyMs: number;
  costAmount?: number;
  costCurrency?: string;
  segments?: number;
}

const CONTROLLED_TEST_NUMBERS = new Set([
  '+967770000000',
  '+967771234567',
  '+967711234567',
  '+967733456789',
  '+967700112233',
  '+967788990011',
]);

export class SmsFailoverService {
  private static instance: SmsFailoverService;
  private factory: SmsProviderFactory;
  private inFlightKeys = new Set<string>();

  constructor(factory?: SmsProviderFactory) {
    this.factory = factory || smsProviderFactory;
  }

  public static get(): SmsFailoverService {
    if (!SmsFailoverService.instance) {
      SmsFailoverService.instance = new SmsFailoverService();
    }
    return SmsFailoverService.instance;
  }

  public setFactory(factory: SmsProviderFactory): void {
    this.factory = factory;
  }

  public isControlledTestNumber(phone: string): boolean {
    const { e164 } = normalizeYemenPhone(phone);
    return CONTROLLED_TEST_NUMBERS.has(e164);
  }

  public formatOtpSmsBody(
    otpCode: string,
    locale: 'ar' | 'en' = 'ar',
    expiryMinutes = Math.max(1, Math.round(resolveSmsConfig().otp.expirySeconds / 60))
  ): string {
    if (locale === 'en') {
      return `Your Souqnaa verification code is: ${otpCode}. Never share this code. Valid for ${expiryMinutes} minutes.`;
    }
    return `رمز التحقق الخاص بك في سوقناا هو: ${otpCode}. لا تشارك هذا الرمز مع أي شخص. صالح لمدة ${expiryMinutes} دقائق.`;
  }

  private resolveIdempotencyKey(params: {
    challengeId?: string;
    explicitKey?: string;
    recipientHash: string;
    purpose: string;
  }): string {
    if (params.explicitKey && params.explicitKey.trim()) {
      return params.explicitKey.trim().slice(0, 180);
    }
    if (params.challengeId && params.challengeId.trim()) {
      return `otp_challenge_${params.challengeId.trim()}`;
    }
    return `sms_${params.purpose}_${params.recipientHash.slice(0, 16)}_${crypto.randomUUID()}`;
  }

  private async executeProviderWithControlledRetries(
    adapter: SmsProviderAdapter,
    payload: SmsSendPayload
  ): Promise<SmsAdapterSendResult> {
    const cfg = resolveSmsConfig();
    const providerId = adapter.providerId;
    const canFailOnPrimary =
      providerId === cfg.primaryProvider &&
      Boolean(cfg.failoverEnabled && cfg.fallbackProvider && cfg.fallbackProvider !== cfg.primaryProvider);

    if (!adapter.isConfigured()) {
      return {
        success: false,
        accepted: false,
        deliveryState: 'FAILED',
        provider: providerId,
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments: estimateSmsSegments(payload.body),
        latencyMs: 0,
        error: `${providerId} SMS provider is not configured`,
        classification: {
          code: 'PROVIDER_NOT_CONFIGURED',
          confirmedRejection: false,
          apiOutage: true,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: canFailOnPrimary,
          retryableSameProvider: false,
          permanentGlobal: false,
          statusCode: 503,
        },
      };
    }

    if (smsTrackingService.isCircuitOpen(providerId)) {
      return {
        success: false,
        accepted: false,
        deliveryState: 'FAILED',
        provider: providerId,
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments: estimateSmsSegments(payload.body),
        latencyMs: 0,
        error: `Circuit breaker is OPEN for ${providerId}`,
        classification: {
          code: 'CIRCUIT_OPEN',
          confirmedRejection: false,
          apiOutage: true,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: canFailOnPrimary,
          retryableSameProvider: false,
          permanentGlobal: false,
          statusCode: 503,
        },
      };
    }

    const maxRate = providerId === 'ALAWAEL' ? cfg.alawael.maxSendRate : cfg.twilio.maxSendRate;
    const slot = await smsTrackingService.acquireProviderSendSlot(providerId, maxRate);
    if (!slot.allowed) {
      return {
        success: false,
        accepted: false,
        deliveryState: 'REJECTED',
        provider: providerId,
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments: estimateSmsSegments(payload.body),
        latencyMs: 0,
        error: `Local send rate limit reached for ${providerId}`,
        classification: {
          code: 'RATE_LIMITED',
          confirmedRejection: true,
          apiOutage: false,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: canFailOnPrimary,
          retryableSameProvider: false,
          permanentGlobal: false,
          statusCode: 429,
          retryAfterMs: slot.waitMs,
        },
      };
    }

    const configuredRetries = providerId === 'ALAWAEL' ? cfg.alawael.maxRetries : cfg.twilio.maxRetries;
    const maxRetries =
      smsTrackingService.getCircuitState(providerId) === 'HALF_OPEN'
        ? 0
        : Math.min(2, Math.max(0, configuredRetries));
    const timeoutMs = providerId === 'ALAWAEL' ? cfg.alawael.timeoutMs : cfg.twilio.timeoutMs;
    const masked = maskPhone(payload.to);

    let lastResult!: SmsAdapterSendResult;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      lastResult = await adapter.sendOtp(payload, { timeoutMs });

      if (lastResult.success) {
        smsTrackingService.recordProviderAccepted({
          provider: providerId,
          carrier: payload.carrier,
          latencyMs: lastResult.latencyMs,
          segments: lastResult.segments,
          costAmount: lastResult.costAmount,
          state: lastResult.deliveryState,
        });
        return lastResult;
      }

      const cls = lastResult.classification;
      smsTrackingService.recordProviderFailure({
        provider: providerId,
        carrier: payload.carrier,
        errorCode: cls?.code || 'UNKNOWN_ERROR',
        errorMsg: lastResult.error || 'Provider send failure',
        latencyMs: lastResult.latencyMs,
        recipientMasked: masked,
        challengeId: payload.challengeId,
        unknownOrPending: Boolean(cls?.unknownOrPending),
        confirmedRejection: Boolean(cls?.confirmedRejection),
      });

      // Rule 4 & Rule 7: Never retry unknown/pending states, permanent errors, or rejections
      if (!cls?.retryableSameProvider || cls.unknownOrPending || attempt >= maxRetries) {
        break;
      }

      const backoffMs = Math.min(1000, 150 * Math.pow(2, attempt));
      await new Promise((r) => setTimeout(r, backoffMs));
    }

    return lastResult;
  }

  /**
   * Dispatches an OTP SMS with:
   * - Alawael default primary
   * - Twilio fallback ONLY when explicitly enabled
   * - Failover ONLY on confirmed rejection, API outage, or definitive delivery failure
   * - Hold/no immediate failover on unknown or pending delivery state
   * - Same OTP challenge preserved across attempts
   * - Idempotency & duplicate prevention
   */
  async sendOtp(params: DispatchOtpSmsParams): Promise<DispatchOtpSmsResult> {
    const startedAt = Date.now();
    const cfg = resolveSmsConfig();
    const primaryProvider = cfg.primaryProvider || 'ALAWAEL';
    const purpose = params.purpose || 'OTP';
    const appSource: SmsAppSource = params.appSource || 'CUSTOMER';
    const normalized = normalizeYemenPhone(params.phone);
    const recipientHash = hashPhone(normalized.e164);
    const recipientMasked = maskPhone(normalized.e164);
    const attribution = resolveCarrierAttribution({
      verifiedCarrier: params.verifiedCarrier,
      attributionSource: params.carrierAttributionSource,
    });
    const carrier = attribution.carrier;
    const carrierAttributionSource = attribution.attributionSource;
    const idempotencyKey = this.resolveIdempotencyKey({
      challengeId: params.challengeId,
      explicitKey: params.idempotencyKey,
      recipientHash,
      purpose,
    });

    smsTrackingService.recordOtpRequest();

    // Enforce OTP-only policy
    if (cfg.otpOnly && purpose !== 'OTP') {
      return {
        success: false,
        provider: 'SMS_POLICY',
        primaryProvider,
        challengeId: params.challengeId,
        idempotencyKey,
        deliveryState: 'REJECTED',
        carrier,
        carrierAttributionSource,
        appSource,
        failoverAttempted: false,
        error: 'SMS channel is restricted to OTP delivery only',
        errorCode: 'OTP_ONLY_POLICY_VIOLATION',
        statusCode: 400,
        latencyMs: Date.now() - startedAt,
      };
    }

    // Validate Yemeni E.164 target number
    if (!isValidYemenMobileE164(normalized.e164)) {
      return {
        success: false,
        provider: 'SMS_VALIDATION',
        primaryProvider,
        challengeId: params.challengeId,
        idempotencyKey,
        deliveryState: 'REJECTED',
        carrier,
        carrierAttributionSource,
        appSource,
        failoverAttempted: false,
        error: 'Invalid Yemen mobile phone number format',
        errorCode: 'INVALID_RECIPIENT',
        statusCode: 400,
        latencyMs: Date.now() - startedAt,
      };
    }

    // Rule 6: Idempotency & duplicate prevention check
    const existing = await smsTrackingService.getIdempotencyRecord(idempotencyKey);
    if (existing) {
      if (existing.state === 'ACCEPTED' || existing.state === 'SENT' || existing.state === 'DELIVERED') {
        smsTrackingService.recordDuplicatePrevented();
        return {
          success: true,
          provider: existing.provider ? `SMS_${existing.provider}` : 'SMS_ALAWAEL',
          selectedProvider: existing.provider,
          primaryProvider: 'ALAWAEL',
          messageId: existing.providerMessageId || `dedup_${idempotencyKey}`,
          challengeId: existing.challengeId || params.challengeId,
          idempotencyKey,
          deliveryState: existing.state,
          carrier,
          failoverAttempted: Boolean(existing.failoverAttempted),
          failoverFrom: existing.failoverFrom,
          deduplicated: true,
          latencyMs: Date.now() - startedAt,
          costAmount: existing.costAmount,
          costCurrency: existing.costCurrency,
          segments: existing.segments,
        };
      }

      if (existing.state === 'UNKNOWN' || existing.state === 'PENDING') {
        smsTrackingService.recordDuplicatePrevented();
        smsTrackingService.recordUnknownFallbackBlocked();
        return {
          success: false,
          provider: existing.lockedProvider ? `SMS_${existing.lockedProvider}` : 'SMS_ALAWAEL',
          selectedProvider: existing.lockedProvider,
          primaryProvider: 'ALAWAEL',
          messageId: existing.providerMessageId,
          challengeId: existing.challengeId || params.challengeId,
          idempotencyKey,
          deliveryState: existing.state,
          carrier,
          failoverAttempted: false,
          unknownStatus: true,
          deduplicated: true,
          error: 'Previous attempt is in unknown or pending state; duplicate dispatch and failover blocked',
          errorCode: 'UNKNOWN_STATUS',
          statusCode: 504,
          latencyMs: Date.now() - startedAt,
        };
      }
    }

    // Concurrent duplicate request guard
    if (this.inFlightKeys.has(idempotencyKey)) {
      smsTrackingService.recordDuplicatePrevented();
      return {
        success: false,
        provider: 'SMS_ALAWAEL',
        primaryProvider: 'ALAWAEL',
        challengeId: params.challengeId,
        idempotencyKey,
        deliveryState: 'PENDING',
        carrier,
        failoverAttempted: false,
        deduplicated: true,
        unknownStatus: true,
        error: 'Duplicate concurrent OTP dispatch already in progress',
        errorCode: 'PENDING_DELIVERY',
        statusCode: 409,
        latencyMs: Date.now() - startedAt,
      };
    }

    this.inFlightKeys.add(idempotencyKey);
    const lock = await redis.acquireLock(`sms:send:${idempotencyKey}`, 15).catch(() => ({
      acquired: true,
      token: 'local',
    }));

    if (!lock.acquired) {
      this.inFlightKeys.delete(idempotencyKey);
      smsTrackingService.recordDuplicatePrevented();
      return {
        success: false,
        provider: 'SMS_ALAWAEL',
        primaryProvider: 'ALAWAEL',
        challengeId: params.challengeId,
        idempotencyKey,
        deliveryState: 'PENDING',
        carrier,
        failoverAttempted: false,
        deduplicated: true,
        unknownStatus: true,
        error: 'Duplicate OTP dispatch locked by active request',
        errorCode: 'PENDING_DELIVERY',
        statusCode: 409,
        latencyMs: Date.now() - startedAt,
      };
    }

    try {
      const body =
        params.customBody ||
        this.formatOtpSmsBody(
          params.otpCode,
          params.locale || 'ar',
          params.expiryMinutes ?? Math.max(1, Math.round(cfg.otp.expirySeconds / 60))
        );
      const segments = estimateSmsSegments(body);

      // Sandbox / non-prod LOG / controlled test numbers (when not explicitly testing live/mocked HTTP)
      const shouldSimulateSandbox =
        cfg.sandboxEnabled ||
        (this.isControlledTestNumber(normalized.e164) && process.env.SMS_SIMULATE_TEST_NUMBERS !== 'false' && process.env.NODE_ENV !== 'test');

      if (shouldSimulateSandbox) {
        const simId = `sandbox_sms_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        await smsTrackingService.saveIdempotencyRecord(
          {
            idempotencyKey,
            challengeId: params.challengeId,
            appSource,
            purpose,
            state: 'SENT',
            provider: 'SANDBOX',
            providerMessageId: simId,
            recipientHash,
            recipientMasked,
            carrier,
            carrierAttributionSource,
            segments,
            costAmount: 0,
            costCurrency: 'USD',
            updatedAt: new Date().toISOString(),
          },
          {
            correlationId: params.correlationId,
            primaryProvider,
            rawStatus: 'sandbox_simulated',
            latencyMs: Date.now() - startedAt,
          }
        );
        console.log(
          `[SMS Failover (Sandbox)] To: ${recipientMasked} | Carrier: ${carrier} | Challenge: ${params.challengeId || 'none'} | OTP: [REDACTED]`
        );
        return {
          success: true,
          provider: 'SMS_SANDBOX',
          selectedProvider: 'SANDBOX',
          primaryProvider,
          messageId: simId,
          challengeId: params.challengeId,
          idempotencyKey,
          deliveryState: 'SENT',
          carrier,
          carrierAttributionSource,
          appSource,
          failoverAttempted: false,
          latencyMs: Date.now() - startedAt,
          costAmount: 0,
          costCurrency: 'USD',
          segments,
        };
      }

      if (cfg.mode === 'LOG' && process.env.NODE_ENV === 'production') {
        return {
          success: false,
          provider: 'SMS_LOG',
          primaryProvider: 'ALAWAEL',
          challengeId: params.challengeId,
          idempotencyKey,
          deliveryState: 'FAILED',
          carrier,
          failoverAttempted: false,
          error: 'LOG SMS provider is forbidden in production. Configure ALAWAEL primary (and optional TWILIO fallback).',
          errorCode: 'PROVIDER_NOT_CONFIGURED',
          statusCode: 503,
          latencyMs: Date.now() - startedAt,
        };
      }

      const payload: SmsSendPayload = {
        to: normalized.e164,
        toNoPlus: normalized.internationalNoPlus,
        toNational: normalized.national,
        body,
        purpose: 'OTP',
        challengeId: params.challengeId,
        idempotencyKey,
        correlationId: params.correlationId,
        carrier,
        locale: params.locale || 'ar',
        otpCode: params.otpCode,
      };

      // Step A: Attempt configured Primary Provider (defaults to Alawael)
      const primaryAdapter = this.factory.getPrimaryProvider();
      const primaryId = primaryAdapter.providerId;
      const computeNativeCost = (prov: SmsProviderId, segs: number, fallbackCost?: number) => {
        if (prov === 'ALAWAEL') {
          return {
            amount: Number((cfg.pricing.alawaelUnitCostPerSegment * Math.max(1, segs)).toFixed(6)),
            currency: cfg.pricing.alawaelCurrency || 'USD',
          };
        }
        return {
          amount:
            cfg.pricing.twilioUnitCostPerSegment >= 0
              ? Number((cfg.pricing.twilioUnitCostPerSegment * Math.max(1, segs)).toFixed(6))
              : fallbackCost,
          currency: cfg.pricing.twilioCurrency || 'USD',
        };
      };

      const primaryRes = await this.executeProviderWithControlledRetries(primaryAdapter, payload);

      if (primaryRes.success) {
        const segs = primaryRes.segments || segments;
        const cost = computeNativeCost(primaryId, segs, primaryRes.costAmount);
        await smsTrackingService.saveIdempotencyRecord(
          {
            idempotencyKey,
            challengeId: params.challengeId,
            appSource,
            purpose,
            state: primaryRes.deliveryState,
            provider: primaryId,
            providerMessageId: primaryRes.messageId,
            recipientHash,
            recipientMasked,
            carrier,
            carrierAttributionSource,
            failoverAttempted: false,
            errorCategory: 'NONE',
            costAmount: cost.amount,
            costCurrency: cost.currency,
            segments: segs,
            updatedAt: new Date().toISOString(),
          },
          {
            correlationId: params.correlationId,
            primaryProvider: primaryId,
            attemptNumber: 1,
            rawStatus: primaryRes.rawStatus,
            latencyMs: primaryRes.latencyMs,
          }
        );

        await this.updateChallengeProviderState(params.challengeId, primaryId, idempotencyKey);

        return {
          success: true,
          provider: `SMS_${primaryId}`,
          selectedProvider: primaryId,
          primaryProvider: primaryId,
          messageId: primaryRes.messageId,
          challengeId: params.challengeId,
          idempotencyKey,
          deliveryState: primaryRes.deliveryState,
          carrier,
          carrierAttributionSource,
          appSource,
          failoverAttempted: false,
          latencyMs: Date.now() - startedAt,
          costAmount: cost.amount,
          costCurrency: cost.currency,
          segments: segs,
        };
      }

      const cls = primaryRes.classification;

      // Step B: Unknown or pending delivery status -> Hold/block immediate failover when holdOnUnknownOrPending is enabled
      if (cls?.unknownOrPending && cfg.failover.holdOnUnknownOrPending) {
        smsTrackingService.recordUnknownStatusHeld();
        const fallbackAdapter = this.factory.getFallbackProvider();
        if (fallbackAdapter) {
          smsTrackingService.recordUnknownFallbackBlocked();
        }

        await smsTrackingService.saveIdempotencyRecord(
          {
            idempotencyKey,
            challengeId: params.challengeId,
            appSource,
            purpose,
            state: primaryRes.deliveryState === 'PENDING' ? 'PENDING' : 'UNKNOWN',
            provider: primaryId,
            lockedProvider: primaryId,
            providerMessageId: primaryRes.messageId,
            recipientHash,
            recipientMasked,
            carrier,
            carrierAttributionSource,
            failoverAttempted: false,
            errorCode: cls.code,
            errorCategory: mapSmsErrorToCategory(cls.code),
            lastError: primaryRes.error,
            segments: primaryRes.segments,
            updatedAt: new Date().toISOString(),
          },
          {
            correlationId: params.correlationId,
            primaryProvider: primaryId,
            attemptNumber: 1,
            rawStatus: primaryRes.rawStatus || 'UNKNOWN',
            latencyMs: primaryRes.latencyMs,
          }
        );

        await this.updateChallengeProviderState(params.challengeId, primaryId, idempotencyKey);

        return {
          success: false,
          provider: `SMS_${primaryId}`,
          selectedProvider: primaryId,
          primaryProvider: primaryId,
          messageId: primaryRes.messageId,
          challengeId: params.challengeId,
          idempotencyKey,
          deliveryState: primaryRes.deliveryState === 'PENDING' ? 'PENDING' : 'UNKNOWN',
          carrier,
          carrierAttributionSource,
          appSource,
          failoverAttempted: false,
          unknownStatus: true,
          error: primaryRes.error || `${primaryId} delivery status is unknown or pending; failover withheld to prevent duplicate OTP`,
          errorCode: cls.code,
          statusCode: cls.statusCode || 504,
          latencyMs: Date.now() - startedAt,
        };
      }

      // Step C: Failover ONLY when explicitly enabled AND failure matches configured failover conditions
      const fallbackAdapter = this.factory.getFallbackProvider();
      const conditionMatched = Boolean(
        (cls?.confirmedRejection && cfg.failover.failOnRejected) ||
        (cls?.apiOutage && cfg.failover.failOnApiOutage) ||
        (cls?.definitiveDeliveryFailure && cfg.failover.failOnDefinitiveDeliveryFailure)
      );
      const canFailover =
        Boolean(fallbackAdapter) &&
        Boolean(cls?.failoverEligible || conditionMatched) &&
        !cls?.permanentGlobal &&
        conditionMatched;

      if (canFailover && fallbackAdapter) {
        const fbId = fallbackAdapter.providerId;
        const failoverReason = cls?.code || 'PRIMARY_FAILURE';
        // Preserve the exact same OTP challengeId and OTP code/body on fallback!
        const fallbackPayload: SmsSendPayload = {
          ...payload,
          idempotencyKey: `${idempotencyKey}_fb_${fbId.toLowerCase()}`,
        };

        const secondaryRes = await this.executeProviderWithControlledRetries(fallbackAdapter, fallbackPayload);
        smsTrackingService.recordFailoverTriggered(secondaryRes.success, carrier);

        if (secondaryRes.success) {
          const segs = secondaryRes.segments || segments;
          const cost = computeNativeCost(fbId, segs, secondaryRes.costAmount);
          await smsTrackingService.saveIdempotencyRecord(
            {
              idempotencyKey,
              challengeId: params.challengeId,
              appSource,
              purpose,
              state: secondaryRes.deliveryState,
              provider: fbId,
              providerMessageId: secondaryRes.messageId,
              recipientHash,
              recipientMasked,
              carrier,
              carrierAttributionSource,
              failoverAttempted: true,
              failoverFrom: primaryId,
              failoverReason,
              errorCategory: 'NONE',
              costAmount: cost.amount,
              costCurrency: cost.currency,
              segments: segs,
              updatedAt: new Date().toISOString(),
            },
            {
              correlationId: params.correlationId,
              primaryProvider: primaryId,
              attemptNumber: 2,
              rawStatus: secondaryRes.rawStatus,
              latencyMs: secondaryRes.latencyMs,
            }
          );

          await this.updateChallengeProviderState(params.challengeId, fbId, idempotencyKey);

          return {
            success: true,
            provider: `SMS_${fbId}`,
            selectedProvider: fbId,
            primaryProvider: primaryId,
            messageId: secondaryRes.messageId,
            challengeId: params.challengeId,
            idempotencyKey,
            deliveryState: secondaryRes.deliveryState,
            carrier,
            carrierAttributionSource,
            appSource,
            failoverAttempted: true,
            failoverFrom: primaryId,
            failoverReason,
            latencyMs: Date.now() - startedAt,
            costAmount: cost.amount,
            costCurrency: cost.currency,
            segments: segs,
          };
        }

        const combinedError = `Primary(${primaryId}): ${primaryRes.error}; Fallback(${fbId}): ${secondaryRes.error}`;
        await smsTrackingService.saveIdempotencyRecord(
          {
            idempotencyKey,
            challengeId: params.challengeId,
            appSource,
            purpose,
            state: secondaryRes.deliveryState,
            provider: fbId,
            providerMessageId: secondaryRes.messageId,
            recipientHash,
            recipientMasked,
            carrier,
            carrierAttributionSource,
            failoverAttempted: true,
            failoverFrom: primaryId,
            failoverReason,
            errorCode: secondaryRes.classification?.code || 'PROVIDER_UNAVAILABLE',
            errorCategory: mapSmsErrorToCategory(secondaryRes.classification?.code || 'PROVIDER_UNAVAILABLE'),
            lastError: combinedError,
            segments: secondaryRes.segments,
            updatedAt: new Date().toISOString(),
          },
          {
            correlationId: params.correlationId,
            primaryProvider: primaryId,
            attemptNumber: 2,
            rawStatus: secondaryRes.rawStatus,
            latencyMs: Date.now() - startedAt,
          }
        );

        return {
          success: false,
          provider: `SMS_${fbId}`,
          selectedProvider: fbId,
          primaryProvider: primaryId,
          messageId: secondaryRes.messageId,
          challengeId: params.challengeId,
          idempotencyKey,
          deliveryState: secondaryRes.deliveryState,
          carrier,
          carrierAttributionSource,
          appSource,
          failoverAttempted: true,
          failoverFrom: primaryId,
          failoverReason,
          unknownStatus: Boolean(secondaryRes.classification?.unknownOrPending),
          error: sanitizeSmsError(combinedError, params.otpCode),
          errorCode: secondaryRes.classification?.code || 'PROVIDER_UNAVAILABLE',
          statusCode: secondaryRes.classification?.statusCode || 503,
          latencyMs: Date.now() - startedAt,
        };
      }

      // Step D: Primary failed without failover
      await smsTrackingService.saveIdempotencyRecord(
        {
          idempotencyKey,
          challengeId: params.challengeId,
          appSource,
          purpose,
          state: primaryRes.deliveryState,
          provider: primaryId,
          providerMessageId: primaryRes.messageId,
          recipientHash,
          recipientMasked,
          carrier,
          carrierAttributionSource,
          failoverAttempted: false,
          errorCode: cls?.code || 'PROVIDER_UNAVAILABLE',
          errorCategory: mapSmsErrorToCategory(cls?.code || 'PROVIDER_UNAVAILABLE'),
          lastError: primaryRes.error,
          segments: primaryRes.segments,
          updatedAt: new Date().toISOString(),
        },
        {
          correlationId: params.correlationId,
          primaryProvider: primaryId,
          attemptNumber: 1,
          rawStatus: primaryRes.rawStatus,
          latencyMs: primaryRes.latencyMs,
        }
      );

      return {
        success: false,
        provider: `SMS_${primaryId}`,
        selectedProvider: primaryId,
        primaryProvider: primaryId,
        messageId: primaryRes.messageId,
        challengeId: params.challengeId,
        idempotencyKey,
        deliveryState: primaryRes.deliveryState,
        carrier,
        carrierAttributionSource,
        appSource,
        failoverAttempted: false,
        error: primaryRes.error || `${primaryId} SMS delivery failed`,
        errorCode: cls?.code || 'PROVIDER_UNAVAILABLE',
        statusCode: cls?.statusCode || 503,
        latencyMs: Date.now() - startedAt,
      };
    } finally {
      this.inFlightKeys.delete(idempotencyKey);
      if (lock.token !== 'local') {
        await redis.releaseLock(`sms:send:${idempotencyKey}`, lock.token).catch(() => false);
      }
    }
  }

  /**
   * Reconciles a previously UNKNOWN or PENDING primary attempt against webhook/DLR state or status query.
   * Only fails over to Twilio (preserving the same OTP challenge) if definitive failure is confirmed.
   */
  async reconcileAndFailoverIfConfirmedFailure(params: {
    idempotencyKey: string;
    phone: string;
    otpCode: string;
    locale?: 'ar' | 'en';
    challengeId?: string;
    correlationId?: string;
  }): Promise<DispatchOtpSmsResult> {
    const existing = await smsTrackingService.getIdempotencyRecord(params.idempotencyKey);
    if (!existing) {
      return this.sendOtp({
        phone: params.phone,
        otpCode: params.otpCode,
        locale: params.locale,
        challengeId: params.challengeId,
        idempotencyKey: params.idempotencyKey,
        correlationId: params.correlationId,
      });
    }

    if (existing.state === 'ACCEPTED' || existing.state === 'SENT' || existing.state === 'DELIVERED') {
      return {
        success: true,
        provider: existing.provider ? `SMS_${existing.provider}` : 'SMS_ALAWAEL',
        selectedProvider: existing.provider,
        primaryProvider: 'ALAWAEL',
        messageId: existing.providerMessageId,
        challengeId: existing.challengeId || params.challengeId,
        idempotencyKey: params.idempotencyKey,
        deliveryState: existing.state,
        carrier: existing.carrier,
        failoverAttempted: Boolean(existing.failoverAttempted),
        deduplicated: true,
        latencyMs: 0,
      };
    }

    let currentState: SmsDeliveryState = existing.state;
    const primaryAdapter = this.factory.getPrimaryProvider();
    if (
      (currentState === 'UNKNOWN' || currentState === 'PENDING') &&
      existing.providerMessageId &&
      primaryAdapter.queryDeliveryStatus
    ) {
      const queried = await primaryAdapter.queryDeliveryStatus(existing.providerMessageId);
      if (queried.found) {
        currentState = queried.deliveryState;
        await smsTrackingService.saveIdempotencyRecord({
          ...existing,
          state: currentState,
          lastError: queried.errorMessage || existing.lastError,
        });
      }
    }

    if (currentState === 'UNKNOWN' || currentState === 'PENDING') {
      smsTrackingService.recordUnknownFallbackBlocked();
      return {
        success: false,
        provider: 'SMS_ALAWAEL',
        selectedProvider: 'ALAWAEL',
        primaryProvider: 'ALAWAEL',
        messageId: existing.providerMessageId,
        challengeId: existing.challengeId || params.challengeId,
        idempotencyKey: params.idempotencyKey,
        deliveryState: currentState,
        carrier: existing.carrier,
        failoverAttempted: false,
        unknownStatus: true,
        error: 'Delivery state still unknown or pending; failover blocked',
        errorCode: 'UNKNOWN_STATUS',
        statusCode: 504,
        latencyMs: 0,
      };
    }

    if (currentState === 'DELIVERED' || currentState === 'SENT' || currentState === 'ACCEPTED') {
      return {
        success: true,
        provider: 'SMS_ALAWAEL',
        selectedProvider: 'ALAWAEL',
        primaryProvider: 'ALAWAEL',
        messageId: existing.providerMessageId,
        challengeId: existing.challengeId || params.challengeId,
        idempotencyKey: params.idempotencyKey,
        deliveryState: currentState,
        carrier: existing.carrier,
        failoverAttempted: false,
        latencyMs: 0,
      };
    }

    // Confirmed definitive delivery failure (FAILED / REJECTED / UNDELIVERED)
    const fallbackAdapter = this.factory.getFallbackProvider();
    if (!fallbackAdapter || existing.failoverAttempted) {
      return {
        success: false,
        provider: 'SMS_ALAWAEL',
        selectedProvider: 'ALAWAEL',
        primaryProvider: 'ALAWAEL',
        messageId: existing.providerMessageId,
        challengeId: existing.challengeId || params.challengeId,
        idempotencyKey: params.idempotencyKey,
        deliveryState: currentState,
        carrier: existing.carrier,
        failoverAttempted: Boolean(existing.failoverAttempted),
        error: existing.lastError || 'Definitive delivery failure confirmed without enabled fallback',
        errorCode: 'DELIVERY_FAILED',
        statusCode: 503,
        latencyMs: 0,
      };
    }

    const normalized = normalizeYemenPhone(params.phone);
    const body = this.formatOtpSmsBody(params.otpCode, params.locale || 'ar');
    const fbRes = await this.executeProviderWithControlledRetries(fallbackAdapter, {
      to: normalized.e164,
      toNoPlus: normalized.internationalNoPlus,
      toNational: normalized.national,
      body,
      purpose: 'OTP',
      challengeId: existing.challengeId || params.challengeId,
      idempotencyKey: `${params.idempotencyKey}_fb_twilio`,
      correlationId: params.correlationId,
      carrier: existing.carrier,
      locale: params.locale || 'ar',
      otpCode: params.otpCode,
    });

    smsTrackingService.recordFailoverTriggered(fbRes.success, existing.carrier);

    await smsTrackingService.saveIdempotencyRecord(
      {
        ...existing,
        state: fbRes.deliveryState,
        provider: 'TWILIO',
        lockedProvider: undefined,
        providerMessageId: fbRes.messageId,
        failoverAttempted: true,
        failoverFrom: 'ALAWAEL',
        failoverReason: `DEFINITIVE_FAILURE_${currentState}`,
        costAmount: fbRes.costAmount,
        costCurrency: fbRes.costCurrency || 'USD',
        segments: fbRes.segments,
        lastError: fbRes.error,
      },
      {
        correlationId: params.correlationId,
        primaryProvider: 'ALAWAEL',
        attemptNumber: 2,
        rawStatus: fbRes.rawStatus,
        latencyMs: fbRes.latencyMs,
      }
    );

    if (fbRes.success) {
      await this.updateChallengeProviderState(existing.challengeId || params.challengeId, 'TWILIO', params.idempotencyKey);
    }

    return {
      success: fbRes.success,
      provider: 'SMS_TWILIO',
      selectedProvider: 'TWILIO',
      primaryProvider: 'ALAWAEL',
      messageId: fbRes.messageId,
      challengeId: existing.challengeId || params.challengeId,
      idempotencyKey: params.idempotencyKey,
      deliveryState: fbRes.deliveryState,
      carrier: existing.carrier,
      failoverAttempted: true,
      failoverFrom: 'ALAWAEL',
      failoverReason: `DEFINITIVE_FAILURE_${currentState}`,
      error: fbRes.error,
      errorCode: fbRes.classification?.code,
      statusCode: fbRes.success ? 200 : fbRes.classification?.statusCode || 503,
      latencyMs: fbRes.latencyMs,
      costAmount: fbRes.costAmount,
      costCurrency: fbRes.costCurrency,
      segments: fbRes.segments,
    };
  }

  private async updateChallengeProviderState(
    challengeId: string | undefined,
    activeProvider: SmsProviderId,
    idempotencyKey: string
  ): Promise<void> {
    if (!challengeId) return;
    try {
      await prisma.otpChallenge.updateMany({
        where: { id: challengeId },
        data: { activeProvider, lastIdempotencyKey: idempotencyKey },
      });
    } catch (_) {}
  }
}

export const smsFailoverService = SmsFailoverService.get();

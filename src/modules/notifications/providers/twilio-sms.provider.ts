import crypto from 'crypto';
import { resolveSmsConfig } from '../../../config';
import {
  SmsAdapterSendResult,
  SmsDeliveryState,
  SmsDeliveryStatusQueryResult,
  SmsErrorClassification,
  SmsProviderAdapter,
  SmsSendPayload,
  SmsWebhookVerificationResult,
  estimateSmsSegments,
  getHeaderValue,
  isPreRequestNetworkError,
  isTimeoutOrSocketDropError,
  sanitizeSmsError,
} from './sms-adapter.types';

export type TwilioFetchFn = typeof fetch;

/**
 * Official Twilio Programmable Messaging REST API Adapter.
 * Endpoint: POST {apiBaseUrl}/Accounts/{AccountSid}/Messages.json
 * Auth: HTTP Basic (AccountSid:AuthToken)
 * Webhook Verification: X-Twilio-Signature (HMAC-SHA1 Base64 over URL + sorted form params)
 *
 * Only invoked when explicitly enabled (SMS_TWILIO_ENABLED=true).
 */
export class TwilioSmsProvider implements SmsProviderAdapter {
  public readonly providerId = 'TWILIO' as const;
  private fetchFn: TwilioFetchFn;

  constructor(deps?: { fetchFn?: TwilioFetchFn }) {
    this.fetchFn = deps?.fetchFn || fetch;
  }

  public setFetchFn(fetchFn: TwilioFetchFn): void {
    this.fetchFn = fetchFn;
  }

  public isConfigured(): boolean {
    const cfg = resolveSmsConfig().twilio;
    return Boolean(
      cfg.enabled &&
      cfg.accountSid &&
      cfg.authToken &&
      (cfg.fromNumber || cfg.messagingServiceSid)
    );
  }

  public mapTwilioStatus(statusRaw?: string | null): SmsDeliveryState {
    const s = String(statusRaw || '').trim().toLowerCase();
    switch (s) {
      case 'accepted':
      case 'queued':
        return 'ACCEPTED';
      case 'sending':
      case 'sent':
        return 'SENT';
      case 'delivered':
        return 'DELIVERED';
      case 'undelivered':
        return 'UNDELIVERED';
      case 'failed':
        return 'FAILED';
      case 'canceled':
        return 'REJECTED';
      default:
        return 'UNKNOWN';
    }
  }

  public classifyError(errOrStatus: number | any, body?: any, otpCode?: string): SmsErrorClassification {
    if (typeof errOrStatus !== 'number') {
      if (isPreRequestNetworkError(errOrStatus)) {
        return {
          code: 'PROVIDER_UNAVAILABLE',
          confirmedRejection: false,
          apiOutage: true,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: false,
          retryableSameProvider: true,
          permanentGlobal: false,
          statusCode: 503,
        };
      }
      if (isTimeoutOrSocketDropError(errOrStatus)) {
        return {
          code: 'AMBIGUOUS_TIMEOUT',
          confirmedRejection: false,
          apiOutage: false,
          definitiveDeliveryFailure: false,
          unknownOrPending: true,
          failoverEligible: false,
          retryableSameProvider: false,
          permanentGlobal: false,
          statusCode: 504,
        };
      }
      return {
        code: 'PROVIDER_UNAVAILABLE',
        confirmedRejection: false,
        apiOutage: true,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: false,
        retryableSameProvider: true,
        permanentGlobal: false,
        statusCode: 503,
      };
    }

    const status = errOrStatus;
    const twilioCode = Number(body?.code || status);

    if (status === 401 || status === 403 || twilioCode === 20003 || twilioCode === 20005) {
      return {
        code: 'INVALID_CREDENTIALS',
        confirmedRejection: true,
        apiOutage: false,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: false,
        retryableSameProvider: false,
        permanentGlobal: false,
        statusCode: status,
        providerRawCode: twilioCode,
      };
    }

    if (twilioCode === 21211 || twilioCode === 21614 || twilioCode === 21610) {
      return {
        code: 'INVALID_RECIPIENT',
        confirmedRejection: true,
        apiOutage: false,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: false,
        retryableSameProvider: false,
        permanentGlobal: true,
        statusCode: 400,
        providerRawCode: twilioCode,
      };
    }

    if (twilioCode === 21408 || twilioCode === 21608) {
      return {
        code: 'DESTINATION_UNSUPPORTED',
        confirmedRejection: true,
        apiOutage: false,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: false,
        retryableSameProvider: false,
        permanentGlobal: false,
        statusCode: 400,
        providerRawCode: twilioCode,
      };
    }

    if (status === 429 || twilioCode === 20429) {
      return {
        code: 'RATE_LIMITED',
        confirmedRejection: true,
        apiOutage: false,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: false,
        retryableSameProvider: true,
        permanentGlobal: false,
        statusCode: 429,
        providerRawCode: twilioCode,
      };
    }

    if (status >= 400 && status < 500) {
      return {
        code: 'PROVIDER_REJECTED',
        confirmedRejection: true,
        apiOutage: false,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: false,
        retryableSameProvider: false,
        permanentGlobal: false,
        statusCode: status,
        providerRawCode: twilioCode,
        ...(otpCode ? {} : {}),
      };
    }

    if (status === 504) {
      return {
        code: 'AMBIGUOUS_TIMEOUT',
        confirmedRejection: false,
        apiOutage: false,
        definitiveDeliveryFailure: false,
        unknownOrPending: true,
        failoverEligible: false,
        retryableSameProvider: false,
        permanentGlobal: false,
        statusCode: 504,
        providerRawCode: twilioCode,
      };
    }

    return {
      code: 'PROVIDER_UNAVAILABLE',
      confirmedRejection: false,
      apiOutage: true,
      definitiveDeliveryFailure: false,
      unknownOrPending: false,
      failoverEligible: false,
      retryableSameProvider: true,
      permanentGlobal: false,
      statusCode: status,
      providerRawCode: twilioCode,
    };
  }

  async sendOtp(
    payload: SmsSendPayload,
    options?: { timeoutMs?: number }
  ): Promise<SmsAdapterSendResult> {
    const startedAt = Date.now();
    const cfg = resolveSmsConfig();
    const segments = estimateSmsSegments(payload.body);

    if (cfg.otpOnly && payload.purpose !== 'OTP') {
      return {
        success: false,
        accepted: false,
        deliveryState: 'REJECTED',
        provider: 'TWILIO',
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments,
        latencyMs: Date.now() - startedAt,
        error: 'TwilioSmsProvider is restricted to OTP traffic only',
        classification: {
          code: 'OTP_ONLY_POLICY_VIOLATION',
          confirmedRejection: true,
          apiOutage: false,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: false,
          retryableSameProvider: false,
          permanentGlobal: true,
          statusCode: 400,
        },
      };
    }

    if (!cfg.twilio.enabled) {
      return {
        success: false,
        accepted: false,
        deliveryState: 'REJECTED',
        provider: 'TWILIO',
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments,
        latencyMs: Date.now() - startedAt,
        error: 'Twilio fallback is disabled (SMS_TWILIO_ENABLED must be true)',
        classification: {
          code: 'PROVIDER_NOT_CONFIGURED',
          confirmedRejection: true,
          apiOutage: false,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: false,
          retryableSameProvider: false,
          permanentGlobal: false,
          statusCode: 503,
        },
      };
    }

    if (!this.isConfigured()) {
      return {
        success: false,
        accepted: false,
        deliveryState: 'FAILED',
        provider: 'TWILIO',
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments,
        latencyMs: Date.now() - startedAt,
        error: 'Twilio credentials or From/MessagingServiceSid are not configured',
        classification: {
          code: 'PROVIDER_NOT_CONFIGURED',
          confirmedRejection: false,
          apiOutage: true,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: false,
          retryableSameProvider: false,
          permanentGlobal: false,
          statusCode: 503,
        },
      };
    }

    const url = `${cfg.twilio.apiBaseUrl}/Accounts/${encodeURIComponent(cfg.twilio.accountSid)}/Messages.json`;
    const form = new URLSearchParams();
    form.set('To', payload.to);
    if (cfg.twilio.messagingServiceSid) {
      form.set('MessagingServiceSid', cfg.twilio.messagingServiceSid);
    } else {
      form.set('From', cfg.twilio.fromNumber);
    }
    form.set('Body', payload.body);
    form.set('ValidityPeriod', String(cfg.twilio.validityPeriodSeconds));
    if (cfg.twilio.statusCallbackUrl) {
      form.set('StatusCallback', cfg.twilio.statusCallbackUrl);
    }

    const timeoutMs = options?.timeoutMs ?? cfg.twilio.timeoutMs;
    const basicToken = Buffer.from(`${cfg.twilio.accountSid}:${cfg.twilio.authToken}`).toString('base64');

    try {
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const latencyMs = Date.now() - startedAt;
      const data: any = await res.json().catch(() => ({}));

      if (!res.ok) {
        const classification = this.classifyError(res.status, data, payload.otpCode);
        return {
          success: false,
          accepted: classification.unknownOrPending ? null : false,
          deliveryState: classification.unknownOrPending ? 'UNKNOWN' : 'REJECTED',
          provider: 'TWILIO',
          idempotencyKey: payload.idempotencyKey,
          challengeId: payload.challengeId,
          carrier: payload.carrier,
          segments,
          latencyMs,
          rawStatus: String(data?.code || res.status),
          error: sanitizeSmsError(data?.message || `Twilio HTTP ${res.status}`, payload.otpCode),
          classification,
        };
      }

      const state = this.mapTwilioStatus(data?.status);
      const numSegments = Math.max(1, parseInt(String(data?.num_segments || segments), 10) || segments);
      const parsedPrice = data?.price !== null && data?.price !== undefined
        ? Math.abs(parseFloat(String(data.price)))
        : Number((cfg.twilio.estimatedCostPerSegmentUsd * numSegments).toFixed(6));

      if (state === 'FAILED' || state === 'UNDELIVERED' || state === 'REJECTED') {
        return {
          success: false,
          accepted: false,
          deliveryState: state,
          provider: 'TWILIO',
          messageId: data?.sid ? String(data.sid) : undefined,
          idempotencyKey: payload.idempotencyKey,
          challengeId: payload.challengeId,
          carrier: payload.carrier,
          segments: numSegments,
          costAmount: Number.isFinite(parsedPrice) ? parsedPrice : undefined,
          costCurrency: String(data?.price_unit || 'USD'),
          latencyMs,
          rawStatus: String(data?.status || 'failed'),
          error: sanitizeSmsError(data?.error_message || `Twilio status ${data?.status}`, payload.otpCode),
          classification: {
            code: 'DELIVERY_FAILED',
            confirmedRejection: false,
            apiOutage: false,
            definitiveDeliveryFailure: true,
            unknownOrPending: false,
            failoverEligible: false,
            retryableSameProvider: false,
            permanentGlobal: false,
            providerRawCode: data?.error_code,
          },
        };
      }

      return {
        success: true,
        accepted: true,
        deliveryState: state === 'UNKNOWN' ? 'ACCEPTED' : state,
        provider: 'TWILIO',
        messageId: data?.sid ? String(data.sid) : undefined,
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments: numSegments,
        costAmount: Number.isFinite(parsedPrice) ? parsedPrice : undefined,
        costCurrency: String(data?.price_unit || 'USD'),
        latencyMs,
        rawStatus: String(data?.status || 'queued'),
      };
    } catch (err: any) {
      const classification = this.classifyError(err, undefined, payload.otpCode);
      return {
        success: false,
        accepted: classification.unknownOrPending ? null : false,
        deliveryState: classification.unknownOrPending ? 'UNKNOWN' : 'FAILED',
        provider: 'TWILIO',
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments,
        latencyMs: Date.now() - startedAt,
        error: sanitizeSmsError(err, payload.otpCode),
        classification,
      };
    }
  }

  /**
   * Queries GET /2010-04-01/Accounts/{AccountSid}/Messages/{MessageSid}.json
   * to reconcile delivery status and fetch settled segment price.
   */
  async queryDeliveryStatus(messageId: string): Promise<SmsDeliveryStatusQueryResult> {
    const cfg = resolveSmsConfig().twilio;
    if (!cfg.accountSid || !cfg.authToken || !messageId) {
      return {
        found: false,
        deliveryState: 'UNKNOWN',
        providerAccepted: null,
        messageId,
      };
    }

    const url = `${cfg.apiBaseUrl}/Accounts/${encodeURIComponent(cfg.accountSid)}/Messages/${encodeURIComponent(messageId)}.json`;
    const basicToken = Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString('base64');

    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: { Authorization: `Basic ${basicToken}` },
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });

      if (res.status === 404) {
        return {
          found: false,
          deliveryState: 'FAILED',
          providerAccepted: false,
          messageId,
          rawStatus: 'NOT_FOUND',
        };
      }

      if (!res.ok) {
        return {
          found: false,
          deliveryState: 'UNKNOWN',
          providerAccepted: null,
          messageId,
        };
      }

      const data: any = await res.json().catch(() => ({}));
      const deliveryState = this.mapTwilioStatus(data?.status);
      const segments = Math.max(1, parseInt(String(data?.num_segments || '1'), 10) || 1);
      const costAmount =
        data?.price !== null && data?.price !== undefined
          ? Math.abs(parseFloat(String(data.price)))
          : undefined;

      return {
        found: true,
        deliveryState,
        providerAccepted:
          deliveryState === 'FAILED' || deliveryState === 'REJECTED' || deliveryState === 'UNDELIVERED'
            ? false
            : deliveryState === 'UNKNOWN'
              ? null
              : true,
        messageId: String(data?.sid || messageId),
        rawStatus: data?.status ? String(data.status) : undefined,
        errorCode: data?.error_code ? String(data.error_code) : undefined,
        errorMessage: data?.error_message ? sanitizeSmsError(data.error_message) : undefined,
        costAmount: costAmount !== undefined && Number.isFinite(costAmount) ? costAmount : undefined,
        costCurrency: data?.price_unit ? String(data.price_unit) : 'USD',
        segments,
      };
    } catch {
      return {
        found: false,
        deliveryState: 'UNKNOWN',
        providerAccepted: null,
        messageId,
      };
    }
  }

  /**
   * Computes official Twilio X-Twilio-Signature (HMAC-SHA1 Base64 over URL + sorted POST params).
   */
  public computeWebhookSignature(
    url: string,
    bodyParams: Record<string, any>,
    authToken: string
  ): string {
    const sortedKeys = Object.keys(bodyParams || {}).sort();
    let dataStr = url;
    for (const key of sortedKeys) {
      const val = bodyParams[key];
      if (Array.isArray(val)) {
        for (const item of [...val].sort()) {
          dataStr += `${key}${String(item)}`;
        }
      } else if (val !== undefined && val !== null) {
        dataStr += `${key}${String(val)}`;
      }
    }
    return crypto.createHmac('sha1', authToken).update(dataStr, 'utf8').digest('base64');
  }

  /**
   * Cryptographically validates Twilio StatusCallback `X-Twilio-Signature` header in constant time.
   */
  public verifyWebhookSignature(params: {
    url?: string;
    rawBody: string | Buffer;
    headers: Record<string, string | string[] | undefined>;
    bodyParams?: Record<string, any>;
    authToken?: string;
  }): SmsWebhookVerificationResult {
    const cfg = resolveSmsConfig().twilio;
    const token = (params.authToken || cfg.webhookAuthToken || '').trim();
    if (!token) {
      return { valid: false, reason: 'Twilio webhook auth token is not configured' };
    }

    const providedSig = getHeaderValue(params.headers, 'x-twilio-signature').trim();
    if (!providedSig) {
      return { valid: false, reason: 'Missing X-Twilio-Signature header' };
    }

    const url = (params.url || cfg.statusCallbackUrl || '').trim();
    if (!url) {
      return { valid: false, reason: 'Webhook URL unavailable for Twilio signature computation' };
    }

    let formParams = params.bodyParams;
    if (!formParams) {
      const rawStr = Buffer.isBuffer(params.rawBody)
        ? params.rawBody.toString('utf8')
        : String(params.rawBody || '');
      const parsed = new URLSearchParams(rawStr);
      formParams = {};
      for (const [k, v] of parsed.entries()) {
        formParams[k] = v;
      }
    }

    const expectedSig = this.computeWebhookSignature(url, formParams, token);
    const actualBuf = Buffer.from(providedSig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');

    if (actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return { valid: true };
    }

    return { valid: false, reason: 'Twilio webhook signature mismatch' };
  }

  /**
   * Read-only diagnostic connectivity check via GET /Accounts/{AccountSid}.json (never sends SMS).
   */
  public async checkHealth(): Promise<{
    configured: boolean;
    healthy: boolean;
    latencyMs: number;
    details: string;
  }> {
    const startedAt = Date.now();
    const cfg = resolveSmsConfig().twilio;
    if (!cfg.accountSid || !cfg.authToken || (!cfg.fromNumber && !cfg.messagingServiceSid)) {
      return {
        configured: false,
        healthy: false,
        latencyMs: 0,
        details: 'Twilio credentials or sender number not configured.',
      };
    }
    if (!cfg.enabled) {
      return {
        configured: true,
        healthy: true,
        latencyMs: Date.now() - startedAt,
        details: 'Twilio credentials configured (standby/disabled until explicitly enabled).',
      };
    }

    const url = `${cfg.apiBaseUrl}/Accounts/${encodeURIComponent(cfg.accountSid)}.json`;
    const basicToken = Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString('base64');
    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: { Authorization: `Basic ${basicToken}` },
        signal: AbortSignal.timeout(Math.min(5000, cfg.timeoutMs)),
      });
      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        return {
          configured: true,
          healthy: false,
          latencyMs,
          details: `Twilio health probe returned HTTP ${res.status}`,
        };
      }
      return {
        configured: true,
        healthy: true,
        latencyMs,
        details: 'Twilio REST API account verified cleanly.',
      };
    } catch (err: any) {
      return {
        configured: true,
        healthy: false,
        latencyMs: Date.now() - startedAt,
        details: sanitizeSmsError(err?.message || 'Twilio health check failed'),
      };
    }
  }
}

export const twilioSmsProvider = new TwilioSmsProvider();

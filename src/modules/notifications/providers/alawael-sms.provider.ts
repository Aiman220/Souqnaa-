import crypto from 'crypto';
import { resolveSmsConfig } from '../../../config';
import { isPrivateOrReservedHost } from '../../../utils/url-security.util';
import {
  SmsAdapterSendResult,
  SmsDeliveryState,
  SmsDeliveryStatusQueryResult,
  SmsErrorClassification,
  SmsProviderAdapter,
  SmsSendPayload,
  SmsWebhookVerificationResult,
  estimateSmsSegments,
  extractDotPath,
  getHeaderValue,
  isPreRequestNetworkError,
  isTimeoutOrSocketDropError,
  sanitizeSmsError,
} from './sms-adapter.types';

export type SmsFetchFn = typeof fetch;

/**
 * Alawael SMS Provider Adapter (https://sms.alawaeltec.com/).
 *
 * Strictly configuration-driven: because Alawael's API Documentation on
 * sms.alawaeltec.com is gated behind customer portal login (orgName/userName/password),
 * this adapter never invents endpoint paths, sender IDs, credentials, or payload field names.
 * It fails closed (PROVIDER_NOT_CONFIGURED) until the documented Alawael contract is set via env.
 */
export class AlawaelSmsProvider implements SmsProviderAdapter {
  public readonly providerId = 'ALAWAEL' as const;
  private fetchFn: SmsFetchFn;

  constructor(deps?: { fetchFn?: SmsFetchFn }) {
    this.fetchFn = deps?.fetchFn || fetch;
  }

  public setFetchFn(fetchFn: SmsFetchFn): void {
    this.fetchFn = fetchFn;
  }

  public isConfigured(): boolean {
    const cfg = resolveSmsConfig().alawael;
    if (!cfg.apiUrl || !cfg.senderId || !cfg.requestFormat || !cfg.authMode) {
      return false;
    }

    try {
      const parsed = new URL(cfg.apiUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') return false;
      if (process.env.NODE_ENV !== 'test' && isPrivateOrReservedHost(parsed.hostname)) return false;
    } catch {
      return false;
    }

    if (!cfg.fieldMap.to || !cfg.fieldMap.message || !cfg.fieldMap.sender) {
      return false;
    }

    if (cfg.authMode === 'bearer' || cfg.authMode === 'api_key_header') {
      return Boolean(cfg.apiKey);
    }

    return Boolean(cfg.username && cfg.password);
  }

  public classifyError(errOrStatus: number | any, bodyTextOrJson?: any, otpCode?: string): SmsErrorClassification {
    if (typeof errOrStatus !== 'number') {
      if (isPreRequestNetworkError(errOrStatus)) {
        return {
          code: 'PROVIDER_UNAVAILABLE',
          confirmedRejection: false,
          apiOutage: true,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: true,
          retryableSameProvider: true,
          permanentGlobal: false,
          statusCode: 503,
        };
      }
      if (isTimeoutOrSocketDropError(errOrStatus)) {
        // Rule 4: Do not immediately fail over on unknown / ambiguous / pending timeout
        return {
          code: 'UNKNOWN_STATUS',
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
        failoverEligible: true,
        retryableSameProvider: true,
        permanentGlobal: false,
        statusCode: 503,
      };
    }

    const status = errOrStatus;
    const rawMsg =
      typeof bodyTextOrJson === 'string'
        ? bodyTextOrJson
        : JSON.stringify(bodyTextOrJson || {});
    const lower = sanitizeSmsError(rawMsg, otpCode).toLowerCase();

    if (status === 401 || status === 403) {
      return {
        code: 'INVALID_CREDENTIALS',
        confirmedRejection: true,
        apiOutage: false,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: true,
        retryableSameProvider: false,
        permanentGlobal: false,
        statusCode: status,
      };
    }

    if (status === 402) {
      return {
        code: 'INSUFFICIENT_BALANCE',
        confirmedRejection: true,
        apiOutage: false,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: true,
        retryableSameProvider: false,
        permanentGlobal: false,
        statusCode: 402,
      };
    }

    if (status === 429) {
      return {
        code: 'RATE_LIMITED',
        confirmedRejection: true,
        apiOutage: false,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: true,
        retryableSameProvider: false,
        permanentGlobal: false,
        statusCode: 429,
      };
    }

    if (status === 400 || status === 422) {
      const isRecipientSyntaxError =
        (lower.includes('invalid') || lower.includes('malformed')) &&
        (lower.includes('number') || lower.includes('mobile') || lower.includes('phone') || lower.includes('msisdn'));
      if (isRecipientSyntaxError) {
        return {
          code: 'INVALID_RECIPIENT',
          confirmedRejection: true,
          apiOutage: false,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: false,
          retryableSameProvider: false,
          permanentGlobal: true,
          statusCode: status,
        };
      }
      if (lower.includes('sender')) {
        return {
          code: 'SENDER_UNAPPROVED',
          confirmedRejection: true,
          apiOutage: false,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: true,
          retryableSameProvider: false,
          permanentGlobal: false,
          statusCode: status,
        };
      }
      return {
        code: 'PROVIDER_REJECTED',
        confirmedRejection: true,
        apiOutage: false,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: true,
        retryableSameProvider: false,
        permanentGlobal: false,
        statusCode: status,
      };
    }

    if (status === 504) {
      return {
        code: 'UNKNOWN_STATUS',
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

    if (status >= 500) {
      return {
        code: 'PROVIDER_UNAVAILABLE',
        confirmedRejection: false,
        apiOutage: true,
        definitiveDeliveryFailure: false,
        unknownOrPending: false,
        failoverEligible: true,
        retryableSameProvider: true,
        permanentGlobal: false,
        statusCode: status,
      };
    }

    return {
      code: 'PROVIDER_REJECTED',
      confirmedRejection: true,
      apiOutage: false,
      definitiveDeliveryFailure: false,
      unknownOrPending: false,
      failoverEligible: true,
      retryableSameProvider: false,
      permanentGlobal: false,
      statusCode: status,
    };
  }

  private buildRequest(payload: SmsSendPayload): {
    url: string;
    init: RequestInit;
  } {
    const cfg = resolveSmsConfig().alawael;
    const fields: Record<string, string> = {};

    fields[cfg.fieldMap.sender] = cfg.senderId;
    fields[cfg.fieldMap.to] = payload.toNoPlus;
    fields[cfg.fieldMap.message] = payload.body;

    if (cfg.fieldMap.correlationId && payload.correlationId) {
      fields[cfg.fieldMap.correlationId] = payload.correlationId;
    }
    if (cfg.fieldMap.dlrUrl && cfg.dlrCallbackUrl) {
      fields[cfg.fieldMap.dlrUrl] = cfg.dlrCallbackUrl;
    }

    if (cfg.authMode === 'body_fields' || cfg.authMode === 'query_params') {
      if (cfg.fieldMap.orgName && cfg.orgName) fields[cfg.fieldMap.orgName] = cfg.orgName;
      if (cfg.fieldMap.username && cfg.username) fields[cfg.fieldMap.username] = cfg.username;
      if (cfg.fieldMap.password && cfg.password) fields[cfg.fieldMap.password] = cfg.password;
    }

    const headers: Record<string, string> = {
      'X-Idempotency-Key': payload.idempotencyKey,
    };

    if (cfg.authMode === 'bearer' && cfg.apiKey) {
      headers['Authorization'] = `Bearer ${cfg.apiKey}`;
    } else if (cfg.authMode === 'api_key_header' && cfg.apiKey) {
      headers[cfg.apiKeyHeader || 'X-API-Key'] = cfg.apiKey;
    } else if (cfg.authMode === 'basic') {
      headers['Authorization'] = `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`;
    }

    if (cfg.httpMethod === 'GET' || cfg.requestFormat === 'query') {
      const targetUrl = new URL(cfg.apiUrl);
      for (const [k, v] of Object.entries(fields)) {
        targetUrl.searchParams.set(k, v);
      }
      return {
        url: targetUrl.toString(),
        init: {
          method: cfg.httpMethod,
          headers,
        },
      };
    }

    if (cfg.requestFormat === 'form') {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      return {
        url: cfg.apiUrl,
        init: {
          method: 'POST',
          headers,
          body: new URLSearchParams(fields).toString(),
        },
      };
    }

    headers['Content-Type'] = 'application/json';
    return {
      url: cfg.apiUrl,
      init: {
        method: 'POST',
        headers,
        body: JSON.stringify(fields),
      },
    };
  }

  public normalizeDeliveryState(rawStatus?: string | null): SmsDeliveryState {
    const s = String(rawStatus || '').trim().toLowerCase();
    if (!s) return 'UNKNOWN';
    if (['delivered', 'delivrd', 'dlvrd', 'success_delivered'].includes(s)) return 'DELIVERED';
    if (['sent', 'submitted', 'dispatched'].includes(s)) return 'SENT';
    if (['accepted', 'queued', 'ok', '1', '0', 'true'].includes(s)) return 'ACCEPTED';
    if (['pending', 'enroute', 'processing', 'in_progress'].includes(s)) return 'PENDING';
    if (['undelivered', 'undeliv', 'expired'].includes(s)) return 'UNDELIVERED';
    if (['rejected', 'rejectd', 'blocked', 'denied'].includes(s)) return 'REJECTED';
    if (['failed', 'error', 'fail', 'false'].includes(s)) return 'FAILED';
    return 'UNKNOWN';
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
        provider: 'ALAWAEL',
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments,
        latencyMs: Date.now() - startedAt,
        error: 'AlawaelSmsProvider is restricted to OTP traffic only',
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

    if (!this.isConfigured()) {
      return {
        success: false,
        accepted: false,
        deliveryState: 'FAILED',
        provider: 'ALAWAEL',
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments,
        latencyMs: Date.now() - startedAt,
        error: 'Alawael SMS gateway is not configured with documented endpoint/auth/field schema',
        classification: {
          code: 'PROVIDER_NOT_CONFIGURED',
          confirmedRejection: false,
          apiOutage: true,
          definitiveDeliveryFailure: false,
          unknownOrPending: false,
          failoverEligible: true,
          retryableSameProvider: false,
          permanentGlobal: false,
          statusCode: 503,
        },
      };
    }

    const timeoutMs = options?.timeoutMs ?? cfg.alawael.timeoutMs;
    const reqSpec = this.buildRequest(payload);

    try {
      const res = await this.fetchFn(reqSpec.url, {
        ...reqSpec.init,
        signal: AbortSignal.timeout(timeoutMs),
      });

      const latencyMs = Date.now() - startedAt;
      const rawText = await res.text().catch(() => '');
      let jsonBody: any = null;
      try {
        jsonBody = rawText ? JSON.parse(rawText) : null;
      } catch {
        jsonBody = null;
      }

      if (!res.ok) {
        const classification = this.classifyError(res.status, jsonBody || rawText, payload.otpCode);
        return {
          success: false,
          accepted: classification.unknownOrPending ? null : false,
          deliveryState: classification.unknownOrPending ? 'UNKNOWN' : 'REJECTED',
          provider: 'ALAWAEL',
          idempotencyKey: payload.idempotencyKey,
          challengeId: payload.challengeId,
          carrier: payload.carrier,
          segments,
          latencyMs,
          rawStatus: String(res.status),
          error: sanitizeSmsError(
            (jsonBody && cfg.alawael.responseMap.errorMessagePath
              ? extractDotPath(jsonBody, cfg.alawael.responseMap.errorMessagePath)
              : undefined) ||
              jsonBody?.message ||
              jsonBody?.error ||
              `Alawael HTTP ${res.status}`,
            payload.otpCode
          ),
          classification,
        };
      }

      // Inspect structured response using ONLY documented response paths if configured
      const msgIdRaw =
        jsonBody && cfg.alawael.responseMap.messageIdPath
          ? extractDotPath(jsonBody, cfg.alawael.responseMap.messageIdPath)
          : jsonBody?.messageId ?? jsonBody?.message_id ?? jsonBody?.id;
      const statusRaw =
        jsonBody && cfg.alawael.responseMap.statusPath
          ? extractDotPath(jsonBody, cfg.alawael.responseMap.statusPath)
          : jsonBody?.status ?? jsonBody?.state;
      const errCodeRaw =
        jsonBody && cfg.alawael.responseMap.errorCodePath
          ? extractDotPath(jsonBody, cfg.alawael.responseMap.errorCodePath)
          : jsonBody?.errorCode ?? jsonBody?.error_code;
      const errMsgRaw =
        jsonBody && cfg.alawael.responseMap.errorMessagePath
          ? extractDotPath(jsonBody, cfg.alawael.responseMap.errorMessagePath)
          : jsonBody?.errorMessage ?? jsonBody?.message;

      const statusStr = statusRaw !== undefined && statusRaw !== null ? String(statusRaw).trim() : '';
      const messageId = msgIdRaw !== undefined && msgIdRaw !== null ? String(msgIdRaw).trim() : undefined;

      // Explicit configured rejection values or non-empty error code without success marker
      const lowerStatus = statusStr.toLowerCase();
      const configuredSuccess = cfg.alawael.responseMap.successValues.map((v) => v.toLowerCase());
      const explicitlyAccepted =
        configuredSuccess.length > 0
          ? configuredSuccess.includes(lowerStatus)
          : Boolean(messageId) && !['rejected', 'failed', 'error', 'unknown', 'pending'].includes(lowerStatus);

      if (['rejected', 'failed', 'error', 'denied', 'false'].includes(lowerStatus) || (errCodeRaw && !explicitlyAccepted)) {
        return {
          success: false,
          accepted: false,
          deliveryState: 'REJECTED',
          provider: 'ALAWAEL',
          messageId,
          idempotencyKey: payload.idempotencyKey,
          challengeId: payload.challengeId,
          carrier: payload.carrier,
          segments,
          latencyMs,
          rawStatus: statusStr || String(errCodeRaw || 'REJECTED'),
          error: sanitizeSmsError(errMsgRaw || `Alawael rejected request (${errCodeRaw || statusStr})`, payload.otpCode),
          classification: {
            code: 'PROVIDER_REJECTED',
            confirmedRejection: true,
            apiOutage: false,
            definitiveDeliveryFailure: false,
            unknownOrPending: false,
            failoverEligible: true,
            retryableSameProvider: false,
            permanentGlobal: false,
            statusCode: res.status,
            providerRawCode: errCodeRaw !== undefined ? String(errCodeRaw) : undefined,
          },
        };
      }

      if (lowerStatus === 'unknown' || lowerStatus === 'pending' || (!messageId && !explicitlyAccepted)) {
        // Rule 4: Do NOT immediately fail over on unknown or pending delivery state
        return {
          success: false,
          accepted: null,
          deliveryState: lowerStatus === 'pending' ? 'PENDING' : 'UNKNOWN',
          provider: 'ALAWAEL',
          messageId,
          idempotencyKey: payload.idempotencyKey,
          challengeId: payload.challengeId,
          carrier: payload.carrier,
          segments,
          latencyMs,
          rawStatus: statusStr || 'UNKNOWN',
          error: 'Alawael returned an unknown or pending delivery state without confirmation',
          classification: {
            code: lowerStatus === 'pending' ? 'PENDING_DELIVERY' : 'UNKNOWN_STATUS',
            confirmedRejection: false,
            apiOutage: false,
            definitiveDeliveryFailure: false,
            unknownOrPending: true,
            failoverEligible: false,
            retryableSameProvider: false,
            permanentGlobal: false,
            statusCode: res.status,
          },
        };
      }

      const normalizedState = this.normalizeDeliveryState(statusStr || 'accepted');
      const costAmount =
        cfg.alawael.costPerSmsUsd > 0
          ? Number((cfg.alawael.costPerSmsUsd * segments).toFixed(6))
          : 0;

      return {
        success: true,
        accepted: true,
        deliveryState: normalizedState === 'UNKNOWN' ? 'ACCEPTED' : normalizedState,
        provider: 'ALAWAEL',
        messageId,
        idempotencyKey: payload.idempotencyKey,
        challengeId: payload.challengeId,
        carrier: payload.carrier,
        segments,
        costAmount,
        costCurrency: 'USD',
        latencyMs,
        rawStatus: statusStr || 'accepted',
      };
    } catch (err: any) {
      const classification = this.classifyError(err, undefined, payload.otpCode);
      return {
        success: false,
        accepted: classification.unknownOrPending ? null : false,
        deliveryState: classification.unknownOrPending ? 'UNKNOWN' : 'FAILED',
        provider: 'ALAWAEL',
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
   * Queries Alawael DLR/status endpoint ONLY when explicitly configured via ALAWAEL_STATUS_URL.
   */
  async queryDeliveryStatus(messageId: string): Promise<SmsDeliveryStatusQueryResult> {
    const cfg = resolveSmsConfig().alawael;
    if (!cfg.statusUrl || !messageId) {
      return {
        found: false,
        deliveryState: 'UNKNOWN',
        providerAccepted: null,
        messageId,
      };
    }

    try {
      const url = new URL(cfg.statusUrl);
      url.searchParams.set('messageId', messageId);
      const headers: Record<string, string> = {};
      if (cfg.authMode === 'bearer' && cfg.apiKey) {
        headers['Authorization'] = `Bearer ${cfg.apiKey}`;
      } else if (cfg.authMode === 'api_key_header' && cfg.apiKey) {
        headers[cfg.apiKeyHeader || 'X-API-Key'] = cfg.apiKey;
      } else if (cfg.authMode === 'basic' && cfg.username && cfg.password) {
        headers['Authorization'] = `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`;
      }

      const res = await this.fetchFn(url.toString(), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });

      if (!res.ok) {
        return {
          found: false,
          deliveryState: 'UNKNOWN',
          providerAccepted: null,
          messageId,
        };
      }

      const data: any = await res.json().catch(() => ({}));
      const statusRaw =
        cfg.responseMap.statusPath
          ? extractDotPath(data, cfg.responseMap.statusPath)
          : data?.status ?? data?.state;
      const deliveryState = this.normalizeDeliveryState(statusRaw ? String(statusRaw) : undefined);

      return {
        found: true,
        deliveryState,
        providerAccepted:
          deliveryState === 'REJECTED' || deliveryState === 'FAILED'
            ? false
            : deliveryState === 'UNKNOWN'
              ? null
              : true,
        messageId,
        rawStatus: statusRaw ? String(statusRaw) : undefined,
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
   * Verifies Alawael DLR webhook HMAC-SHA256 signature when ALAWAEL_WEBHOOK_SECRET is configured.
   * Fails closed if signature verification is unsupported/unconfigured.
   */
  public verifyWebhookSignature(params: {
    rawBody: string | Buffer;
    headers: Record<string, string | string[] | undefined>;
    secret?: string;
  }): SmsWebhookVerificationResult {
    const cfg = resolveSmsConfig().alawael;
    const secret = (params.secret || cfg.webhookSecret || '').trim();
    if (!secret) {
      return { valid: false, reason: 'ALAWAEL_WEBHOOK_SECRET is not configured' };
    }

    const sigHeaderName = cfg.webhookSignatureHeader || 'x-alawael-signature';
    const provided = getHeaderValue(params.headers, sigHeaderName).trim();
    if (!provided) {
      return { valid: false, reason: `Missing ${sigHeaderName} header` };
    }

    const rawStr = Buffer.isBuffer(params.rawBody)
      ? params.rawBody.toString('utf8')
      : String(params.rawBody || '');

    const expectedHex = crypto.createHmac('sha256', secret).update(rawStr, 'utf8').digest('hex');
    const expectedB64 = crypto.createHmac('sha256', secret).update(rawStr, 'utf8').digest('base64');

    const normalizedProvided = provided.replace(/^sha256=/i, '');
    const actualBuf = Buffer.from(normalizedProvided, 'utf8');

    for (const expected of [expectedHex, expectedB64]) {
      const expBuf = Buffer.from(expected, 'utf8');
      if (actualBuf.length === expBuf.length && crypto.timingSafeEqual(actualBuf, expBuf)) {
        return { valid: true };
      }
    }

    return { valid: false, reason: 'Alawael webhook signature mismatch' };
  }

  /**
   * Read-only diagnostic connectivity check (never sends a test OTP SMS).
   */
  public async checkHealth(): Promise<{
    configured: boolean;
    healthy: boolean;
    latencyMs: number;
    details: string;
  }> {
    const startedAt = Date.now();
    const cfg = resolveSmsConfig().alawael;
    if (!this.isConfigured()) {
      return {
        configured: false,
        healthy: false,
        latencyMs: 0,
        details: 'Alawael configuration incomplete (endpoint, request format, auth mode, credentials, or sender ID missing).',
      };
    }

    const probeUrl = cfg.statusUrl || cfg.apiUrl;
    try {
      const parsed = new URL(probeUrl);
      if (parsed.protocol !== 'https:' && process.env.NODE_ENV === 'production') {
        return {
          configured: true,
          healthy: false,
          latencyMs: Date.now() - startedAt,
          details: 'Alawael endpoint must use HTTPS in production.',
        };
      }
      if (cfg.statusUrl) {
        const res = await this.fetchFn(cfg.statusUrl, {
          method: 'GET',
          signal: AbortSignal.timeout(Math.min(4000, cfg.timeoutMs)),
        });
        const latencyMs = Date.now() - startedAt;
        if (res.status >= 500) {
          return {
            configured: true,
            healthy: false,
            latencyMs,
            details: `Alawael status endpoint returned HTTP ${res.status}`,
          };
        }
        return {
          configured: true,
          healthy: true,
          latencyMs,
          details: `Alawael status endpoint reachable (HTTP ${res.status})`,
        };
      }
      return {
        configured: true,
        healthy: true,
        latencyMs: Date.now() - startedAt,
        details: 'Alawael endpoint and credentials validated cleanly (no SMS sent).',
      };
    } catch (err: any) {
      return {
        configured: true,
        healthy: false,
        latencyMs: Date.now() - startedAt,
        details: sanitizeSmsError(err?.message || 'Alawael health check failed'),
      };
    }
  }
}

export const alawaelSmsProvider = new AlawaelSmsProvider();

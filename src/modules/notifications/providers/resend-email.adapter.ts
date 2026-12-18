import crypto from 'crypto';
import nodemailer, { Transporter } from 'nodemailer';
import { resolveEmailConfig } from '../../../config';
import {
  DeliveryReconciliationResult,
  EmailAdapter,
  EmailAdapterSendResult,
  EmailErrorClassification,
  EmailSendPayload,
  ProviderIdentityHealth,
  formatFromHeader,
  isPreRequestNetworkError,
  isTimeoutOrSocketDropError,
  sanitizeEmailHeaderValue,
  sanitizeErrorMessage,
  sanitizeProviderTag,
} from './email-adapter.types';

export type ResendFetchFn = typeof fetch;

export interface ResendWebhookVerificationResult {
  valid: boolean;
  reason?: string;
  svixId?: string;
  timestampSeconds?: number;
}

export class ResendEmailAdapter implements EmailAdapter {
  public readonly providerId = 'RESEND' as const;
  private fetchFn: ResendFetchFn;
  private smtpTransporterFactory?: (opts: any) => Transporter;

  constructor(deps?: { fetchFn?: ResendFetchFn; smtpTransporterFactory?: (opts: any) => Transporter }) {
    this.fetchFn = deps?.fetchFn || fetch;
    this.smtpTransporterFactory = deps?.smtpTransporterFactory;
  }

  public setFetchFn(fetchFn: ResendFetchFn): void {
    this.fetchFn = fetchFn;
  }

  public isConfigured(): boolean {
    const cfg = resolveEmailConfig();
    return Boolean(cfg.resend.apiKey && cfg.resend.fromEmail);
  }

  /**
   * Classifies Resend HTTP / SDK errors into retryable, permanent, or ambiguous outcomes.
   */
  public classifyError(errOrStatus: number | any, body?: any): EmailErrorClassification {
    if (typeof errOrStatus !== 'number') {
      if (isPreRequestNetworkError(errOrStatus)) {
        return {
          code: 'PROVIDER_UNAVAILABLE',
          retryableSameProvider: true,
          failoverEligible: true,
          ambiguous: false,
          permanentGlobal: false,
          permanentOnProvider: false,
          statusCode: 503,
        };
      }
      if (isTimeoutOrSocketDropError(errOrStatus)) {
        return {
          code: 'AMBIGUOUS_TIMEOUT',
          // Resend supports Idempotency-Key so retrying the SAME provider is safe,
          // while cross-provider failover is BLOCKED until reconciliation proves non-acceptance.
          retryableSameProvider: true,
          failoverEligible: false,
          ambiguous: true,
          permanentGlobal: false,
          permanentOnProvider: false,
          statusCode: 504,
        };
      }
      return {
        code: 'PROVIDER_UNAVAILABLE',
        retryableSameProvider: true,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: false,
        statusCode: 503,
      };
    }

    const status = errOrStatus;
    const errName = String(body?.name || '').toLowerCase();
    const errMessage = String(body?.message || '').toLowerCase();

    if (status === 401 || errName === 'invalid_api_key' || errName === 'missing_api_key' || errName === 'restricted_api_key') {
      return {
        code: 'INVALID_CREDENTIALS',
        retryableSameProvider: false,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: true,
        statusCode: status,
      };
    }

    if (status === 403) {
      if (errMessage.includes('domain') || errMessage.includes('verify') || errMessage.includes('verified')) {
        return {
          code: 'DOMAIN_UNVERIFIED',
          retryableSameProvider: false,
          failoverEligible: true,
          ambiguous: false,
          permanentGlobal: false,
          permanentOnProvider: true,
          statusCode: 403,
        };
      }
      return {
        code: 'INVALID_CREDENTIALS',
        retryableSameProvider: false,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: true,
        statusCode: 403,
      };
    }

    if (status === 429 || errName === 'rate_limit_exceeded' || errName === 'daily_quota_exceeded' || errName === 'monthly_quota_exceeded') {
      const isQuota = errName.includes('quota');
      return {
        code: isQuota ? 'QUOTA_EXCEEDED' : 'RATE_LIMITED',
        retryableSameProvider: !isQuota,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: isQuota,
        statusCode: 429,
      };
    }

    if (status === 400 || status === 422) {
      if (errMessage.includes('domain') && (errMessage.includes('not verified') || errMessage.includes('unverified'))) {
        return {
          code: 'DOMAIN_UNVERIFIED',
          retryableSameProvider: false,
          failoverEligible: true,
          ambiguous: false,
          permanentGlobal: false,
          permanentOnProvider: true,
          statusCode: status,
        };
      }
      if (errMessage.includes('to') || errMessage.includes('recipient') || errMessage.includes('email')) {
        return {
          code: 'INVALID_RECIPIENT',
          retryableSameProvider: false,
          failoverEligible: false,
          ambiguous: false,
          permanentGlobal: true,
          permanentOnProvider: true,
          statusCode: status,
        };
      }
      return {
        code: 'VALIDATION_ERROR',
        retryableSameProvider: false,
        failoverEligible: false,
        ambiguous: false,
        permanentGlobal: true,
        permanentOnProvider: true,
        statusCode: status,
      };
    }

    if (status === 504) {
      return {
        code: 'AMBIGUOUS_TIMEOUT',
        retryableSameProvider: true,
        failoverEligible: false,
        ambiguous: true,
        permanentGlobal: false,
        permanentOnProvider: false,
        statusCode: 504,
      };
    }

    if (status >= 500) {
      return {
        code: 'PROVIDER_UNAVAILABLE',
        retryableSameProvider: true,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: false,
        statusCode: status,
      };
    }

    return {
      code: 'UNKNOWN_ERROR',
      retryableSameProvider: false,
      failoverEligible: false,
      ambiguous: false,
      permanentGlobal: false,
      permanentOnProvider: false,
      statusCode: status,
    };
  }

  private buildRequestBody(payload: EmailSendPayload, fromEmail: string): Record<string, any> {
    const tags: Array<{ name: string; value: string }> = [
      { name: 'idempotency_key', value: sanitizeProviderTag(payload.idempotencyKey, 'email') },
      { name: 'template', value: sanitizeProviderTag(payload.templateKey || 'DEFAULT', 'DEFAULT') },
      { name: 'audience', value: sanitizeProviderTag(payload.recipientType || 'CUSTOMER', 'CUSTOMER') },
      { name: 'category', value: sanitizeProviderTag(payload.category || 'SYSTEM', 'SYSTEM') },
    ];

    if (payload.tags) {
      for (const [k, v] of Object.entries(payload.tags)) {
        if (tags.length >= 10) break;
        tags.push({ name: sanitizeProviderTag(k), value: sanitizeProviderTag(v) });
      }
    }

    const headers: Record<string, string> = {
      'X-Souqnaa-Idempotency-Key': sanitizeEmailHeaderValue(payload.idempotencyKey),
      ...(payload.correlationId ? { 'X-Correlation-ID': sanitizeEmailHeaderValue(payload.correlationId) } : {}),
      ...(payload.headers || {}),
    };

    const body: Record<string, any> = {
      from: formatFromHeader(payload.fromName, fromEmail),
      to: [payload.to],
      subject: sanitizeEmailHeaderValue(payload.subject),
      html: payload.html,
      text: payload.text,
      headers,
      tags,
    };

    if (payload.replyTo) {
      body.reply_to = sanitizeEmailHeaderValue(payload.replyTo);
    }

    if (payload.attachments?.length) {
      body.attachments = payload.attachments.map((att) => ({
        filename: att.filename,
        content: Buffer.isBuffer(att.content)
          ? att.content.toString('base64')
          : Buffer.from(String(att.content)).toString('base64'),
        ...(att.contentType ? { content_type: att.contentType } : {}),
        ...(att.cid ? { content_id: att.cid } : {}),
      }));
    }

    return body;
  }

  async send(payload: EmailSendPayload, options?: { timeoutMs?: number }): Promise<EmailAdapterSendResult> {
    const startedAt = Date.now();
    const cfg = resolveEmailConfig();

    if (!cfg.resend.apiKey) {
      return {
        success: false,
        provider: 'RESEND',
        transport: cfg.resend.useSmtp ? 'SMTP' : 'REST_API',
        idempotencyKey: payload.idempotencyKey,
        error: 'RESEND_API_KEY is not configured',
        classification: {
          code: 'PROVIDER_NOT_CONFIGURED',
          retryableSameProvider: false,
          failoverEligible: true,
          ambiguous: false,
          permanentGlobal: false,
          permanentOnProvider: true,
        },
        latencyMs: Date.now() - startedAt,
      };
    }

    const fromEmail = payload.fromEmail || cfg.resend.fromEmail;
    if (cfg.resend.useSmtp) {
      return this.sendViaSmtp(payload, fromEmail, cfg.resend.apiKey, options?.timeoutMs ?? cfg.resend.timeoutMs, startedAt);
    }

    const timeoutMs = options?.timeoutMs ?? cfg.resend.timeoutMs;
    const url = `${cfg.resend.apiBaseUrl}/emails`;

    try {
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.resend.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': payload.idempotencyKey,
        },
        body: JSON.stringify(this.buildRequestBody(payload, fromEmail)),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const latencyMs = Date.now() - startedAt;
      const resJson: any = await res.json().catch(() => ({}));

      if (res.ok && resJson?.id) {
        return {
          success: true,
          provider: 'RESEND',
          transport: 'REST_API',
          messageId: String(resJson.id),
          idempotencyKey: payload.idempotencyKey,
          latencyMs,
          rawStatus: 'accepted',
        };
      }

      const retryAfterRaw = res.headers?.get?.('retry-after');
      const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
      const classification = this.classifyError(res.status, resJson);
      if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
        classification.retryAfterMs = retryAfterSec * 1000;
      }

      return {
        success: false,
        provider: 'RESEND',
        transport: 'REST_API',
        idempotencyKey: payload.idempotencyKey,
        error: sanitizeErrorMessage(resJson?.message || `Resend HTTP ${res.status}`),
        classification,
        latencyMs,
        rawStatus: String(res.status),
      };
    } catch (err: any) {
      return {
        success: false,
        provider: 'RESEND',
        transport: 'REST_API',
        idempotencyKey: payload.idempotencyKey,
        error: sanitizeErrorMessage(err),
        classification: this.classifyError(err),
        latencyMs: Date.now() - startedAt,
      };
    }
  }

  /**
   * Sends a batch of emails via Resend's /emails/batch endpoint (chunks of up to 100).
   */
  async sendBatch(payloads: EmailSendPayload[], options?: { timeoutMs?: number }): Promise<EmailAdapterSendResult[]> {
    const cfg = resolveEmailConfig();
    if (!cfg.resend.apiKey) {
      return payloads.map((p) => ({
        success: false,
        provider: 'RESEND',
        transport: 'REST_API',
        idempotencyKey: p.idempotencyKey,
        error: 'RESEND_API_KEY is not configured',
        classification: {
          code: 'PROVIDER_NOT_CONFIGURED',
          retryableSameProvider: false,
          failoverEligible: true,
          ambiguous: false,
          permanentGlobal: false,
          permanentOnProvider: true,
        },
        latencyMs: 0,
      }));
    }

    const results: EmailAdapterSendResult[] = [];
    const timeoutMs = options?.timeoutMs ?? cfg.resend.timeoutMs;
    const chunkSize = 100;

    for (let i = 0; i < payloads.length; i += chunkSize) {
      const chunk = payloads.slice(i, i + chunkSize);
      const startedAt = Date.now();
      const batchKey = crypto
        .createHash('sha256')
        .update(chunk.map((c) => c.idempotencyKey).join('|'))
        .digest('hex');

      try {
        const res = await this.fetchFn(`${cfg.resend.apiBaseUrl}/emails/batch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.resend.apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `batch_${batchKey}`,
          },
          body: JSON.stringify(chunk.map((item) => this.buildRequestBody(item, item.fromEmail || cfg.resend.fromEmail))),
          signal: AbortSignal.timeout(timeoutMs),
        });

        const latencyMs = Date.now() - startedAt;
        const json: any = await res.json().catch(() => ({}));

        if (res.ok && Array.isArray(json?.data)) {
          chunk.forEach((item, idx) => {
            const entry = json.data[idx];
            if (entry?.id) {
              results.push({
                success: true,
                provider: 'RESEND',
                transport: 'REST_API',
                messageId: String(entry.id),
                idempotencyKey: item.idempotencyKey,
                latencyMs,
                rawStatus: 'accepted',
              });
            } else {
              results.push({
                success: false,
                provider: 'RESEND',
                transport: 'REST_API',
                idempotencyKey: item.idempotencyKey,
                error: sanitizeErrorMessage(entry?.message || 'Batch entry failed'),
                classification: this.classifyError(422, entry),
                latencyMs,
              });
            }
          });
        } else {
          const classification = this.classifyError(res.status, json);
          const errorMsg = sanitizeErrorMessage(json?.message || `Resend batch HTTP ${res.status}`);
          for (const item of chunk) {
            results.push({
              success: false,
              provider: 'RESEND',
              transport: 'REST_API',
              idempotencyKey: item.idempotencyKey,
              error: errorMsg,
              classification,
              latencyMs,
            });
          }
        }
      } catch (err: any) {
        const latencyMs = Date.now() - startedAt;
        const classification = this.classifyError(err);
        const errorMsg = sanitizeErrorMessage(err);
        for (const item of chunk) {
          results.push({
            success: false,
            provider: 'RESEND',
            transport: 'REST_API',
            idempotencyKey: item.idempotencyKey,
            error: errorMsg,
            classification,
            latencyMs,
          });
        }
      }
    }

    return results;
  }

  private async sendViaSmtp(
    payload: EmailSendPayload,
    fromEmail: string,
    apiKey: string,
    timeoutMs: number,
    startedAt: number
  ): Promise<EmailAdapterSendResult> {
    try {
      const factory = this.smtpTransporterFactory || ((opts: any) => nodemailer.createTransport(opts));
      const transporter = factory({
        host: 'smtp.resend.com',
        port: 465,
        secure: true,
        auth: { user: 'resend', pass: apiKey },
        connectionTimeout: timeoutMs,
        greetingTimeout: timeoutMs,
        socketTimeout: timeoutMs,
      });

      const info = await transporter.sendMail({
        from: formatFromHeader(payload.fromName, fromEmail),
        to: payload.to,
        replyTo: payload.replyTo,
        subject: sanitizeEmailHeaderValue(payload.subject),
        text: payload.text,
        html: payload.html,
        ...(payload.attachments?.length
          ? {
              attachments: payload.attachments.map((att) => ({
                filename: att.filename,
                content: att.content,
                contentType: att.contentType,
                cid: att.cid,
                contentDisposition: att.contentDisposition,
              })),
            }
          : {}),
        headers: {
          'X-Souqnaa-Idempotency-Key': sanitizeEmailHeaderValue(payload.idempotencyKey),
          ...(payload.correlationId ? { 'X-Correlation-ID': sanitizeEmailHeaderValue(payload.correlationId) } : {}),
        },
      });

      return {
        success: true,
        provider: 'RESEND',
        transport: 'SMTP',
        messageId: info.messageId,
        idempotencyKey: payload.idempotencyKey,
        latencyMs: Date.now() - startedAt,
        rawStatus: 'accepted_smtp',
      };
    } catch (err: any) {
      const responseCode = typeof err?.responseCode === 'number' ? err.responseCode : undefined;
      const classification = responseCode ? this.classifyError(responseCode, { message: err.message }) : this.classifyError(err);
      return {
        success: false,
        provider: 'RESEND',
        transport: 'SMTP',
        idempotencyKey: payload.idempotencyKey,
        error: sanitizeErrorMessage(err),
        classification,
        latencyMs: Date.now() - startedAt,
      };
    }
  }

  /**
   * Queries Resend /emails/{id} to reconcile ambiguous or delayed deliveries.
   */
  async reconcileDelivery(params: { messageId?: string; idempotencyKey: string }): Promise<DeliveryReconciliationResult> {
    const cfg = resolveEmailConfig();
    if (!cfg.resend.apiKey || !params.messageId) {
      return {
        found: false,
        acceptedByProvider: null,
        details: params.messageId ? 'Resend API key missing' : 'No Resend messageId recorded yet; safe to retry idempotently with same Idempotency-Key on Resend only',
      };
    }

    try {
      const res = await this.fetchFn(`${cfg.resend.apiBaseUrl}/emails/${encodeURIComponent(params.messageId)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cfg.resend.apiKey}`,
        },
        signal: AbortSignal.timeout(cfg.resend.timeoutMs),
      });

      if (res.status === 404) {
        return {
          found: false,
          acceptedByProvider: false,
          status: 'NOT_FOUND',
          details: 'Email ID not found in Resend',
        };
      }

      if (!res.ok) {
        return {
          found: false,
          acceptedByProvider: null,
          details: `Resend lookup returned HTTP ${res.status}`,
        };
      }

      const data: any = await res.json().catch(() => ({}));
      const lastEvent = String(data.last_event || '').toLowerCase();
      return {
        found: true,
        acceptedByProvider: true,
        delivered: lastEvent === 'delivered' || lastEvent === 'opened' || lastEvent === 'clicked',
        bounced: lastEvent === 'bounced',
        complained: lastEvent === 'complained',
        status: lastEvent || 'sent',
        messageId: String(data.id || params.messageId),
      };
    } catch (err: any) {
      return {
        found: false,
        acceptedByProvider: null,
        details: sanitizeErrorMessage(err),
      };
    }
  }

  /**
   * Verifies configured Resend API key and sender domain verification status via GET /domains.
   * Never assumes domain verification without explicit provider confirmation.
   */
  async verifyIdentityAndHealth(): Promise<ProviderIdentityHealth> {
    const cfg = resolveEmailConfig();
    const fromEmail = cfg.resend.fromEmail;
    const domain = fromEmail.includes('@') ? fromEmail.split('@')[1].toLowerCase() : '';
    const checkedAt = new Date().toISOString();

    if (!cfg.resend.apiKey) {
      return {
        provider: 'RESEND',
        configured: false,
        healthy: false,
        fromEmail,
        domain,
        domainVerified: false,
        sandboxMode: null,
        productionAccessEnabled: null,
        details: 'RESEND_API_KEY is not configured',
        checkedAt,
      };
    }

    try {
      const res = await this.fetchFn(`${cfg.resend.apiBaseUrl}/domains`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cfg.resend.apiKey}`,
        },
        signal: AbortSignal.timeout(cfg.resend.timeoutMs),
      });

      if (!res.ok) {
        const body: any = await res.json().catch(() => ({}));
        return {
          provider: 'RESEND',
          configured: true,
          healthy: false,
          fromEmail,
          domain,
          domainVerified: false,
          sandboxMode: null,
          productionAccessEnabled: null,
          details: sanitizeErrorMessage(body?.message || `Resend domains check HTTP ${res.status}`),
          checkedAt,
        };
      }

      const data: any = await res.json().catch(() => ({}));
      const domainsList: any[] = Array.isArray(data?.data) ? data.data : [];
      const matched = domainsList.find((d) => String(d?.name || '').toLowerCase() === domain);
      const isVerified = Boolean(matched && String(matched.status || '').toLowerCase() === 'verified');

      return {
        provider: 'RESEND',
        configured: true,
        healthy: true,
        fromEmail,
        domain,
        domainVerified: isVerified,
        sandboxMode: !isVerified,
        productionAccessEnabled: isVerified,
        details: matched
          ? `Domain ${domain} status: ${matched.status}`
          : `Domain ${domain} is not registered/verified in Resend`,
        checkedAt,
      };
    } catch (err: any) {
      return {
        provider: 'RESEND',
        configured: true,
        healthy: false,
        fromEmail,
        domain,
        domainVerified: null,
        sandboxMode: null,
        productionAccessEnabled: null,
        details: sanitizeErrorMessage(err),
        checkedAt,
      };
    }
  }

  /**
   * Cryptographically verifies Resend Svix webhook signatures (`svix-id`, `svix-timestamp`, `svix-signature`).
   */
  public verifyWebhookSignature(params: {
    rawBody: string | Buffer;
    headers: Record<string, string | string[] | undefined>;
    secret?: string;
    toleranceSeconds?: number;
  }): ResendWebhookVerificationResult {
    const cfg = resolveEmailConfig();
    const secret = (params.secret || cfg.resend.webhookSecret || '').trim();
    if (!secret) {
      return { valid: false, reason: 'RESEND_WEBHOOK_SECRET is not configured' };
    }

    const getHeader = (name: string): string => {
      const lower = name.toLowerCase();
      for (const [k, v] of Object.entries(params.headers || {})) {
        if (k.toLowerCase() === lower) {
          return Array.isArray(v) ? String(v[0] || '') : String(v || '');
        }
      }
      return '';
    };

    const svixId = getHeader('svix-id') || getHeader('webhook-id');
    const svixTimestamp = getHeader('svix-timestamp') || getHeader('webhook-timestamp');
    const svixSignature = getHeader('svix-signature') || getHeader('webhook-signature');

    if (!svixId || !svixTimestamp || !svixSignature) {
      return { valid: false, reason: 'Missing Svix webhook signature headers' };
    }

    const tsNum = parseInt(svixTimestamp, 10);
    if (!Number.isFinite(tsNum)) {
      return { valid: false, reason: 'Invalid webhook timestamp' };
    }

    const tolerance = params.toleranceSeconds ?? 300;
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSeconds - tsNum) > tolerance) {
      return { valid: false, reason: 'Webhook timestamp outside tolerance window' };
    }

    const rawBodyStr = Buffer.isBuffer(params.rawBody) ? params.rawBody.toString('utf8') : String(params.rawBody || '');
    const signedPayload = `${svixId}.${svixTimestamp}.${rawBodyStr}`;

    const secretBytes = secret.startsWith('whsec_')
      ? Buffer.from(secret.slice('whsec_'.length), 'base64')
      : Buffer.from(secret, 'utf8');

    const expectedSig = crypto
      .createHmac('sha256', secretBytes)
      .update(signedPayload, 'utf8')
      .digest('base64');

    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    const candidateSigs = svixSignature
      .split(/\s+/)
      .map((part) => part.trim())
      .filter(Boolean);

    for (const part of candidateSigs) {
      const [version, sig] = part.split(',');
      if (version === 'v1' && sig) {
        const actualBuf = Buffer.from(sig, 'utf8');
        if (actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf)) {
          return { valid: true, svixId, timestampSeconds: tsNum };
        }
      }
    }

    return { valid: false, reason: 'Webhook signature mismatch' };
  }
}

export const resendEmailAdapter = new ResendEmailAdapter();

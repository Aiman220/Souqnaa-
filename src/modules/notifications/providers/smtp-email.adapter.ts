import nodemailer, { Transporter } from 'nodemailer';
import { resolveEmailConfig } from '../../../config';
import {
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
} from './email-adapter.types';

export class SmtpEmailAdapter implements EmailAdapter {
  public readonly providerId = 'SMTP' as const;
  private transporterFactory?: (opts: any) => Transporter;

  constructor(deps?: { transporterFactory?: (opts: any) => Transporter }) {
    this.transporterFactory = deps?.transporterFactory;
  }

  public isConfigured(): boolean {
    const cfg = resolveEmailConfig();
    return Boolean(cfg.smtp.host && cfg.smtp.user && cfg.smtp.pass);
  }

  public classifyError(err: any): EmailErrorClassification {
    const responseCode = typeof err?.responseCode === 'number' ? err.responseCode : undefined;
    const msg = String(err?.message || '').toLowerCase();

    if (responseCode === 535 || msg.includes('invalid login') || msg.includes('authentication failed')) {
      return {
        code: 'INVALID_CREDENTIALS',
        retryableSameProvider: false,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: true,
        statusCode: 401,
      };
    }

    if (responseCode === 421 || responseCode === 450 || responseCode === 451 || responseCode === 452) {
      return {
        code: 'RATE_LIMITED',
        retryableSameProvider: true,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: false,
        statusCode: 429,
      };
    }

    if (responseCode === 550 || responseCode === 553 || responseCode === 554) {
      return {
        code: 'INVALID_RECIPIENT',
        retryableSameProvider: false,
        failoverEligible: false,
        ambiguous: false,
        permanentGlobal: true,
        permanentOnProvider: true,
        statusCode: 400,
      };
    }

    if (isPreRequestNetworkError(err)) {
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

    if (isTimeoutOrSocketDropError(err)) {
      return {
        code: 'AMBIGUOUS_TIMEOUT',
        retryableSameProvider: false,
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

  async send(payload: EmailSendPayload, options?: { timeoutMs?: number }): Promise<EmailAdapterSendResult> {
    const startedAt = Date.now();
    const cfg = resolveEmailConfig();

    if (!this.isConfigured()) {
      return {
        success: false,
        provider: 'SMTP',
        transport: 'SMTP',
        idempotencyKey: payload.idempotencyKey,
        error: 'SMTP host/user/pass not configured',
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

    const timeoutMs = options?.timeoutMs ?? cfg.smtp.timeoutMs;
    const fromEmail = payload.fromEmail || cfg.fromAddress;

    try {
      const factory = this.transporterFactory || ((opts: any) => nodemailer.createTransport(opts));
      const transporter = factory({
        host: cfg.smtp.host,
        port: cfg.smtp.port,
        secure: cfg.smtp.secure,
        auth: { user: cfg.smtp.user, pass: cfg.smtp.pass },
        tls: {
          rejectUnauthorized: process.env.NODE_ENV === 'production',
        },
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
          ...(payload.headers || {}),
        },
      });

      return {
        success: true,
        provider: 'SMTP',
        transport: 'SMTP',
        messageId: info.messageId,
        idempotencyKey: payload.idempotencyKey,
        latencyMs: Date.now() - startedAt,
        rawStatus: 'accepted_smtp',
      };
    } catch (err: any) {
      return {
        success: false,
        provider: 'SMTP',
        transport: 'SMTP',
        idempotencyKey: payload.idempotencyKey,
        error: sanitizeErrorMessage(err),
        classification: this.classifyError(err),
        latencyMs: Date.now() - startedAt,
      };
    }
  }

  async verifyIdentityAndHealth(): Promise<ProviderIdentityHealth> {
    const cfg = resolveEmailConfig();
    const fromEmail = cfg.fromAddress;
    const domain = fromEmail.includes('@') ? fromEmail.split('@')[1].toLowerCase() : '';
    const configured = this.isConfigured();

    return {
      provider: 'SMTP',
      configured,
      healthy: configured,
      fromEmail,
      domain,
      domainVerified: null,
      sandboxMode: cfg.sandboxEnabled,
      productionAccessEnabled: configured ? !cfg.sandboxEnabled : null,
      details: configured ? `SMTP configured (${cfg.smtp.host}:${cfg.smtp.port})` : 'SMTP credentials not configured',
      checkedAt: new Date().toISOString(),
    };
  }
}

export const smtpEmailAdapter = new SmtpEmailAdapter();

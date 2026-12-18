import crypto from 'crypto';
import nodemailer, { Transporter } from 'nodemailer';
import {
  GetAccountCommand,
  GetEmailIdentityCommand,
  SESv2Client,
  SendEmailCommand,
  SendEmailCommandInput,
} from '@aws-sdk/client-sesv2';
import { resolveEmailConfig } from '../../../config';
import { isPrivateOrReservedHost } from '../../../utils/url-security.util';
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
  sanitizeProviderTag,
} from './email-adapter.types';

export interface SesClientLike {
  send(command: any, options?: { abortSignal?: AbortSignal }): Promise<any>;
}

export interface SesSnsVerificationResult {
  valid: boolean;
  reason?: string;
}

export class SesEmailAdapter implements EmailAdapter {
  public readonly providerId = 'SES' as const;
  private clientFactory?: (cfg: ReturnType<typeof resolveEmailConfig>) => SesClientLike;
  private smtpTransporterFactory?: (opts: any) => Transporter;
  private certCache = new Map<string, string>();
  private fetchFn: typeof fetch;
  private cachedSendRateQuota: number | null = null;

  constructor(deps?: {
    clientFactory?: (cfg: ReturnType<typeof resolveEmailConfig>) => SesClientLike;
    smtpTransporterFactory?: (opts: any) => Transporter;
    fetchFn?: typeof fetch;
  }) {
    this.clientFactory = deps?.clientFactory;
    this.smtpTransporterFactory = deps?.smtpTransporterFactory;
    this.fetchFn = deps?.fetchFn || fetch;
  }

  public setClientFactory(factory?: (cfg: ReturnType<typeof resolveEmailConfig>) => SesClientLike): void {
    this.clientFactory = factory;
  }

  public setFetchFn(fetchFn: typeof fetch): void {
    this.fetchFn = fetchFn;
  }

  public getEffectiveMaxSendRate(): number {
    const cfg = resolveEmailConfig();
    if (this.cachedSendRateQuota && this.cachedSendRateQuota > 0) {
      return Math.min(cfg.ses.maxSendRate, Math.max(1, Math.floor(this.cachedSendRateQuota)));
    }
    return cfg.ses.maxSendRate;
  }

  public isConfigured(): boolean {
    const cfg = resolveEmailConfig();
    if (!cfg.ses.region) return false;
    if (cfg.ses.useSmtp) {
      return Boolean(cfg.ses.smtpHost && cfg.ses.smtpUser && cfg.ses.smtpPass);
    }
    return Boolean(cfg.ses.useIamRole || (cfg.ses.accessKeyId && cfg.ses.secretAccessKey));
  }

  private buildClient(cfg: ReturnType<typeof resolveEmailConfig>): SesClientLike {
    if (this.clientFactory) {
      return this.clientFactory(cfg);
    }

    const clientConfig: any = {
      region: cfg.ses.region,
      maxAttempts: 1, // Retries & failover are governed centrally by the Email Engine
    };

    if (!cfg.ses.useIamRole && cfg.ses.accessKeyId && cfg.ses.secretAccessKey) {
      clientConfig.credentials = {
        accessKeyId: cfg.ses.accessKeyId,
        secretAccessKey: cfg.ses.secretAccessKey,
        ...(cfg.ses.sessionToken ? { sessionToken: cfg.ses.sessionToken } : {}),
      };
    }

    return new SESv2Client(clientConfig);
  }

  /**
   * Classifies AWS SDK v3 SESv2 exceptions into permanent, rate-limited, outage, or ambiguous errors.
   */
  public classifyError(err: any): EmailErrorClassification {
    const name = String(err?.name || err?.Code || '');
    const msg = String(err?.message || '').toLowerCase();
    const httpStatus = typeof err?.$metadata?.httpStatusCode === 'number'
      ? err.$metadata.httpStatusCode
      : typeof err?.statusCode === 'number'
        ? err.statusCode
        : undefined;

    if (
      name === 'InvalidClientTokenId' ||
      name === 'SignatureDoesNotMatch' ||
      name === 'UnrecognizedClientException' ||
      name === 'AccessDeniedException' ||
      name === 'CredentialsProviderError' ||
      name === 'ExpiredTokenException' ||
      httpStatus === 401 ||
      httpStatus === 403 ||
      msg.includes('could not load credentials') ||
      msg.includes('security token included in the request is invalid')
    ) {
      return {
        code: 'INVALID_CREDENTIALS',
        retryableSameProvider: false,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: true,
        statusCode: httpStatus || 403,
      };
    }

    if (
      name === 'MailFromDomainNotVerifiedException' ||
      (name === 'MessageRejected' && (msg.includes('not verified') || msg.includes('identity')))
    ) {
      const isSandbox = msg.includes('email address is not verified') && !msg.includes('domain');
      return {
        code: isSandbox ? 'SANDBOX_REJECTED' : 'DOMAIN_UNVERIFIED',
        retryableSameProvider: false,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: true,
        statusCode: httpStatus || 400,
      };
    }

    if (name === 'AccountSuspendedException' || name === 'SendingPausedException') {
      return {
        code: 'PROVIDER_UNAVAILABLE',
        retryableSameProvider: false,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: true,
        statusCode: httpStatus || 403,
      };
    }

    if (name === 'MessageRejected' || name === 'BadRequestException') {
      if (msg.includes('invalid') || msg.includes('blacklist') || msg.includes('suppression') || msg.includes('address')) {
        return {
          code: 'INVALID_RECIPIENT',
          retryableSameProvider: false,
          failoverEligible: false,
          ambiguous: false,
          permanentGlobal: true,
          permanentOnProvider: true,
          statusCode: httpStatus || 400,
        };
      }
      return {
        code: 'VALIDATION_ERROR',
        retryableSameProvider: false,
        failoverEligible: false,
        ambiguous: false,
        permanentGlobal: true,
        permanentOnProvider: true,
        statusCode: httpStatus || 400,
      };
    }

    if (
      name === 'TooManyRequestsException' ||
      name === 'LimitExceededException' ||
      name === 'Throttling' ||
      name === 'ThrottlingException' ||
      httpStatus === 429 ||
      msg.includes('maximum sending rate') ||
      msg.includes('throttl')
    ) {
      const isDailyQuota = msg.includes('daily') || msg.includes('24-hour');
      return {
        code: isDailyQuota ? 'QUOTA_EXCEEDED' : 'RATE_LIMITED',
        retryableSameProvider: !isDailyQuota,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: isDailyQuota,
        statusCode: 429,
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

    if (isTimeoutOrSocketDropError(err) || httpStatus === 504) {
      return {
        code: 'AMBIGUOUS_TIMEOUT',
        // SES SendEmailCommand has no native Idempotency-Key header:
        // do NOT automatically resend via SES or fail over to Resend without reconciliation!
        retryableSameProvider: false,
        failoverEligible: false,
        ambiguous: true,
        permanentGlobal: false,
        permanentOnProvider: false,
        statusCode: 504,
      };
    }

    if (name === 'ServiceUnavailableException' || name === 'InternalServiceError' || (httpStatus && httpStatus >= 500)) {
      return {
        code: 'PROVIDER_UNAVAILABLE',
        retryableSameProvider: true,
        failoverEligible: true,
        ambiguous: false,
        permanentGlobal: false,
        permanentOnProvider: false,
        statusCode: httpStatus || 503,
      };
    }

    return {
      code: 'UNKNOWN_ERROR',
      retryableSameProvider: false,
      failoverEligible: false,
      ambiguous: false,
      permanentGlobal: false,
      permanentOnProvider: false,
      statusCode: httpStatus,
    };
  }

  async send(payload: EmailSendPayload, options?: { timeoutMs?: number }): Promise<EmailAdapterSendResult> {
    const startedAt = Date.now();
    const cfg = resolveEmailConfig();

    if (!cfg.ses.region) {
      return {
        success: false,
        provider: 'SES',
        transport: cfg.ses.useSmtp ? 'SMTP' : 'AWS_SDK',
        idempotencyKey: payload.idempotencyKey,
        error: 'AWS_SES_REGION is not configured (or AWS_REGION=auto for R2)',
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

    if (!this.isConfigured() && !this.clientFactory) {
      return {
        success: false,
        provider: 'SES',
        transport: cfg.ses.useSmtp ? 'SMTP' : 'AWS_SDK',
        idempotencyKey: payload.idempotencyKey,
        error: 'Amazon SES credentials or IAM role mode not configured',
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

    const fromEmail = payload.fromEmail || cfg.ses.fromEmail;
    const timeoutMs = options?.timeoutMs ?? cfg.ses.timeoutMs;

    if (cfg.ses.useSmtp) {
      return this.sendViaSmtp(payload, fromEmail, cfg, timeoutMs, startedAt);
    }

    const emailTags = [
      { Name: 'souqnaa_idempotency_key', Value: sanitizeProviderTag(payload.idempotencyKey, 'email') },
      { Name: 'souqnaa_template', Value: sanitizeProviderTag(payload.templateKey || 'DEFAULT', 'DEFAULT') },
      { Name: 'souqnaa_audience', Value: sanitizeProviderTag(payload.recipientType || 'CUSTOMER', 'CUSTOMER') },
      { Name: 'souqnaa_category', Value: sanitizeProviderTag(payload.category || 'SYSTEM', 'SYSTEM') },
    ];

    const customHeaders = [
      { Name: 'X-Souqnaa-Idempotency-Key', Value: sanitizeEmailHeaderValue(payload.idempotencyKey) },
      ...(payload.correlationId
        ? [{ Name: 'X-Correlation-ID', Value: sanitizeEmailHeaderValue(payload.correlationId) }]
        : []),
      ...Object.entries(payload.headers || {}).map(([Name, Value]) => ({
        Name: sanitizeEmailHeaderValue(Name),
        Value: sanitizeEmailHeaderValue(Value),
      })),
    ];

    let emailContent: SendEmailCommandInput['Content'] = {
      Simple: {
        Subject: {
          Data: sanitizeEmailHeaderValue(payload.subject),
          Charset: 'UTF-8',
        },
        Body: {
          Html: {
            Data: payload.html,
            Charset: 'UTF-8',
          },
          Text: {
            Data: payload.text,
            Charset: 'UTF-8',
          },
        },
        Headers: customHeaders,
      },
    };

    if (payload.attachments?.length) {
      // Build RFC-2822 MIME message when inline CID / binary attachments are attached
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const MailComposer = require('nodemailer/lib/mail-composer');
      const composer = new MailComposer({
        from: formatFromHeader(payload.fromName, fromEmail),
        to: payload.to,
        replyTo: payload.replyTo,
        subject: sanitizeEmailHeaderValue(payload.subject),
        text: payload.text,
        html: payload.html,
        attachments: payload.attachments.map((att) => ({
          filename: att.filename,
          content: att.content,
          contentType: att.contentType,
          cid: att.cid,
          contentDisposition: att.contentDisposition,
        })),
        headers: Object.fromEntries(customHeaders.map((h) => [h.Name, h.Value])),
      });
      const rawMimeBuffer: Buffer = await composer.compile().build();
      emailContent = {
        Raw: {
          Data: rawMimeBuffer,
        },
      };
    }

    const input: SendEmailCommandInput = {
      FromEmailAddress: formatFromHeader(payload.fromName, fromEmail),
      Destination: {
        ToAddresses: [payload.to],
      },
      ...(payload.replyTo ? { ReplyToAddresses: [sanitizeEmailHeaderValue(payload.replyTo)] } : {}),
      ...(cfg.ses.configurationSet ? { ConfigurationSetName: cfg.ses.configurationSet } : {}),
      EmailTags: emailTags,
      Content: emailContent,
    };

    try {
      const client = this.buildClient(cfg);
      const command = new SendEmailCommand(input);
      const output = await client.send(command, {
        abortSignal: AbortSignal.timeout(timeoutMs),
      });

      const latencyMs = Date.now() - startedAt;
      if (output?.MessageId) {
        return {
          success: true,
          provider: 'SES',
          transport: 'AWS_SDK',
          messageId: String(output.MessageId),
          idempotencyKey: payload.idempotencyKey,
          latencyMs,
          rawStatus: 'accepted',
        };
      }

      return {
        success: false,
        provider: 'SES',
        transport: 'AWS_SDK',
        idempotencyKey: payload.idempotencyKey,
        error: 'Amazon SES returned no MessageId',
        classification: {
          code: 'AMBIGUOUS_TIMEOUT',
          retryableSameProvider: false,
          failoverEligible: false,
          ambiguous: true,
          permanentGlobal: false,
          permanentOnProvider: false,
        },
        latencyMs,
      };
    } catch (err: any) {
      return {
        success: false,
        provider: 'SES',
        transport: 'AWS_SDK',
        idempotencyKey: payload.idempotencyKey,
        error: sanitizeErrorMessage(err),
        classification: this.classifyError(err),
        latencyMs: Date.now() - startedAt,
      };
    }
  }

  private async sendViaSmtp(
    payload: EmailSendPayload,
    fromEmail: string,
    cfg: ReturnType<typeof resolveEmailConfig>,
    timeoutMs: number,
    startedAt: number
  ): Promise<EmailAdapterSendResult> {
    try {
      const factory = this.smtpTransporterFactory || ((opts: any) => nodemailer.createTransport(opts));
      const transporter = factory({
        host: cfg.ses.smtpHost,
        port: cfg.ses.smtpPort,
        secure: cfg.ses.smtpPort === 465,
        auth: { user: cfg.ses.smtpUser, pass: cfg.ses.smtpPass },
        connectionTimeout: timeoutMs,
        greetingTimeout: timeoutMs,
        socketTimeout: timeoutMs,
      });

      const headers: Record<string, string> = {
        'X-Souqnaa-Idempotency-Key': sanitizeEmailHeaderValue(payload.idempotencyKey),
        ...(cfg.ses.configurationSet ? { 'X-SES-CONFIGURATION-SET': cfg.ses.configurationSet } : {}),
        ...(payload.correlationId ? { 'X-Correlation-ID': sanitizeEmailHeaderValue(payload.correlationId) } : {}),
        ...(payload.headers || {}),
      };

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
        headers,
      });

      return {
        success: true,
        provider: 'SES',
        transport: 'SMTP',
        messageId: info.messageId,
        idempotencyKey: payload.idempotencyKey,
        latencyMs: Date.now() - startedAt,
        rawStatus: 'accepted_smtp',
      };
    } catch (err: any) {
      return {
        success: false,
        provider: 'SES',
        transport: 'SMTP',
        idempotencyKey: payload.idempotencyKey,
        error: sanitizeErrorMessage(err),
        classification: this.classifyError(err),
        latencyMs: Date.now() - startedAt,
      };
    }
  }

  /**
   * Checks Amazon SES account production access vs sandbox status, sending quotas, and identity verification.
   */
  async verifyIdentityAndHealth(): Promise<ProviderIdentityHealth> {
    const cfg = resolveEmailConfig();
    const fromEmail = cfg.ses.fromEmail;
    const domain = fromEmail.includes('@') ? fromEmail.split('@')[1].toLowerCase() : '';
    const checkedAt = new Date().toISOString();

    if (!this.isConfigured() && !this.clientFactory) {
      return {
        provider: 'SES',
        configured: false,
        healthy: false,
        fromEmail,
        domain,
        domainVerified: false,
        sandboxMode: null,
        productionAccessEnabled: null,
        details: 'Amazon SES region or credentials/IAM role not configured',
        checkedAt,
      };
    }

    try {
      const client = this.buildClient(cfg);
      const accountOut = await client.send(new GetAccountCommand({}), {
        abortSignal: AbortSignal.timeout(cfg.ses.timeoutMs),
      });

      let identityOut: any = null;
      if (domain) {
        try {
          identityOut = await client.send(new GetEmailIdentityCommand({ EmailIdentity: domain }), {
            abortSignal: AbortSignal.timeout(cfg.ses.timeoutMs),
          });
        } catch (_) {
          if (fromEmail) {
            try {
              identityOut = await client.send(new GetEmailIdentityCommand({ EmailIdentity: fromEmail }), {
                abortSignal: AbortSignal.timeout(cfg.ses.timeoutMs),
              });
            } catch (_) {}
          }
        }
      }

      const maxSendRate = accountOut?.SendQuota?.MaxSendRate;
      if (typeof maxSendRate === 'number' && maxSendRate > 0) {
        this.cachedSendRateQuota = maxSendRate;
      }

      const productionAccessEnabled = Boolean(accountOut?.ProductionAccessEnabled);
      const sendingEnabled = accountOut?.SendingEnabled !== false;
      const domainVerified = identityOut ? Boolean(identityOut.VerifiedForSendingStatus) : false;

      return {
        provider: 'SES',
        configured: true,
        healthy: sendingEnabled,
        fromEmail,
        domain,
        domainVerified,
        sandboxMode: !productionAccessEnabled,
        productionAccessEnabled,
        quota: {
          max24HourSend: accountOut?.SendQuota?.Max24HourSend,
          maxSendRate: accountOut?.SendQuota?.MaxSendRate,
          sentLast24Hours: accountOut?.SendQuota?.SentLast24Hours,
        },
        details: `SendingEnabled=${sendingEnabled}, ProductionAccess=${productionAccessEnabled}, IdentityVerified=${domainVerified}`,
        checkedAt,
      };
    } catch (err: any) {
      return {
        provider: 'SES',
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
   * Validates an Amazon SNS webhook payload cryptographically (SignatureVersion 1 & 2)
   * with strict SSRF protection on SigningCertURL.
   */
  public async verifySnsSignature(snsMessage: Record<string, any>): Promise<SesSnsVerificationResult> {
    if (!snsMessage || typeof snsMessage !== 'object') {
      return { valid: false, reason: 'Invalid SNS JSON payload' };
    }

    const cfg = resolveEmailConfig();
    if (cfg.ses.snsTopicArn && snsMessage.TopicArn !== cfg.ses.snsTopicArn) {
      return { valid: false, reason: 'SNS TopicArn mismatch' };
    }

    const certUrlRaw = String(snsMessage.SigningCertURL || snsMessage.SigningCertUrl || '');
    const signatureB64 = String(snsMessage.Signature || '');
    const sigVersion = String(snsMessage.SignatureVersion || '1');

    if (!certUrlRaw || !signatureB64) {
      return { valid: false, reason: 'Missing SigningCertURL or Signature' };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(certUrlRaw);
    } catch {
      return { valid: false, reason: 'Malformed SigningCertURL' };
    }

    if (parsedUrl.protocol !== 'https:' || isPrivateOrReservedHost(parsedUrl.hostname)) {
      return { valid: false, reason: 'SigningCertURL rejected by SSRF guard' };
    }

    if (!/^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/i.test(parsedUrl.hostname)) {
      return { valid: false, reason: 'SigningCertURL host is not an official AWS SNS endpoint' };
    }

    const canonicalString = this.buildSnsCanonicalString(snsMessage);
    if (!canonicalString) {
      return { valid: false, reason: 'Unsupported SNS message Type for signature verification' };
    }

    let pem = this.certCache.get(certUrlRaw);
    if (!pem) {
      try {
        const res = await this.fetchFn(certUrlRaw, {
          method: 'GET',
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          return { valid: false, reason: `Failed to fetch SNS signing certificate (${res.status})` };
        }
        pem = await res.text();
        if (!pem.includes('BEGIN CERTIFICATE')) {
          return { valid: false, reason: 'Invalid X.509 PEM certificate returned' };
        }
        if (this.certCache.size > 50) this.certCache.clear();
        this.certCache.set(certUrlRaw, pem);
      } catch (err: any) {
        return { valid: false, reason: sanitizeErrorMessage(err) };
      }
    }

    try {
      const algo = sigVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1';
      const verifier = crypto.createVerify(algo);
      verifier.update(canonicalString, 'utf8');
      const ok = verifier.verify(pem, signatureB64, 'base64');
      return ok ? { valid: true } : { valid: false, reason: 'SNS signature verification failed' };
    } catch (err: any) {
      return { valid: false, reason: sanitizeErrorMessage(err) };
    }
  }

  private buildSnsCanonicalString(msg: Record<string, any>): string | null {
    const type = String(msg.Type || '');
    const fields =
      type === 'Notification'
        ? ['Message', 'MessageId', ...(msg.Subject ? ['Subject'] : []), 'Timestamp', 'TopicArn', 'Type']
        : type === 'SubscriptionConfirmation' || type === 'UnsubscribeConfirmation'
          ? ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type']
          : null;

    if (!fields) return null;

    let out = '';
    for (const key of fields) {
      if (msg[key] !== undefined && msg[key] !== null) {
        out += `${key}\n${String(msg[key])}\n`;
      }
    }
    return out;
  }
}

export const sesEmailAdapter = new SesEmailAdapter();

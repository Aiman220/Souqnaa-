import { EmailProviderId } from '../../../config';

export type EmailErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'DOMAIN_UNVERIFIED'
  | 'SANDBOX_REJECTED'
  | 'INVALID_RECIPIENT'
  | 'SUPPRESSED_RECIPIENT'
  | 'VALIDATION_ERROR'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'PROVIDER_UNAVAILABLE'
  | 'AMBIGUOUS_TIMEOUT'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'CIRCUIT_OPEN'
  | 'UNKNOWN_ERROR';

export interface EmailErrorClassification {
  code: EmailErrorCode;
  retryableSameProvider: boolean;
  failoverEligible: boolean;
  ambiguous: boolean;
  permanentGlobal: boolean;
  permanentOnProvider: boolean;
  statusCode?: number;
  retryAfterMs?: number;
}

export interface EmailAttachmentPayload {
  filename: string;
  content: Buffer | string;
  contentType?: string;
  cid?: string;
  contentDisposition?: 'inline' | 'attachment';
}

export interface EmailSendPayload {
  to: string;
  fromEmail: string;
  fromName: string;
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  correlationId?: string;
  category?: string;
  priority?: string;
  templateKey?: string;
  recipientType?: string;
  recipientId?: string;
  notificationId?: string;
  tags?: Record<string, string>;
  headers?: Record<string, string>;
  attachments?: EmailAttachmentPayload[];
}

export interface EmailAdapterSendResult {
  success: boolean;
  provider: EmailProviderId;
  transport: 'REST_API' | 'AWS_SDK' | 'SMTP' | 'SANDBOX';
  messageId?: string;
  idempotencyKey: string;
  error?: string;
  classification?: EmailErrorClassification;
  latencyMs: number;
  rawStatus?: string;
}

export interface ProviderIdentityHealth {
  provider: EmailProviderId;
  configured: boolean;
  healthy: boolean;
  fromEmail: string;
  domain: string;
  domainVerified: boolean | null;
  sandboxMode: boolean | null;
  productionAccessEnabled: boolean | null;
  quota?: {
    max24HourSend?: number;
    maxSendRate?: number;
    sentLast24Hours?: number;
  };
  details?: string;
  checkedAt: string;
}

export interface DeliveryReconciliationResult {
  found: boolean;
  acceptedByProvider: boolean | null;
  delivered?: boolean;
  bounced?: boolean;
  complained?: boolean;
  status?: string;
  messageId?: string;
  details?: string;
}

export interface EmailAdapter {
  readonly providerId: EmailProviderId;
  isConfigured(): boolean;
  send(payload: EmailSendPayload, options?: { timeoutMs?: number }): Promise<EmailAdapterSendResult>;
  sendBatch?(payloads: EmailSendPayload[], options?: { timeoutMs?: number }): Promise<EmailAdapterSendResult[]>;
  verifyIdentityAndHealth?(): Promise<ProviderIdentityHealth>;
  reconcileDelivery?(params: { messageId?: string; idempotencyKey: string }): Promise<DeliveryReconciliationResult>;
}

/**
 * Strips CR/LF characters from header values and display names to prevent header injection.
 */
export function sanitizeEmailHeaderValue(value: string): string {
  return String(value || '').replace(/[\r\n\0]+/g, ' ').trim();
}

export function formatFromHeader(fromName: string, fromEmail: string): string {
  const safeEmail = sanitizeEmailHeaderValue(fromEmail);
  const safeName = sanitizeEmailHeaderValue(fromName).replace(/"/g, "'");
  return safeName ? `"${safeName}" <${safeEmail}>` : safeEmail;
}

export function sanitizeProviderTag(value: string, fallback = 'default'): string {
  const cleaned = String(value || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 128);
  return cleaned || fallback;
}

export function isTimeoutOrSocketDropError(err: any): boolean {
  if (!err) return false;
  const name = String(err.name || '');
  const code = String(err.code || err.cause?.code || '');
  const msg = String(err.message || '').toLowerCase();

  return (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    code === 'UND_ERR_SOCKET' ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('aborted') ||
    msg.includes('socket hang up')
  );
}

export function isPreRequestNetworkError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || err.cause?.code || '');
  const msg = String(err.message || '').toLowerCase();
  return (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    msg.includes('enotfound') ||
    msg.includes('econnrefused') ||
    msg.includes('connect etimedout')
  );
}

export function sanitizeErrorMessage(raw: unknown): string {
  return String((raw as any)?.message || raw || 'Unknown email provider error')
    .replace(/(bearer|token|key|secret|password|authorization|re_[a-z0-9_]+|akia[a-z0-9]+)([=:\s]+[^\s,;]+)?/gi, (m, prefix) => `${prefix}=[REDACTED]`)
    .slice(0, 500);
}

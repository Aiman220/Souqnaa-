import crypto from 'crypto';
import { SmsProviderId } from '../../../config';

export {
  isPreRequestNetworkError,
  isTimeoutOrSocketDropError,
} from './email-adapter.types';

export type YemenCarrier =
  | 'YEMEN_MOBILE'
  | 'SABAFON'
  | 'YOU'
  | 'Y_TELECOM'
  | 'UNKNOWN'
  | 'OTHER';

export type SmsAppSource = 'CUSTOMER' | 'SELLER' | 'ADMIN';
export type SmsCarrierAttributionSource = 'UNKNOWN' | 'PROVIDER_DLR' | 'MNP_VERIFIED';

export type SmsErrorCategory =
  | 'NONE'
  | 'PROVIDER_OUTAGE'
  | 'PROVIDER_REJECTED'
  | 'CARRIER_FAILURE'
  | 'INVALID_NUMBER'
  | 'RATE_LIMITED'
  | 'BUDGET_BLOCKED'
  | 'TIMEOUT'
  | 'WEBHOOK_ERROR'
  | 'UNKNOWN_ERROR';

export function mapSmsErrorToCategory(errorCode?: string | null): SmsErrorCategory {
  switch (String(errorCode || '').toUpperCase()) {
    case '':
    case 'NONE':
      return 'NONE';
    case 'PROVIDER_UNAVAILABLE':
    case 'PROVIDER_NOT_CONFIGURED':
    case 'CIRCUIT_OPEN':
      return 'PROVIDER_OUTAGE';
    case 'INVALID_CREDENTIALS':
    case 'SENDER_UNAPPROVED':
    case 'INSUFFICIENT_BALANCE':
    case 'PROVIDER_REJECTED':
    case 'OTP_ONLY_POLICY_VIOLATION':
    case 'DESTINATION_UNSUPPORTED':
      return 'PROVIDER_REJECTED';
    case 'DELIVERY_FAILED':
    case 'UNDELIVERED':
      return 'CARRIER_FAILURE';
    case 'INVALID_RECIPIENT':
      return 'INVALID_NUMBER';
    case 'RATE_LIMITED':
    case 'DAILY_LIMIT_EXCEEDED':
      return 'RATE_LIMITED';
    case 'BUDGET_BLOCKED':
      return 'BUDGET_BLOCKED';
    case 'AMBIGUOUS_TIMEOUT':
    case 'UNKNOWN_STATUS':
    case 'PENDING_DELIVERY':
      return 'TIMEOUT';
    default:
      return 'UNKNOWN_ERROR';
  }
}

export type SmsDeliveryState =
  | 'PENDING'
  | 'ACCEPTED'
  | 'SENT'
  | 'DELIVERED'
  | 'UNKNOWN'
  | 'REJECTED'
  | 'FAILED'
  | 'UNDELIVERED';

export type SmsErrorCode =
  | 'PROVIDER_NOT_CONFIGURED'
  | 'INVALID_CREDENTIALS'
  | 'INVALID_RECIPIENT'
  | 'DESTINATION_UNSUPPORTED'
  | 'SENDER_UNAPPROVED'
  | 'INSUFFICIENT_BALANCE'
  | 'RATE_LIMITED'
  | 'PROVIDER_REJECTED'
  | 'PROVIDER_UNAVAILABLE'
  | 'DELIVERY_FAILED'
  | 'UNKNOWN_STATUS'
  | 'PENDING_DELIVERY'
  | 'AMBIGUOUS_TIMEOUT'
  | 'CIRCUIT_OPEN'
  | 'OTP_ONLY_POLICY_VIOLATION'
  | 'UNKNOWN_ERROR';

export interface SmsErrorClassification {
  code: SmsErrorCode;
  confirmedRejection: boolean;
  apiOutage: boolean;
  definitiveDeliveryFailure: boolean;
  unknownOrPending: boolean;
  failoverEligible: boolean;
  retryableSameProvider: boolean;
  permanentGlobal: boolean;
  statusCode?: number;
  retryAfterMs?: number;
  providerRawCode?: string | number;
}

export interface SmsSendPayload {
  to: string;
  toNoPlus: string;
  toNational: string;
  body: string;
  purpose: 'OTP' | 'ACCOUNT_VERIFICATION' | 'ORDER_UPDATE' | 'MARKETING';
  challengeId?: string;
  idempotencyKey: string;
  correlationId?: string;
  carrier: YemenCarrier;
  locale?: 'ar' | 'en';
  otpCode?: string;
}

export interface SmsAdapterSendResult {
  success: boolean;
  accepted: boolean | null;
  deliveryState: SmsDeliveryState;
  provider: SmsProviderId;
  messageId?: string;
  idempotencyKey: string;
  challengeId?: string;
  carrier: YemenCarrier;
  segments: number;
  costAmount?: number;
  costCurrency?: string;
  latencyMs: number;
  rawStatus?: string;
  error?: string;
  classification?: SmsErrorClassification;
}

export interface SmsDeliveryStatusQueryResult {
  found: boolean;
  deliveryState: SmsDeliveryState;
  providerAccepted: boolean | null;
  messageId?: string;
  rawStatus?: string;
  errorCode?: string;
  errorMessage?: string;
  costAmount?: number;
  costCurrency?: string;
  segments?: number;
}

export interface SmsWebhookVerificationResult {
  valid: boolean;
  reason?: string;
}

export interface SmsProviderAdapter {
  readonly providerId: SmsProviderId;
  isConfigured(): boolean;
  sendOtp(payload: SmsSendPayload, options?: { timeoutMs?: number }): Promise<SmsAdapterSendResult>;
  queryDeliveryStatus?(messageId: string): Promise<SmsDeliveryStatusQueryResult>;
  verifyWebhookSignature?(params: {
    url?: string;
    rawBody: string | Buffer;
    headers: Record<string, string | string[] | undefined>;
    bodyParams?: Record<string, any>;
  }): SmsWebhookVerificationResult;
}

export function normalizeYemenPhone(phone: string): {
  e164: string;
  internationalNoPlus: string;
  national: string;
} {
  let clean = String(phone || '').trim().replace(/[^\d+]/g, '');
  if (clean.startsWith('00967')) {
    clean = `+967${clean.slice(5)}`;
  } else if (clean.startsWith('967') && clean.length > 9) {
    clean = `+${clean}`;
  } else if (clean.startsWith('0')) {
    clean = `+967${clean.slice(1)}`;
  } else if (clean.startsWith('+967')) {
    // Already E.164 Yemen
  } else if (clean.startsWith('+')) {
    // Non-Yemen E.164
  } else {
    clean = `+967${clean}`;
  }

  const national = clean.startsWith('+967') ? clean.slice(4) : clean.replace(/^\+/, '');
  const internationalNoPlus = clean.replace(/^\+/, '');
  return {
    e164: clean,
    internationalNoPlus,
    national,
  };
}

export function isValidYemenMobileE164(phone: string): boolean {
  const { e164 } = normalizeYemenPhone(phone);
  return /^\+967(70|71|73|77|78)\d{7}$/.test(e164);
}

export function normalizeVerifiedYemenCarrier(raw?: string | null): YemenCarrier | null {
  const val = String(raw || '').toUpperCase().trim().replace(/[\s-]+/g, '_');
  if (!val) return null;
  if (val === 'YEMEN_MOBILE' || val === 'YEMENMOBILE' || val === '42103') return 'YEMEN_MOBILE';
  if (val === 'SABAFON' || val === 'SABA_FON' || val === '42101') return 'SABAFON';
  if (val === 'YOU' || val === 'MTN' || val === 'MTN_YEMEN' || val === '42102') return 'YOU';
  if (val === 'Y' || val === 'Y_TELECOM' || val === 'YTELECOM' || val === '42104') return 'Y_TELECOM';
  return null;
}

/**
 * Resolves authoritative carrier attribution without guessing from phone prefixes.
 * Due to number portability and unreliable prefix mapping, unverified attributions always
 * resolve to `UNKNOWN`.
 */
export function resolveCarrierAttribution(params?: {
  verifiedCarrier?: string | null;
  attributionSource?: SmsCarrierAttributionSource | null;
}): { carrier: YemenCarrier; attributionSource: SmsCarrierAttributionSource } {
  const source = params?.attributionSource || 'UNKNOWN';
  if (source === 'PROVIDER_DLR' || source === 'MNP_VERIFIED') {
    const normalized = normalizeVerifiedYemenCarrier(params?.verifiedCarrier);
    if (normalized) {
      return { carrier: normalized, attributionSource: source };
    }
  }
  return { carrier: 'UNKNOWN', attributionSource: 'UNKNOWN' };
}

/**
 * @deprecated Never infer carrier identity from a phone prefix in analytics or billing
 * because MNP / number portability makes prefix inference unreliable. Use `resolveCarrierAttribution`.
 * Returns `'UNKNOWN'` unless explicit verified attribution is passed, or legacy prefix formatting check via `classifyPhonePrefixFormat`.
 */
export function detectYemenCarrier(_phone: string): YemenCarrier {
  return 'UNKNOWN';
}

export function classifyYemenPrefixHint(phone: string): YemenCarrier {
  const { e164 } = normalizeYemenPhone(phone);
  const match = /^\+967(70|71|73|77|78)\d{7}$/.exec(e164);
  if (!match) return 'UNKNOWN';
  const prefix = match[1];
  if (prefix === '77' || prefix === '78') return 'YEMEN_MOBILE';
  if (prefix === '71') return 'SABAFON';
  if (prefix === '73') return 'YOU';
  if (prefix === '70') return 'Y_TELECOM';
  return 'UNKNOWN';
}

export function estimateSmsSegmentDetails(text: string): {
  encoding: 'GSM7' | 'UCS2';
  charCount: number;
  maxPerSegment: number;
  segments: number;
} {
  const body = String(text || '');
  const isGsm7 = /^[\x00-\x7F£¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/.test(
    body
  );
  const segments = estimateSmsSegments(body);
  return {
    encoding: isGsm7 ? 'GSM7' : 'UCS2',
    charCount: body.length,
    maxPerSegment: isGsm7 ? (segments === 1 ? 160 : 153) : (segments === 1 ? 70 : 67),
    segments,
  };
}

export function maskPhone(phone: string): string {
  const clean = String(phone || '').trim();
  if (!clean) return '***';
  return clean.replace(/\d(?=\d{3})/g, '*');
}

export function hashPhone(phone: string): string {
  const { e164 } = normalizeYemenPhone(phone);
  return crypto.createHash('sha256').update(e164).digest('hex');
}

/**
 * Estimates SMS segment count using GSM-7 (160/153) vs UCS-2/Unicode (70/67 for Arabic).
 */
export function estimateSmsSegments(text: string): number {
  const body = String(text || '');
  if (!body.length) return 1;
  const isGsm7 = /^[\x00-\x7F£¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/.test(
    body
  );
  if (isGsm7) {
    return body.length <= 160 ? 1 : Math.ceil(body.length / 153);
  }
  return body.length <= 70 ? 1 : Math.ceil(body.length / 67);
}

/**
 * Strips secrets, credentials, Authorization headers, and OTP digit codes from logs/errors.
 */
export function sanitizeSmsError(raw: unknown, otpCode?: string): string {
  let msg = String((raw as any)?.message || raw || 'SMS provider error');
  if (otpCode && otpCode.length >= 4) {
    msg = msg.split(otpCode).join('[REDACTED_OTP]');
  }
  msg = msg.replace(
    /(bearer|basic|token|key|secret|password|auth|authorization|sid)([=:\s]+[^\s,;]+)/gi,
    (_m, prefix) => `${prefix}=[REDACTED]`
  );
  msg = msg.replace(/\b\d{6}\b/g, '******');
  return msg.slice(0, 500);
}

export function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  headerName: string
): string {
  const lower = headerName.toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? String(v[0] || '') : String(v || '');
    }
  }
  return '';
}

export function extractDotPath(obj: any, dotPath: string): unknown {
  if (!obj || !dotPath) return undefined;
  const parts = dotPath.split('.').map((p) => p.trim()).filter(Boolean);
  let cur: any = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

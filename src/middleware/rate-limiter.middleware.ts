import type { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { ResponseUtil } from '../utils/response.util';
import { config, resolveSmsConfig } from '../config';
import {
  extractAuthAccountKey,
  hashClientIp,
  isLoopbackIp,
  resolveClientIp,
} from '../utils/client-ip.util';
import { createSharedRateLimitStore } from './rate-limit-store';

export { resolveClientIp, createSharedRateLimitStore };

function shouldSkipRateLimit(req: Request): boolean {
  if (config.env === 'development') return true;
  if (process.env.RATE_LIMIT_ENFORCE_LOOPBACK === 'true') return false;
  return isLoopbackIp(resolveClientIp(req));
}

function userOrIpKey(req: Request): string {
  const userId = (req as any).user?.userId;
  if (userId) return `u:${userId}`;
  return `ip:${hashClientIp(resolveClientIp(req))}`;
}

function ipKey(req: Request): string {
  return `ip:${hashClientIp(resolveClientIp(req))}`;
}

function getRetryAfterSeconds(req: Request, fallbackWindowMs: number): number {
  const resetTime = (req as any).rateLimit?.resetTime as Date | undefined;
  if (resetTime instanceof Date && Number.isFinite(resetTime.getTime())) {
    const remaining = Math.ceil((resetTime.getTime() - Date.now()) / 1000);
    if (remaining > 0) return remaining;
  }
  return Math.max(1, Math.ceil(fallbackWindowMs / 1000));
}

export function sendRateLimitResponse(
  req: Request,
  res: Response,
  options: {
    code: string;
    ar: string;
    en: string;
    fallbackWindowMs: number;
  }
): void {
  const retryAfterSeconds = getRetryAfterSeconds(req, options.fallbackWindowMs);
  res.setHeader('Retry-After', String(retryAfterSeconds));

  const acceptLang = String(req.headers?.['accept-language'] || '').toLowerCase();
  const isEnglish = acceptLang.includes('en') && !acceptLang.startsWith('ar');
  const arMessage = options.ar.replace('{seconds}', String(retryAfterSeconds));
  const enMessage = options.en.replace('{seconds}', String(retryAfterSeconds));

  ResponseUtil.error(res, isEnglish ? enMessage : arMessage, 429, undefined, {
    code: options.code,
    localizedMessage: {
      ar: arMessage,
      en: enMessage,
    },
    details: {
      retryAfterSeconds,
    },
  });
}

const COMMON_VALIDATE = {
  xForwardedForHeader: false,
} as const;

const globalWindowMs = (config.rateLimits.globalWindowSeconds || 900) * 1000;
export const globalLimiter = rateLimit({
  windowMs: globalWindowMs,
  max: config.env === 'development' ? 100000 : (config.rateLimits.globalMax || 5000),
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'global', windowMs: globalWindowMs, pgFallback: false }),
  keyGenerator: ipKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'RATE_LIMITED',
      ar: 'تم إرسال طلبات كثيرة خلال فترة قصيرة. يرجى الانتظار {seconds} ثانية ثم المحاولة مجدداً.',
      en: 'Too many requests from your network. Please wait {seconds} seconds and try again.',
      fallbackWindowMs: globalWindowMs,
    });
  },
});

const authWindowMs = (config.rateLimits.authWindowSeconds || 600) * 1000;
/**
 * IP-based auth limiter tuned for shared mobile carrier NATs (e.g. Yemen Mobile, Sabafon, YOU).
 * Strict per-account protection is enforced by `authAccountLimiter` and `AdminSessionService`.
 */
export const authLimiter = rateLimit({
  windowMs: authWindowMs,
  max: config.env === 'development' ? 10000 : (config.rateLimits.authIpMax || 60),
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'auth_ip', windowMs: authWindowMs, pgFallback: true }),
  keyGenerator: ipKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'AUTH_IP_RATE_LIMITED',
      ar: 'تم رصد محاولات مصادقة كثيرة من شبكتك. يرجى الانتظار {seconds} ثانية ثم المحاولة مجدداً.',
      en: 'Too many authentication attempts from your network. Please wait {seconds} seconds and try again.',
      fallbackWindowMs: authWindowMs,
    });
  },
});

/**
 * Per-account auth limiter (email/phone) so abusive attempts against one account
 * never lock out legitimate users sharing the same mobile carrier IP.
 */
export const authAccountLimiter = rateLimit({
  windowMs: authWindowMs,
  max: config.env === 'development' ? 10000 : (config.rateLimits.authAccountMax || 15),
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'auth_acct', windowMs: authWindowMs, pgFallback: true }),
  keyGenerator: (req) => {
    const acctKey = extractAuthAccountKey(req);
    return acctKey ? `acct:${acctKey}` : ipKey(req);
  },
  skip: (req) => shouldSkipRateLimit(req) || !extractAuthAccountKey(req),
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'AUTH_ACCOUNT_RATE_LIMITED',
      ar: 'تم تجاوز عدد محاولات تسجيل الدخول لهذا الحساب. يرجى الانتظار {seconds} ثانية ثم المحاولة.',
      en: 'Too many authentication attempts for this account. Please wait {seconds} seconds and try again.',
      fallbackWindowMs: authWindowMs,
    });
  },
});

const otpSendWindowMs = resolveSmsConfig().otp.rateLimits.perIpWindowSeconds * 1000;
/**
 * OTP SEND IP limiter (separate from OTP verify!).
 * Uses dynamic `resolveSmsConfig()` max so admin SMS configuration changes take effect immediately.
 * Marks `req._otpIpLimitChecked = true` so `OtpService.enforceRateLimits` does not double-count the same IP hit.
 */
export const otpLimiter = rateLimit({
  windowMs: otpSendWindowMs,
  max: () => (config.env === 'development' ? 10000 : resolveSmsConfig().otp.rateLimits.perIpMaxRequests),
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'otp_send_ip', windowMs: otpSendWindowMs, pgFallback: true }),
  keyGenerator: ipKey,
  skip: (req) => {
    const skip = shouldSkipRateLimit(req);
    if (!skip) {
      (req as any)._otpIpLimitChecked = true;
    }
    return skip;
  },
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'OTP_IP_RATE_LIMITED',
      ar: 'تم تجاوز الحد المسموح لطلبات رمز التحقق من شبكتك. يرجى الانتظار {seconds} ثانية ثم المحاولة مجدداً.',
      en: 'Too many OTP requests from your network. Please wait {seconds} seconds and try again.',
      fallbackWindowMs: resolveSmsConfig().otp.rateLimits.perIpWindowSeconds * 1000,
    });
  },
});

const otpVerifyWindowMs = (config.rateLimits.otpVerifyWindowSeconds || 900) * 1000;
/**
 * OTP VERIFY IP limiter — intentionally isolated from `otpLimiter` so users
 * submitting verification codes do not exhaust OTP-send capacity on shared IPs.
 */
export const otpVerifyIpLimiter = rateLimit({
  windowMs: otpVerifyWindowMs,
  max: config.env === 'development' ? 10000 : (config.rateLimits.otpVerifyIpMax || 80),
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'otp_verify_ip', windowMs: otpVerifyWindowMs, pgFallback: true }),
  keyGenerator: ipKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'OTP_VERIFY_IP_RATE_LIMITED',
      ar: 'تم تجاوز عدد محاولات التحقق من شبكتك. يرجى الانتظار {seconds} ثانية ثم المحاولة مجدداً.',
      en: 'Too many OTP verification attempts from your network. Please wait {seconds} seconds and try again.',
      fallbackWindowMs: otpVerifyWindowMs,
    });
  },
});

/**
 * OTP VERIFY per-target limiter (phone/email) paired with per-challenge `maxAttempts`.
 */
export const otpVerifyTargetLimiter = rateLimit({
  windowMs: otpVerifyWindowMs,
  max: config.env === 'development' ? 10000 : (config.rateLimits.otpVerifyTargetMax || 15),
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'otp_verify_target', windowMs: otpVerifyWindowMs, pgFallback: true }),
  keyGenerator: (req) => {
    const acctKey = extractAuthAccountKey(req);
    return acctKey ? `target:${acctKey}` : ipKey(req);
  },
  skip: (req) => shouldSkipRateLimit(req) || !extractAuthAccountKey(req),
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'OTP_VERIFY_RATE_LIMITED',
      ar: 'تم تجاوز الحد المسموح لمحاولات التحقق لهذا الرقم أو البريد. يرجى الانتظار {seconds} ثانية.',
      en: 'Too many OTP verification attempts for this destination. Please wait {seconds} seconds.',
      fallbackWindowMs: otpVerifyWindowMs,
    });
  },
});

/** File upload: Generous limit per authenticated user/seller (300 uploads per 10 minutes). */
export const uploadFileLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: config.env === 'development' ? 10000 : (config.rateLimits.uploadFilesPer10Min || 300),
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'upload_file', windowMs: 10 * 60 * 1000, pgFallback: false }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    const max = config.rateLimits.uploadFilesPer10Min || 300;
    sendRateLimitResponse(req, res, {
      code: 'UPLOAD_RATE_LIMITED',
      ar: `تم بلوغ حد رفع الملفات (${max} ملف كل 10 دقائق). يرجى الانتظار {seconds} ثانية.`,
      en: `Upload limit reached. Maximum ${max} file uploads per 10 minutes. Retry in {seconds} seconds.`,
      fallbackWindowMs: 10 * 60 * 1000,
    });
  },
});

/** Upload-by-URL (remote fetch): 120 per 10 minutes per user. */
export const uploadByUrlLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: config.env === 'development' ? 10000 : (config.rateLimits.uploadUrlsPer10Min || 120),
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'upload_url', windowMs: 10 * 60 * 1000, pgFallback: false }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    const max = config.rateLimits.uploadUrlsPer10Min || 120;
    sendRateLimitResponse(req, res, {
      code: 'UPLOAD_URL_RATE_LIMITED',
      ar: `تم بلوغ حد الاستيراد عبر الرابط (${max} طلب كل 10 دقائق). يرجى الانتظار {seconds} ثانية.`,
      en: `Remote URL import limit reached. Maximum ${max} URL imports per 10 minutes. Retry in {seconds} seconds.`,
      fallbackWindowMs: 10 * 60 * 1000,
    });
  },
});

export const chatLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: config.env === 'development' ? 2000 : 120,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'chat', windowMs: 60 * 1000, pgFallback: false }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'CHAT_RATE_LIMITED',
      ar: 'تم إرسال طلبات محادثة كثيرة. يرجى الانتظار {seconds} ثانية.',
      en: 'Too many chat requests. Please wait {seconds} seconds.',
      fallbackWindowMs: 60 * 1000,
    });
  },
});

export const chatMessageLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: config.env === 'development' ? 2000 : config.rateLimits.chatMessagesPerMinute,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'chat_msg', windowMs: 60 * 1000, pgFallback: false }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'CHAT_MESSAGE_RATE_LIMITED',
      ar: `تم تجاوز حد إرسال الرسائل (${config.rateLimits.chatMessagesPerMinute} رسالة/دقيقة). يرجى الانتظار {seconds} ثانية.`,
      en: `Message rate limit exceeded. Maximum ${config.rateLimits.chatMessagesPerMinute} messages per minute. Retry in {seconds} seconds.`,
      fallbackWindowMs: 60 * 1000,
    });
  },
});

export const conversationCreationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env === 'development' ? 1000 : config.rateLimits.conversationsPerHour,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'chat_conv', windowMs: 60 * 60 * 1000, pgFallback: false }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'CHAT_CONVERSATION_RATE_LIMITED',
      ar: `تم بلوغ حد إنشاء المحادثات (${config.rateLimits.conversationsPerHour}/ساعة). يرجى الانتظار {seconds} ثانية.`,
      en: `Conversation creation limit reached. Maximum ${config.rateLimits.conversationsPerHour} per hour. Retry in {seconds} seconds.`,
      fallbackWindowMs: 60 * 60 * 1000,
    });
  },
});

export const chatUploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env === 'development' ? 1000 : config.rateLimits.uploadsPerHour,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'chat_upload', windowMs: 60 * 60 * 1000, pgFallback: false }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'CHAT_UPLOAD_RATE_LIMITED',
      ar: `تم بلوغ حد رفع المرفقات (${config.rateLimits.uploadsPerHour}/ساعة). يرجى الانتظار {seconds} ثانية.`,
      en: `Upload limit reached. Maximum ${config.rateLimits.uploadsPerHour} file uploads per hour. Retry in {seconds} seconds.`,
      fallbackWindowMs: 60 * 60 * 1000,
    });
  },
});

export const chatReportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: config.env === 'development' ? 1000 : config.rateLimits.reportsPerHour,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'chat_report', windowMs: 60 * 60 * 1000, pgFallback: true }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'CHAT_REPORT_RATE_LIMITED',
      ar: `تم بلوغ حد الإبلاغات (${config.rateLimits.reportsPerHour}/ساعة). يرجى الانتظار {seconds} ثانية.`,
      en: `Report limit reached. Maximum ${config.rateLimits.reportsPerHour} reports per hour. Retry in {seconds} seconds.`,
      fallbackWindowMs: 60 * 60 * 1000,
    });
  },
});

/** Anti-abuse: 30 follow/unfollow actions per minute per authenticated user. */
export const followLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: config.env === 'development' ? 10000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'follow', windowMs: 60 * 1000, pgFallback: false }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'FOLLOW_RATE_LIMITED',
      ar: 'تم تجاوز حد إجراءات المتابعة (30/دقيقة). يرجى الانتظار {seconds} ثانية.',
      en: 'Too many follow/unfollow actions. Maximum 30 per minute. Retry in {seconds} seconds.',
      fallbackWindowMs: 60 * 1000,
    });
  },
});

/** Public storefront pages: 200 requests per minute per IP. */
export const storefrontLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: config.env === 'development' ? 10000 : 200,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'storefront', windowMs: 60 * 1000, pgFallback: false }),
  keyGenerator: ipKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'STOREFRONT_RATE_LIMITED',
      ar: 'تم إرسال طلبات كثيرة لتصفح المتجر. يرجى الانتظار {seconds} ثانية.',
      en: 'Too many storefront requests. Please wait {seconds} seconds.',
      fallbackWindowMs: 60 * 1000,
    });
  },
});

/** Search & Autocomplete: 90 requests per minute per IP (§22, §25). */
export const searchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: config.env === 'development' ? 10000 : 90,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'search', windowMs: 60 * 1000, pgFallback: false }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'SEARCH_RATE_LIMITED',
      ar: 'تم تجاوز حد طلبات البحث مؤقتاً. يرجى الانتظار {seconds} ثانية.',
      en: 'Search rate limit exceeded. Please wait {seconds} seconds before searching again.',
      fallbackWindowMs: 60 * 1000,
    });
  },
});

/** Checkout & Order Creation: 30 requests per minute per authenticated user/IP (§18, §25). */
export const checkoutLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: config.env === 'development' ? 10000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'checkout', windowMs: 60 * 1000, pgFallback: true }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'CHECKOUT_RATE_LIMITED',
      ar: 'تم بلوغ حد إنشاء الطلبات مؤقتاً. يرجى الانتظار {seconds} ثانية.',
      en: 'Order creation limit reached. Please wait {seconds} seconds before placing another order.',
      fallbackWindowMs: 60 * 1000,
    });
  },
});

/** Flash Sale & High-Concurrency Reservations: 40 requests per minute (§17, §25, §44). */
export const flashSaleLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: config.env === 'development' ? 10000 : 40,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'flash_sale', windowMs: 60 * 1000, pgFallback: true }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'FLASH_SALE_RATE_LIMITED',
      ar: 'تم تجاوز حد حجوزات العروض الخاطفة. يرجى الانتظار {seconds} ثانية.',
      en: 'Flash sale reservation limit exceeded. Please wait {seconds} seconds.',
      fallbackWindowMs: 60 * 1000,
    });
  },
});

/** Financial Transactions & Wallet Operations: 20 requests per minute (§19, §25, §26). */
export const financialLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: config.env === 'development' ? 10000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'financial', windowMs: 60 * 1000, pgFallback: true }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'FINANCIAL_RATE_LIMITED',
      ar: 'تم بلوغ حد العمليات المالية مؤقتاً. يرجى الانتظار {seconds} ثانية.',
      en: 'Financial mutation rate limit reached. Please wait {seconds} seconds.',
      fallbackWindowMs: 60 * 1000,
    });
  },
});

/** Public App Lifecycle Telemetry Events: 30 requests per minute per IP. */
export const appTelemetryLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: config.env === 'development' ? 10000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  validate: COMMON_VALIDATE,
  store: createSharedRateLimitStore({ prefix: 'app-telemetry', windowMs: 60 * 1000, pgFallback: true }),
  keyGenerator: userOrIpKey,
  skip: shouldSkipRateLimit,
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'APP_TELEMETRY_RATE_LIMITED',
      ar: 'تم تجاوز الحد المسموح به لإرسال أحداث التطبيق. يرجى المحاولة بعد {seconds} ثانية.',
      en: 'App telemetry rate limit exceeded. Please retry in {seconds} seconds.',
      fallbackWindowMs: 60 * 1000,
    });
  },
});

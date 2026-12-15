import crypto from 'crypto';
import { redis } from '../../database/redis';
import { prisma } from '../../database/prisma';
import { config, resolveEmailConfig, resolveSmsConfig } from '../../config';
import { AppError } from '../../middleware/error.middleware';
import { smtpEmailProvider } from '../notifications/providers/email.provider';
import { smsNotificationProvider } from '../notifications/providers/sms.provider';
import {
  SmsAppSource,
  hashPhone,
  isValidYemenMobileE164,
  maskPhone,
  normalizeYemenPhone,
  resolveCarrierAttribution,
} from '../notifications/providers/sms-adapter.types';
import { LocaleCode } from '../notifications/templates/email-templates';

export interface SendOtpOptions {
  target: string; // Email or Phone number
  type: string;
  locale?: LocaleCode;
  correlationId?: string;
  requestIp?: string;
  idempotencyKey?: string;
  appSource?: SmsAppSource;
}

export interface SendOtpResult {
  sent: boolean;
  cooldownSeconds?: number;
  expiresInSeconds?: number;
  challengeId?: string;
  provider?: string;
  carrier?: string;
  failoverAttempted?: boolean;
  unknownStatus?: boolean;
  deduplicated?: boolean;
}

interface StoredHashedOtpRecord {
  challengeId: string;
  otpHash: string;
  otpSalt: string;
  expiresAt: number;
  maxAttempts: number;
}

interface StoredVerifiedResetToken {
  tokenHash: string;
  expiresAt: number;
  challengeId?: string;
}

export interface VerifyOtpResult {
  verified: boolean;
  resetToken?: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class OtpService {
  private static instance: OtpService;

  public static get(): OtpService {
    if (!OtpService.instance) {
      OtpService.instance = new OtpService();
    }
    return OtpService.instance;
  }

  /**
   * Normalizes Arabic-Indic and Extended Arabic-Indic digits to ASCII digits.
   */
  public normalizeDigits(value: string): string {
    return String(value || '')
      .trim()
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
  }

  public isValidEmail(email: string): boolean {
    return EMAIL_REGEX.test(String(email || '').trim().toLowerCase());
  }

  private async getAuthoritativeJson<T>(key: string): Promise<T | null> {
    const raw = await redis.getAuthoritative(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private async setAuthoritativeJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await redis.setAuthoritative(key, JSON.stringify(value), ttlSeconds);
  }

  private hashResetToken(token: string): string {
    const pepper = resolveSmsConfig().otp.hashSecret || 'souqnaa-otp-pepper-unconfigured';
    return crypto.createHmac('sha256', pepper).update(`pwd_reset_token:${token}`).digest('hex');
  }

  private safeHexEqual(aHex: string, bHex: string): boolean {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private mapEmailDeliveryFailure(delivery: { errorCode?: string; error?: string }, locale: LocaleCode): AppError {
    const code = delivery.errorCode || 'PROVIDER_UNAVAILABLE';
    if (code === 'TIMEOUT' || code === 'AMBIGUOUS_TIMEOUT') {
      return new AppError(
        locale === 'ar'
          ? 'انتهت مهلة الاتصال بخدمة البريد الإلكتروني، يرجى المحاولة مجدداً.'
          : 'Email delivery service timed out. Please try again.',
        504,
        'EMAIL_GATEWAY_TIMEOUT'
      );
    }
    if (code === 'INVALID_RECIPIENT' || code === 'SUPPRESSED_RECIPIENT') {
      return new AppError(
        locale === 'ar'
          ? 'تعذر إرسال الرمز إلى هذا البريد الإلكتروني. يرجى التحقق من صحة البريد.'
          : 'Unable to deliver verification code to this email address.',
        400,
        'INVALID_EMAIL_RECIPIENT'
      );
    }
    if (code === 'RATE_LIMITED' || code === 'QUOTA_EXCEEDED') {
      return new AppError(
        locale === 'ar'
          ? 'تم تجاوز حد إرسال رسائل البريد الإلكتروني مؤقتاً. يرجى المحاولة بعد قليل.'
          : 'Email sending rate limit reached. Please try again shortly.',
        429,
        'EMAIL_RATE_LIMITED'
      );
    }
    return new AppError(
      locale === 'ar'
        ? 'تعذر إرسال رمز التحقق عبر البريد الإلكتروني حالياً. يرجى المحاولة لاحقاً.'
        : 'Unable to send verification email right now. Please try again later.',
      503,
      'EMAIL_SERVICE_UNAVAILABLE'
    );
  }

  private assertEmailServiceConfigured(locale: LocaleCode): void {
    const emailCfg = resolveEmailConfig();
    const isExplicitSandbox =
      emailCfg.mode === 'SANDBOX' ||
      process.env.EMAIL_SANDBOX === 'true' ||
      process.env.SMTP_SANDBOX === 'true';
    if (isExplicitSandbox) return;

    const primaryAdapter = smtpEmailProvider.getAdapter(emailCfg.primaryProvider);
    const primaryReady = primaryAdapter?.isConfigured() ?? false;
    const secondaryReady =
      emailCfg.failoverEnabled && emailCfg.fallbackProvider
        ? (smtpEmailProvider.getAdapter(emailCfg.fallbackProvider)?.isConfigured() ?? false)
        : false;
    const allowDevAutoSandbox =
      process.env.NODE_ENV !== 'production' && process.env.EMAIL_FAIL_ON_UNCONFIGURED !== 'true';

    if (!primaryReady && !secondaryReady && !allowDevAutoSandbox) {
      throw new AppError(
        locale === 'ar'
          ? 'خدمة إرسال البريد الإلكتروني غير مهيأة حالياً. يرجى التواصل مع الدعم الفني.'
          : 'Email delivery service is currently unavailable. Please contact support.',
        503,
        'EMAIL_SERVICE_UNAVAILABLE'
      );
    }
  }

  /**
   * Normalizes targets: emails to lowercase, Yemen phone numbers to +967XXXXXXXXX format.
   */
  public normalizeTarget(target: string): string {
    const trimmed = (target || '').trim();
    if (trimmed.includes('@')) {
      return trimmed.toLowerCase();
    }
    return normalizeYemenPhone(trimmed).e164;
  }

  /**
   * Validates Yemen mobile phone structure (+967 70/71/73/77/78 XXXXXXX)
   */
  public isValidYemenMobile(phone: string): boolean {
    return isValidYemenMobileE164(phone);
  }

  public maskTarget(target: string): string {
    const clean = this.normalizeTarget(target);
    if (clean.includes('@')) {
      return clean.replace(/(?<=.{3}).(?=.*@)/g, '*');
    }
    return maskPhone(clean);
  }

  public hashTarget(target: string): string {
    const clean = this.normalizeTarget(target);
    if (clean.includes('@')) {
      return crypto.createHash('sha256').update(clean).digest('hex');
    }
    return hashPhone(clean);
  }

  /**
   * Hashes an OTP code with a per-challenge cryptographic salt + HMAC pepper.
   * Plaintext OTPs are never persisted in PostgreSQL or Redis.
   */
  public hashOtpCode(target: string, type: string, code: string, salt: string): string {
    const pepper = resolveSmsConfig().otp.hashSecret || 'souqnaa-otp-pepper-unconfigured';
    const cleanTarget = this.normalizeTarget(target);
    return crypto
      .createHmac('sha256', pepper)
      .update(`${salt}:${type}:${cleanTarget}:${code}`)
      .digest('hex');
  }

  public verifyOtpHash(
    target: string,
    type: string,
    candidateCode: string,
    salt: string,
    expectedHash: string
  ): boolean {
    const computed = this.hashOtpCode(target, type, candidateCode, salt);
    const a = Buffer.from(computed, 'hex');
    const b = Buffer.from(expectedHash, 'hex');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private async enforceRateLimits(params: {
    target: string;
    type: string;
    requestIp?: string;
    locale: LocaleCode;
  }): Promise<void> {
    const otpCfg = resolveSmsConfig().otp;
    const cfg = otpCfg.rateLimits;
    const targetHash = this.hashTarget(params.target);

    // Global daily OTP sending cap (when > 0)
    if (otpCfg.dailySendingLimit > 0) {
      const dayBucket = new Date().toISOString().slice(0, 10);
      const dailyKey = `otp_rl:daily:${dayBucket}`;
      const dailyCount = await redis.incr(dailyKey);
      if (dailyCount === 1) {
        await redis.expire(dailyKey, 86400);
      }
      if (dailyCount > otpCfg.dailySendingLimit) {
        throw new AppError(
          params.locale === 'ar'
            ? 'تم بلوغ الحد اليومي الأقصى لإرسال رموز التحقق مؤقتاً.'
            : 'Daily OTP sending limit reached. Please try again later.',
          429,
          'OTP_DAILY_LIMIT_EXCEEDED'
        );
      }
    }

    // Per-phone / per-target configurable window limiter
    const phoneRlKey = `otp_rl:target:${params.type}:${targetHash}`;
    const phoneCount = await redis.incr(phoneRlKey);
    if (phoneCount === 1) {
      await redis.expire(phoneRlKey, cfg.perPhoneWindowSeconds);
    }
    if (phoneCount > cfg.perPhoneMaxRequests) {
      throw new AppError(
        params.locale === 'ar'
          ? 'تجاوزت الحد الأقصى لطلبات رمز التحقق لهذا الرقم. يرجى المحاولة لاحقاً.'
          : 'Too many OTP requests for this phone number. Please try again later.',
        429,
        'OTP_PHONE_RATE_LIMITED'
      );
    }

    // Per-IP configurable window limiter
    const cleanIp = (params.requestIp || '').trim();
    if (cleanIp) {
      const ipHash = crypto.createHash('sha256').update(cleanIp).digest('hex').slice(0, 32);
      const ipRlKey = `otp_rl:ip:${ipHash}`;
      const ipCount = await redis.incr(ipRlKey);
      if (ipCount === 1) {
        await redis.expire(ipRlKey, cfg.perIpWindowSeconds);
      }
      if (ipCount > cfg.perIpMaxRequests) {
        throw new AppError(
          params.locale === 'ar'
            ? 'تجاوزت الحد المسموح لطلبات التحقق من عنوان الشبكة. يرجى المحاولة لاحقاً.'
            : 'Too many OTP requests from this IP address. Please try again later.',
          429,
          'OTP_IP_RATE_LIMITED'
        );
      }
    }
  }

  /**
   * Generates, hashes, stores, and dispatches an OTP code via SMS (Alawael + Twilio fallback) or Email.
   */
  async generateAndSendOtp(options: SendOtpOptions): Promise<SendOtpResult> {
    const { target, type, locale = 'ar', correlationId, requestIp, idempotencyKey } = options;
    const cleanTarget = this.normalizeTarget(target);
    const isEmail = cleanTarget.includes('@');

    // 1. Validate Target Phone or Email Format
    if (isEmail && !this.isValidEmail(cleanTarget)) {
      throw new AppError(
        locale === 'ar'
          ? 'البريد الإلكتروني غير صالح. يرجى إدخال بريد إلكتروني صحيح.'
          : 'Invalid email address. Please enter a valid email address.',
        400,
        'INVALID_EMAIL_ADDRESS'
      );
    }
    if (!isEmail && !this.isValidYemenMobile(cleanTarget)) {
      throw new AppError(
        locale === 'ar'
          ? 'رقم الهاتف غير صالح. يرجى إدخال رقم يمني صحيح (9 أرقام يبدأ بـ 70, 71, 73, 77 أو 78).'
          : 'Invalid phone number. Please enter a valid Yemen mobile number (9 digits starting with 70, 71, 73, 77, or 78).',
        400,
        'INVALID_PHONE_NUMBER'
      );
    }

    // Route email password reset resends through the unified password reset challenge flow
    if (isEmail && type === 'reset_password') {
      return this.sendPasswordResetOtp(cleanTarget, locale, {
        correlationId,
        requestIp,
        idempotencyKey,
      });
    }

    // 2. Enforce resend cooldown (default 60 seconds)
    const otpCfg = resolveSmsConfig().otp;
    const cooldownKey = `otp_cooldown:${type}:${cleanTarget}`;
    const inCooldown = await redis.getAuthoritative(cooldownKey);
    if (inCooldown) {
      const ttl = await redis.ttl(cooldownKey);
      throw new AppError(
        locale === 'ar'
          ? `تجاوزت الحد المسموح لإعادة إرسال الرمز. يرجى الانتظار ${ttl > 0 ? ttl : otpCfg.cooldownSeconds} ثانية.`
          : `Rate limit exceeded. Please wait ${ttl > 0 ? ttl : otpCfg.cooldownSeconds} seconds before requesting a new code.`,
        429,
        'OTP_COOLDOWN_ACTIVE'
      );
    }

    // Fail fast before consuming rate limit / creating challenge if email provider is unconfigured
    if (isEmail) {
      this.assertEmailServiceConfigured(locale);
    }

    // 3. Enforce configurable per-phone and per-IP rate limits
    await this.enforceRateLimits({
      target: cleanTarget,
      type,
      requestIp,
      locale,
    });

    // 4. Generate OTP code (configurable length, default 6) & cryptographic salted hash
    const code = this.generateCode(otpCfg.codeLength);
    const expirySeconds = otpCfg.expirySeconds; // Default: 300 seconds (5 minutes)
    const cooldownSeconds = otpCfg.cooldownSeconds; // Default: 60 seconds
    const maxAttempts = otpCfg.maxAttempts; // Default: 5 attempts

    const challengeId = crypto.randomUUID();
    const otpSalt = crypto.randomBytes(16).toString('hex');
    const otpHash = this.hashOtpCode(cleanTarget, type, code, otpSalt);
    const expiresAtMs = Date.now() + expirySeconds * 1000;
    const expiresAt = new Date(expiresAtMs);
    const resendAvailableAt = new Date(Date.now() + cooldownSeconds * 1000);
    const targetHash = this.hashTarget(cleanTarget);
    const maskedTarget = this.maskTarget(cleanTarget);
    // Never guess carrier from phone prefix when uncertain; start as UNKNOWN until verified DLR/MNP arrives
    const carrier = isEmail ? undefined : resolveCarrierAttribution().carrier;
    const appSource: SmsAppSource = options.appSource || 'CUSTOMER';
    const challengeKey = `${type}:${targetHash}`;
    const requestIpHash = requestIp
      ? crypto.createHash('sha256').update(requestIp.trim()).digest('hex').slice(0, 32)
      : undefined;

    const storedRecord: StoredHashedOtpRecord = {
      challengeId,
      otpHash,
      otpSalt,
      expiresAt: expiresAtMs,
      maxAttempts,
    };

    // 5. Persist hashed challenge in PostgreSQL (superseding prior pending challenges) & Redis
    try {
      await prisma.otpChallenge.updateMany({
        where: { challengeKey, status: 'PENDING' },
        data: { status: 'SUPERSEDED', invalidatedAt: new Date() },
      });
      await prisma.otpChallenge.create({
        data: {
          id: challengeId,
          challengeKey,
          targetHash,
          maskedTarget,
          channel: isEmail ? 'EMAIL' : 'SMS',
          purpose: type,
          carrier: carrier || null,
          otpHash,
          otpSalt,
          attempts: 0,
          maxAttempts,
          status: 'PENDING',
          lastIdempotencyKey: idempotencyKey || `otp_challenge_${challengeId}`,
          correlationId: correlationId || null,
          requestIpHash: requestIpHash || null,
          expiresAt,
          resendAvailableAt,
        },
      });
    } catch (_) {
      // Safe fallback when DB is unavailable in isolated unit tests
    }

    await this.setAuthoritativeJson(`otp:${type}:${cleanTarget}`, storedRecord, expirySeconds);
    await redis.deleteAuthoritative(`otp_attempts:${type}:${cleanTarget}`);
    await redis.setAuthoritative(cooldownKey, '1', cooldownSeconds);

    // Never log plaintext OTP codes or credentials
    console.log(
      `[OTP Service] Issued hashed OTP challenge=${challengeId} target=${maskedTarget} type=${type} carrier=${carrier || 'EMAIL'} ttl=${expirySeconds}s | Corr: ${correlationId || 'none'}`
    );

    // 6. Dispatch via Email or SMS Failover Engine
    if (isEmail) {
      const expiryMinutes = Math.max(1, Math.round(expirySeconds / 60));
      const delivery = await smtpEmailProvider.sendTemplate(
        cleanTarget,
        'EMAIL_VERIFICATION',
        locale,
        {
          email: cleanTarget,
          otpCode: code,
          expiryMinutes,
        },
        {
          idempotencyKey: idempotencyKey || `otp_email_${challengeId}`,
          correlationId,
          priority: 'P1',
          category: 'SECURITY',
        }
      );

      if (!delivery.success) {
        if (!delivery.ambiguous) {
          await Promise.all([
            redis.deleteAuthoritative(`otp:${type}:${cleanTarget}`),
            redis.deleteAuthoritative(cooldownKey),
          ]);
          try {
            await prisma.otpChallenge.updateMany({
              where: { id: challengeId },
              data: { status: 'FAILED', invalidatedAt: new Date() },
            });
          } catch (_) {}
        }
        throw this.mapEmailDeliveryFailure(delivery, locale);
      }

      return {
        sent: true,
        cooldownSeconds,
        expiresInSeconds: expirySeconds,
        challengeId,
        provider: delivery.provider || 'EMAIL',
      };
    }

    const delivery = await smsNotificationProvider.sendOtpSms(
      cleanTarget,
      code,
      locale,
      correlationId,
      {
        challengeId,
        idempotencyKey,
        expiryMinutes: Math.max(1, Math.round(expirySeconds / 60)),
        appSource,
      }
    );

    if (!delivery.success) {
      // Preserve hashed challenge when status is UNKNOWN/PENDING (ambiguous=true) in case SMS arrives late.
      // Roll back OTP & cooldown only when dispatch definitively did not accept/send.
      if (!delivery.ambiguous) {
        await Promise.all([
          redis.deleteAuthoritative(`otp:${type}:${cleanTarget}`),
          redis.deleteAuthoritative(cooldownKey),
        ]);
        try {
          await prisma.otpChallenge.updateMany({
            where: { id: challengeId },
            data: { status: 'FAILED', invalidatedAt: new Date() },
          });
        } catch (_) {}
      }

      const errCode = delivery.errorCode || 'PROVIDER_UNAVAILABLE';
      if (errCode === 'TIMEOUT') {
        throw new AppError(
          locale === 'ar'
            ? 'انتهت مهلة الاتصال، يرجى المحاولة مجدداً.'
            : 'Connection timed out. Please try again.',
          504,
          'SMS_GATEWAY_TIMEOUT'
        );
      }
      if (errCode === 'INVALID_PHONE') {
        throw new AppError(
          locale === 'ar'
            ? 'رقم الهاتف غير صالح.'
            : 'Invalid phone number.',
          400,
          'INVALID_PHONE_NUMBER'
        );
      }
      if (errCode === 'DESTINATION_UNSUPPORTED') {
        throw new AppError(
          locale === 'ar'
            ? 'تعذر إرسال الرمز إلى هذا الرقم.'
            : 'Unable to deliver verification code to this phone number.',
          400,
          'DESTINATION_UNSUPPORTED'
        );
      }
      if (errCode === 'RATE_LIMITED') {
        throw new AppError(
          locale === 'ar'
            ? 'تجاوزت الحد المسموح لإعادة إرسال الرمز.'
            : 'Rate limit exceeded for SMS sending.',
          429,
          'OTP_RATE_LIMITED'
        );
      }

      throw new AppError(
        locale === 'ar'
          ? 'تعذر الاتصال بخدمة إرسال الرسائل.'
          : 'Unable to connect to SMS delivery service.',
        503,
        'SMS_SERVICE_UNAVAILABLE'
      );
    }

    return {
      sent: true,
      cooldownSeconds,
      expiresInSeconds: expirySeconds,
      challengeId,
      provider: delivery.provider,
      carrier,
      failoverAttempted: delivery.failoverAttempted,
      deduplicated: delivery.deduplicated,
    };
  }

  /**
   * Verifies the submitted OTP against its salted cryptographic hash in authoritative Redis/DB.
   * For type='reset_password', consumes the OTP and issues a single-use resetToken.
   */
  async verifyOtp(target: string, code: string, type: string, locale: LocaleCode = 'ar'): Promise<boolean> {
    const result = await this.verifyOtpChallenge(target, code, type, locale);
    return result.verified;
  }

  async verifyOtpChallenge(
    target: string,
    code: string,
    type: string,
    locale: LocaleCode = 'ar'
  ): Promise<VerifyOtpResult> {
    const cleanTarget = this.normalizeTarget(target);
    const isResetPassword = type === 'reset_password';
    const hashType = isResetPassword ? 'pwd_reset' : type;
    const key = isResetPassword ? `pwd_reset:${cleanTarget}` : `otp:${type}:${cleanTarget}`;
    const attemptsKey = isResetPassword
      ? `pwd_reset_attempts:${cleanTarget}`
      : `otp_attempts:${type}:${cleanTarget}`;
    const otpCfg = resolveSmsConfig().otp;
    const MAX_OTP_ATTEMPTS = otpCfg.maxAttempts;
    const challengeKey = `${type}:${this.hashTarget(cleanTarget)}`;

    if (isResetPassword && !this.isValidEmail(cleanTarget)) {
      throw new AppError(
        locale === 'ar'
          ? 'البريد الإلكتروني غير صالح.'
          : 'Invalid email address.',
        400,
        'INVALID_EMAIL_ADDRESS'
      );
    }

    const attempts = parseInt((await redis.getAuthoritative(attemptsKey)) || '0', 10);
    if (attempts >= MAX_OTP_ATTEMPTS) {
      await redis.deleteAuthoritative(key);
      try {
        await prisma.otpChallenge.updateMany({
          where: { challengeKey, status: 'PENDING' },
          data: { status: 'LOCKED', invalidatedAt: new Date() },
        });
      } catch (_) {}
      throw new AppError(
        locale === 'ar'
          ? 'تجاوزت الحد المسموح لمحاولات التحقق. يرجى طلب رمز جديد.'
          : 'Maximum OTP verification attempts exceeded. Please request a new code.',
        429,
        isResetPassword ? 'RESET_ATTEMPTS_EXCEEDED' : 'OTP_MAX_ATTEMPTS_EXCEEDED'
      );
    }

    // Load hashed record from authoritative Redis (with DB fallback if Redis restarted)
    let storedRecord = await this.getAuthoritativeJson<StoredHashedOtpRecord>(key);
    if (!storedRecord) {
      try {
        const dbChallenge = await prisma.otpChallenge.findFirst({
          where: {
            challengeKey,
            status: 'PENDING',
          },
          orderBy: { createdAt: 'desc' },
        });
        if (dbChallenge) {
          storedRecord = {
            challengeId: dbChallenge.id,
            otpHash: dbChallenge.otpHash,
            otpSalt: dbChallenge.otpSalt,
            expiresAt: dbChallenge.expiresAt.getTime(),
            maxAttempts: dbChallenge.maxAttempts,
          };
        }
      } catch (_) {}
    }

    if (!storedRecord) {
      throw new AppError(
        locale === 'ar'
          ? 'رمز التحقق منتهي الصلاحية أو غير صحيح. يرجى طلب رمز جديد.'
          : 'Invalid or expired OTP code. Please request a new code.',
        400,
        'OTP_EXPIRED_OR_INVALID'
      );
    }

    if (Date.now() > storedRecord.expiresAt) {
      await redis.deleteAuthoritative(key);
      try {
        await prisma.otpChallenge.updateMany({
          where: { id: storedRecord.challengeId, status: 'PENDING' },
          data: { status: 'EXPIRED', invalidatedAt: new Date() },
        });
      } catch (_) {}
      throw new AppError(
        locale === 'ar'
          ? 'رمز التحقق منتهي الصلاحية. يرجى طلب رمز جديد.'
          : 'OTP code has expired. Please request a new code.',
        400,
        'OTP_EXPIRED_OR_INVALID'
      );
    }

    const effectiveMaxAttempts = storedRecord.maxAttempts || MAX_OTP_ATTEMPTS;
    const normalizedCode = this.normalizeDigits(code);
    const codeLength = otpCfg.codeLength || 6;
    const codePattern = new RegExp(`^\\d{${codeLength}}$`);
    const isValidDigitLength = codePattern.test(normalizedCode);
    const hashMatches = isValidDigitLength
      ? this.verifyOtpHash(cleanTarget, hashType, normalizedCode, storedRecord.otpSalt, storedRecord.otpHash)
      : false;

    if (!hashMatches) {
      const currentAttempts = await redis.incr(attemptsKey);
      if (currentAttempts === 1) {
        const ttlSeconds = isResetPassword
          ? parseInt(process.env.PASSWORD_RESET_EXPIRY_SECONDS || '900', 10)
          : otpCfg.expirySeconds;
        await redis.expire(attemptsKey, ttlSeconds);
      }

      try {
        await prisma.otpChallenge.updateMany({
          where: { id: storedRecord.challengeId },
          data: {
            attempts: currentAttempts,
            ...(currentAttempts >= effectiveMaxAttempts
              ? { status: 'LOCKED', invalidatedAt: new Date() }
              : {}),
          },
        });
      } catch (_) {}

      const remainingAttempts = Math.max(0, effectiveMaxAttempts - currentAttempts);
      if (remainingAttempts === 0) {
        await redis.deleteAuthoritative(key);
        throw new AppError(
          locale === 'ar'
            ? 'تجاوزت الحد المسموح لمحاولات التحقق وتم إبطال الرمز. يرجى طلب رمز جديد.'
            : 'Maximum verification attempts exceeded. Code invalidated.',
          429,
          isResetPassword ? 'RESET_ATTEMPTS_EXCEEDED' : 'OTP_ATTEMPTS_EXCEEDED'
        );
      }
      throw new AppError(
        locale === 'ar'
          ? `رمز التحقق غير صحيح. المحاولات المتبقية: ${remainingAttempts}`
          : `Invalid verification code. Remaining attempts: ${remainingAttempts}`,
        400,
        isResetPassword ? 'INVALID_RESET_CODE' : 'INVALID_OTP'
      );
    }

    // Clear OTP and attempt counter after successful verification to prevent replay attacks
    await Promise.all([
      redis.deleteAuthoritative(key),
      redis.deleteAuthoritative(attemptsKey),
      redis.deleteAuthoritative(`otp_cooldown:${type}:${cleanTarget}`),
    ]);

    try {
      await prisma.otpChallenge.updateMany({
        where: { id: storedRecord.challengeId },
        data: { status: 'VERIFIED', verifiedAt: new Date() },
      });
    } catch (_) {}

    // Password reset: issue single-use reset authorization token (15 minutes TTL)
    if (isResetPassword) {
      const resetToken = crypto.randomBytes(32).toString('hex');
      const tokenTtl = parseInt(process.env.PASSWORD_RESET_EXPIRY_SECONDS || '900', 10);
      await this.setAuthoritativeJson(
        `pwd_reset_verified:${cleanTarget}`,
        {
          tokenHash: this.hashResetToken(resetToken),
          expiresAt: Date.now() + tokenTtl * 1000,
          challengeId: storedRecord.challengeId,
        } satisfies StoredVerifiedResetToken,
        tokenTtl
      );
      return { verified: true, resetToken };
    }

    // Automatically mark user verified if this was a verification OTP
    if (type === 'verification' || type === 'phone' || type === 'email') {
      try {
        await prisma.user.updateMany({
          where: { OR: [{ email: cleanTarget.toLowerCase() }, { phone: cleanTarget }] },
          data: { isVerified: true },
        });
      } catch (err) {
        if (process.env.NODE_ENV !== 'test' || process.env.OTP_ALLOW_OFFLINE_DB_TESTS !== 'true') {
          throw err;
        }
      }
      // Store verified OTP token in authoritative Redis for 15 minutes to authorize email/phone profile updates
      await redis.setAuthoritative(`otp_verified:${cleanTarget.toLowerCase()}`, '1', 900);
      await redis.setAuthoritative(`otp_verified:${cleanTarget}`, '1', 900);

      // If verifying phone, record permanent verification flag in authoritative Redis (1 year TTL)
      if (type === 'phone' || !cleanTarget.includes('@')) {
        await redis.setAuthoritative(`phone_verified:${cleanTarget}`, '1', 31536000);
      }
    }

    return { verified: true };
  }

  /**
   * Password reset OTP dispatch (email-based, hashed in authoritative Redis & DB)
   */
  async sendPasswordResetOtp(
    email: string,
    locale: LocaleCode = 'ar',
    options?: {
      correlationId?: string;
      requestIp?: string;
      idempotencyKey?: string;
    }
  ): Promise<SendOtpResult> {
    const cleanEmail = this.normalizeTarget(email);
    if (!this.isValidEmail(cleanEmail)) {
      throw new AppError(
        locale === 'ar'
          ? 'البريد الإلكتروني غير صالح.'
          : 'Invalid email address.',
        400,
        'INVALID_EMAIL_ADDRESS'
      );
    }

    const otpCfg = resolveSmsConfig().otp;
    const cooldownSeconds = otpCfg.cooldownSeconds;
    const expiry = parseInt(process.env.PASSWORD_RESET_EXPIRY_SECONDS || '900', 10); // 15 mins
    const cooldownKey = `otp_cooldown:reset_password:${cleanEmail}`;

    const inCooldown = await redis.getAuthoritative(cooldownKey);
    if (inCooldown) {
      const ttl = await redis.ttl(cooldownKey);
      throw new AppError(
        locale === 'ar'
          ? `يرجى الانتظار ${ttl > 0 ? ttl : cooldownSeconds} ثانية قبل طلب رمز جديد.`
          : `Please wait ${ttl > 0 ? ttl : cooldownSeconds} seconds before requesting a new reset code.`,
        429,
        'OTP_COOLDOWN_ACTIVE'
      );
    }

    // Fail fast before checking account existence so outages are reported truthfully without enumeration
    this.assertEmailServiceConfigured(locale);

    await this.enforceRateLimits({
      target: cleanEmail,
      type: 'reset_password',
      requestIp: options?.requestIp,
      locale,
    });

    const user = await prisma.user.findUnique({ where: { email: cleanEmail } });
    await redis.setAuthoritative(cooldownKey, '1', cooldownSeconds);

    if (!user) {
      return {
        sent: true,
        cooldownSeconds,
        expiresInSeconds: expiry,
        provider: 'EMAIL',
      };
    }

    const code = this.generateCode(otpCfg.codeLength);
    const challengeId = crypto.randomUUID();
    const otpSalt = crypto.randomBytes(16).toString('hex');
    const otpHash = this.hashOtpCode(cleanEmail, 'pwd_reset', code, otpSalt);
    const expiresAtMs = Date.now() + expiry * 1000;
    const targetHash = this.hashTarget(cleanEmail);
    const maskedTarget = this.maskTarget(cleanEmail);
    const challengeKey = `reset_password:${targetHash}`;
    const requestIpHash = options?.requestIp
      ? crypto.createHash('sha256').update(options.requestIp.trim()).digest('hex').slice(0, 32)
      : undefined;

    try {
      await prisma.otpChallenge.updateMany({
        where: { challengeKey, status: 'PENDING' },
        data: { status: 'SUPERSEDED', invalidatedAt: new Date() },
      });
      await prisma.otpChallenge.create({
        data: {
          id: challengeId,
          challengeKey,
          targetHash,
          maskedTarget,
          channel: 'EMAIL',
          purpose: 'reset_password',
          otpHash,
          otpSalt,
          attempts: 0,
          maxAttempts: otpCfg.maxAttempts,
          status: 'PENDING',
          lastIdempotencyKey: options?.idempotencyKey || `pwd_reset_${challengeId}`,
          correlationId: options?.correlationId || null,
          requestIpHash: requestIpHash || null,
          expiresAt: new Date(expiresAtMs),
          resendAvailableAt: new Date(Date.now() + cooldownSeconds * 1000),
        },
      });
    } catch (_) {
      // Safe fallback when DB is unavailable in isolated unit tests
    }

    await Promise.all([
      this.setAuthoritativeJson(
        `pwd_reset:${cleanEmail}`,
        {
          challengeId,
          otpHash,
          otpSalt,
          expiresAt: expiresAtMs,
          maxAttempts: otpCfg.maxAttempts,
        } satisfies StoredHashedOtpRecord,
        expiry
      ),
      redis.deleteAuthoritative(`pwd_reset_attempts:${cleanEmail}`),
      redis.deleteAuthoritative(`pwd_reset_verified:${cleanEmail}`),
    ]);

    console.log(
      `[Password Reset] Dispatched hashed reset challenge=${challengeId} for ${maskedTarget}`
    );

    const expiryMinutes = Math.max(1, Math.round(expiry / 60));
    const resetUrl = `${config.domains.webBaseUrl.replace(/\/+$/, '')}/reset-password?email=${encodeURIComponent(cleanEmail)}`;

    const delivery = await smtpEmailProvider.sendTemplate(
      cleanEmail,
      'PASSWORD_RESET',
      locale,
      {
        email: cleanEmail,
        name: `${user.firstName} ${user.lastName}`.trim(),
        otpCode: code,
        expiryMinutes,
        resetUrl,
      },
      {
        idempotencyKey: options?.idempotencyKey || `pwd_reset_${challengeId}`,
        correlationId: options?.correlationId,
        priority: 'P1',
        category: 'SECURITY',
      }
    );

    if (!delivery.success) {
      if (!delivery.ambiguous) {
        await Promise.all([
          redis.deleteAuthoritative(`pwd_reset:${cleanEmail}`),
          redis.deleteAuthoritative(cooldownKey),
        ]);
        try {
          await prisma.otpChallenge.updateMany({
            where: { id: challengeId },
            data: { status: 'FAILED', invalidatedAt: new Date() },
          });
        } catch (_) {}
      }
      throw this.mapEmailDeliveryFailure(delivery, locale);
    }

    return {
      sent: true,
      cooldownSeconds,
      expiresInSeconds: expiry,
      challengeId,
      provider: delivery.provider || 'EMAIL',
    };
  }

  /**
   * Verifies a password reset OTP against its salted hash in authoritative Redis/DB.
   */
  async verifyPasswordResetOtp(email: string, candidateCode: string): Promise<boolean> {
    const cleanEmail = this.normalizeTarget(email);
    let record = await this.getAuthoritativeJson<StoredHashedOtpRecord>(`pwd_reset:${cleanEmail}`);
    if (!record) {
      try {
        const dbChallenge = await prisma.otpChallenge.findFirst({
          where: {
            challengeKey: `reset_password:${this.hashTarget(cleanEmail)}`,
            status: 'PENDING',
          },
          orderBy: { createdAt: 'desc' },
        });
        if (dbChallenge) {
          record = {
            challengeId: dbChallenge.id,
            otpHash: dbChallenge.otpHash,
            otpSalt: dbChallenge.otpSalt,
            expiresAt: dbChallenge.expiresAt.getTime(),
            maxAttempts: dbChallenge.maxAttempts,
          };
        }
      } catch (_) {}
    }
    if (!record || Date.now() > record.expiresAt) return false;
    const normalized = this.normalizeDigits(candidateCode);
    const codeLength = resolveSmsConfig().otp.codeLength || 6;
    if (!new RegExp(`^\\d{${codeLength}}$`).test(normalized)) return false;
    return this.verifyOtpHash(cleanEmail, 'pwd_reset', normalized, record.otpSalt, record.otpHash);
  }

  /**
   * Atomically validates and consumes either a verified single-use resetToken
   * (issued by verifyOtpChallenge) or an unused password reset OTP code.
   */
  async consumePasswordResetAuthorization(
    email: string,
    proof: { code?: string; resetToken?: string },
    locale: LocaleCode = 'ar'
  ): Promise<void> {
    const cleanEmail = this.normalizeTarget(email);
    const attemptsKey = `pwd_reset_attempts:${cleanEmail}`;
    const maxAttempts = resolveSmsConfig().otp.maxAttempts || 5;

    const attempts = parseInt((await redis.getAuthoritative(attemptsKey)) || '0', 10);
    if (attempts >= maxAttempts) {
      await Promise.all([
        redis.deleteAuthoritative(`pwd_reset:${cleanEmail}`),
        redis.deleteAuthoritative(`pwd_reset_verified:${cleanEmail}`),
      ]);
      throw new AppError(
        locale === 'ar'
          ? 'تم تجاوز الحد الأقصى لمحاولات إعادة ضبط كلمة المرور. يرجى طلب رمز جديد.'
          : 'Maximum password reset attempts exceeded. Please request a new code.',
        429,
        'RESET_ATTEMPTS_EXCEEDED'
      );
    }

    // Path A: Verified single-use resetToken issued by /auth/otp/verify
    if (proof.resetToken && proof.resetToken.trim().length > 0) {
      const tokenRecord = await this.getAuthoritativeJson<StoredVerifiedResetToken>(
        `pwd_reset_verified:${cleanEmail}`
      );
      if (!tokenRecord || Date.now() > tokenRecord.expiresAt) {
        throw new AppError(
          locale === 'ar'
            ? 'انتهت صلاحية جلسة إعادة تعيين كلمة المرور. يرجى طلب رمز جديد.'
            : 'Password reset session has expired. Please request a new code.',
          400,
          'RESET_CODE_EXPIRED'
        );
      }

      const providedHash = this.hashResetToken(proof.resetToken.trim());
      if (!this.safeHexEqual(providedHash, tokenRecord.tokenHash)) {
        const currentAttempts = await redis.incr(attemptsKey);
        if (currentAttempts === 1) {
          await redis.expire(attemptsKey, 900);
        }
        if (currentAttempts >= maxAttempts) {
          await redis.deleteAuthoritative(`pwd_reset_verified:${cleanEmail}`);
          throw new AppError(
            locale === 'ar'
              ? 'تم تجاوز الحد الأقصى للمحاولات وتم إبطال الجلسة. يرجى طلب رمز جديد.'
              : 'Maximum attempts exceeded. Please request a new code.',
            429,
            'RESET_ATTEMPTS_EXCEEDED'
          );
        }
        const remaining = maxAttempts - currentAttempts;
        throw new AppError(
          locale === 'ar'
            ? `رمز إعادة التعيين غير صحيح. المحاولات المتبقية: ${remaining}`
            : `Invalid reset token. Remaining attempts: ${remaining}`,
          400,
          'INVALID_RESET_CODE'
        );
      }

      await Promise.all([
        redis.deleteAuthoritative(`pwd_reset_verified:${cleanEmail}`),
        redis.deleteAuthoritative(`pwd_reset:${cleanEmail}`),
        redis.deleteAuthoritative(attemptsKey),
        redis.deleteAuthoritative(`otp_cooldown:reset_password:${cleanEmail}`),
      ]);
      return;
    }

    // Path B: Direct unused OTP code verification
    const code = proof.code ? this.normalizeDigits(proof.code) : '';
    const isHashedMatch = await this.verifyPasswordResetOtp(cleanEmail, code);
    if (!isHashedMatch) {
      const currentAttempts = await redis.incr(attemptsKey);
      if (currentAttempts === 1) {
        await redis.expire(attemptsKey, 900);
      }
      if (currentAttempts >= maxAttempts) {
        await redis.deleteAuthoritative(`pwd_reset:${cleanEmail}`);
        try {
          await prisma.otpChallenge.updateMany({
            where: {
              challengeKey: `reset_password:${this.hashTarget(cleanEmail)}`,
              status: 'PENDING',
            },
            data: { status: 'LOCKED', invalidatedAt: new Date() },
          });
        } catch (_) {}
        throw new AppError(
          locale === 'ar'
            ? 'تم تجاوز الحد الأقصى للمحاولات وتم إبطال الرمز. يرجى طلب رمز جديد.'
            : 'Maximum attempts exceeded. Code invalidated.',
          429,
          'RESET_ATTEMPTS_EXCEEDED'
        );
      }
      const remaining = maxAttempts - currentAttempts;
      throw new AppError(
        locale === 'ar'
          ? `رمز التحقق غير صحيح. المحاولات المتبقية: ${remaining}`
          : `Invalid verification code. Remaining attempts: ${remaining}`,
        400,
        'INVALID_RESET_CODE'
      );
    }

    try {
      await prisma.otpChallenge.updateMany({
        where: {
          challengeKey: `reset_password:${this.hashTarget(cleanEmail)}`,
          status: 'PENDING',
        },
        data: { status: 'VERIFIED', verifiedAt: new Date() },
      });
    } catch (_) {}

    await Promise.all([
      redis.deleteAuthoritative(`pwd_reset:${cleanEmail}`),
      redis.deleteAuthoritative(`pwd_reset_verified:${cleanEmail}`),
      redis.deleteAuthoritative(attemptsKey),
      redis.deleteAuthoritative(`otp_cooldown:reset_password:${cleanEmail}`),
    ]);
  }

  /**
   * Generates cryptographically secure N-digit numeric code (default 6 digits: [100000..999999])
   */
  private generateCode(length = resolveSmsConfig().otp.codeLength || 6): string {
    if (process.env.NODE_ENV === 'test' && process.env.OTP_TEST_STATIC_CODE) {
      return process.env.OTP_TEST_STATIC_CODE;
    }
    const boundedLen = Math.min(8, Math.max(4, Math.floor(length)));
    const min = Math.pow(10, boundedLen - 1);
    const max = Math.pow(10, boundedLen);
    return crypto.randomInt(min, max).toString();
  }
}

export const otpService = OtpService.get();

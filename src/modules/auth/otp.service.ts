import crypto from 'crypto';
import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { AuthStateService } from './auth-state.service';
import { config, resolveEmailConfig, resolveSmsConfig } from '../../config';
import { AppError } from '../../middleware/error.middleware';
import { hashClientIp } from '../../utils/client-ip.util';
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
  /** Set when route-level `otpLimiter` has already incremented the shared IP bucket. */
  skipIpRateLimit?: boolean;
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
  private inFlightOtpTargets = new Set<string>();

  public static get(): OtpService {
    if (!OtpService.instance) {
      OtpService.instance = new OtpService();
    }
    return OtpService.instance;
  }

  private remainingSecondsUntil(date?: Date | null, fallbackSeconds = 60): number {
    if (!date || !(date instanceof Date) || !Number.isFinite(date.getTime())) {
      return Math.max(1, fallbackSeconds);
    }
    const remaining = Math.ceil((date.getTime() - Date.now()) / 1000);
    return remaining > 0 ? remaining : 1;
  }

  private secondsUntilUtcMidnight(): number {
    const now = new Date();
    const nextMidnight = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0,
      0
    );
    return Math.max(60, Math.ceil((nextMidnight - now.getTime()) / 1000));
  }

  private async acquireOtpSendGuard(guardKey: string): Promise<{ acquired: boolean; redisToken?: string }> {
    if (this.inFlightOtpTargets.has(guardKey)) {
      return { acquired: false };
    }
    this.inFlightOtpTargets.add(guardKey);

    if (redis.isHealthy()) {
      try {
        const lock = await redis.acquireLock(`otp_send:${guardKey}`, 15);
        if (!lock.acquired) {
          this.inFlightOtpTargets.delete(guardKey);
          return { acquired: false };
        }
        return { acquired: true, redisToken: lock.token };
      } catch {
        // Fall back to process-local guard when Redis is transiently unavailable
      }
    }

    return { acquired: true };
  }

  private async releaseOtpSendGuard(guardKey: string, redisToken?: string): Promise<void> {
    this.inFlightOtpTargets.delete(guardKey);
    if (redisToken && redis.isHealthy()) {
      try {
        await redis.releaseLock(`otp_send:${guardKey}`, redisToken);
      } catch {
        // Lock expires automatically via TTL
      }
    }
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

  private async atomicIncrementOtpAttempts(
    challengeId: string,
    effectiveMaxAttempts: number
  ): Promise<number> {
    const rows = await prisma.$queryRaw<Array<{ attempts: number }>>`
      UPDATE "otp_challenges"
      SET "attempts" = "attempts" + 1,
          "status" = CASE
            WHEN "attempts" + 1 >= ${effectiveMaxAttempts} THEN 'LOCKED'
            ELSE "status"
          END,
          "invalidatedAt" = CASE
            WHEN "attempts" + 1 >= ${effectiveMaxAttempts} THEN NOW()
            ELSE "invalidatedAt"
          END,
          "updatedAt" = NOW()
      WHERE "id" = ${challengeId}
        AND "status" = 'PENDING'
      RETURNING "attempts";
    `;
    if (rows && rows.length > 0) {
      return Number(rows[0].attempts);
    }
    return effectiveMaxAttempts;
  }

  private async getActiveChallengeByKey(challengeKey: string): Promise<StoredHashedOtpRecord | null> {
    const dbChallenge = await prisma.otpChallenge.findFirst({
      where: {
        challengeKey,
        status: 'PENDING',
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!dbChallenge) return null;
    return {
      challengeId: dbChallenge.id,
      otpHash: dbChallenge.otpHash,
      otpSalt: dbChallenge.otpSalt,
      expiresAt: dbChallenge.expiresAt.getTime(),
      maxAttempts: dbChallenge.maxAttempts,
    };
  }

  private cooldownBucketKey(type: string, cleanTarget: string): string {
    return `otp_cooldown:${type}:${this.hashTarget(cleanTarget)}`;
  }

  private async getRemainingCooldownSeconds(cooldownKey: string, fallbackSeconds: number): Promise<number | null> {
    const bucket = await AuthStateService.getActiveBucket(cooldownKey);
    const activeUntil = bucket?.lockedUntil ?? bucket?.windowEndsAt;
    if (!activeUntil || activeUntil.getTime() <= Date.now()) {
      return null;
    }
    const remaining = Math.ceil((activeUntil.getTime() - Date.now()) / 1000);
    return remaining > 0 ? remaining : fallbackSeconds;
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
      const arMsg = 'تم تجاوز حد إرسال رسائل البريد الإلكتروني مؤقتاً. يرجى المحاولة بعد قليل.';
      const enMsg = 'Email sending rate limit reached. Please try again shortly.';
      return new AppError(
        locale === 'ar' ? arMsg : enMsg,
        429,
        'EMAIL_RATE_LIMITED',
        undefined,
        { ar: arMsg, en: enMsg },
        60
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
    skipIpRateLimit?: boolean;
  }): Promise<void> {
    const otpCfg = resolveSmsConfig().otp;
    const cfg = otpCfg.rateLimits;
    const targetHash = this.hashTarget(params.target);

    // 1. Per-phone / per-target configurable window limiter (atomic PostgreSQL bucket)
    const phoneRlKey = `otp_rl:target:${params.type}:${targetHash}`;
    const phoneBucket = await AuthStateService.incrementBucket(phoneRlKey, cfg.perPhoneWindowSeconds);
    if (phoneBucket.count > cfg.perPhoneMaxRequests) {
      const retryAfter = this.remainingSecondsUntil(phoneBucket.windowEndsAt, cfg.perPhoneWindowSeconds);
      const arMsg = `تجاوزت الحد الأقصى لطلبات رمز التحقق لهذا الرقم. يرجى الانتظار ${retryAfter} ثانية ثم المحاولة.`;
      const enMsg = `Too many OTP requests for this phone number. Please wait ${retryAfter} seconds and try again.`;
      throw new AppError(
        params.locale === 'ar' ? arMsg : enMsg,
        429,
        'OTP_PHONE_RATE_LIMITED',
        undefined,
        { ar: arMsg, en: enMsg },
        retryAfter
      );
    }

    // 2. Per-IP configurable window limiter (skipped when route-level otpLimiter already counted this request)
    const cleanIp = (params.requestIp || '').trim();
    if (cleanIp && !params.skipIpRateLimit) {
      const ipHash = hashClientIp(cleanIp);
      const ipRlKey = `otp_rl:ip:${ipHash}`;
      const ipBucket = await AuthStateService.incrementBucket(ipRlKey, cfg.perIpWindowSeconds);
      if (ipBucket.count > cfg.perIpMaxRequests) {
        const retryAfter = this.remainingSecondsUntil(ipBucket.windowEndsAt, cfg.perIpWindowSeconds);
        const arMsg = `تم تجاوز الحد المسموح لطلبات رمز التحقق من شبكتك. يرجى الانتظار ${retryAfter} ثانية ثم المحاولة.`;
        const enMsg = `Too many OTP requests from your network. Please wait ${retryAfter} seconds and try again.`;
        throw new AppError(
          params.locale === 'ar' ? arMsg : enMsg,
          429,
          'OTP_IP_RATE_LIMITED',
          undefined,
          { ar: arMsg, en: enMsg },
          retryAfter
        );
      }
    }

    // 3. Global daily OTP sending cap LAST so rejected abusive callers cannot exhaust daily quota
    if (otpCfg.dailySendingLimit > 0) {
      const dayBucket = new Date().toISOString().slice(0, 10);
      const dailyKey = `otp_rl:daily:${dayBucket}`;
      const dailyBucket = await AuthStateService.incrementBucket(dailyKey, 86400);
      if (dailyBucket.count > otpCfg.dailySendingLimit) {
        const retryAfter = this.secondsUntilUtcMidnight();
        const arMsg = 'تم بلوغ الحد اليومي الأقصى لإرسال رموز التحقق مؤقتاً. يرجى المحاولة لاحقاً.';
        const enMsg = 'Daily OTP sending limit reached. Please try again later.';
        throw new AppError(
          params.locale === 'ar' ? arMsg : enMsg,
          429,
          'OTP_DAILY_LIMIT_EXCEEDED',
          undefined,
          { ar: arMsg, en: enMsg },
          retryAfter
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

    // 2. Enforce resend cooldown (default 60 seconds, PostgreSQL-authoritative)
    const otpCfg = resolveSmsConfig().otp;
    const targetHash = this.hashTarget(cleanTarget);
    const guardKey = `${type}:${targetHash}`;
    const cooldownKey = this.cooldownBucketKey(type, cleanTarget);
    const remainingCooldown = await this.getRemainingCooldownSeconds(cooldownKey, otpCfg.cooldownSeconds);
    if (remainingCooldown !== null) {
      const arMsg = `يرجى الانتظار ${remainingCooldown} ثانية قبل طلب رمز تحقق جديد.`;
      const enMsg = `Please wait ${remainingCooldown} seconds before requesting a new verification code.`;
      throw new AppError(
        locale === 'ar' ? arMsg : enMsg,
        429,
        'OTP_COOLDOWN_ACTIVE',
        undefined,
        { ar: arMsg, en: enMsg },
        remainingCooldown
      );
    }

    // Fail fast before consuming rate limit / creating challenge if email provider is unconfigured
    if (isEmail) {
      this.assertEmailServiceConfigured(locale);
    }

    // 2b. Prevent concurrent duplicate OTP dispatch (double-tap / flaky mobile retry)
    const sendGuard = await this.acquireOtpSendGuard(guardKey);
    if (!sendGuard.acquired) {
      const arMsg = 'جارٍ إرسال رمز التحقق حالياً، يرجى الانتظار 5 ثوانٍ وعدم تكرار الطلب.';
      const enMsg = 'An OTP request for this destination is already being processed. Please wait 5 seconds.';
      throw new AppError(
        locale === 'ar' ? arMsg : enMsg,
        429,
        'OTP_SEND_IN_PROGRESS',
        undefined,
        { ar: arMsg, en: enMsg },
        5
      );
    }

    try {
      // Re-check cooldown inside the guard in case an earlier request just completed
      const recheckCooldown = await this.getRemainingCooldownSeconds(cooldownKey, otpCfg.cooldownSeconds);
      if (recheckCooldown !== null) {
        const arMsg = `يرجى الانتظار ${recheckCooldown} ثانية قبل طلب رمز تحقق جديد.`;
        const enMsg = `Please wait ${recheckCooldown} seconds before requesting a new verification code.`;
        throw new AppError(
          locale === 'ar' ? arMsg : enMsg,
          429,
          'OTP_COOLDOWN_ACTIVE',
          undefined,
          { ar: arMsg, en: enMsg },
          recheckCooldown
        );
      }

      // 3. Enforce configurable per-phone, per-IP (unless route already checked), and daily caps
      await this.enforceRateLimits({
        target: cleanTarget,
        type,
        requestIp,
        locale,
        skipIpRateLimit: options.skipIpRateLimit,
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
    const maskedTarget = this.maskTarget(cleanTarget);
    // Never guess carrier from phone prefix when uncertain; start as UNKNOWN until verified DLR/MNP arrives
    const carrier = isEmail ? undefined : resolveCarrierAttribution().carrier;
    const appSource: SmsAppSource = options.appSource || 'CUSTOMER';
    const challengeKey = `${type}:${targetHash}`;
    const requestIpHash = requestIp ? hashClientIp(requestIp) : undefined;

    // 5. Persist hashed challenge authoritatively in PostgreSQL (superseding prior pending challenges)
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
    await AuthStateService.setLockBucket(cooldownKey, cooldownSeconds);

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
            prisma.otpChallenge.updateMany({
              where: { id: challengeId },
              data: { status: 'FAILED', invalidatedAt: new Date() },
            }),
            AuthStateService.deleteBucket(cooldownKey),
          ]);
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
          prisma.otpChallenge.updateMany({
            where: { id: challengeId },
            data: { status: 'FAILED', invalidatedAt: new Date() },
          }),
          AuthStateService.deleteBucket(cooldownKey),
        ]);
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
        const arMsg = 'تم تجاوز حد إرسال رسائل التحقق مؤقتاً لدى مزود الخدمة. يرجى الانتظار 60 ثانية.';
        const enMsg = 'SMS provider rate limit exceeded. Please wait 60 seconds and try again.';
        throw new AppError(
          locale === 'ar' ? arMsg : enMsg,
          429,
          'OTP_RATE_LIMITED',
          undefined,
          { ar: arMsg, en: enMsg },
          60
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
    } finally {
      await this.releaseOtpSendGuard(guardKey, sendGuard.redisToken);
    }
  }

  /**
   * Verifies the submitted OTP against its salted cryptographic hash in authoritative PostgreSQL.
   * For type='reset_password', atomically consumes the OTP and issues a single-use resetToken.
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
    const otpCfg = resolveSmsConfig().otp;
    const MAX_OTP_ATTEMPTS = otpCfg.maxAttempts;
    const challengeKey = `${type}:${this.hashTarget(cleanTarget)}`;
    const cooldownKey = this.cooldownBucketKey(type, cleanTarget);

    if (isResetPassword && !this.isValidEmail(cleanTarget)) {
      throw new AppError(
        locale === 'ar'
          ? 'البريد الإلكتروني غير صالح.'
          : 'Invalid email address.',
        400,
        'INVALID_EMAIL_ADDRESS'
      );
    }

    // Load active PENDING challenge authoritatively from PostgreSQL
    const dbChallenge = await prisma.otpChallenge.findFirst({
      where: {
        challengeKey,
        status: 'PENDING',
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!dbChallenge) {
      throw new AppError(
        locale === 'ar'
          ? 'رمز التحقق منتهي الصلاحية أو غير صحيح. يرجى طلب رمز جديد.'
          : 'Invalid or expired OTP code. Please request a new code.',
        400,
        'OTP_EXPIRED_OR_INVALID'
      );
    }

    const effectiveMaxAttempts = dbChallenge.maxAttempts || MAX_OTP_ATTEMPTS;

    if (dbChallenge.attempts >= effectiveMaxAttempts) {
      await prisma.otpChallenge.updateMany({
        where: { id: dbChallenge.id, status: 'PENDING' },
        data: { status: 'LOCKED', invalidatedAt: new Date() },
      });
      const retryAfter = (await this.getRemainingCooldownSeconds(cooldownKey, otpCfg.cooldownSeconds)) ?? otpCfg.cooldownSeconds;
      const arMsg = 'تجاوزت الحد المسموح لمحاولات التحقق. يرجى طلب رمز جديد.';
      const enMsg = 'Maximum OTP verification attempts exceeded. Please request a new code.';
      throw new AppError(
        locale === 'ar' ? arMsg : enMsg,
        429,
        isResetPassword ? 'RESET_ATTEMPTS_EXCEEDED' : 'OTP_MAX_ATTEMPTS_EXCEEDED',
        undefined,
        { ar: arMsg, en: enMsg },
        retryAfter
      );
    }

    if (Date.now() > dbChallenge.expiresAt.getTime()) {
      await prisma.otpChallenge.updateMany({
        where: { id: dbChallenge.id, status: 'PENDING' },
        data: { status: 'EXPIRED', invalidatedAt: new Date() },
      });
      throw new AppError(
        locale === 'ar'
          ? 'رمز التحقق منتهي الصلاحية. يرجى طلب رمز جديد.'
          : 'OTP code has expired. Please request a new code.',
        400,
        'OTP_EXPIRED_OR_INVALID'
      );
    }

    const normalizedCode = this.normalizeDigits(code);
    const codeLength = otpCfg.codeLength || 6;
    const codePattern = new RegExp(`^\\d{${codeLength}}$`);
    const isValidDigitLength = codePattern.test(normalizedCode);
    const hashMatches = isValidDigitLength
      ? this.verifyOtpHash(cleanTarget, hashType, normalizedCode, dbChallenge.otpSalt, dbChallenge.otpHash)
      : false;

    if (!hashMatches) {
      const currentAttempts = await this.atomicIncrementOtpAttempts(dbChallenge.id, effectiveMaxAttempts);
      const remainingAttempts = Math.max(0, effectiveMaxAttempts - currentAttempts);
      if (remainingAttempts === 0) {
        const retryAfter = (await this.getRemainingCooldownSeconds(cooldownKey, otpCfg.cooldownSeconds)) ?? otpCfg.cooldownSeconds;
        const arMsg = 'تجاوزت الحد المسموح لمحاولات التحقق وتم إبطال الرمز. يرجى طلب رمز جديد.';
        const enMsg = 'Maximum verification attempts exceeded. Code invalidated. Please request a new code.';
        throw new AppError(
          locale === 'ar' ? arMsg : enMsg,
          429,
          isResetPassword ? 'RESET_ATTEMPTS_EXCEEDED' : 'OTP_ATTEMPTS_EXCEEDED',
          undefined,
          { ar: arMsg, en: enMsg },
          retryAfter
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

    // Atomically consume the challenge to strictly prevent replay attacks under concurrent verify calls
    const consumed = await prisma.otpChallenge.updateMany({
      where: {
        id: dbChallenge.id,
        status: 'PENDING',
        attempts: { lt: effectiveMaxAttempts },
        expiresAt: { gt: new Date() },
      },
      data: { status: 'VERIFIED', verifiedAt: new Date() },
    });

    if (consumed.count !== 1) {
      throw new AppError(
        locale === 'ar'
          ? 'رمز التحقق منتهي الصلاحية أو مستخدم مسبقاً. يرجى طلب رمز جديد.'
          : 'OTP code has already been used or expired. Please request a new code.',
        400,
        'OTP_EXPIRED_OR_INVALID'
      );
    }

    await AuthStateService.deleteBucket(cooldownKey);

    // Password reset: issue single-use reset authorization token (hashed in PostgreSQL, 15 minutes TTL)
    if (isResetPassword) {
      const resetToken = crypto.randomBytes(32).toString('hex');
      const tokenTtl = parseInt(process.env.PASSWORD_RESET_EXPIRY_SECONDS || '900', 10);
      await AuthStateService.storeTempToken({
        namespace: 'pwd_reset_verified',
        rawKey: cleanTarget,
        payloadHash: this.hashResetToken(resetToken),
        payloadJson: JSON.stringify({ challengeId: dbChallenge.id }),
        ttlSeconds: tokenTtl,
        maxAttempts: effectiveMaxAttempts,
      });
      return { verified: true, resetToken };
    }

    // Automatically mark user verified (and persist phoneVerifiedAt for phone OTPs)
    if (type === 'verification' || type === 'phone' || type === 'email') {
      const isPhoneTarget = type === 'phone' || !cleanTarget.includes('@');
      const userUpdateData: { isVerified: boolean; phoneVerifiedAt?: Date } = { isVerified: true };
      if (isPhoneTarget) {
        userUpdateData.phoneVerifiedAt = new Date();
      }
      await prisma.user.updateMany({
        where: { OR: [{ email: cleanTarget.toLowerCase() }, { phone: cleanTarget }] },
        data: userUpdateData,
      });
      // Store single-use verified OTP token in PostgreSQL for 15 minutes to authorize profile email/phone updates
      await AuthStateService.storeTempToken({
        namespace: 'otp_verified',
        rawKey: cleanTarget.toLowerCase(),
        ttlSeconds: 900,
      });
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
    const cooldownKey = this.cooldownBucketKey('reset_password', cleanEmail);

    const remainingCooldown = await this.getRemainingCooldownSeconds(cooldownKey, cooldownSeconds);
    if (remainingCooldown !== null) {
      const arMsg = `يرجى الانتظار ${remainingCooldown} ثانية قبل طلب رمز جديد.`;
      const enMsg = `Please wait ${remainingCooldown} seconds before requesting a new reset code.`;
      throw new AppError(
        locale === 'ar' ? arMsg : enMsg,
        429,
        'OTP_COOLDOWN_ACTIVE',
        undefined,
        { ar: arMsg, en: enMsg },
        remainingCooldown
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
    await AuthStateService.setLockBucket(cooldownKey, cooldownSeconds);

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
    await AuthStateService.deleteTempToken('pwd_reset_verified', cleanEmail);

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
          prisma.otpChallenge.updateMany({
            where: { id: challengeId },
            data: { status: 'FAILED', invalidatedAt: new Date() },
          }),
          AuthStateService.deleteBucket(cooldownKey),
        ]);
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
   * Verifies a password reset OTP against its salted hash in authoritative PostgreSQL.
   */
  async verifyPasswordResetOtp(email: string, candidateCode: string): Promise<boolean> {
    const cleanEmail = this.normalizeTarget(email);
    const record = await this.getActiveChallengeByKey(`reset_password:${this.hashTarget(cleanEmail)}`);
    if (!record || Date.now() > record.expiresAt) return false;
    const normalized = this.normalizeDigits(candidateCode);
    const codeLength = resolveSmsConfig().otp.codeLength || 6;
    if (!new RegExp(`^\\d{${codeLength}}$`).test(normalized)) return false;
    return this.verifyOtpHash(cleanEmail, 'pwd_reset', normalized, record.otpSalt, record.otpHash);
  }

  /**
   * Atomically validates and consumes either a verified single-use resetToken
   * (issued by verifyOtpChallenge) or an unused password reset OTP code from PostgreSQL.
   */
  async consumePasswordResetAuthorization(
    email: string,
    proof: { code?: string; resetToken?: string },
    locale: LocaleCode = 'ar'
  ): Promise<void> {
    const cleanEmail = this.normalizeTarget(email);
    const maxAttempts = resolveSmsConfig().otp.maxAttempts || 5;
    const challengeKey = `reset_password:${this.hashTarget(cleanEmail)}`;
    const cooldownKey = this.cooldownBucketKey('reset_password', cleanEmail);

    // Path A: Verified single-use resetToken issued by /auth/otp/verify (hashed in PostgreSQL)
    if (proof.resetToken && proof.resetToken.trim().length > 0) {
      const tokenRecord = await AuthStateService.peekTempToken('pwd_reset_verified', cleanEmail);
      if (!tokenRecord || !tokenRecord.payloadHash) {
        throw new AppError(
          locale === 'ar'
            ? 'انتهت صلاحية جلسة إعادة تعيين كلمة المرور. يرجى طلب رمز جديد.'
            : 'Password reset session has expired. Please request a new code.',
          400,
          'RESET_CODE_EXPIRED'
        );
      }

      if (tokenRecord.attempts >= tokenRecord.maxAttempts) {
        await AuthStateService.deleteTempToken('pwd_reset_verified', cleanEmail);
        const retryAfter = (await this.getRemainingCooldownSeconds(cooldownKey, 60)) ?? 60;
        const arMsg = 'تم تجاوز الحد الأقصى لمحاولات إعادة ضبط كلمة المرور. يرجى طلب رمز جديد.';
        const enMsg = 'Maximum password reset attempts exceeded. Please request a new code.';
        throw new AppError(
          locale === 'ar' ? arMsg : enMsg,
          429,
          'RESET_ATTEMPTS_EXCEEDED',
          undefined,
          { ar: arMsg, en: enMsg },
          retryAfter
        );
      }

      const providedHash = this.hashResetToken(proof.resetToken.trim());
      if (!this.safeHexEqual(providedHash, tokenRecord.payloadHash)) {
        const inc = await AuthStateService.incrementTempTokenAttempts('pwd_reset_verified', cleanEmail);
        const currentAttempts = inc?.attempts ?? tokenRecord.maxAttempts;
        const limit = inc?.maxAttempts ?? tokenRecord.maxAttempts;
        if (currentAttempts >= limit) {
          await AuthStateService.deleteTempToken('pwd_reset_verified', cleanEmail);
          const retryAfter = (await this.getRemainingCooldownSeconds(cooldownKey, 60)) ?? 60;
          const arMsg = 'تم تجاوز الحد الأقصى للمحاولات وتم إبطال الجلسة. يرجى طلب رمز جديد.';
          const enMsg = 'Maximum attempts exceeded. Please request a new code.';
          throw new AppError(
            locale === 'ar' ? arMsg : enMsg,
            429,
            'RESET_ATTEMPTS_EXCEEDED',
            undefined,
            { ar: arMsg, en: enMsg },
            retryAfter
          );
        }
        const remaining = limit - currentAttempts;
        throw new AppError(
          locale === 'ar'
            ? `رمز إعادة التعيين غير صحيح. المحاولات المتبقية: ${remaining}`
            : `Invalid reset token. Remaining attempts: ${remaining}`,
          400,
          'INVALID_RESET_CODE'
        );
      }

      // Atomically consume single-use reset token to block concurrent replay
      const consumed = await AuthStateService.consumeTempToken('pwd_reset_verified', cleanEmail);
      if (!consumed) {
        throw new AppError(
          locale === 'ar'
            ? 'انتهت صلاحية جلسة إعادة تعيين كلمة المرور أو تم استخدامها مسبقاً.'
            : 'Password reset session has already been used or expired.',
          400,
          'RESET_CODE_EXPIRED'
        );
      }

      await Promise.all([
        prisma.otpChallenge.updateMany({
          where: { challengeKey, status: 'PENDING' },
          data: { status: 'SUPERSEDED', invalidatedAt: new Date() },
        }),
        AuthStateService.deleteBucket(cooldownKey),
      ]);
      return;
    }

    // Path B: Direct unused OTP code verification against PostgreSQL OtpChallenge
    const dbChallenge = await prisma.otpChallenge.findFirst({
      where: {
        challengeKey,
        status: 'PENDING',
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!dbChallenge || Date.now() > dbChallenge.expiresAt.getTime()) {
      throw new AppError(
        locale === 'ar'
          ? 'رمز التحقق منتهي الصلاحية أو غير صحيح. يرجى طلب رمز جديد.'
          : 'Invalid or expired reset code. Please request a new code.',
        400,
        'RESET_CODE_EXPIRED'
      );
    }

    const effectiveMaxAttempts = dbChallenge.maxAttempts || maxAttempts;
    if (dbChallenge.attempts >= effectiveMaxAttempts) {
      await prisma.otpChallenge.updateMany({
        where: { id: dbChallenge.id, status: 'PENDING' },
        data: { status: 'LOCKED', invalidatedAt: new Date() },
      });
      const retryAfter = (await this.getRemainingCooldownSeconds(cooldownKey, 60)) ?? 60;
      const arMsg = 'تم تجاوز الحد الأقصى لمحاولات إعادة ضبط كلمة المرور. يرجى طلب رمز جديد.';
      const enMsg = 'Maximum password reset attempts exceeded. Please request a new code.';
      throw new AppError(
        locale === 'ar' ? arMsg : enMsg,
        429,
        'RESET_ATTEMPTS_EXCEEDED',
        undefined,
        { ar: arMsg, en: enMsg },
        retryAfter
      );
    }

    const code = proof.code ? this.normalizeDigits(proof.code) : '';
    const codeLength = resolveSmsConfig().otp.codeLength || 6;
    const isHashedMatch = new RegExp(`^\\d{${codeLength}}$`).test(code)
      ? this.verifyOtpHash(cleanEmail, 'pwd_reset', code, dbChallenge.otpSalt, dbChallenge.otpHash)
      : false;

    if (!isHashedMatch) {
      const currentAttempts = await this.atomicIncrementOtpAttempts(dbChallenge.id, effectiveMaxAttempts);
      if (currentAttempts >= effectiveMaxAttempts) {
        const retryAfter = (await this.getRemainingCooldownSeconds(cooldownKey, 60)) ?? 60;
        const arMsg = 'تم تجاوز الحد الأقصى للمحاولات وتم إبطال الرمز. يرجى طلب رمز جديد.';
        const enMsg = 'Maximum attempts exceeded. Code invalidated. Please request a new code.';
        throw new AppError(
          locale === 'ar' ? arMsg : enMsg,
          429,
          'RESET_ATTEMPTS_EXCEEDED',
          undefined,
          { ar: arMsg, en: enMsg },
          retryAfter
        );
      }
      const remaining = effectiveMaxAttempts - currentAttempts;
      throw new AppError(
        locale === 'ar'
          ? `رمز التحقق غير صحيح. المحاولات المتبقية: ${remaining}`
          : `Invalid verification code. Remaining attempts: ${remaining}`,
        400,
        'INVALID_RESET_CODE'
      );
    }

    const consumed = await prisma.otpChallenge.updateMany({
      where: {
        id: dbChallenge.id,
        status: 'PENDING',
        attempts: { lt: effectiveMaxAttempts },
        expiresAt: { gt: new Date() },
      },
      data: { status: 'VERIFIED', verifiedAt: new Date() },
    });

    if (consumed.count !== 1) {
      throw new AppError(
        locale === 'ar'
          ? 'رمز التحقق مستخدم مسبقاً أو منتهي الصلاحية.'
          : 'Reset code has already been used or expired.',
        400,
        'RESET_CODE_EXPIRED'
      );
    }

    await Promise.all([
      AuthStateService.deleteTempToken('pwd_reset_verified', cleanEmail),
      AuthStateService.deleteBucket(cooldownKey),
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

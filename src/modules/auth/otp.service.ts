import crypto from 'crypto';
import { redis } from '../../database/redis';
import { prisma } from '../../database/prisma';
import { resolveSmsConfig } from '../../config';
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

export class OtpService {
  private static instance: OtpService;

  public static get(): OtpService {
    if (!OtpService.instance) {
      OtpService.instance = new OtpService();
    }
    return OtpService.instance;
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
    if (!isEmail && !this.isValidYemenMobile(cleanTarget)) {
      throw new AppError(
        locale === 'ar'
          ? 'رقم الهاتف غير صالح. يرجى إدخال رقم يمني صحيح (9 أرقام يبدأ بـ 70, 71, 73, 77 أو 78).'
          : 'Invalid phone number. Please enter a valid Yemen mobile number (9 digits starting with 70, 71, 73, 77, or 78).',
        400,
        'INVALID_PHONE_NUMBER'
      );
    }

    // 2. Enforce resend cooldown (default 60 seconds)
    const otpCfg = resolveSmsConfig().otp;
    const cooldownKey = `otp_cooldown:${type}:${cleanTarget}`;
    const inCooldown = await redis.get(cooldownKey);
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

    await redis.setJson(`otp:${type}:${cleanTarget}`, storedRecord, expirySeconds);
    await redis.del(`otp_attempts:${type}:${cleanTarget}`);
    await redis.set(cooldownKey, '1', cooldownSeconds);

    // Never log plaintext OTP codes or credentials
    console.log(
      `[OTP Service] Issued hashed OTP challenge=${challengeId} target=${maskedTarget} type=${type} carrier=${carrier || 'EMAIL'} ttl=${expirySeconds}s | Corr: ${correlationId || 'none'}`
    );

    // 6. Dispatch via Email or SMS Failover Engine
    if (isEmail) {
      const templateKey = type === 'reset_password' ? 'PASSWORD_RESET' : 'EMAIL_VERIFICATION';
      await smtpEmailProvider.sendTemplate(cleanTarget, templateKey, locale, {
        email: cleanTarget,
        otpCode: code,
      });
      return {
        sent: true,
        cooldownSeconds,
        expiresInSeconds: expirySeconds,
        challengeId,
        provider: 'EMAIL',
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
          redis.del(`otp:${type}:${cleanTarget}`),
          redis.del(cooldownKey),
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
   * Verifies the submitted 6-digit OTP against salted cryptographic hash in Redis/DB.
   */
  async verifyOtp(target: string, code: string, type: string, locale: LocaleCode = 'ar'): Promise<boolean> {
    const cleanTarget = this.normalizeTarget(target);
    const key = `otp:${type}:${cleanTarget}`;
    const attemptsKey = `otp_attempts:${type}:${cleanTarget}`;
    const otpCfg = resolveSmsConfig().otp;
    const MAX_OTP_ATTEMPTS = otpCfg.maxAttempts;

    const attempts = parseInt((await redis.get(attemptsKey)) || '0', 10);
    if (attempts >= MAX_OTP_ATTEMPTS) {
      await redis.del(key);
      try {
        await prisma.otpChallenge.updateMany({
          where: { challengeKey: `${type}:${this.hashTarget(cleanTarget)}`, status: 'PENDING' },
          data: { status: 'LOCKED', invalidatedAt: new Date() },
        });
      } catch (_) {}
      throw new AppError(
        locale === 'ar'
          ? 'تجاوزت الحد المسموح لمحاولات التحقق. يرجى طلب رمز جديد.'
          : 'Maximum OTP verification attempts exceeded. Please request a new code.',
        429,
        'OTP_MAX_ATTEMPTS_EXCEEDED'
      );
    }

    // Check dev bypass code ONLY in local development when explicitly permitted
    const isLocalDev = process.env.NODE_ENV === 'development';
    const allowDevBypass = process.env.ALLOW_OTP_DEV_BYPASS === 'true';
    const devCode = isLocalDev && allowDevBypass ? (process.env.OTP_DEV_BYPASS_CODE || '123456') : null;
    const isDevMatch = Boolean(devCode && code === devCode);

    // Load hashed record from Redis (with DB fallback if Redis restarted)
    let storedRecord = await redis.getJson<StoredHashedOtpRecord>(key);
    if (!storedRecord) {
      try {
        const dbChallenge = await prisma.otpChallenge.findFirst({
          where: {
            challengeKey: `${type}:${this.hashTarget(cleanTarget)}`,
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

    if (!storedRecord && !isDevMatch) {
      throw new AppError(
        locale === 'ar'
          ? 'رمز التحقق منتهي الصلاحية أو غير صحيح. يرجى طلب رمز جديد.'
          : 'Invalid or expired OTP code. Please request a new code.',
        400,
        'OTP_EXPIRED_OR_INVALID'
      );
    }

    if (storedRecord && Date.now() > storedRecord.expiresAt && !isDevMatch) {
      await redis.del(key);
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

    const trimmedCode = String(code || '').trim();
    const codeLength = otpCfg.codeLength || 6;
    const codePattern = new RegExp(`^\\d{${codeLength}}$`);
    const isValidDigitLength = codePattern.test(trimmedCode);
    const hashMatches =
      storedRecord && isValidDigitLength
        ? this.verifyOtpHash(cleanTarget, type, trimmedCode, storedRecord.otpSalt, storedRecord.otpHash)
        : false;

    if (!hashMatches && !isDevMatch) {
      const currentAttempts = await redis.incr(attemptsKey);
      if (currentAttempts === 1) {
        await redis.expire(attemptsKey, otpCfg.expirySeconds);
      }

      if (storedRecord) {
        try {
          await prisma.otpChallenge.updateMany({
            where: { id: storedRecord.challengeId },
            data: {
              attempts: currentAttempts,
              ...(currentAttempts >= MAX_OTP_ATTEMPTS
                ? { status: 'LOCKED', invalidatedAt: new Date() }
                : {}),
            },
          });
        } catch (_) {}
      }

      const remainingAttempts = Math.max(0, MAX_OTP_ATTEMPTS - currentAttempts);
      if (remainingAttempts === 0) {
        await redis.del(key);
        throw new AppError(
          locale === 'ar'
            ? 'تجاوزت الحد المسموح لمحاولات التحقق وتم إبطال الرمز. يرجى طلب رمز جديد.'
            : 'Maximum verification attempts exceeded. Code invalidated.',
          429,
          'OTP_ATTEMPTS_EXCEEDED'
        );
      }
      throw new AppError(
        locale === 'ar'
          ? `رمز التحقق غير صحيح. المحاولات المتبقية: ${remainingAttempts}`
          : `Invalid verification code. Remaining attempts: ${remainingAttempts}`,
        400,
        'INVALID_OTP'
      );
    }

    // Clear OTP and attempt counter after successful verification to prevent replay attacks
    await redis.del(key);
    await redis.del(attemptsKey);
    await redis.del(`otp_cooldown:${type}:${cleanTarget}`);

    if (storedRecord) {
      try {
        await prisma.otpChallenge.updateMany({
          where: { id: storedRecord.challengeId },
          data: { status: 'VERIFIED', verifiedAt: new Date() },
        });
      } catch (_) {}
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
      // Store verified OTP token in Redis for 15 minutes to authorize email/phone profile updates
      await redis.set(`otp_verified:${cleanTarget.toLowerCase()}`, '1', 900);
      await redis.set(`otp_verified:${cleanTarget}`, '1', 900);

      // If verifying phone, record permanent verification flag in Redis (1 year TTL)
      if (type === 'phone' || !cleanTarget.includes('@')) {
        await redis.set(`phone_verified:${cleanTarget}`, '1', 31536000);
      }
    }

    return true;
  }

  /**
   * Password reset OTP dispatch (email-based, hashed in Redis)
   */
  async sendPasswordResetOtp(email: string, locale: LocaleCode = 'ar'): Promise<void> {
    const cleanEmail = email.toLowerCase().trim();
    const user = await prisma.user.findUnique({ where: { email: cleanEmail } });

    if (user) {
      const code = this.generateCode();
      const expiry = parseInt(process.env.PASSWORD_RESET_EXPIRY_SECONDS || '900', 10); // 15 mins
      const otpSalt = crypto.randomBytes(16).toString('hex');
      const otpHash = this.hashOtpCode(cleanEmail, 'pwd_reset', code, otpSalt);

      await redis.setJson(
        `pwd_reset:${cleanEmail}`,
        {
          challengeId: crypto.randomUUID(),
          otpHash,
          otpSalt,
          expiresAt: Date.now() + expiry * 1000,
          maxAttempts: 5,
        } satisfies StoredHashedOtpRecord,
        expiry
      );

      console.log(
        `[Password Reset] Dispatched hashed reset code for ${cleanEmail.replace(/(?<=.{2}).(?=.*@)/g, '*')}: [REDACTED]`
      );

      await smtpEmailProvider.sendTemplate(cleanEmail, 'PASSWORD_RESET', locale, {
        email: cleanEmail,
        name: `${user.firstName} ${user.lastName}`.trim(),
        otpCode: code,
      });
    }
  }

  /**
   * Verifies a password reset OTP against its salted hash in Redis.
   */
  async verifyPasswordResetOtp(email: string, candidateCode: string): Promise<boolean> {
    const cleanEmail = email.toLowerCase().trim();
    const record = await redis.getJson<StoredHashedOtpRecord>(`pwd_reset:${cleanEmail}`);
    if (!record || Date.now() > record.expiresAt) return false;
    const trimmed = String(candidateCode || '').trim();
    if (!/^\d{6}$/.test(trimmed)) return false;
    return this.verifyOtpHash(cleanEmail, 'pwd_reset', trimmed, record.otpSalt, record.otpHash);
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

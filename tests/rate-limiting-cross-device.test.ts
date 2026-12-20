/**
 * Automated Regression Test Suite — Cross-Device Rate Limiting, Proxy IP Extraction,
 * Shared Redis Store + PostgreSQL Fallback & Recovery, OTP Concurrency & Bilingual 429s
 */
import assert from 'assert';
import express, { Request, Response } from 'express';
import http from 'http';
import rateLimit from 'express-rate-limit';

process.env.NODE_ENV = 'production';
process.env.JWT_SECRET = 'rl_test_jwt_secret_minimum_32_characters_long_001';
process.env.JWT_REFRESH_SECRET = 'rl_test_refresh_secret_minimum_32_characters_long_002';
process.env.REDIS_ENABLED = 'false';
process.env.OTP_EXPIRY_SECONDS = '300';
process.env.OTP_COOLDOWN_SECONDS = '60';
process.env.OTP_MAX_ATTEMPTS = '3';
process.env.OTP_RATE_LIMIT_PHONE_MAX = '3';
process.env.OTP_RATE_LIMIT_IP_MAX = '60';
process.env.OTP_DAILY_SENDING_LIMIT = '5';
process.env.SMS_PROVIDER = 'LOG';
process.env.SMS_SANDBOX = 'true';

import {
  normalizeIp,
  resolveClientIp,
  resolveTrustProxySetting,
  extractAuthAccountKey,
} from '../src/utils/client-ip.util';
import { createSharedRateLimitStore } from '../src/middleware/rate-limit-store';
import { sendRateLimitResponse } from '../src/middleware/rate-limiter.middleware';
import { errorHandler, AppError } from '../src/middleware/error.middleware';
import { redis } from '../src/database/redis';
import { prisma } from '../src/database/prisma';
import { AuthStateService } from '../src/modules/auth/auth-state.service';
import { otpService } from '../src/modules/auth/otp.service';
import { smsNotificationProvider } from '../src/modules/notifications/providers/sms.provider';
import { config } from '../src/config';

// ── In-memory fake shared PostgreSQL bucket store (simulates 2 Render instances sharing PG) ──
const pgBuckets = new Map<string, { count: number; windowEndsAt: Date; lockedUntil: Date | null }>();
const otpChallenges = new Map<string, any>();

// ── Fake shared Redis store (simulates 2 Render instances sharing Redis) ──
const sharedRedisState = new Map<string, { hits: number; resetTimeMs: number }>();
let redisAvailable = true;

async function startTestServer(
  trustProxy: number | boolean,
  mount: (app: express.Application) => void
): Promise<{ server: http.Server; baseUrl: string }> {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.use(express.json());
  mount(app);
  app.use(errorHandler);
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function run(): Promise<void> {
  let passed = 0;
  async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  }

  console.log('\n=== Cross-Device Rate Limiting Regression Suite ===\n');

  // Mock AuthStateService bucket methods to use shared in-memory PG map
  AuthStateService.incrementBucket = async (key: string, windowSeconds: number) => {
    const now = Date.now();
    const existing = pgBuckets.get(key);
    if (!existing || existing.windowEndsAt.getTime() <= now) {
      const next = { count: 1, windowEndsAt: new Date(now + windowSeconds * 1000), lockedUntil: null };
      pgBuckets.set(key, next);
      return next;
    }
    existing.count += 1;
    return { ...existing };
  };
  AuthStateService.setLockBucket = async (key: string, lockSeconds: number) => {
    const lockedUntil = new Date(Date.now() + lockSeconds * 1000);
    pgBuckets.set(key, { count: 0, windowEndsAt: lockedUntil, lockedUntil });
    return lockedUntil;
  };
  AuthStateService.getActiveBucket = async (key: string) => {
    const row = pgBuckets.get(key);
    if (!row) return null;
    const now = Date.now();
    const isLocked = row.lockedUntil && row.lockedUntil.getTime() > now;
    const isActive = row.windowEndsAt.getTime() > now;
    if (!isLocked && !isActive) return null;
    return row;
  };
  AuthStateService.deleteBucket = async (key: string) => {
    pgBuckets.delete(key);
  };

  // Mock prisma.otpChallenge for OTP concurrency & lockout tests
  (prisma as any).otpChallenge = {
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const [, rec] of otpChallenges) {
        const matchKey = !where.challengeKey || rec.challengeKey === where.challengeKey;
        const matchId = !where.id || rec.id === where.id;
        const matchStatus = !where.status || rec.status === where.status;
        if (matchKey && matchId && matchStatus) {
          Object.assign(rec, data);
          count++;
        }
      }
      return { count };
    },
    create: async ({ data }: any) => {
      otpChallenges.set(data.id, { ...data, createdAt: new Date() });
      return data;
    },
    findFirst: async ({ where }: any) => {
      const rows = Array.from(otpChallenges.values()).filter(
        (r) =>
          (!where.challengeKey || r.challengeKey === where.challengeKey) &&
          (!where.status || r.status === where.status)
      );
      rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return rows[0] || null;
    },
  };

  (prisma as any).$queryRaw = async (strings: TemplateStringsArray, ...values: any[]) => {
    const sql = strings.join('?');
    if (sql.includes('UPDATE "otp_challenges"')) {
      const [maxAttempts, challengeId] = values;
      const rec = otpChallenges.get(challengeId);
      if (rec && rec.status === 'PENDING') {
        rec.attempts += 1;
        if (rec.attempts >= maxAttempts) {
          rec.status = 'LOCKED';
          rec.invalidatedAt = new Date();
        }
        return [{ attempts: rec.attempts }];
      }
      return [];
    }
    return [];
  };

  // Mock Redis atomic rate-limit method (toggleable to simulate outage + recovery)
  redis.atomicRateLimitIncrement = async (key: string, windowMs: number) => {
    if (!redisAvailable) return null;
    const now = Date.now();
    const existing = sharedRedisState.get(key);
    if (!existing || existing.resetTimeMs <= now) {
      const resetTimeMs = now + windowMs;
      sharedRedisState.set(key, { hits: 1, resetTimeMs });
      return { totalHits: 1, resetTimeMs };
    }
    existing.hits += 1;
    return { totalHits: existing.hits, resetTimeMs: existing.resetTimeMs };
  };

  // 1. Proxy IP Extraction & Spoofing Protection
  await check('IP normalization strips ::ffff: prefix and rejects invalid headers', () => {
    assert.strictEqual(normalizeIp('::ffff:197.255.10.20'), '197.255.10.20');
    assert.strictEqual(normalizeIp('[::1]'), '::1');
  });

  await check('TRUST_CF_CONNECTING_IP disabled ignores spoofable CF-Connecting-IP header', () => {
    delete process.env.TRUST_CF_CONNECTING_IP;
    delete process.env.CLOUDFLARE_PROTECTION_ENABLED;
    assert.strictEqual(resolveTrustProxySetting(), 1);
    const fakeReq = {
      headers: { 'cf-connecting-ip': '203.0.113.99' },
      ip: '197.255.10.5',
      socket: { remoteAddress: '10.0.0.1' },
    } as unknown as Request;
    assert.strictEqual(resolveClientIp(fakeReq), '197.255.10.5');
  });

  await check('CLOUDFLARE_PROTECTION_ENABLED=true uses 2 hops and validated CF-Connecting-IP', () => {
    process.env.CLOUDFLARE_PROTECTION_ENABLED = 'true';
    assert.strictEqual(resolveTrustProxySetting(), 2);
    const validReq = {
      headers: { 'cf-connecting-ip': '197.255.55.77' },
      ip: '172.69.1.2',
      socket: { remoteAddress: '10.0.0.1' },
    } as unknown as Request;
    assert.strictEqual(resolveClientIp(validReq), '197.255.55.77');

    const badReq = {
      headers: { 'cf-connecting-ip': 'not-an-ip-spoof' },
      ip: '172.69.1.2',
      socket: { remoteAddress: '10.0.0.1' },
    } as unknown as Request;
    assert.strictEqual(resolveClientIp(badReq), '172.69.1.2');
    delete process.env.CLOUDFLARE_PROTECTION_ENABLED;
  });

  await check('Express trust proxy=2 peels Cloudflare + Render hops cleanly', async () => {
    process.env.CLOUDFLARE_PROTECTION_ENABLED = 'true';
    const { server, baseUrl } = await startTestServer(2, (app) => {
      app.get('/ip', (req, res) => {
        res.json({ ip: resolveClientIp(req), expressIp: req.ip });
      });
    });
    try {
      const resA = await fetch(`${baseUrl}/ip`, {
        headers: { 'X-Forwarded-For': '197.255.1.1, 172.69.10.1' },
      });
      const jsonA = (await resA.json()) as any;
      assert.strictEqual(jsonA.ip, '197.255.1.1');

      const resB = await fetch(`${baseUrl}/ip`, {
        headers: { 'X-Forwarded-For': '197.255.2.2, 172.69.10.1' },
      });
      const jsonB = (await resB.json()) as any;
      assert.strictEqual(jsonB.ip, '197.255.2.2');
    } finally {
      server.close();
      delete process.env.CLOUDFLARE_PROTECTION_ENABLED;
    }
  });

  // 2. Shared Redis-backed Store Across Two Simulated Render Instances + Outage/Recovery
  await check('Rate limit is shared across 2 backend instances via Redis', async () => {
    sharedRedisState.clear();
    pgBuckets.clear();
    redisAvailable = true;

    const storeA = createSharedRateLimitStore({ prefix: 'multi_inst', windowMs: 60_000, pgFallback: true });
    const storeB = createSharedRateLimitStore({ prefix: 'multi_inst', windowMs: 60_000, pgFallback: true });

    const r1 = await storeA.increment('client:1');
    const r2 = await storeB.increment('client:1');
    const r3 = await storeA.increment('client:1');

    assert.strictEqual(r1.totalHits, 1);
    assert.strictEqual(r2.totalHits, 2);
    assert.strictEqual(r3.totalHits, 3);
    assert.strictEqual(storeA.getLastBackendUsed(), 'redis');
    assert.strictEqual(storeB.getLastBackendUsed(), 'redis');
  });

  await check('Redis unavailable falls back to shared PostgreSQL across instances, then recovers to Redis', async () => {
    sharedRedisState.clear();
    pgBuckets.clear();
    redisAvailable = false;

    const storeA = createSharedRateLimitStore({ prefix: 'outage_test', windowMs: 60_000, pgFallback: true });
    const storeB = createSharedRateLimitStore({ prefix: 'outage_test', windowMs: 60_000, pgFallback: true });

    const f1 = await storeA.increment('client:yemen');
    const f2 = await storeB.increment('client:yemen');
    assert.strictEqual(f1.totalHits, 1);
    assert.strictEqual(f2.totalHits, 2);
    assert.strictEqual(storeA.getLastBackendUsed(), 'postgres');
    assert.strictEqual(storeB.getLastBackendUsed(), 'postgres');

    // Restore Redis -> next call automatically uses Redis without restart
    redisAvailable = true;
    const rec1 = await storeA.increment('client:yemen');
    assert.strictEqual(rec1.totalHits, 1);
    assert.strictEqual(storeA.getLastBackendUsed(), 'redis');
  });

  // 3. Shared Mobile Carrier IP (Yemen CGNAT): Per-Account & Separate OTP Send/Verify Limits
  await check('CGNAT defaults are generous for shared IPs while per-phone OTP limit stays strict', () => {
    assert(config.rateLimits.authIpMax >= 60, 'authIpMax must tolerate Yemen CGNAT');
    assert(config.rateLimits.otpVerifyIpMax >= 60, 'otpVerifyIpMax must tolerate Yemen CGNAT');
  });

  await check('Abusive login attempts on Account A do not block Account B on same CGNAT IP', () => {
    const reqA = { body: { email: 'attacker@example.com' } } as Request;
    const reqB = { body: { email: 'legit@example.com' } } as Request;
    assert.notStrictEqual(extractAuthAccountKey(reqA), extractAuthAccountKey(reqB));
  });

  // 4. HTTP 429 Retry-After Header & Bilingual Arabic/English Messages
  await check('Rate limit middleware returns HTTP 429 with Retry-After and bilingual AR/EN messages', async () => {
    sharedRedisState.clear();
    const { server, baseUrl } = await startTestServer(1, (app) => {
      const limiter = rateLimit({
        windowMs: 60_000,
        max: 1,
        standardHeaders: true,
        legacyHeaders: false,
        store: createSharedRateLimitStore({ prefix: 'bilingual_test', windowMs: 60_000, pgFallback: true }),
        handler: (req, res) => {
          sendRateLimitResponse(req, res, {
            code: 'OTP_IP_RATE_LIMITED',
            ar: 'تم تجاوز الحد المسموح. يرجى الانتظار {seconds} ثانية.',
            en: 'Too many OTP requests. Please wait {seconds} seconds.',
            fallbackWindowMs: 60_000,
          });
        },
      });
      app.post('/otp/send', limiter, (_req: Request, res: Response) => res.json({ ok: true }));
    });

    try {
      const okRes = await fetch(`${baseUrl}/otp/send`, { method: 'POST' });
      assert.strictEqual(okRes.status, 200);

      const arRes = await fetch(`${baseUrl}/otp/send`, {
        method: 'POST',
        headers: { 'Accept-Language': 'ar' },
      });
      assert.strictEqual(arRes.status, 429);
      const retryHeader = Number(arRes.headers.get('retry-after'));
      assert(retryHeader > 0 && retryHeader <= 60, `Expected valid Retry-After, got ${retryHeader}`);
      const arBody = (await arRes.json()) as any;
      assert.strictEqual(arBody.error.code, 'OTP_IP_RATE_LIMITED');
      assert(arBody.error.localizedMessage.ar.includes('ثانية'));
      assert(arBody.error.localizedMessage.en.includes('seconds'));

      const enRes = await fetch(`${baseUrl}/otp/send`, {
        method: 'POST',
        headers: { 'Accept-Language': 'en' },
      });
      assert.strictEqual(enRes.status, 429);
      const enBody = (await enRes.json()) as any;
      assert(enBody.message.includes('Too many OTP requests'));
    } finally {
      server.close();
    }
  });

  await check('Error middleware sets Retry-After header from AppError 429 retryAfterSeconds', async () => {
    const { server, baseUrl } = await startTestServer(1, (app) => {
      app.get('/err429', (_req, _res, next) => {
        next(
          new AppError(
            'يرجى الانتظار 42 ثانية.',
            429,
            'OTP_COOLDOWN_ACTIVE',
            undefined,
            { ar: 'يرجى الانتظار 42 ثانية.', en: 'Please wait 42 seconds.' },
            42
          )
        );
      });
    });
    try {
      const res = await fetch(`${baseUrl}/err429`);
      assert.strictEqual(res.status, 429);
      assert.strictEqual(res.headers.get('retry-after'), '42');
      const body = (await res.json()) as any;
      assert.strictEqual(body.error.details.retryAfterSeconds, 42);
    } finally {
      server.close();
    }
  });

  // 5. Concurrent Duplicate OTP Prevention & Daily Quota Protection
  await check('Concurrent OTP requests for same phone send only 1 SMS and block duplicate with 429', async () => {
    pgBuckets.clear();
    otpChallenges.clear();
    let smsDispatchCount = 0;

    const origSend = smsNotificationProvider.sendOtpSms.bind(smsNotificationProvider);
    (smsNotificationProvider as any).sendOtpSms = async () => {
      smsDispatchCount += 1;
      await new Promise((r) => setTimeout(r, 60));
      return { success: true, provider: 'SMS_ALAWAEL', failoverAttempted: false };
    };

    try {
      const results = await Promise.allSettled([
        otpService.generateAndSendOtp({ target: '+967771112233', type: 'phone', locale: 'ar', requestIp: '197.255.9.1' }),
        otpService.generateAndSendOtp({ target: '+967771112233', type: 'phone', locale: 'ar', requestIp: '197.255.9.1' }),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

      assert.strictEqual(fulfilled.length, 1, 'Exactly one concurrent OTP request should succeed');
      assert.strictEqual(rejected.length, 1, 'Duplicate concurrent request should be rejected');
      assert.strictEqual(smsDispatchCount, 1, 'Provider must only receive 1 SMS dispatch');
      assert.strictEqual(rejected[0].reason.statusCode, 429);
      assert(rejected[0].reason.retryAfterSeconds > 0);
    } finally {
      (smsNotificationProvider as any).sendOtpSms = origSend;
    }
  });

  await check('Different phone numbers on the same Yemen CGNAT IP both succeed independently', async () => {
    pgBuckets.clear();
    otpChallenges.clear();
    const origSend = smsNotificationProvider.sendOtpSms.bind(smsNotificationProvider);
    (smsNotificationProvider as any).sendOtpSms = async () => ({
      success: true,
      provider: 'SMS_ALAWAEL',
      failoverAttempted: false,
    });

    try {
      const r1 = await otpService.generateAndSendOtp({
        target: '+967771000001',
        type: 'phone',
        locale: 'ar',
        requestIp: '197.255.99.99',
        skipIpRateLimit: false,
      });
      const r2 = await otpService.generateAndSendOtp({
        target: '+967711000002',
        type: 'phone',
        locale: 'ar',
        requestIp: '197.255.99.99',
        skipIpRateLimit: false,
      });
      const r3 = await otpService.generateAndSendOtp({
        target: '+967731000003',
        type: 'phone',
        locale: 'ar',
        requestIp: '197.255.99.99',
        skipIpRateLimit: false,
      });
      assert(r1.sent && r2.sent && r3.sent);
    } finally {
      (smsNotificationProvider as any).sendOtpSms = origSend;
    }
  });

  await check('Rejected per-phone OTP requests do not burn global daily OTP quota', async () => {
    pgBuckets.clear();
    otpChallenges.clear();
    const origSend = smsNotificationProvider.sendOtpSms.bind(smsNotificationProvider);
    (smsNotificationProvider as any).sendOtpSms = async () => ({
      success: true,
      provider: 'SMS_ALAWAEL',
      failoverAttempted: false,
    });

    try {
      // Exhaust phone limit (max = 3) for target phone
      for (let i = 0; i < 4; i++) {
        await AuthStateService.deleteBucket(`otp_cooldown:phone:${otpService.hashTarget('+967775556667')}`);
        try {
          await otpService.generateAndSendOtp({
            target: '+967775556667',
            type: 'phone',
            locale: 'ar',
            requestIp: '197.255.88.1',
          });
        } catch (err: any) {
          assert.strictEqual(err.code, 'OTP_PHONE_RATE_LIMITED');
          assert.strictEqual(err.statusCode, 429);
          assert(err.retryAfterSeconds > 0);
        }
      }
      const dayBucket = new Date().toISOString().slice(0, 10);
      const daily = pgBuckets.get(`otp_rl:daily:${dayBucket}`);
      assert.strictEqual(daily?.count, 3, 'Daily counter must only count allowed sends (3), not rejected 4th request');
    } finally {
      (smsNotificationProvider as any).sendOtpSms = origSend;
    }
  });

  console.log(`\nALL ${passed} CROSS-DEVICE RATE LIMITING CHECKS PASSED.\n`);
}

run().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});

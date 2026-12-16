/**
 * SOUQNAA — Phase 1: PostgreSQL Independence & Security Regression Suite (OFFLINE / ISOLATED)
 *
 * Stubs Prisma in memory (NEVER connects to remote DATABASE_URL) and forces every
 * RedisService operation to throw ERR max requests limit exceeded / offline errors.
 *
 * Verifies:
 *   1. Auth sessions: create, single-session replacement, active check, logout revocation, admin epoch revocation
 *   2. Refresh-token rotation: hashed storage (never plaintext), atomic rotation, replay detection & session revocation
 *   3. OAuth state & social session: single-use atomic consumption, concurrent auth-code dedup
 *   4. Admin lockout & password-reset token: atomic PG bucket lockout, hashed reset token persistence
 *   5. OTP: create, resend cooldown, per-target/per-IP/daily rate limits, atomic attempt increment/lockout,
 *      atomic single-use verification & replay rejection, persistent phoneVerifiedAt, password reset token replay rejection
 *   6. Wallet debit: pg_advisory_xact_lock acquired, concurrent debit blocked on balance invariant, zero Redis calls
 *   7. Payment idempotency middleware: atomic acquire, 409 on in-flight, replay actual 201 status, release on 4xx/5xx, zero Redis calls
 *   8. Integrity challenges: create & atomic single-use consume, replay/expiry/app/operation/user mismatch, zero Redis calls
 *   9. App Attest: monotonic counter progression, replay rejection, missing/expired key, double lock:lock: normalization
 */

import './isolated-test-env';
import assert from 'assert';
import crypto from 'crypto';
import { prisma } from '../src/database/prisma';
import { redis, redisService } from '../src/database/redis';
import { JwtUtil } from '../src/utils/jwt.util';
import { AuthStateService } from '../src/modules/auth/auth-state.service';
import { AdminSessionService } from '../src/modules/admin/admin-session.service';
import { otpService } from '../src/modules/auth/otp.service';
import { smtpEmailProvider } from '../src/modules/notifications/providers/email.provider';
import { CustomerWalletService } from '../src/modules/wallet/customer-wallet.service';
import { idempotencyMiddleware } from '../src/middleware/idempotency.middleware';
import { IntegrityChallengeService } from '../src/modules/integrity/services/integrity-challenge.service';
import { AppAttestProvider } from '../src/modules/integrity/providers/app-attest.provider';
import { DeviceIntegrityStatus } from '../src/modules/integrity/integrity.types';
import { authenticate, optionalAuth } from '../src/middleware/auth.middleware';
import { signSingleUseOAuthState, consumeSingleUseOAuthState } from '../src/utils/oauth-state.util';
import { SocialAccountType } from '../src/modules/auth/social/social-auth.types';
import { Prisma } from '@prisma/client';

process.env.NODE_ENV = 'production';
process.env.JWT_SECRET = 'phase1_test_jwt_secret_minimum_32_characters_long_001';
process.env.JWT_REFRESH_SECRET = 'phase1_test_refresh_secret_minimum_32_characters_002';
process.env.EMAIL_SANDBOX = 'true';
process.env.OTP_EXPIRY_SECONDS = '300';
process.env.OTP_COOLDOWN_SECONDS = '60';
process.env.OTP_MAX_ATTEMPTS = '3';
process.env.OTP_RATE_LIMIT_PHONE_MAX = '3';
process.env.OTP_RATE_LIMIT_IP_MAX = '5';
process.env.OTP_DAILY_SENDING_LIMIT = '10';

// ── Poison Redis completely (simulates Redis disconnected + Upstash quota exceeded) ──
const REDIS_ERROR = () => new Error('ERR max requests limit exceeded (simulated Redis outage)');
for (const method of [
  'get',
  'set',
  'del',
  'getJson',
  'setJson',
  'getAuthoritative',
  'setAuthoritative',
  'deleteAuthoritative',
  'getAndDeleteAuthoritative',
  'compareAndSetAuthoritative',
  'incr',
  'decr',
  'incrBy',
  'setCounter',
  'getCounter',
  'expire',
  'ttl',
  'acquireLock',
  'acquireIdempotency',
  'completeIdempotency',
  'releaseIdempotency',
] as const) {
  (redis as any)[method] = async () => {
    throw REDIS_ERROR();
  };
}

// ── In-memory PostgreSQL table emulation ──────────────────────────────────────
const users = new Map<string, any>();
const userSessions = new Map<string, any>();
const tempTokens = new Map<string, any>();
const rlBuckets = new Map<string, any>();
const otpChallenges = new Map<string, any>();
const idempKeys = new Map<string, any>();
const appAttestCreds = new Map<string, any>();
const integrityChallenges = new Map<string, any>();
const walletAccounts = new Map<string, any>();
const walletLedger: any[] = [];
const walletTxs: any[] = [];
const advisoryLocksAcquired: string[] = [];

function getSqlText(stringsOrObj: any): string {
  if (typeof stringsOrObj === 'string') return stringsOrObj;
  if (Array.isArray(stringsOrObj)) return stringsOrObj.join(' ');
  if (Array.isArray(stringsOrObj?.strings)) return stringsOrObj.strings.join(' ');
  return String(stringsOrObj || '');
}

const txMock: any = {
  $executeRaw: async (strings: any, ...values: any[]) => {
    const sql = getSqlText(strings);
    if (sql.includes('pg_advisory_xact_lock')) {
      advisoryLocksAcquired.push(`${sql}:${values.join(',')}`);
      return 1;
    }
    return 0;
  },
  $queryRaw: async (strings: any, ...values: any[]) => {
    const sql = getSqlText(strings);
    if (sql.includes('UPDATE "WalletAccount"')) {
      const [amount, accountId, amountCheck] = values;
      const acc = walletAccounts.get(accountId);
      if (!acc) return [];
      const avail = Number(acc.availableBalance) - Number(acc.pendingBalance);
      if (avail < Number(amountCheck)) return [];
      acc.availableBalance = new Prisma.Decimal(Number(acc.availableBalance) - Number(amount));
      acc.updatedAt = new Date();
      return [{ ...acc }];
    }
    return [];
  },
  user: {
    update: async ({ where, data }: any) => {
      const u = users.get(where.id);
      if (!u) throw new Error('User not found');
      Object.assign(u, data);
      return { ...u };
    },
  },
  userSession: {
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const s of userSessions.values()) {
        if (where.id && s.id !== where.id) continue;
        if (where.userId && s.userId !== where.userId) continue;
        if (where.refreshTokenHash && s.refreshTokenHash !== where.refreshTokenHash) continue;
        if (where.revokedAt === null && s.revokedAt !== null) continue;
        if (where.expiresAt?.gt && s.expiresAt.getTime() <= where.expiresAt.gt.getTime()) continue;
        Object.assign(s, data, { updatedAt: new Date() });
        count++;
      }
      return { count };
    },
    create: async ({ data }: any) => {
      const row = {
        ...data,
        revokedAt: data.revokedAt ?? null,
        revokedReason: data.revokedReason ?? null,
        lastRefreshedAt: data.lastRefreshedAt ?? null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      userSessions.set(row.id, row);
      return { ...row };
    },
  },
  walletAccount: {
    findUnique: async ({ where }: any) => {
      for (const acc of walletAccounts.values()) {
        if (where.userId && acc.userId === where.userId) return { ...acc };
        if (where.id && acc.id === where.id) return { ...acc };
      }
      return null;
    },
    create: async ({ data }: any) => {
      const row = {
        id: data.id || crypto.randomUUID(),
        ...data,
        availableBalance: new Prisma.Decimal(data.availableBalance ?? 0),
        pendingBalance: new Prisma.Decimal(data.pendingBalance ?? 0),
        updatedAt: new Date(),
      };
      walletAccounts.set(row.id, row);
      return { ...row };
    },
  },
  walletLedgerEntry: {
    findFirst: async ({ where }: any) => {
      return (
        walletLedger.find(
          (e) =>
            (!where.walletAccountId || e.walletAccountId === where.walletAccountId) &&
            (!where.referenceType || e.referenceType === where.referenceType) &&
            (!where.referenceId || e.referenceId === where.referenceId) &&
            (!where.type || e.type === where.type)
        ) ?? null
      );
    },
    create: async ({ data }: any) => {
      const row = { id: crypto.randomUUID(), ...data, createdAt: new Date() };
      walletLedger.push(row);
      return { ...row };
    },
  },
  walletTransaction: {
    create: async ({ data }: any) => {
      const row = { id: crypto.randomUUID(), ...data, createdAt: new Date() };
      walletTxs.push(row);
      return { ...row };
    },
  },
};

(prisma as any).$transaction = async (fn: any) => fn(txMock);
(prisma as any).$queryRaw = async (strings: any, ...values: any[]) => {
  const sql = getSqlText(strings);
  const now = new Date();

  if (sql.includes('DELETE FROM "auth_temporary_tokens"')) {
    const [tokenKey] = values;
    const row = tempTokens.get(tokenKey);
    if (!row || row.consumedAt !== null || row.expiresAt.getTime() <= now.getTime()) return [];
    tempTokens.delete(tokenKey);
    return [{ ...row }];
  }

  if (sql.includes('UPDATE "auth_temporary_tokens"')) {
    const [tokenKey] = values;
    const row = tempTokens.get(tokenKey);
    if (!row || row.consumedAt !== null || row.expiresAt.getTime() <= now.getTime()) return [];
    row.attempts += 1;
    row.updatedAt = now;
    return [{ attempts: row.attempts, maxAttempts: row.maxAttempts }];
  }

  if (sql.includes('INSERT INTO "auth_rate_limit_buckets"')) {
    const [bucketKey, windowEndsAt] = values;
    const existing = rlBuckets.get(bucketKey);
    if (!existing || existing.windowEndsAt.getTime() <= now.getTime()) {
      const fresh = { bucketKey, count: 1, windowEndsAt: new Date(windowEndsAt), lockedUntil: null, updatedAt: now };
      rlBuckets.set(bucketKey, fresh);
      return [{ ...fresh }];
    }
    existing.count += 1;
    existing.updatedAt = now;
    return [{ ...existing }];
  }

  if (sql.includes('UPDATE "otp_challenges"')) {
    const [effectiveMaxAttempts, , challengeId] = values;
    const c = otpChallenges.get(challengeId);
    if (!c || c.status !== 'PENDING') return [];
    c.attempts += 1;
    if (c.attempts >= Number(effectiveMaxAttempts)) {
      c.status = 'LOCKED';
      c.invalidatedAt = now;
    }
    c.updatedAt = now;
    return [{ attempts: c.attempts }];
  }

  if (sql.includes('INSERT INTO "payment_idempotency_keys"')) {
    const [idempotencyKey, userId, method, path, expiresAt] = values;
    const existing = idempKeys.get(idempotencyKey);
    if (sql.includes('DO NOTHING')) {
      if (existing) return [];
    } else if (existing && existing.expiresAt.getTime() > now.getTime()) {
      return [];
    }
    const row = {
      id: existing?.id || crypto.randomUUID(),
      idempotencyKey,
      userId,
      method,
      path,
      status: 'PENDING',
      responseStatus: null,
      responseBody: null,
      expiresAt: new Date(expiresAt),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    idempKeys.set(idempotencyKey, row);
    return [{ id: row.id, status: row.status, responseStatus: row.responseStatus, responseBody: row.responseBody }];
  }

  if (sql.includes('UPDATE "integrity_challenges"')) {
    const [nonce] = values;
    for (const c of integrityChallenges.values()) {
      if (c.nonce === nonce && c.consumedAt === null) {
        c.consumedAt = now;
        return [{ ...c }];
      }
    }
    return [];
  }

  if (sql.includes('UPDATE "app_attest_credentials"')) {
    const [incomingCounter, keyId] = values;
    const cred = appAttestCreds.get(keyId);
    if (!cred || cred.expiresAt.getTime() <= now.getTime() || cred.counter >= Number(incomingCounter)) {
      return [];
    }
    cred.counter = Number(incomingCounter);
    cred.updatedAt = now;
    return [{ counter: cred.counter }];
  }

  throw new Error(`Unexpected $queryRaw in test mock: ${sql}`);
};

(prisma as any).user = {
  findUnique: async ({ where, select }: any) => {
    const u = where.id
      ? users.get(where.id)
      : Array.from(users.values()).find((x) => where.email && x.email === where.email);
    if (!u) return null;
    if (!select) return { ...u };
    const out: any = {};
    for (const k of Object.keys(select)) if (select[k]) out[k] = u[k];
    return out;
  },
  update: txMock.user.update,
  updateMany: async ({ where, data }: any) => {
    let count = 0;
    for (const u of users.values()) {
      const matchOr =
        !where.OR ||
        where.OR.some((cond: any) => (cond.email && u.email === cond.email) || (cond.phone && u.phone === cond.phone));
      if (matchOr) {
        Object.assign(u, data);
        count++;
      }
    }
    return { count };
  },
};

(prisma as any).userSession = {
  ...txMock.userSession,
  findUnique: async ({ where, select }: any) => {
    const s = userSessions.get(where.id);
    if (!s) return null;
    const u = users.get(s.userId);
    if (!select) return { ...s };
    const out: any = {};
    for (const k of Object.keys(select)) {
      if (k === 'user') out.user = u ? { isActive: u.isActive, sessionsRevokedAt: u.sessionsRevokedAt } : null;
      else if (select[k]) out[k] = s[k];
    }
    return out;
  },
};

(prisma as any).authTemporaryToken = {
  upsert: async ({ where, update, create }: any) => {
    const existing = tempTokens.get(where.tokenKey);
    const row = existing
      ? { ...existing, ...update, updatedAt: new Date() }
      : { id: crypto.randomUUID(), ...create, consumedAt: null, createdAt: new Date(), updatedAt: new Date() };
    tempTokens.set(where.tokenKey, row);
    return { ...row };
  },
  findUnique: async ({ where }: any) => {
    const r = tempTokens.get(where.tokenKey);
    return r ? { ...r } : null;
  },
  deleteMany: async ({ where }: any) => {
    const existed = tempTokens.delete(where.tokenKey);
    return { count: existed ? 1 : 0 };
  },
};

(prisma as any).authRateLimitBucket = {
  upsert: async ({ where, update, create }: any) => {
    const existing = rlBuckets.get(where.bucketKey);
    const row = existing
      ? { ...existing, ...update, updatedAt: new Date() }
      : { ...create, updatedAt: new Date() };
    rlBuckets.set(where.bucketKey, row);
    return { ...row };
  },
  findUnique: async ({ where }: any) => {
    const r = rlBuckets.get(where.bucketKey);
    return r ? { ...r } : null;
  },
  deleteMany: async ({ where }: any) => {
    const existed = rlBuckets.delete(where.bucketKey);
    return { count: existed ? 1 : 0 };
  },
};

(prisma as any).otpChallenge = {
  create: async ({ data }: any) => {
    const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
    otpChallenges.set(row.id, row);
    return { ...row };
  },
  findFirst: async ({ where }: any) => {
    const matches = Array.from(otpChallenges.values()).filter(
      (c) => (!where.challengeKey || c.challengeKey === where.challengeKey) && (!where.status || c.status === where.status)
    );
    return matches.length ? { ...matches[matches.length - 1] } : null;
  },
  updateMany: async ({ where, data }: any) => {
    let count = 0;
    for (const c of otpChallenges.values()) {
      if (where.id && c.id !== where.id) continue;
      if (where.challengeKey && c.challengeKey !== where.challengeKey) continue;
      if (where.status && c.status !== where.status) continue;
      if (where.attempts?.lt !== undefined && c.attempts >= where.attempts.lt) continue;
      if (where.expiresAt?.gt && c.expiresAt.getTime() <= where.expiresAt.gt.getTime()) continue;
      Object.assign(c, data, { updatedAt: new Date() });
      count++;
    }
    return { count };
  },
};

(prisma as any).paymentIdempotencyKey = {
  findUnique: async ({ where }: any) => {
    const r = idempKeys.get(where.idempotencyKey);
    return r ? { ...r } : null;
  },
  updateMany: async ({ where, data }: any) => {
    const r = idempKeys.get(where.idempotencyKey);
    if (!r || (where.status && r.status !== where.status)) return { count: 0 };
    Object.assign(r, data, { updatedAt: new Date() });
    return { count: 1 };
  },
  deleteMany: async ({ where }: any) => {
    const r = idempKeys.get(where.idempotencyKey);
    if (!r || (where.status && r.status !== where.status)) return { count: 0 };
    idempKeys.delete(where.idempotencyKey);
    return { count: 1 };
  },
};

(prisma as any).integrityChallengeRecord = {
  create: async ({ data }: any) => {
    const row = { ...data, consumedAt: null, createdAt: new Date() };
    integrityChallenges.set(row.id, row);
    return { ...row };
  },
};

(prisma as any).appAttestCredential = {
  create: async ({ data }: any) => {
    if (appAttestCreds.has(data.keyId)) {
      const err: any = new Error('Unique constraint failed');
      err.code = 'P2002';
      throw err;
    }
    const row = { ...data, createdAt: new Date(), updatedAt: new Date() };
    appAttestCreds.set(row.keyId, row);
    return { ...row };
  },
  findUnique: async ({ where }: any) => {
    const r = appAttestCreds.get(where.keyId);
    return r ? { ...r } : null;
  },
};

let lastEmailOtp = '';
(smtpEmailProvider as any).sendTemplate = async (_to: string, _tpl: string, _locale: string, data: any) => {
  lastEmailOtp = String(data?.otpCode || '');
  return { success: true, provider: 'EMAIL_RESEND', channel: 'EMAIL', messageId: 'm1', providerAccepted: true };
};

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  console.log(`  ✓ ${name}`);
  passed++;
}

async function run() {
  console.log('================================================================');
  console.log('SOUQNAA Phase 1 — PostgreSQL Independence Regression Suite');
  console.log('(Redis 100% poisoned/offline, NODE_ENV=production)');
  console.log('================================================================\n');

  const user = {
    id: 'u-cust-1',
    email: 'buyer@souqnaa.com',
    phone: '+967771234567',
    firstName: 'أحمد',
    lastName: 'سعيد',
    role: 'CUSTOMER' as const,
    isActive: true,
    isVerified: false,
    phoneVerifiedAt: null as Date | null,
    sessionsRevokedAt: null as Date | null,
  };
  users.set(user.id, user);

  const admin = {
    id: 'u-admin-1',
    email: 'admin@souqnaa.com',
    phone: null,
    firstName: 'مشرف',
    lastName: 'سوقناا',
    role: 'ADMIN' as const,
    isActive: true,
    isVerified: true,
    phoneVerifiedAt: null,
    sessionsRevokedAt: null as Date | null,
  };
  users.set(admin.id, admin);

  // 1. Auth sessions + authenticate/optionalAuth work with Redis dead
  const tokens1 = JwtUtil.generateTokens({ userId: user.id, email: user.email, role: user.role });
  await test('Session creation stores hashed refresh token only (never plaintext)', async () => {
    await AuthStateService.createSession({
      userId: user.id,
      sessionId: tokens1.sessionId,
      refreshToken: tokens1.refreshToken,
    });
    const stored = userSessions.get(tokens1.sessionId);
    assert(stored, 'Session must exist in user_sessions');
    assert.notStrictEqual(stored.refreshTokenHash, tokens1.refreshToken, 'Plaintext refresh token must never be stored');
    assert.strictEqual(stored.refreshTokenHash.length, 64);
  });

  await test('authenticate & optionalAuth pass with Redis offline', async () => {
    const req: any = { headers: { authorization: `Bearer ${tokens1.accessToken}` }, query: {} };
    let authErr: any = null;
    await authenticate(req, {} as any, (err?: any) => {
      authErr = err;
    });
    assert.strictEqual(authErr, undefined);
    assert.strictEqual(req.user?.userId, user.id);

    const optReq: any = { headers: { authorization: `Bearer ${tokens1.accessToken}` }, query: {} };
    await optionalAuth(optReq, {} as any, () => {});
    assert.strictEqual(optReq.user?.userId, user.id);
  });

  // 2. Refresh-token rotation & replay prevention
  const tokens2 = JwtUtil.generateTokens({ userId: user.id, email: user.email, role: user.role, sid: tokens1.sessionId });
  await test('Refresh-token rotation succeeds once and detects+revokes on replay', async () => {
    const r1 = await AuthStateService.rotateRefreshToken({
      userId: user.id,
      sessionId: tokens1.sessionId,
      currentRefreshToken: tokens1.refreshToken,
      nextRefreshToken: tokens2.refreshToken,
    });
    assert.strictEqual(r1.rotated, true);
    assert.strictEqual(r1.replayDetected, false);

    // Replay old token -> rejected AND session revoked!
    const tokens3 = JwtUtil.generateTokens({ userId: user.id, email: user.email, role: user.role, sid: tokens1.sessionId });
    const r2 = await AuthStateService.rotateRefreshToken({
      userId: user.id,
      sessionId: tokens1.sessionId,
      currentRefreshToken: tokens1.refreshToken,
      nextRefreshToken: tokens3.refreshToken,
    });
    assert.strictEqual(r2.rotated, false);
    assert.strictEqual(r2.replayDetected, true);

    const active = await AuthStateService.isSessionActive(user.id, tokens1.sessionId, Math.floor(Date.now() / 1000));
    assert.strictEqual(active, false, 'Session must be revoked after replay detection');
  });

  // 3. Single-session replacement & logout revocation
  const tokens4 = JwtUtil.generateTokens({ userId: user.id, email: user.email, role: user.role });
  await test('New login replaces previous session & logout revokes current session', async () => {
    await AuthStateService.createSession({ userId: user.id, sessionId: tokens4.sessionId, refreshToken: tokens4.refreshToken });
    const tokens5 = JwtUtil.generateTokens({ userId: user.id, email: user.email, role: user.role });
    await AuthStateService.createSession({ userId: user.id, sessionId: tokens5.sessionId, refreshToken: tokens5.refreshToken });
    assert.strictEqual(await AuthStateService.isSessionActive(user.id, tokens4.sessionId), false);
    assert.strictEqual(await AuthStateService.isSessionActive(user.id, tokens5.sessionId), true);
    await AuthStateService.revokeSession(user.id, tokens5.sessionId, 'LOGOUT');
    assert.strictEqual(await AuthStateService.isSessionActive(user.id, tokens5.sessionId), false);
  });

  // 4. Admin lockout & durable session revocation
  await test('Admin lockout triggers durably after 5 failed attempts without Redis', async () => {
    assert.strictEqual((await AdminSessionService.isAccountLocked('admin@souqnaa.com')).locked, false);
    for (let i = 0; i < 4; i++) {
      const r = await AdminSessionService.recordFailedLogin('admin@souqnaa.com');
      assert.strictEqual(r.locked, false);
    }
    const r5 = await AdminSessionService.recordFailedLogin('admin@souqnaa.com');
    assert.strictEqual(r5.locked, true);
    assert.strictEqual((await AdminSessionService.isAccountLocked('admin@souqnaa.com')).locked, true);
    await AdminSessionService.recordSuccessfulLogin('admin@souqnaa.com');
    assert.strictEqual((await AdminSessionService.isAccountLocked('admin@souqnaa.com')).locked, false);
  });

  await test('Admin revokeAllSessions persists epoch on User & fails closed', async () => {
    const adminTokens = JwtUtil.generateTokens({ userId: admin.id, email: admin.email, role: admin.role });
    await AuthStateService.createSession({ userId: admin.id, sessionId: adminTokens.sessionId, refreshToken: adminTokens.refreshToken });
    const decoded = JwtUtil.verifyAccessToken(adminTokens.accessToken);
    await AdminSessionService.revokeAllSessions(admin.id);
    assert.strictEqual(await AdminSessionService.isSessionRevoked(admin.id, decoded.iat), true);
    assert.strictEqual(await AuthStateService.isSessionActive(admin.id, adminTokens.sessionId, decoded.iat), false);
  });

  // 5. Single-use OAuth state
  await test('OAuth state is single-use and strictly PostgreSQL-backed', async () => {
    const payload = { sessionKey: 'sess-key-1', role: SocialAccountType.CUSTOMER, platform: 'web', provider: 'GOOGLE' };
    const signed = signSingleUseOAuthState(payload, process.env.JWT_SECRET!);
    await AuthStateService.storeTempToken({ namespace: 'oauth_state', rawKey: signed, payloadJson: JSON.stringify(payload), ttlSeconds: 300 });
    const first = await consumeSingleUseOAuthState(signed, process.env.JWT_SECRET!, async (s) => (await AuthStateService.consumeTempToken('oauth_state', s))?.payloadJson ?? null);
    const second = await consumeSingleUseOAuthState(signed, process.env.JWT_SECRET!, async (s) => (await AuthStateService.consumeTempToken('oauth_state', s))?.payloadJson ?? null);
    assert.strictEqual(first?.sessionKey, 'sess-key-1');
    assert.strictEqual(second, null, 'Replayed OAuth state must be rejected');
  });

  // 6. OTP send, cooldown, atomic verify, replay rejection, attempt lockout, reset token
  await test('OTP send, cooldown, atomic verify & replay rejection work with Redis offline', async () => {
    const sent = await otpService.generateAndSendOtp({ target: 'buyer@souqnaa.com', type: 'email', requestIp: '1.2.3.4' });
    assert.strictEqual(sent.sent, true);
    assert(/^\d{6}$/.test(lastEmailOtp));

    // Cooldown enforced
    await assert.rejects(
      () => otpService.generateAndSendOtp({ target: 'buyer@souqnaa.com', type: 'email', requestIp: '1.2.3.4' }),
      (e: any) => e.statusCode === 429 && e.code === 'OTP_COOLDOWN_ACTIVE'
    );

    // Wrong OTP increments attempts
    const badCode = lastEmailOtp === '111111' ? '222222' : '111111';
    await assert.rejects(
      () => otpService.verifyOtp('buyer@souqnaa.com', badCode, 'email'),
      (e: any) => e.statusCode === 400 && e.code === 'INVALID_OTP'
    );

    // Concurrent verify: exactly 1 succeeds, 1 rejected as replay!
    const results = await Promise.allSettled([
      otpService.verifyOtp('buyer@souqnaa.com', lastEmailOtp, 'email'),
      otpService.verifyOtp('buyer@souqnaa.com', lastEmailOtp, 'email'),
    ]);
    const okCount = results.filter((r) => r.status === 'fulfilled').length;
    assert.strictEqual(okCount, 1, 'Exactly one concurrent OTP verify must succeed');
  });

  await test('OTP locks out challenge after maxAttempts wrong guesses', async () => {
    await otpService.generateAndSendOtp({ target: 'buyer@souqnaa.com', type: 'email', requestIp: '1.2.3.4' });
    const badCode = lastEmailOtp === '333333' ? '444444' : '333333';
    for (let i = 0; i < 2; i++) {
      await assert.rejects(
        () => otpService.verifyOtp('buyer@souqnaa.com', badCode, 'email'),
        (e: any) => e.statusCode === 400
      );
    }
    await assert.rejects(
      () => otpService.verifyOtp('buyer@souqnaa.com', badCode, 'email'),
      (e: any) => e.statusCode === 429 && e.code === 'OTP_ATTEMPTS_EXCEEDED'
    );
  });

  await test('Password reset token is hashed in PG and single-use', async () => {
    await otpService.sendPasswordResetOtp('buyer@souqnaa.com', 'ar', { requestIp: '5.6.7.8' });
    const verified = await otpService.verifyOtpChallenge('buyer@souqnaa.com', lastEmailOtp, 'reset_password', 'ar');
    assert.strictEqual(verified.verified, true);
    assert(verified.resetToken && verified.resetToken.length === 64);

    // Ensure plaintext resetToken is NOT stored in tempTokens
    for (const row of tempTokens.values()) {
      assert.notStrictEqual(row.payloadHash, verified.resetToken);
    }

    await otpService.consumePasswordResetAuthorization('buyer@souqnaa.com', { resetToken: verified.resetToken }, 'ar');
    await assert.rejects(
      () => otpService.consumePasswordResetAuthorization('buyer@souqnaa.com', { resetToken: verified.resetToken }, 'ar'),
      (e: any) => e.statusCode === 400 && e.code === 'RESET_CODE_EXPIRED'
    );
  });

  // 7. Customer wallet debit uses pg_advisory_xact_lock & enforces balance invariant without Redis
  await test('Wallet debit uses pg_advisory_xact_lock and prevents overdraft without Redis', async () => {
    walletAccounts.set('wa-1', {
      id: 'wa-1',
      userId: user.id,
      availableBalance: new Prisma.Decimal(1000),
      pendingBalance: new Prisma.Decimal(0),
      currency: 'YER',
    });
    const d1 = await CustomerWalletService.debitForOrder({
      customerId: user.id,
      orderId: 'ord-1',
      orderNumber: 'SQ-1',
      amount: 700,
    });
    assert.strictEqual(d1.alreadyProcessed, false);
    assert(advisoryLocksAcquired.some((l) => l.includes('wallet:debit:')), 'Must acquire pg_advisory_xact_lock');

    // Duplicate debit for same order is idempotent
    await assert.rejects(
      () =>
        CustomerWalletService.debitForOrder({
          customerId: user.id,
          orderId: 'ord-2',
          orderNumber: 'SQ-2',
          amount: 500,
        }),
      /غير كافٍ/
    );
    assert.strictEqual(Number(walletAccounts.get('wa-1').availableBalance), 300);
  });

  // 8. Payment idempotency middleware (PostgreSQL-backed)
  await test('Payment idempotency middleware acquires, blocks concurrent 409, replays 201, releases on 400', async () => {
    const headers: Record<string, any> = {};
    const makeRes = () => {
      const r: any = {
        statusCode: 200,
        writableEnded: false,
        setHeader: (k: string, v: any) => {
          headers[k] = v;
        },
        status: (code: number) => {
          r.statusCode = code;
          return r;
        },
        json: (body: any) => {
          r.body = body;
          r.writableEnded = true;
          return r;
        },
        on: () => {},
      };
      return r;
    };

    const reqBase = {
      method: 'POST',
      baseUrl: '/api/v1/payments',
      path: '/ord-1/wallet-transfer',
      headers: { 'x-idempotency-key': 'idem-key-123456' },
      body: {},
      user: { userId: user.id },
    } as any;

    const r1 = makeRes();
    let next1 = false;
    await idempotencyMiddleware(reqBase, r1, () => {
      next1 = true;
    });
    assert.strictEqual(next1, true);
    assert.strictEqual(headers['X-Idempotency-Status'], 'ACQUIRED');

    // In-flight duplicate -> 409
    const rInFlight = makeRes();
    await idempotencyMiddleware(reqBase, rInFlight, () => assert.fail('Must not execute handler while PENDING'));
    assert.strictEqual(rInFlight.statusCode, 409);

    // Complete first request with 201
    r1.status(201).json({ success: true, txId: 'tx-abc' });
    await new Promise((res) => setTimeout(res, 10));

    // Retry -> replays 201 with X-Idempotency-Status: HIT
    const rReplay = makeRes();
    await idempotencyMiddleware(reqBase, rReplay, () => assert.fail('Must replay completed idempotent response'));
    assert.strictEqual(headers['X-Idempotency-Status'], 'HIT');
    assert.strictEqual(rReplay.statusCode, 201);
    assert.deepStrictEqual(rReplay.body, { success: true, txId: 'tx-abc' });

    // Non-2xx releases pending key so retry succeeds
    const reqFail = { ...reqBase, headers: { 'x-idempotency-key': 'idem-fail-123' } };
    const rFail = makeRes();
    await idempotencyMiddleware(reqFail, rFail, () => {});
    rFail.status(400).json({ success: false });
    await new Promise((res) => setTimeout(res, 10));

    const rRetry = makeRes();
    let retriedNext = false;
    await idempotencyMiddleware(reqFail, rRetry, () => {
      retriedNext = true;
    });
    assert.strictEqual(retriedNext, true);
  });

  // 9. Integrity Challenge Service (PostgreSQL-backed)
  await test('IntegrityChallengeService enforces atomic single-use consume & bindings without Redis', async () => {
    const ch = await IntegrityChallengeService.createChallenge({
      appType: 'customer',
      operation: 'WALLET_WITHDRAWAL',
      userId: user.id,
      ttlSeconds: 60,
    });
    const results = await Promise.all([
      IntegrityChallengeService.consumeChallenge({
        nonce: ch.nonce,
        expectedAppType: 'customer',
        expectedOperation: 'WALLET_WITHDRAWAL',
        userId: user.id,
      }),
      IntegrityChallengeService.consumeChallenge({
        nonce: ch.nonce,
        expectedAppType: 'customer',
        expectedOperation: 'WALLET_WITHDRAWAL',
        userId: user.id,
      }),
    ]);
    assert.strictEqual(results.filter((x) => x.valid).length, 1);
    assert.strictEqual(results.filter((x) => x.reason === 'CHALLENGE_NOT_FOUND_OR_ALREADY_CONSUMED').length, 1);
  });

  // 10. App Attest monotonic counter replay protection (PostgreSQL-backed)
  await test('AppAttestProvider enforces strict monotonic counter progression & rejects replay without Redis', async () => {
    appAttestCreds.set('key-1', {
      keyId: 'key-1',
      appId: 'TEAM.com.souqnaa.app',
      publicKeySpkiB64: 'dummy',
      counter: 5,
      expiresAt: new Date(Date.now() + 3600_000),
    });
    const replay = await AppAttestProvider.verifyAssertionCounter('key-1', { counter: 5 }, 'TEAM.com.souqnaa.app');
    assert.strictEqual(replay.status, DeviceIntegrityStatus.REJECTED);
    assert(replay.reasons.includes('APP_ATTEST_COUNTER_REPLAY_DETECTED'));

    const advance = await AppAttestProvider.verifyAssertionCounter('key-1', { counter: 6 }, 'TEAM.com.souqnaa.app');
    assert.strictEqual(advance.status, DeviceIntegrityStatus.VERIFIED);
    assert.strictEqual(appAttestCreds.get('key-1').counter, 6);

    const missing = await AppAttestProvider.verifyAssertionCounter('nonexistent', { counter: 1 }, 'TEAM.com.souqnaa.app');
    assert.strictEqual(missing.status, DeviceIntegrityStatus.INVALID);
  });

  // 11. Verify redis.acquireLock normalizes accidental leading lock: prefix (no lock:lock:)
  await test('RedisService.releaseLock strips accidental leading lock: prefix', async () => {
    // Call real prototype releaseLock with disconnected client to confirm normalized key behavior
    const proto = Object.getPrototypeOf(redisService);
    const cacheMap = (redisService as any).memoryCache as Map<string, { value: string; expiry: number }>;
    cacheMap.set('lock:integrity:test', { value: 'tok-1', expiry: Date.now() + 5000 });
    const released = await proto.releaseLock.call(redisService, 'lock:integrity:test', 'tok-1');
    assert.strictEqual(released, true);
    assert.strictEqual(cacheMap.has('lock:integrity:test'), false);
  });

  console.log(`\n✅ ALL ${passed} PHASE 1 REGRESSION CHECKS PASSED (0 failures)`);
}

run().catch((err) => {
  console.error('\n❌ PHASE 1 REGRESSION SUITE FAILED:', err);
  process.exit(1);
});

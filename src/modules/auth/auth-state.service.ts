import crypto from 'crypto';
import { prisma } from '../../database/prisma';
import { config } from '../../config';

export const DEFAULT_SESSION_TTL_SECONDS = 7 * 24 * 3600; // 7 days (preserves existing policy)

export interface TempTokenRecord {
  id: string;
  tokenKey: string;
  namespace: string;
  userId: string | null;
  payloadHash: string | null;
  payloadJson: string | null;
  attempts: number;
  maxAttempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
}

export interface RateLimitBucketState {
  count: number;
  windowEndsAt: Date;
  lockedUntil: Date | null;
}

export class AuthStateService {
  /**
   * Computes a deterministic SHA-256 hex digest for lookup keys (safe for DB storage without plaintext tokens).
   */
  public static hashLookupKey(raw: string): string {
    return crypto.createHash('sha256').update(raw).digest('hex');
  }

  /**
   * Computes an HMAC-SHA256 digest for refresh tokens using JWT_REFRESH_SECRET.
   * Plaintext refresh tokens are NEVER persisted in PostgreSQL.
   */
  public static hashRefreshToken(refreshToken: string): string {
    return crypto
      .createHmac('sha256', config.jwt.refreshSecret)
      .update(`refresh:${refreshToken}`)
      .digest('hex');
  }

  public static buildTempTokenKey(namespace: string, rawKey: string): string {
    return `${namespace}:${this.hashLookupKey(rawKey)}`;
  }

  // ── User Sessions & Refresh Token Rotation ──────────────────────────────────

  /**
   * Creates a new authoritative session in PostgreSQL, revoking prior active sessions
   * for the user inside the same transaction (preserving existing single-session semantics).
   */
  public static async createSession(params: {
    userId: string;
    sessionId: string;
    refreshToken: string;
    ttlSeconds?: number;
  }): Promise<void> {
    const ttlSeconds = params.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
    const refreshTokenHash = this.hashRefreshToken(params.refreshToken);

    await prisma.$transaction(async (tx) => {
      await tx.userSession.updateMany({
        where: { userId: params.userId, revokedAt: null },
        data: { revokedAt: now, revokedReason: 'REPLACED_BY_LOGIN' },
      });
      await tx.userSession.create({
        data: {
          id: params.sessionId,
          userId: params.userId,
          refreshTokenHash,
          expiresAt,
        },
      });
    });
  }

  /**
   * Verifies that the presented JWT session ID belongs to an active, unrevoked,
   * unexpired PostgreSQL session and was issued after any user-level revocation epoch.
   */
  public static async isSessionActive(
    userId: string,
    sessionId: unknown,
    tokenIat?: number
  ): Promise<boolean> {
    if (!userId || typeof sessionId !== 'string' || sessionId.length === 0) {
      return false;
    }

    const session = await prisma.userSession.findUnique({
      where: { id: sessionId },
      select: {
        userId: true,
        revokedAt: true,
        expiresAt: true,
        user: {
          select: {
            isActive: true,
            sessionsRevokedAt: true,
          },
        },
      },
    });

    if (!session || session.userId !== userId || !session.user?.isActive) {
      return false;
    }
    if (session.revokedAt !== null) {
      return false;
    }
    if (session.expiresAt.getTime() <= Date.now()) {
      return false;
    }
    if (session.user.sessionsRevokedAt) {
      const revokedEpochSec = Math.floor(session.user.sessionsRevokedAt.getTime() / 1000);
      if (!tokenIat || tokenIat <= revokedEpochSec) {
        return false;
      }
    }
    return true;
  }

  /**
   * Atomically rotates a refresh token inside a PostgreSQL transaction.
   * If a stale/replayed refresh token is presented against an active session,
   * the session is immediately revoked to prevent token replay attacks.
   */
  public static async rotateRefreshToken(params: {
    userId: string;
    sessionId: string;
    currentRefreshToken: string;
    nextRefreshToken: string;
    ttlSeconds?: number;
  }): Promise<{ rotated: boolean; replayDetected: boolean }> {
    const ttlSeconds = params.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
    const now = new Date();
    const nextExpiresAt = new Date(now.getTime() + ttlSeconds * 1000);
    const currentHash = this.hashRefreshToken(params.currentRefreshToken);
    const nextHash = this.hashRefreshToken(params.nextRefreshToken);

    return prisma.$transaction(async (tx) => {
      const updated = await tx.userSession.updateMany({
        where: {
          id: params.sessionId,
          userId: params.userId,
          refreshTokenHash: currentHash,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: {
          refreshTokenHash: nextHash,
          expiresAt: nextExpiresAt,
          lastRefreshedAt: now,
        },
      });

      if (updated.count === 1) {
        return { rotated: true, replayDetected: false };
      }

      // Token mismatch on an otherwise active session indicates refresh-token replay.
      const replayRevoked = await tx.userSession.updateMany({
        where: {
          id: params.sessionId,
          userId: params.userId,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
          revokedReason: 'REFRESH_REPLAY_DETECTED',
        },
      });

      return { rotated: false, replayDetected: replayRevoked.count > 0 };
    });
  }

  /**
   * Revokes a single session (e.g. logout).
   */
  public static async revokeSession(
    userId: string,
    sessionId: string | undefined,
    reason = 'LOGOUT'
  ): Promise<void> {
    const now = new Date();
    if (sessionId) {
      await prisma.userSession.updateMany({
        where: { id: sessionId, userId, revokedAt: null },
        data: { revokedAt: now, revokedReason: reason },
      });
    } else {
      await prisma.userSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now, revokedReason: reason },
      });
    }
  }

  /**
   * Revokes all active sessions for a user and records a durable revocation timestamp on User.
   */
  public static async revokeAllUserSessions(
    userId: string,
    reason = 'SECURITY_REVOCATION'
  ): Promise<void> {
    const now = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { sessionsRevokedAt: now },
      });
      await tx.userSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now, revokedReason: reason },
      });
    });
  }

  /**
   * Checks whether a user's sessions have been revoked after tokenIat.
   */
  public static async isUserSessionRevoked(userId: string, tokenIat?: number): Promise<boolean> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { sessionsRevokedAt: true },
    });
    if (!user?.sessionsRevokedAt) return false;
    if (!tokenIat) return true;
    const revokedEpochSec = Math.floor(user.sessionsRevokedAt.getTime() / 1000);
    return tokenIat <= revokedEpochSec;
  }

  // ── Persistent Phone Verification ───────────────────────────────────────────

  public static isPhoneVerifiedRecord(user: { phone?: string | null; phoneVerifiedAt?: Date | null } | null | undefined): boolean {
    return Boolean(user?.phone && user?.phoneVerifiedAt);
  }

  // ── Temporary Single-Use Hashed Tokens ──────────────────────────────────────

  public static async storeTempToken(params: {
    namespace: string;
    rawKey: string;
    userId?: string | null;
    payloadHash?: string | null;
    payloadJson?: string | null;
    ttlSeconds: number;
    maxAttempts?: number;
  }): Promise<void> {
    const tokenKey = this.buildTempTokenKey(params.namespace, params.rawKey);
    const expiresAt = new Date(Date.now() + params.ttlSeconds * 1000);
    await prisma.authTemporaryToken.upsert({
      where: { tokenKey },
      update: {
        namespace: params.namespace,
        userId: params.userId ?? null,
        payloadHash: params.payloadHash ?? null,
        payloadJson: params.payloadJson ?? null,
        attempts: 0,
        maxAttempts: params.maxAttempts ?? 5,
        expiresAt,
        consumedAt: null,
      },
      create: {
        tokenKey,
        namespace: params.namespace,
        userId: params.userId ?? null,
        payloadHash: params.payloadHash ?? null,
        payloadJson: params.payloadJson ?? null,
        attempts: 0,
        maxAttempts: params.maxAttempts ?? 5,
        expiresAt,
      },
    });
  }

  public static async peekTempToken(
    namespace: string,
    rawKey: string
  ): Promise<TempTokenRecord | null> {
    const tokenKey = this.buildTempTokenKey(namespace, rawKey);
    const row = await prisma.authTemporaryToken.findUnique({ where: { tokenKey } });
    if (!row || row.consumedAt !== null || row.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return row;
  }

  /**
   * Atomically consumes and deletes a single-use temporary token.
   * Returns the deleted row if and only if it existed, was unconsumed, and had not expired.
   */
  public static async consumeTempToken(
    namespace: string,
    rawKey: string
  ): Promise<TempTokenRecord | null> {
    const tokenKey = this.buildTempTokenKey(namespace, rawKey);
    const rows = await prisma.$queryRaw<TempTokenRecord[]>`
      DELETE FROM "auth_temporary_tokens"
      WHERE "tokenKey" = ${tokenKey}
        AND "consumedAt" IS NULL
        AND "expiresAt" > NOW()
      RETURNING "id", "tokenKey", "namespace", "userId", "payloadHash", "payloadJson",
                "attempts", "maxAttempts", "expiresAt", "consumedAt";
    `;
    return rows && rows.length > 0 ? rows[0] : null;
  }

  public static async incrementTempTokenAttempts(
    namespace: string,
    rawKey: string
  ): Promise<{ attempts: number; maxAttempts: number } | null> {
    const tokenKey = this.buildTempTokenKey(namespace, rawKey);
    const rows = await prisma.$queryRaw<Array<{ attempts: number; maxAttempts: number }>>`
      UPDATE "auth_temporary_tokens"
      SET "attempts" = "attempts" + 1,
          "updatedAt" = NOW()
      WHERE "tokenKey" = ${tokenKey}
        AND "consumedAt" IS NULL
        AND "expiresAt" > NOW()
      RETURNING "attempts", "maxAttempts";
    `;
    return rows && rows.length > 0 ? rows[0] : null;
  }

  public static async deleteTempToken(namespace: string, rawKey: string): Promise<void> {
    const tokenKey = this.buildTempTokenKey(namespace, rawKey);
    await prisma.authTemporaryToken.deleteMany({ where: { tokenKey } });
  }

  // ── Atomic PostgreSQL Rate Limit, Cooldown & Lockout Buckets ────────────────

  /**
   * Atomically increments a sliding/fixed window counter in PostgreSQL.
   * Eliminates the non-atomic INCR + EXPIRE race condition and removes Redis dependency.
   */
  public static async incrementBucket(
    bucketKey: string,
    windowSeconds: number
  ): Promise<RateLimitBucketState> {
    const windowEndsAt = new Date(Date.now() + windowSeconds * 1000);
    const rows = await prisma.$queryRaw<RateLimitBucketState[]>`
      INSERT INTO "auth_rate_limit_buckets" ("bucketKey", "count", "windowEndsAt", "lockedUntil", "updatedAt")
      VALUES (${bucketKey}, 1, ${windowEndsAt}, NULL, NOW())
      ON CONFLICT ("bucketKey") DO UPDATE SET
        "count" = CASE
          WHEN "auth_rate_limit_buckets"."windowEndsAt" <= NOW() THEN 1
          ELSE "auth_rate_limit_buckets"."count" + 1
        END,
        "windowEndsAt" = CASE
          WHEN "auth_rate_limit_buckets"."windowEndsAt" <= NOW() THEN ${windowEndsAt}
          ELSE "auth_rate_limit_buckets"."windowEndsAt"
        END,
        "updatedAt" = NOW()
      RETURNING "count", "windowEndsAt", "lockedUntil";
    `;
    return rows[0];
  }

  public static async setLockBucket(bucketKey: string, lockSeconds: number): Promise<Date> {
    const lockedUntil = new Date(Date.now() + lockSeconds * 1000);
    await prisma.authRateLimitBucket.upsert({
      where: { bucketKey },
      update: {
        lockedUntil,
        windowEndsAt: lockedUntil,
        count: 0,
      },
      create: {
        bucketKey,
        count: 0,
        windowEndsAt: lockedUntil,
        lockedUntil,
      },
    });
    return lockedUntil;
  }

  public static async getActiveBucket(bucketKey: string): Promise<RateLimitBucketState | null> {
    const row = await prisma.authRateLimitBucket.findUnique({
      where: { bucketKey },
      select: { count: true, windowEndsAt: true, lockedUntil: true },
    });
    if (!row) return null;
    const now = Date.now();
    const isLocked = row.lockedUntil && row.lockedUntil.getTime() > now;
    const isWindowActive = row.windowEndsAt.getTime() > now;
    if (!isLocked && !isWindowActive) return null;
    return row;
  }

  public static async deleteBucket(bucketKey: string): Promise<void> {
    await prisma.authRateLimitBucket.deleteMany({ where: { bucketKey } });
  }
}

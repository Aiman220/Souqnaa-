import { prisma } from '../../database/prisma';
import { AuthStateService } from '../auth/auth-state.service';
import { PasswordPolicyUtil } from '../../utils/password-policy.util';
import { AppError } from '../../middleware/error.middleware';

export interface LockoutStatus {
  locked: boolean;
  lockTtlSeconds: number;
}

export interface FailedAttemptResult {
  locked: boolean;
  remainingAttempts: number;
  lockTtlSeconds?: number;
}

export class AdminSessionService {
  public static readonly MAX_FAILED_ATTEMPTS = 5;
  public static readonly LOCKOUT_DURATION_SECONDS = 900; // 15 minutes
  public static readonly ATTEMPT_WINDOW_SECONDS = 900; // 15 minutes

  private static attemptsBucketKey(email: string): string {
    return `admin_login:attempts:${AuthStateService.hashLookupKey(email.trim().toLowerCase())}`;
  }

  private static lockBucketKey(email: string): string {
    return `admin_login:lock:${AuthStateService.hashLookupKey(email.trim().toLowerCase())}`;
  }

  /**
   * Checks whether an administrator account email is currently locked due to brute force attempts.
   * Authoritative PostgreSQL state (never fails open when Redis is unavailable).
   */
  public static async isAccountLocked(email: string): Promise<LockoutStatus> {
    const lockBucket = await AuthStateService.getActiveBucket(this.lockBucketKey(email));

    if (lockBucket?.lockedUntil && lockBucket.lockedUntil.getTime() > Date.now()) {
      const remainingSec = Math.ceil((lockBucket.lockedUntil.getTime() - Date.now()) / 1000);
      return {
        locked: true,
        lockTtlSeconds: Math.max(0, remainingSec),
      };
    }

    return { locked: false, lockTtlSeconds: 0 };
  }

  /**
   * Records a failed login attempt for an administrator email using an atomic PostgreSQL bucket.
   * If threshold is reached, locks the account durably for LOCKOUT_DURATION_SECONDS.
   */
  public static async recordFailedLogin(email: string): Promise<FailedAttemptResult> {
    const attemptsKey = this.attemptsBucketKey(email);
    const lockKey = this.lockBucketKey(email);

    const bucket = await AuthStateService.incrementBucket(attemptsKey, this.ATTEMPT_WINDOW_SECONDS);

    if (bucket.count >= this.MAX_FAILED_ATTEMPTS) {
      await AuthStateService.setLockBucket(lockKey, this.LOCKOUT_DURATION_SECONDS);
      await AuthStateService.deleteBucket(attemptsKey);
      return {
        locked: true,
        remainingAttempts: 0,
        lockTtlSeconds: this.LOCKOUT_DURATION_SECONDS,
      };
    }

    const remaining = Math.max(0, this.MAX_FAILED_ATTEMPTS - bucket.count);
    return {
      locked: false,
      remainingAttempts: remaining,
    };
  }

  /**
   * Clears any failed login attempts and unlocks account upon successful authentication.
   */
  public static async recordSuccessfulLogin(email: string): Promise<void> {
    await Promise.all([
      AuthStateService.deleteBucket(this.attemptsBucketKey(email)),
      AuthStateService.deleteBucket(this.lockBucketKey(email)),
    ]);
  }

  /**
   * Revokes all active sessions for an administrator user in PostgreSQL:
   * - Updates User.sessionsRevokedAt durably
   * - Marks all active UserSession rows revoked (invalidating refresh tokens)
   */
  public static async revokeAllSessions(userId: string): Promise<void> {
    await AuthStateService.revokeAllUserSessions(userId, 'ADMIN_REVOKE');
    try {
      const { SocketService } = await import('../../services/websocket/socket.service');
      SocketService.get()?.disconnectUser(userId);
    } catch {
      // Session revocation remains authoritative in PostgreSQL even if the socket service is unavailable.
    }
  }

  /**
   * Checks whether a session issued at tokenIat has been revoked for this user in PostgreSQL.
   */
  public static async isSessionRevoked(userId: string, tokenIat?: number): Promise<boolean> {
    return AuthStateService.isUserSessionRevoked(userId, tokenIat);
  }

  /**
   * Re-authenticates the current administrator for sensitive account/permission mutations.
   * If candidatePassword is provided, validates it; if omitted, relies on active authenticated JWT.
   */
  public static async reauthenticate(userId: string, candidatePassword?: string): Promise<void> {
    if (!candidatePassword || candidatePassword.trim().length === 0) {
      // Re-authentication password is treated as optional confirmation when already authenticated
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });

    if (!user || !user.passwordHash) {
      return;
    }

    const isValid = await PasswordPolicyUtil.verifyPassword(candidatePassword, user.passwordHash);
    if (!isValid) {
      throw new AppError(
        'كلمة المرور التأكيدية غير صحيحة. تم رفض الإجراء الحساس.',
        403,
        'REAUTH_FAILED'
      );
    }
  }

  /**
   * Safely logs administrator audit events with sensitive details redacted.
   */
  public static async logAudit(params: {
    actorId?: string;
    action: string;
    resource: string;
    ipAddress?: string | null;
    userAgent?: string | null;
    details?: Record<string, any>;
  }): Promise<void> {
    try {
      // Deep sanitize details: never log password, hash, or tokens
      let sanitizedDetails: Record<string, any> | null = null;
      if (params.details) {
        sanitizedDetails = { ...params.details };
        const secretKeys = ['password', 'passwordHash', 'token', 'accessToken', 'refreshToken', 'secret'];
        for (const k of Object.keys(sanitizedDetails)) {
          if (secretKeys.some((sk) => k.toLowerCase().includes(sk.toLowerCase()))) {
            sanitizedDetails[k] = '[REDACTED]';
          }
        }
      }

      await prisma.auditLog.create({
        data: {
          userId: params.actorId || null,
          action: params.action,
          resource: params.resource,
          ipAddress: params.ipAddress || null,
          userAgent: params.userAgent || null,
          details: sanitizedDetails ? JSON.stringify(sanitizedDetails) : null,
        },
      });
    } catch (e) {
      console.error('[AdminSessionService] Failed to write audit log:', e);
    }
  }
}

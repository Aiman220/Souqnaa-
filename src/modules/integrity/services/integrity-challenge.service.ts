/**
 * SOUQNA — AR-2.5: App Integrity Challenge & Replay Protection Service
 * 
 * Generates cryptographically secure, single-use, time-bound challenges (nonces)
 * bound to specific user sessions, application types, and high-risk operations.
 * Enforces atomic consumption to prevent challenge replay attacks.
 */

import crypto from 'crypto';
import { prisma } from '../../../database/prisma';
import { IntegrityChallenge } from '../integrity.types';

export interface ChallengeValidationResult {
  valid: boolean;
  reason?: 'CHALLENGE_NOT_FOUND_OR_ALREADY_CONSUMED' | 'CHALLENGE_EXPIRED' | 'CHALLENGE_APP_TYPE_MISMATCH' | 'CHALLENGE_OPERATION_MISMATCH' | 'CHALLENGE_USER_MISMATCH';
  challenge?: IntegrityChallenge;
}

interface ConsumedChallengeRow {
  id: string;
  nonce: string;
  userId: string | null;
  appType: string;
  operation: string;
  expiresAt: Date;
  createdAt: Date;
}

export class IntegrityChallengeService {
  private static readonly DEFAULT_TTL_SECONDS = 300; // 5 minutes

  /**
   * Generates a single-use cryptographically random challenge bound to request context
   * and persists it durably in PostgreSQL.
   */
  public static async createChallenge(params: {
    appType: string;
    operation: string;
    userId?: string;
    ttlSeconds?: number;
  }): Promise<IntegrityChallenge> {
    const ttl = params.ttlSeconds || this.DEFAULT_TTL_SECONDS;
    const now = Date.now();
    const nonce = crypto.randomBytes(32).toString('base64url');
    const id = crypto.randomUUID();
    const expiresAtMs = now + ttl * 1000;

    await prisma.integrityChallengeRecord.create({
      data: {
        id,
        nonce,
        userId: params.userId ?? null,
        appType: params.appType.toLowerCase(),
        operation: params.operation,
        expiresAt: new Date(expiresAtMs),
      },
    });

    return {
      id,
      nonce,
      userId: params.userId,
      appType: params.appType.toLowerCase(),
      operation: params.operation,
      createdAt: now,
      expiresAt: expiresAtMs,
    };
  }

  /**
   * Atomically validates and consumes a challenge nonce in PostgreSQL.
   * A challenge can only ever be consumed once across all instances (zero Redis dependency).
   */
  public static async consumeChallenge(params: {
    nonce: string;
    expectedAppType: string;
    expectedOperation: string;
    userId?: string;
  }): Promise<ChallengeValidationResult> {
    const { nonce, expectedAppType, expectedOperation, userId } = params;

    if (!nonce || typeof nonce !== 'string' || nonce.trim().length === 0) {
      return { valid: false, reason: 'CHALLENGE_NOT_FOUND_OR_ALREADY_CONSUMED' };
    }

    const cleanNonce = nonce.trim();
    const rows = await prisma.$queryRaw<ConsumedChallengeRow[]>`
      UPDATE "integrity_challenges"
      SET "consumedAt" = NOW()
      WHERE "nonce" = ${cleanNonce}
        AND "consumedAt" IS NULL
      RETURNING "id", "nonce", "userId", "appType", "operation", "expiresAt", "createdAt";
    `;

    if (!rows || rows.length === 0) {
      return {
        valid: false,
        reason: 'CHALLENGE_NOT_FOUND_OR_ALREADY_CONSUMED',
      };
    }

    const row = rows[0];
    const challenge: IntegrityChallenge = {
      id: row.id,
      nonce: row.nonce,
      userId: row.userId ?? undefined,
      appType: row.appType,
      operation: row.operation,
      createdAt: row.createdAt.getTime(),
      expiresAt: row.expiresAt.getTime(),
    };

    // Expiration verification
    if (Date.now() > challenge.expiresAt) {
      return {
        valid: false,
        reason: 'CHALLENGE_EXPIRED',
        challenge,
      };
    }

    // App Type binding check
    if (challenge.appType.toLowerCase() !== expectedAppType.toLowerCase()) {
      return {
        valid: false,
        reason: 'CHALLENGE_APP_TYPE_MISMATCH',
        challenge,
      };
    }

    // Operation binding check
    if (challenge.operation !== expectedOperation) {
      return {
        valid: false,
        reason: 'CHALLENGE_OPERATION_MISMATCH',
        challenge,
      };
    }

    // User identity binding check (if issued to an authenticated session)
    if (challenge.userId && userId && challenge.userId !== userId) {
      return {
        valid: false,
        reason: 'CHALLENGE_USER_MISMATCH',
        challenge,
      };
    }

    return {
      valid: true,
      challenge,
    };
  }
}

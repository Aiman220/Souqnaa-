import { Request, Response, NextFunction } from 'express';
import { prisma } from '../database/prisma';
import { buildScopedIdempotencyKey } from '../utils/idempotency-key.util';

interface IdempotencyAcquireRow {
  id: string;
  status: string;
  responseStatus: number | null;
  responseBody: string | null;
}

const DEFAULT_IDEMPOTENCY_TTL_SECONDS = 86400; // 24 hours

async function acquirePaymentIdempotency(
  idempotencyKey: string,
  userId: string,
  method: string,
  path: string,
  ttlSeconds = DEFAULT_IDEMPOTENCY_TTL_SECONDS
): Promise<{ isFirstAttempt: boolean; status?: string; responseStatus?: number; result?: any }> {
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

  // Atomically claim a new key OR reclaim an expired key in a single PostgreSQL statement
  const claimed = await prisma.$queryRaw<IdempotencyAcquireRow[]>`
    INSERT INTO "payment_idempotency_keys" (
      "id", "idempotencyKey", "userId", "method", "path", "status", "expiresAt", "createdAt", "updatedAt"
    )
    VALUES (gen_random_uuid()::text, ${idempotencyKey}, ${userId}, ${method}, ${path}, 'PENDING', ${expiresAt}, NOW(), NOW())
    ON CONFLICT ("idempotencyKey") DO UPDATE SET
      "userId" = EXCLUDED."userId",
      "method" = EXCLUDED."method",
      "path" = EXCLUDED."path",
      "status" = 'PENDING',
      "responseStatus" = NULL,
      "responseBody" = NULL,
      "expiresAt" = EXCLUDED."expiresAt",
      "updatedAt" = NOW()
    WHERE "payment_idempotency_keys"."expiresAt" <= NOW()
    RETURNING "id", "status", "responseStatus", "responseBody";
  `;

  if (claimed && claimed.length > 0) {
    return { isFirstAttempt: true, status: 'PENDING' };
  }

  // Existing unexpired record — inspect its current status
  const existing = await prisma.paymentIdempotencyKey.findUnique({
    where: { idempotencyKey },
    select: { status: true, responseStatus: true, responseBody: true },
  });

  if (!existing) {
    // Concurrent delete (e.g., failed request released key between statements) — retry claim once
    const retried = await prisma.$queryRaw<IdempotencyAcquireRow[]>`
      INSERT INTO "payment_idempotency_keys" (
        "id", "idempotencyKey", "userId", "method", "path", "status", "expiresAt", "createdAt", "updatedAt"
      )
      VALUES (gen_random_uuid()::text, ${idempotencyKey}, ${userId}, ${method}, ${path}, 'PENDING', ${expiresAt}, NOW(), NOW())
      ON CONFLICT ("idempotencyKey") DO NOTHING
      RETURNING "id", "status", "responseStatus", "responseBody";
    `;
    if (retried && retried.length > 0) {
      return { isFirstAttempt: true, status: 'PENDING' };
    }
    return { isFirstAttempt: false, status: 'PENDING' };
  }

  if (existing.status === 'COMPLETED') {
    let parsed: any = undefined;
    if (existing.responseBody !== null) {
      try {
        parsed = JSON.parse(existing.responseBody);
      } catch {
        parsed = existing.responseBody;
      }
    }
    return {
      isFirstAttempt: false,
      status: 'COMPLETED',
      responseStatus: existing.responseStatus ?? 200,
      result: parsed,
    };
  }

  return { isFirstAttempt: false, status: 'PENDING' };
}

async function completePaymentIdempotency(
  idempotencyKey: string,
  responseStatus: number,
  body: any,
  ttlSeconds = DEFAULT_IDEMPOTENCY_TTL_SECONDS
): Promise<void> {
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  await prisma.paymentIdempotencyKey.updateMany({
    where: { idempotencyKey, status: 'PENDING' },
    data: {
      status: 'COMPLETED',
      responseStatus,
      responseBody: JSON.stringify(body),
      expiresAt,
    },
  });
}

async function releasePaymentIdempotency(idempotencyKey: string): Promise<void> {
  await prisma.paymentIdempotencyKey.deleteMany({
    where: { idempotencyKey, status: 'PENDING' },
  });
}

/**
 * Production Idempotency Guard Middleware (§1, §3) — PostgreSQL-authoritative.
 * Intercepts POST/PUT/PATCH requests carrying `X-Idempotency-Key` or `Idempotency-Key`.
 * Guarantees exactly-once execution for financial, order, and critical state-changing mutations
 * even when Redis is completely unavailable.
 */
export async function idempotencyMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  const method = req.method.toUpperCase();
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH') {
    return next();
  }

  const rawKey =
    (req.headers['x-idempotency-key'] as string) ||
    (req.headers['idempotency-key'] as string) ||
    (req.body && typeof req.body.idempotencyKey === 'string' ? req.body.idempotencyKey : undefined);

  if (!req.user?.userId || !rawKey || typeof rawKey !== 'string' || !rawKey.trim()) {
    return next();
  }

  const path = `${req.baseUrl}${req.path}`;
  const idempotencyKey = buildScopedIdempotencyKey(req.user.userId, method, path, rawKey);

  try {
    const acquireResult = await acquirePaymentIdempotency(
      idempotencyKey,
      req.user.userId,
      method,
      path,
      DEFAULT_IDEMPOTENCY_TTL_SECONDS
    );

    if (!acquireResult.isFirstAttempt) {
      if (acquireResult.status === 'COMPLETED' && acquireResult.result !== undefined) {
        res.setHeader('X-Idempotency-Status', 'HIT');
        res.setHeader('X-Idempotency-Key', idempotencyKey);
        res.status(acquireResult.responseStatus ?? 200).json(acquireResult.result);
        return;
      }

      res.setHeader('Retry-After', '2');
      res.status(409).json({
        success: false,
        code: 'IDEMPOTENCY_IN_FLIGHT',
        message: 'عملية مطابقة قيد المعالجة حالياً. يرجى الانتظار لحظة.',
      });
      return;
    }

    res.setHeader('X-Idempotency-Status', 'ACQUIRED');
    res.setHeader('X-Idempotency-Key', idempotencyKey);

    // Intercept response to persist result on 2xx or release pending key on error/non-2xx
    let finalized = false;
    const originalJson = res.json.bind(res);
    res.json = (body: any): Response => {
      if (!finalized) {
        finalized = true;
        if (res.statusCode >= 200 && res.statusCode < 300) {
          completePaymentIdempotency(idempotencyKey, res.statusCode, body, DEFAULT_IDEMPOTENCY_TTL_SECONDS).catch((err) => {
            console.warn('[Idempotency] Failed to persist completion result:', err?.message);
          });
        } else {
          // Allow safe retries when the mutation failed validation or errored transiently
          releasePaymentIdempotency(idempotencyKey).catch(() => {});
        }
      }
      return originalJson(body);
    };

    res.on('close', () => {
      if (!finalized && !res.writableEnded) {
        finalized = true;
        releasePaymentIdempotency(idempotencyKey).catch(() => {});
      }
    });

    next();
  } catch (error) {
    console.warn('[Idempotency] Error checking PostgreSQL idempotency key:', error);
    next(error);
  }
}


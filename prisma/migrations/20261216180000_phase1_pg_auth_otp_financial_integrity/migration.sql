-- SOUQNAA Phase 1: PostgreSQL-Authoritative Security, Idempotency & Integrity State
-- Strictly additive & backward-compatible migration: ZERO drops, ZERO destructive changes, ZERO data rewrites.
-- Do NOT run against production without explicit approval.

-- 1. User verification & durable session revocation columns (nullable)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "phoneVerifiedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "sessionsRevokedAt" TIMESTAMP(3);

-- 2. Authoritative user sessions & hashed refresh-token rotation
CREATE TABLE IF NOT EXISTS "user_sessions" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "refreshTokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "revokedReason" TEXT,
  "lastRefreshedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "user_sessions_refreshTokenHash_key" ON "user_sessions" ("refreshTokenHash");
CREATE INDEX IF NOT EXISTS "user_sessions_userId_revokedAt_expiresAt_idx" ON "user_sessions" ("userId", "revokedAt", "expiresAt");
CREATE INDEX IF NOT EXISTS "user_sessions_expiresAt_idx" ON "user_sessions" ("expiresAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'user_sessions_userId_fkey'
  ) THEN
    ALTER TABLE "user_sessions"
      ADD CONSTRAINT "user_sessions_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. Short-lived hashed single-use security tokens (OAuth state, social session, OTP verified, password reset)
CREATE TABLE IF NOT EXISTS "auth_temporary_tokens" (
  "id" TEXT NOT NULL,
  "tokenKey" TEXT NOT NULL,
  "namespace" TEXT NOT NULL,
  "userId" TEXT,
  "payloadHash" TEXT,
  "payloadJson" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "auth_temporary_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "auth_temporary_tokens_tokenKey_key" ON "auth_temporary_tokens" ("tokenKey");
CREATE INDEX IF NOT EXISTS "auth_temporary_tokens_namespace_expiresAt_idx" ON "auth_temporary_tokens" ("namespace", "expiresAt");
CREATE INDEX IF NOT EXISTS "auth_temporary_tokens_expiresAt_idx" ON "auth_temporary_tokens" ("expiresAt");

-- 4. Atomic PostgreSQL rate-limit, resend-cooldown & admin-lockout buckets
CREATE TABLE IF NOT EXISTS "auth_rate_limit_buckets" (
  "bucketKey" TEXT NOT NULL,
  "count" INTEGER NOT NULL DEFAULT 1,
  "windowEndsAt" TIMESTAMP(3) NOT NULL,
  "lockedUntil" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "auth_rate_limit_buckets_pkey" PRIMARY KEY ("bucketKey")
);

CREATE INDEX IF NOT EXISTS "auth_rate_limit_buckets_windowEndsAt_idx" ON "auth_rate_limit_buckets" ("windowEndsAt");

-- 5. Durable payment idempotency records
CREATE TABLE IF NOT EXISTS "payment_idempotency_keys" (
  "id" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "method" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "responseStatus" INTEGER,
  "responseBody" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "payment_idempotency_keys_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "payment_idempotency_keys_idempotencyKey_key" ON "payment_idempotency_keys" ("idempotencyKey");
CREATE INDEX IF NOT EXISTS "payment_idempotency_keys_userId_idx" ON "payment_idempotency_keys" ("userId");
CREATE INDEX IF NOT EXISTS "payment_idempotency_keys_expiresAt_idx" ON "payment_idempotency_keys" ("expiresAt");

-- 6. Persistent Apple App Attest credentials & monotonic replay counters
CREATE TABLE IF NOT EXISTS "app_attest_credentials" (
  "keyId" TEXT NOT NULL,
  "appId" TEXT NOT NULL,
  "publicKeySpkiB64" TEXT NOT NULL,
  "counter" INTEGER NOT NULL DEFAULT 0,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "app_attest_credentials_pkey" PRIMARY KEY ("keyId")
);

CREATE INDEX IF NOT EXISTS "app_attest_credentials_appId_idx" ON "app_attest_credentials" ("appId");
CREATE INDEX IF NOT EXISTS "app_attest_credentials_expiresAt_idx" ON "app_attest_credentials" ("expiresAt");

-- 7. Persistent single-use App Integrity challenge nonces
CREATE TABLE IF NOT EXISTS "integrity_challenges" (
  "id" TEXT NOT NULL,
  "nonce" TEXT NOT NULL,
  "userId" TEXT,
  "appType" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "integrity_challenges_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "integrity_challenges_nonce_key" ON "integrity_challenges" ("nonce");
CREATE INDEX IF NOT EXISTS "integrity_challenges_expiresAt_idx" ON "integrity_challenges" ("expiresAt");

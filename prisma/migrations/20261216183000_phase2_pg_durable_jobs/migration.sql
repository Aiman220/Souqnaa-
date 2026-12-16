-- SOUQNAA Phase 2: PostgreSQL Durable Background Job Queue & Scheduler Leases
-- Strictly additive & backward-compatible migration: ZERO drops, ZERO destructive changes.
-- Do NOT run against production without explicit approval.

CREATE TABLE IF NOT EXISTS "background_jobs" (
  "id" TEXT NOT NULL,
  "queueName" TEXT NOT NULL,
  "jobName" TEXT NOT NULL,
  "dedupKey" TEXT,
  "payloadJson" TEXT NOT NULL,
  "priority" INTEGER NOT NULL DEFAULT 5,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attemptsMade" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 4,
  "backoffMs" INTEGER NOT NULL DEFAULT 2000,
  "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" TEXT,
  "lockExpiresAt" TIMESTAMP(3),
  "lastError" TEXT,
  "completedAt" TIMESTAMP(3),
  "failedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "background_jobs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "background_jobs_dedupKey_key" ON "background_jobs" ("dedupKey");
CREATE INDEX IF NOT EXISTS "background_jobs_status_queueName_priority_runAt_createdAt_idx"
  ON "background_jobs" ("status", "queueName", "priority", "runAt", "createdAt");
CREATE INDEX IF NOT EXISTS "background_jobs_status_lockExpiresAt_idx"
  ON "background_jobs" ("status", "lockExpiresAt");
CREATE INDEX IF NOT EXISTS "background_jobs_queueName_status_failedAt_idx"
  ON "background_jobs" ("queueName", "status", "failedAt");

CREATE TABLE IF NOT EXISTS "scheduler_leases" (
  "leaseKey" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "lockedUntil" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "scheduler_leases_pkey" PRIMARY KEY ("leaseKey")
);

CREATE INDEX IF NOT EXISTS "scheduler_leases_lockedUntil_idx" ON "scheduler_leases" ("lockedUntil");

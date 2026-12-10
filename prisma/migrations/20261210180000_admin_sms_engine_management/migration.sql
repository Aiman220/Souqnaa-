-- Admin SMS Engine Management & Monitoring Schema Additions (Additive Only)
-- DO NOT APPLY AUTOMATICALLY TO PRODUCTION DATABASE; review & apply during scheduled migration window.

ALTER TABLE "sms_delivery_logs"
  ADD COLUMN IF NOT EXISTS "appSource" TEXT NOT NULL DEFAULT 'CUSTOMER',
  ADD COLUMN IF NOT EXISTS "carrierAttributionSource" TEXT NOT NULL DEFAULT 'UNKNOWN',
  ADD COLUMN IF NOT EXISTS "errorCategory" TEXT NOT NULL DEFAULT 'NONE';

ALTER TABLE "sms_delivery_logs"
  ALTER COLUMN "carrier" SET DEFAULT 'UNKNOWN';

CREATE INDEX IF NOT EXISTS "sms_delivery_logs_appSource_createdAt_idx"
  ON "sms_delivery_logs" ("appSource", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "sms_delivery_logs_errorCategory_idx"
  ON "sms_delivery_logs" ("errorCategory");

CREATE INDEX IF NOT EXISTS "sms_delivery_logs_failoverTriggered_createdAt_idx"
  ON "sms_delivery_logs" ("failoverTriggered", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "sms_engine_config_revisions" (
  "id" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'DRAFT',
  "configJson" TEXT NOT NULL,
  "validationPassed" BOOLEAN NOT NULL DEFAULT TRUE,
  "validationErrors" TEXT,
  "changeSummary" TEXT,
  "createdBy" TEXT,
  "publishedBy" TEXT,
  "publishedAt" TIMESTAMP(3),
  "effectiveAt" TIMESTAMP(3),
  "rolledBackFromVersion" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sms_engine_config_revisions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sms_engine_config_revisions_version_key"
  ON "sms_engine_config_revisions" ("version");

CREATE INDEX IF NOT EXISTS "sms_engine_config_revisions_state_version_idx"
  ON "sms_engine_config_revisions" ("state", "version" DESC);

CREATE INDEX IF NOT EXISTS "sms_engine_config_revisions_publishedAt_idx"
  ON "sms_engine_config_revisions" ("publishedAt" DESC);

CREATE TABLE IF NOT EXISTS "sms_alert_incidents" (
  "id" TEXT NOT NULL,
  "ruleCode" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'WARNING',
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "provider" TEXT,
  "titleAr" TEXT NOT NULL,
  "titleEn" TEXT NOT NULL,
  "messageAr" TEXT NOT NULL,
  "messageEn" TEXT NOT NULL,
  "metricValue" DOUBLE PRECISION,
  "thresholdValue" DOUBLE PRECISION,
  "metadata" TEXT,
  "occurrenceCount" INTEGER NOT NULL DEFAULT 1,
  "firstTriggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastTriggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "acknowledgedBy" TEXT,
  "acknowledgedAt" TIMESTAMP(3),
  "acknowledgeNote" TEXT,
  "resolvedBy" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "resolutionNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sms_alert_incidents_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sms_alert_incidents_status_severity_lastTriggeredAt_idx"
  ON "sms_alert_incidents" ("status", "severity", "lastTriggeredAt" DESC);

CREATE INDEX IF NOT EXISTS "sms_alert_incidents_ruleCode_status_idx"
  ON "sms_alert_incidents" ("ruleCode", "status");

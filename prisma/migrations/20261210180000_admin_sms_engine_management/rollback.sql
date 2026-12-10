-- Rollback for 20261210180000_admin_sms_engine_management
DROP TABLE IF EXISTS "sms_alert_incidents";
DROP TABLE IF EXISTS "sms_engine_config_revisions";

DROP INDEX IF EXISTS "sms_delivery_logs_failoverTriggered_createdAt_idx";
DROP INDEX IF EXISTS "sms_delivery_logs_errorCategory_idx";
DROP INDEX IF EXISTS "sms_delivery_logs_appSource_createdAt_idx";

ALTER TABLE "sms_delivery_logs"
  ALTER COLUMN "carrier" SET DEFAULT 'OTHER',
  DROP COLUMN IF EXISTS "errorCategory",
  DROP COLUMN IF EXISTS "carrierAttributionSource",
  DROP COLUMN IF EXISTS "appSource";

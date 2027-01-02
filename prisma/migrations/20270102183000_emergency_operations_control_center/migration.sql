-- SOUQNAA Emergency Operations Control Center
-- Non-destructive, additive migration for emergency governance, regional restrictions,
-- scheduling, and immutable audit history.

DO $$ BEGIN
  CREATE TYPE "EmergencyOperationMode" AS ENUM ('NORMAL', 'PARTIAL_EMERGENCY', 'FULL_SUSPENSION');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "EmergencyModuleStatus" AS ENUM ('ENABLED', 'TEMPORARILY_PAUSED', 'DISABLED', 'SCHEDULED_RESTORATION');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "EmergencyDisplayMode" AS ENUM ('BANNER', 'FULL_SCREEN');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "EmergencyRegionalScope" AS ENUM ('COUNTRY', 'GOVERNORATE', 'CITY', 'DELIVERY_AREA');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "EmergencyScheduleAction" AS ENUM ('SUSPEND', 'RESTORE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "EmergencyScheduleStatus" AS ENUM ('PENDING', 'EXECUTED', 'SKIPPED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "emergency_global_configs" (
  "id" TEXT NOT NULL DEFAULT 'global',
  "mode" "EmergencyOperationMode" NOT NULL DEFAULT 'NORMAL',
  "fullScreenNotice" BOOLEAN NOT NULL DEFAULT false,
  "bannerEnabled" BOOLEAN NOT NULL DEFAULT true,
  "titleAr" TEXT,
  "titleEn" TEXT,
  "messageAr" TEXT,
  "messageEn" TEXT,
  "reason" TEXT,
  "expectedRestorationAt" TIMESTAMP(3),
  "supportContactLabelAr" TEXT,
  "supportContactLabelEn" TEXT,
  "supportUrl" TEXT,
  "supportPhone" TEXT,
  "affectedModules" TEXT NOT NULL DEFAULT '[]',
  "configVersion" INTEGER NOT NULL DEFAULT 1,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "emergency_global_configs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "emergency_module_configs" (
  "id" TEXT NOT NULL,
  "moduleKey" TEXT NOT NULL,
  "displayNameAr" TEXT NOT NULL,
  "displayNameEn" TEXT NOT NULL,
  "status" "EmergencyModuleStatus" NOT NULL DEFAULT 'ENABLED',
  "displayMode" "EmergencyDisplayMode" NOT NULL DEFAULT 'BANNER',
  "fullScreenNotice" BOOLEAN NOT NULL DEFAULT false,
  "bannerEnabled" BOOLEAN NOT NULL DEFAULT true,
  "messageAr" TEXT,
  "messageEn" TEXT,
  "reason" TEXT,
  "expectedRestorationAt" TIMESTAMP(3),
  "scheduledSuspendAt" TIMESTAMP(3),
  "scheduledRestoreAt" TIMESTAMP(3),
  "autoRestore" BOOLEAN NOT NULL DEFAULT true,
  "allowSupportContact" BOOLEAN NOT NULL DEFAULT true,
  "supportLabelAr" TEXT,
  "supportLabelEn" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "emergency_module_configs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "emergency_module_configs_moduleKey_key" ON "emergency_module_configs"("moduleKey");
CREATE INDEX IF NOT EXISTS "emergency_module_configs_status_idx" ON "emergency_module_configs"("status");

CREATE TABLE IF NOT EXISTS "emergency_regional_restrictions" (
  "id" TEXT NOT NULL,
  "moduleKey" TEXT,
  "scopeType" "EmergencyRegionalScope" NOT NULL,
  "countryId" TEXT,
  "governorateId" TEXT,
  "cityId" TEXT,
  "deliveryAreaId" TEXT,
  "regionNameAr" TEXT,
  "regionNameEn" TEXT,
  "status" "EmergencyModuleStatus" NOT NULL DEFAULT 'TEMPORARILY_PAUSED',
  "displayMode" "EmergencyDisplayMode" NOT NULL DEFAULT 'BANNER',
  "messageAr" TEXT,
  "messageEn" TEXT,
  "reason" TEXT NOT NULL,
  "startsAt" TIMESTAMP(3),
  "expectedRestorationAt" TIMESTAMP(3),
  "scheduledRestoreAt" TIMESTAMP(3),
  "autoRestore" BOOLEAN NOT NULL DEFAULT true,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdBy" TEXT,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "emergency_regional_restrictions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "emergency_regional_restrictions_isActive_moduleKey_scopeType_idx"
  ON "emergency_regional_restrictions"("isActive", "moduleKey", "scopeType");
CREATE INDEX IF NOT EXISTS "emergency_regional_restrictions_countryId_governorateId_cityId_deliveryAreaId_idx"
  ON "emergency_regional_restrictions"("countryId", "governorateId", "cityId", "deliveryAreaId");

CREATE TABLE IF NOT EXISTS "emergency_schedules" (
  "id" TEXT NOT NULL,
  "targetType" TEXT NOT NULL,
  "targetKey" TEXT NOT NULL,
  "action" "EmergencyScheduleAction" NOT NULL,
  "targetStatus" "EmergencyModuleStatus" NOT NULL,
  "targetMode" "EmergencyOperationMode",
  "executeAt" TIMESTAMP(3) NOT NULL,
  "status" "EmergencyScheduleStatus" NOT NULL DEFAULT 'PENDING',
  "reason" TEXT NOT NULL,
  "messageAr" TEXT,
  "messageEn" TEXT,
  "expectedRestorationAt" TIMESTAMP(3),
  "skipReason" TEXT,
  "createdBy" TEXT NOT NULL,
  "executedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "emergency_schedules_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "emergency_schedules_status_executeAt_idx" ON "emergency_schedules"("status", "executeAt");
CREATE INDEX IF NOT EXISTS "emergency_schedules_targetType_targetKey_status_idx" ON "emergency_schedules"("targetType", "targetKey", "status");

CREATE TABLE IF NOT EXISTS "emergency_audit_logs" (
  "id" TEXT NOT NULL,
  "adminId" TEXT NOT NULL,
  "adminEmail" TEXT,
  "adminRole" TEXT,
  "action" TEXT NOT NULL,
  "targetType" TEXT NOT NULL,
  "targetKey" TEXT NOT NULL,
  "previousState" TEXT NOT NULL,
  "newState" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "configVersion" INTEGER NOT NULL DEFAULT 1,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "emergency_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "emergency_audit_logs_targetType_targetKey_createdAt_idx" ON "emergency_audit_logs"("targetType", "targetKey", "createdAt");
CREATE INDEX IF NOT EXISTS "emergency_audit_logs_adminId_createdAt_idx" ON "emergency_audit_logs"("adminId", "createdAt");
CREATE INDEX IF NOT EXISTS "emergency_audit_logs_createdAt_idx" ON "emergency_audit_logs"("createdAt");

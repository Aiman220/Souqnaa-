-- SOUQNAA: Test Suite for HeavyVehicleClass Migration across Scenarios A-F

CREATE TABLE IF NOT EXISTS "HeavyVehicleClass" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL UNIQUE,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "maxWeightKg" DOUBLE PRECISION NOT NULL,
    "maxVolumeCbm" DOUBLE PRECISION NOT NULL,
    "maxLengthCm" DOUBLE PRECISION NOT NULL,
    "maxWidthCm" DOUBLE PRECISION NOT NULL,
    "maxHeightCm" DOUBLE PRECISION NOT NULL,
    "baseFee" DOUBLE PRECISION NOT NULL,
    "ratePerKm" DOUBLE PRECISION NOT NULL,
    "interGovernorateHireRate" DOUBLE PRECISION NOT NULL,
    "loadingFee" DOUBLE PRECISION DEFAULT 0.0 NOT NULL,
    "unloadingFee" DOUBLE PRECISION DEFAULT 0.0 NOT NULL,
    "supportedCargoTypes" TEXT,
    "requiresCrane" BOOLEAN DEFAULT false NOT NULL,
    "requiresForklift" BOOLEAN DEFAULT false NOT NULL,
    "isActive" BOOLEAN DEFAULT true NOT NULL,
    "priority" INTEGER DEFAULT 0 NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" TIMESTAMP(3) WITHOUT TIME ZONE NOT NULL
);

-- SCENARIO A: Fresh database with no vehicle record
TRUNCATE TABLE "HeavyVehicleClass";
\echo '=== RUNNING SCENARIO A: No vehicle record ==='
\i F:/souqnaa/backend/prisma/migrations/20261129_reconcile_small_vehicle_master_data/migration.sql
SELECT "id", "code", "nameAr", "maxWeightKg", "baseFee" FROM "HeavyVehicleClass";

-- SCENARIO B: Correct SMALL_VEHICLE record already exists (Idempotent rerun)
\echo '=== RUNNING SCENARIO B: Correct SMALL_VEHICLE record already exists ==='
\i F:/souqnaa/backend/prisma/migrations/20261129_reconcile_small_vehicle_master_data/migration.sql
SELECT "id", "code", "nameAr", "maxWeightKg", "baseFee" FROM "HeavyVehicleClass";

-- SCENARIO C: Exactly one corrupted record with code 'نت' exists under target UUID
TRUNCATE TABLE "HeavyVehicleClass";
INSERT INTO "HeavyVehicleClass" ("id", "code", "nameAr", "nameEn", "maxWeightKg", "maxVolumeCbm", "maxLengthCm", "maxWidthCm", "maxHeightCm", "baseFee", "ratePerKm", "interGovernorateHireRate", "updatedAt")
VALUES ('343d2a5c-b416-4545-9103-efc163e4cc37', 'نت', 'نت', 'نت', 400.0, 2.0, 180.0, 130.0, 120.0, 3500.0, 120.0, 18000.0, NOW());

\echo '=== RUNNING SCENARIO C: Target UUID with corrupted code ==='
\i F:/souqnaa/backend/prisma/migrations/20261129_reconcile_small_vehicle_master_data/migration.sql
SELECT "id", "code", "nameAr", "maxWeightKg", "baseFee" FROM "HeavyVehicleClass";

-- SCENARIO D: Existing correct record plus a separate corrupted record
TRUNCATE TABLE "HeavyVehicleClass";
INSERT INTO "HeavyVehicleClass" ("id", "code", "nameAr", "nameEn", "maxWeightKg", "maxVolumeCbm", "maxLengthCm", "maxWidthCm", "maxHeightCm", "baseFee", "ratePerKm", "interGovernorateHireRate", "updatedAt")
VALUES ('343d2a5c-b416-4545-9103-efc163e4cc37', 'SMALL_VEHICLE', 'مركبة صغيرة مخصصة', 'Custom Small Van', 450.0, 2.2, 170.0, 125.0, 115.0, 3500.0, 120.0, 16000.0, NOW()),
       ('99999999-9999-9999-9999-999999999999', 'نت', 'نت', 'نت', 350.0, 1.5, 160.0, 120.0, 110.0, 3000.0, 100.0, 15000.0, NOW());

\echo '=== RUNNING SCENARIO D: Existing correct record plus separate corrupted record (Expect Abort) ==='
\i F:/souqnaa/backend/prisma/migrations/20261129_reconcile_small_vehicle_master_data/migration.sql

-- SCENARIO E: Multiple corrupted records exist (testing safety guard if table lacked unique constraint or had collisions)
TRUNCATE TABLE "HeavyVehicleClass";
ALTER TABLE "HeavyVehicleClass" DROP CONSTRAINT IF EXISTS "HeavyVehicleClass_code_key";
INSERT INTO "HeavyVehicleClass" ("id", "code", "nameAr", "nameEn", "maxWeightKg", "maxVolumeCbm", "maxLengthCm", "maxWidthCm", "maxHeightCm", "baseFee", "ratePerKm", "interGovernorateHireRate", "updatedAt")
VALUES ('11111111-1111-1111-1111-111111111111', 'نت', 'نت', 'نت', 350.0, 1.5, 160.0, 120.0, 110.0, 3000.0, 100.0, 15000.0, NOW()),
       ('22222222-2222-2222-2222-222222222222', 'نت', 'نت', 'نت', 400.0, 2.0, 170.0, 125.0, 115.0, 3200.0, 110.0, 16000.0, NOW());

\echo '=== RUNNING SCENARIO E: Multiple corrupted records (Expect Abort) ==='
\i F:/souqnaa/backend/prisma/migrations/20261129_reconcile_small_vehicle_master_data/migration.sql
ALTER TABLE "HeavyVehicleClass" ADD CONSTRAINT "HeavyVehicleClass_code_key" UNIQUE ("code");

-- SCENARIO F: Target UUID bound to unexpected legitimate configuration (e.g. TRAILER_30T)
TRUNCATE TABLE "HeavyVehicleClass";
INSERT INTO "HeavyVehicleClass" ("id", "code", "nameAr", "nameEn", "maxWeightKg", "maxVolumeCbm", "maxLengthCm", "maxWidthCm", "maxHeightCm", "baseFee", "ratePerKm", "interGovernorateHireRate", "updatedAt")
VALUES ('343d2a5c-b416-4545-9103-efc163e4cc37', 'TRAILER_30T', 'تريلا 30 طن', 'Trailer 30T', 30000.0, 80.0, 1360.0, 245.0, 270.0, 50000.0, 500.0, 250000.0, NOW());

\echo '=== RUNNING SCENARIO F: Target UUID bound to unexpected legitimate configuration (Expect Abort) ==='
\i F:/souqnaa/backend/prisma/migrations/20261129_reconcile_small_vehicle_master_data/migration.sql

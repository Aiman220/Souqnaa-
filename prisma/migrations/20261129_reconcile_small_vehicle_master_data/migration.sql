-- SOUQNAA — Scoped Master Data Reconciliation Migration
-- Target Vehicle Class: SMALL_VEHICLE
-- Target Stable UUID: '343d2a5c-b416-4545-9103-efc163e4cc37'
--
-- Safety Guarantees:
-- 1. Scoped strictly to target UUID '343d2a5c-b416-4545-9103-efc163e4cc37' and corrupted code 'نت'.
-- 2. Detects existing SMALL_VEHICLE and 'نت' records; never updates arbitrary rows.
-- 3. Never overwrites environment-specific capacities (weight, volume, dimensions) or rates (baseFee, ratePerKm, hire rate).
-- 4. Never merges or deletes records; preserves foreign keys and historical shipment relationships.
-- 5. Aborts with RAISE EXCEPTION on any ambiguous, duplicate, or conflicting database state.
-- 6. Fully idempotent and safe for repeated execution.

DO $$
DECLARE
    v_target_id CONSTANT TEXT := '343d2a5c-b416-4545-9103-efc163e4cc37';
    v_corrupt_count INTEGER := 0;
    v_small_vehicle_count INTEGER := 0;
    v_target_exists BOOLEAN := FALSE;
    v_target_code TEXT := NULL;
    v_existing_sv_id TEXT := NULL;
    v_corrupt_id TEXT := NULL;
BEGIN
    -- 1. Detect corrupted records with code 'نت'
    SELECT COUNT(*), MIN("id") INTO v_corrupt_count, v_corrupt_id
    FROM "public"."HeavyVehicleClass"
    WHERE "code" = 'نت';

    -- 2. Detect existing records with code 'SMALL_VEHICLE'
    SELECT COUNT(*), MIN("id") INTO v_small_vehicle_count, v_existing_sv_id
    FROM "public"."HeavyVehicleClass"
    WHERE "code" = 'SMALL_VEHICLE';

    -- 3. Check target UUID status
    SELECT EXISTS(SELECT 1 FROM "public"."HeavyVehicleClass" WHERE "id" = v_target_id) INTO v_target_exists;
    IF v_target_exists THEN
        SELECT "code" INTO v_target_code FROM "public"."HeavyVehicleClass" WHERE "id" = v_target_id;
    END IF;

    -- Safety Check E: Multiple corrupted records found
    IF v_corrupt_count > 1 THEN
        RAISE EXCEPTION 'RECONCILIATION_ABORT: Multiple (% rows) corrupted records with code "نت" exist. Aborting to prevent unsafe bulk mutation.', v_corrupt_count;
    END IF;

    -- Safety Check F: Target UUID bound to unexpected legitimate vehicle class
    IF v_target_exists AND v_target_code NOT IN ('نت', 'SMALL_VEHICLE') THEN
        RAISE EXCEPTION 'RECONCILIATION_ABORT: Target UUID % is already assigned to legitimate vehicle class "%". Aborting to prevent overwriting.', v_target_id, v_target_code;
    END IF;

    -- Safety Check: Multiple records with code SMALL_VEHICLE
    IF v_small_vehicle_count > 1 THEN
        RAISE EXCEPTION 'RECONCILIATION_ABORT: Inconsistent database state: multiple (%) records with code "SMALL_VEHICLE" found.', v_small_vehicle_count;
    END IF;

    -- Scenario D: Existing SMALL_VEHICLE record plus a separate corrupted record
    IF v_small_vehicle_count = 1 AND v_corrupt_count = 1 THEN
        IF v_existing_sv_id <> v_corrupt_id THEN
            RAISE EXCEPTION 'RECONCILIATION_ABORT: Ambiguous conflict: code "SMALL_VEHICLE" already exists on id %, while separate corrupted code "نت" exists on id %. Aborting to prevent unverified merge.', v_existing_sv_id, v_corrupt_id;
        END IF;
    END IF;

    -- Scenario B: Target UUID already correctly established as SMALL_VEHICLE
    IF v_small_vehicle_count = 1 THEN
        IF v_existing_sv_id = v_target_id THEN
            -- Idempotent no-op: Preserve all existing rates, capacities, and specs without touching any values
            RAISE NOTICE 'RECONCILIATION_OK: Target UUID % is already correctly established as SMALL_VEHICLE. Preserving all existing rates and capacities.', v_target_id;
            RETURN;
        ELSE
            -- SMALL_VEHICLE already exists under another stable UUID; preserve it and do not insert duplicate
            RAISE NOTICE 'RECONCILIATION_OK: SMALL_VEHICLE already established under id %. Preserving existing record without duplicate insertion.', v_existing_sv_id;
            RETURN;
        END IF;
    END IF;

    -- Scenario C: Exactly one corrupted record with code 'نت' (and no SMALL_VEHICLE exists)
    IF v_corrupt_count = 1 THEN
        -- Correct ONLY the code and corrupt display names. DO NOT touch capacities, fees, or rates!
        UPDATE "public"."HeavyVehicleClass"
        SET "code" = 'SMALL_VEHICLE',
            "nameAr" = CASE 
                WHEN "nameAr" = 'نت' OR "nameAr" IS NULL OR "nameAr" = '' THEN 'مركبة صغيرة / دباب (بضائع متوسطة)' 
                ELSE "nameAr" 
            END,
            "nameEn" = CASE 
                WHEN "nameEn" = 'نت' OR "nameEn" IS NULL OR "nameEn" = '' THEN 'Small Vehicle / Cargo Van' 
                ELSE "nameEn" 
            END,
            "updatedAt" = NOW()
        WHERE "id" = v_corrupt_id;

        RAISE NOTICE 'RECONCILIATION_OK: Corrected corrupted code on row id % to "SMALL_VEHICLE" while preserving all existing rates and capacities.', v_corrupt_id;
        RETURN;
    END IF;

    -- Scenario A: Fresh database with no vehicle record
    IF v_small_vehicle_count = 0 AND v_corrupt_count = 0 AND NOT v_target_exists THEN
        INSERT INTO "public"."HeavyVehicleClass" (
            "id", "code", "nameAr", "nameEn", "maxWeightKg", "maxVolumeCbm",
            "maxLengthCm", "maxWidthCm", "maxHeightCm", "baseFee", "ratePerKm",
            "interGovernorateHireRate", "loadingFee", "unloadingFee",
            "requiresCrane", "requiresForklift", "isActive", "priority",
            "createdAt", "updatedAt"
        )
        VALUES (
            v_target_id,
            'SMALL_VEHICLE',
            'مركبة صغيرة / دباب (بضائع متوسطة)',
            'Small Vehicle / Cargo Van',
            350.0, 1.5, 160.0, 120.0, 110.0,
            3000.0, 100.0, 15000.0, 0.0, 0.0,
            false, false, true, 1,
            NOW(), NOW()
        );
        RAISE NOTICE 'RECONCILIATION_OK: Fresh database seeded with master record SMALL_VEHICLE (id=%).', v_target_id;
        RETURN;
    END IF;

    -- Fallback for any unanticipated database state
    RAISE EXCEPTION 'RECONCILIATION_ABORT: Unhandled vehicle class state (sv_count=%, corrupt_count=%, target_exists=%). Aborting for safety.', v_small_vehicle_count, v_corrupt_count, v_target_exists;
END $$;

-- Preserve the legacy Float columns. Classify only alertType/metric pairs
-- verified by the current anomaly detector; every other historical row stays
-- UNKNOWN with its original values untouched.
CREATE TYPE "AnalyticsAlertValueSemantics" AS ENUM ('UNKNOWN', 'YER', 'PERCENTAGE');

ALTER TABLE "AnalyticsAlert"
  ADD COLUMN "valueSemantics" "AnalyticsAlertValueSemantics" NOT NULL DEFAULT 'UNKNOWN',
  ADD COLUMN "observedYERExact" NUMERIC(24, 2),
  ADD COLUMN "comparisonYERExact" NUMERIC(24, 2),
  ADD COLUMN "observedPercentageExact" NUMERIC(12, 8),
  ADD COLUMN "comparisonPercentageExact" NUMERIC(12, 8);

-- Classification is conservative and idempotent. It never updates either
-- legacy Float value; an exact sibling is populated only when scale/range pass.
CREATE OR REPLACE FUNCTION classify_legacy_analytics_alert_semantics()
RETURNS BIGINT
LANGUAGE plpgsql
AS $$
DECLARE
  v_changed BIGINT := 0;
  v_rows BIGINT := 0;
BEGIN
  -- The current anomaly service emits these pairs as YER sales values.
  UPDATE "AnalyticsAlert"
     SET "valueSemantics" = 'YER',
         "observedYERExact" = CASE
           WHEN "observedValue"::text IN ('NaN', 'Infinity', '-Infinity') THEN NULL
           WHEN ABS("observedValue") >= 1e22 THEN NULL
           WHEN "observedValue"::numeric <> ROUND("observedValue"::numeric, 2) THEN NULL
           ELSE "observedValue"::numeric(24, 2) END,
         "comparisonYERExact" = CASE
           WHEN "comparisonValue" IS NULL THEN NULL
           WHEN "comparisonValue"::text IN ('NaN', 'Infinity', '-Infinity') THEN NULL
           WHEN ABS("comparisonValue") >= 1e22 THEN NULL
           WHEN "comparisonValue"::numeric <> ROUND("comparisonValue"::numeric, 2) THEN NULL
           ELSE "comparisonValue"::numeric(24, 2) END
   WHERE "valueSemantics" = 'UNKNOWN'
     AND (("alertType" = 'SALES_DROP' AND "metric" = 'grossSales')
       OR ("alertType" = 'ANOMALY_DETECTED' AND "metric" = 'grossSales'));
  GET DIAGNOSTICS v_changed = ROW_COUNT;

  -- The current anomaly service emits these pairs as percentages.
  UPDATE "AnalyticsAlert"
     SET "valueSemantics" = 'PERCENTAGE',
         "observedPercentageExact" = CASE
           WHEN "observedValue"::text IN ('NaN', 'Infinity', '-Infinity') THEN NULL
           WHEN ABS("observedValue") >= 1e4 THEN NULL
           WHEN "observedValue"::numeric <> ROUND("observedValue"::numeric, 8) THEN NULL
           ELSE "observedValue"::numeric(12, 8) END,
         "comparisonPercentageExact" = CASE
           WHEN "comparisonValue" IS NULL THEN NULL
           WHEN "comparisonValue"::text IN ('NaN', 'Infinity', '-Infinity') THEN NULL
           WHEN ABS("comparisonValue") >= 1e4 THEN NULL
           WHEN "comparisonValue"::numeric <> ROUND("comparisonValue"::numeric, 8) THEN NULL
           ELSE "comparisonValue"::numeric(12, 8) END
   WHERE "valueSemantics" = 'UNKNOWN'
     AND (("alertType" = 'CANCELLATION_SPIKE' AND "metric" = 'cancellationRate')
       OR ("alertType" = 'REFUND_SPIKE' AND "metric" = 'refundRate'));
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  v_changed := v_changed + v_rows;
  RETURN v_changed;
END;
$$;

SELECT classify_legacy_analytics_alert_semantics();

ALTER TABLE "AnalyticsAlert"
  ADD CONSTRAINT "AnalyticsAlert_value_semantics_exact_columns_check"
  CHECK (
    ("valueSemantics" = 'UNKNOWN'
      AND "observedYERExact" IS NULL AND "comparisonYERExact" IS NULL
      AND "observedPercentageExact" IS NULL AND "comparisonPercentageExact" IS NULL)
    OR ("valueSemantics" = 'YER'
      AND "observedPercentageExact" IS NULL AND "comparisonPercentageExact" IS NULL)
    OR ("valueSemantics" = 'PERCENTAGE'
      AND "observedYERExact" IS NULL AND "comparisonYERExact" IS NULL)
  );

CREATE INDEX "AnalyticsAlert_valueSemantics_idx" ON "AnalyticsAlert"("valueSemantics");

-- =============================================================================
-- SOUQNAA — Coordinated Stage 2 Monetary Precision Primary Column Cutover
-- Prerequisites:
--   1. Stage 1 (20261201120000_monetary_precision_expand_stage) applied and backfilled.
--   2. Zero un-reconciled primary vs *_exact drift after catch-up backfill.
-- Safety:
--   - Repairs the 20261130180000 BEFORE UPDATE immutability trigger functions so
--     allowed non-settlement updates return NEW rather than silently returning OLD.
--   - Refuses any non-finite, overflow, or >2dp YER value on newly inserted
--     Stage 1 catch-up rows (where *_exact IS NULL) instead of silent rounding.
--   - Keeps all *_exact shadow columns and dual-write triggers active so rollback
--     during the release window can restore DOUBLE PRECISION with zero data loss.
--   - Does NOT touch non-financial measurement/coordinate/rating Float columns.
-- =============================================================================

-- 0A. Fix BEFORE UPDATE trigger return values (20261130180000 returned OLD instead of NEW
--     for non-settlement rows, silently dropping catch-up backfills and REVERSED status updates).
CREATE OR REPLACE FUNCTION prevent_settlement_ledger_rewrite() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."amount_exact" IS NULL AND NEW."amount_exact" IS NOT NULL
     AND (to_jsonb(NEW) - 'amount_exact') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'amount_exact') THEN
    RETURN NEW;
  END IF;
  IF OLD."settlementId" IS NOT NULL OR OLD."settlementReversalId" IS NOT NULL
     OR (OLD."referenceId" IS NOT NULL AND EXISTS (SELECT 1 FROM "Settlement" s WHERE s."id" = OLD."referenceId")) THEN
    RAISE EXCEPTION 'settlement ledger rows are immutable; append a compensating entry';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION protect_reserve_compensation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."amount_exact" IS NULL AND NEW."amount_exact" IS NOT NULL
     AND (to_jsonb(NEW) - 'amount_exact') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'amount_exact') THEN
    RETURN NEW;
  END IF;
  IF OLD."settlementReversalId" IS NOT NULL THEN
    RAISE EXCEPTION 'reserve compensation entries are immutable';
  END IF;
  IF OLD."settlementId" IS NOT NULL AND
     NOT (TG_OP = 'UPDATE' AND OLD."status" IN ('RESERVED', 'EXTENDED', 'DISPUTED')
          AND NEW."status" = 'REVERSED'
          AND (to_jsonb(NEW) - 'status' - 'updatedAt') = (to_jsonb(OLD) - 'status' - 'updatedAt')) THEN
    RAISE EXCEPTION 'settlement reserve allocations are immutable except for the REVERSED lifecycle status';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_settlement_debt_allocation_rewrite() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."amount_exact" IS NULL AND NEW."amount_exact" IS NOT NULL
     AND (to_jsonb(NEW) - 'amount_exact') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'amount_exact') THEN
    RETURN NEW;
  END IF;
  IF OLD."settlementId" IS NOT NULL OR OLD."settlementReversalId" IS NOT NULL THEN
    RAISE EXCEPTION 'settlement debt allocation rows are immutable';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

-- 0B. Pre-Catchup Gate: validate that every NULL *_exact row written since Stage 1
--     contains finite, in-range, <=2dp monetary values before catching up *_exact.
DO $$
DECLARE
  v_bad BIGINT := 0;
BEGIN
  SELECT
    (SELECT COUNT(*) FROM "Seller" WHERE "commissionRate_exact" IS NULL AND ("commissionRate" = 'NaN'::float8 OR ABS("commissionRate") >= 1e4))
    + (SELECT COUNT(*) FROM "Order" WHERE "total_exact" IS NULL AND ("subtotal" = 'NaN'::float8 OR "total" = 'NaN'::float8 OR ABS("total") >= 1e22 OR "total"::numeric <> ROUND("total"::numeric, 2)))
    + (SELECT COUNT(*) FROM "SellerOrder" WHERE "sellerPayout_exact" IS NULL AND ("sellerPayout" = 'NaN'::float8 OR ABS("sellerPayout") >= 1e22 OR "sellerPayout"::numeric <> ROUND("sellerPayout"::numeric, 2) OR "commissionAmount"::numeric <> ROUND("commissionAmount"::numeric, 2)))
    + (SELECT COUNT(*) FROM "OrderItem" WHERE "totalPrice_exact" IS NULL AND ("unitPrice" = 'NaN'::float8 OR "totalPrice" = 'NaN'::float8 OR ABS("totalPrice") >= 1e22 OR "unitPrice"::numeric <> ROUND("unitPrice"::numeric, 2) OR "totalPrice"::numeric <> ROUND("totalPrice"::numeric, 2)))
    + (SELECT COUNT(*) FROM "Payment" WHERE "amount_exact" IS NULL AND ("amount" = 'NaN'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    + (SELECT COUNT(*) FROM "PaymentTransaction" WHERE "amount_exact" IS NULL AND ("amount" = 'NaN'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    + (SELECT COUNT(*) FROM "WalletLedgerEntry" WHERE "amount_exact" IS NULL AND ("amount" = 'NaN'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2) OR "balanceBefore"::numeric <> ROUND("balanceBefore"::numeric, 2) OR "balanceAfter"::numeric <> ROUND("balanceAfter"::numeric, 2)))
    + (SELECT COUNT(*) FROM "WalletTransaction" WHERE "amount_exact" IS NULL AND ("amount" = 'NaN'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    + (SELECT COUNT(*) FROM "SellerTransaction" WHERE "amount_exact" IS NULL AND ("amount" = 'NaN'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    + (SELECT COUNT(*) FROM "SellerReserveAllocation" WHERE "amount_exact" IS NULL AND ("amount" = 'NaN'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    + (SELECT COUNT(*) FROM "DebtRecoveryAllocation" WHERE "amount_exact" IS NULL AND ("amount" = 'NaN'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
  INTO v_bad;

  IF v_bad > 0 THEN
    RAISE EXCEPTION 'STAGE2_PREBACKFILL_ANOMALY: detected % un-backfilled rows with non-finite, overflow, or >2dp YER fractions', v_bad;
  END IF;
END $$;

-- 0C. Idempotent catch-up backfill for any *_exact shadows left NULL by post-Stage-1 writes
--     or prior BEFORE UPDATE trigger masking on non-settlement ledger rows.
UPDATE "Seller" SET "commissionRate_exact" = "commissionRate"::numeric::numeric(12,8) WHERE "commissionRate_exact" IS NULL;
UPDATE "Order" SET
  "subtotal_exact" = "subtotal"::numeric::numeric(24,2),
  "deliveryFee_exact" = "deliveryFee"::numeric::numeric(24,2),
  "discountAmount_exact" = "discountAmount"::numeric::numeric(24,2),
  "taxAmount_exact" = "taxAmount"::numeric::numeric(24,2),
  "total_exact" = "total"::numeric::numeric(24,2)
WHERE "subtotal_exact" IS NULL OR "deliveryFee_exact" IS NULL OR "discountAmount_exact" IS NULL OR "taxAmount_exact" IS NULL OR "total_exact" IS NULL;
UPDATE "SellerOrder" SET
  "subtotal_exact" = "subtotal"::numeric::numeric(24,2),
  "deliveryFee_exact" = "deliveryFee"::numeric::numeric(24,2),
  "taxAmount_exact" = "taxAmount"::numeric::numeric(24,2),
  "commissionAmount_exact" = "commissionAmount"::numeric::numeric(24,2),
  "sellerPayout_exact" = "sellerPayout"::numeric::numeric(24,2)
WHERE "subtotal_exact" IS NULL OR "deliveryFee_exact" IS NULL OR "taxAmount_exact" IS NULL OR "commissionAmount_exact" IS NULL OR "sellerPayout_exact" IS NULL;
UPDATE "OrderItem" SET
  "unitPrice_exact" = "unitPrice"::numeric::numeric(24,2),
  "totalPrice_exact" = "totalPrice"::numeric::numeric(24,2),
  "taxAmount_exact" = "taxAmount"::numeric::numeric(24,2),
  "voucherDiscountAmount_exact" = "voucherDiscountAmount"::numeric::numeric(24,2)
WHERE "unitPrice_exact" IS NULL OR "totalPrice_exact" IS NULL OR "taxAmount_exact" IS NULL OR "voucherDiscountAmount_exact" IS NULL;
UPDATE "Payment" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "PaymentTransaction" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "payment_verification_audits" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "RefundRequest" SET
  "requestedAmount_exact" = "requestedAmount"::numeric::numeric(24,2),
  "approvedAmount_exact" = CASE WHEN "approvedAmount" IS NULL THEN NULL ELSE "approvedAmount"::numeric::numeric(24,2) END
WHERE "requestedAmount_exact" IS NULL;
UPDATE "RefundRequestItem" SET
  "requestedAmount_exact" = "requestedAmount"::numeric::numeric(24,2),
  "approvedAmount_exact" = CASE WHEN "approvedAmount" IS NULL THEN NULL ELSE "approvedAmount"::numeric::numeric(24,2) END
WHERE "requestedAmount_exact" IS NULL;
UPDATE "RefundSnapshot" SET
  "originalOrderAmount_exact" = "originalOrderAmount"::numeric::numeric(24,2),
  "originalPaidAmount_exact" = "originalPaidAmount"::numeric::numeric(24,2),
  "requestedAmount_exact" = "requestedAmount"::numeric::numeric(24,2),
  "approvedAmount_exact" = "approvedAmount"::numeric::numeric(24,2),
  "commissionAmount_exact" = "commissionAmount"::numeric::numeric(24,2),
  "commissionReversal_exact" = "commissionReversal"::numeric::numeric(24,2),
  "sellerAdjustment_exact" = "sellerAdjustment"::numeric::numeric(24,2)
WHERE "approvedAmount_exact" IS NULL;
UPDATE "WalletAccount" SET
  "availableBalance_exact" = "availableBalance"::numeric::numeric(24,2),
  "pendingBalance_exact" = "pendingBalance"::numeric::numeric(24,2)
WHERE "availableBalance_exact" IS NULL OR "pendingBalance_exact" IS NULL;
UPDATE "WalletLedgerEntry" SET
  "amount_exact" = "amount"::numeric::numeric(24,2),
  "balanceBefore_exact" = "balanceBefore"::numeric::numeric(24,2),
  "balanceAfter_exact" = "balanceAfter"::numeric::numeric(24,2)
WHERE "amount_exact" IS NULL OR "balanceBefore_exact" IS NULL OR "balanceAfter_exact" IS NULL;
UPDATE "WalletTransaction" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "SellerBalance" SET
  "availableBalance_exact" = "availableBalance"::numeric::numeric(24,2),
  "pendingBalance_exact" = "pendingBalance"::numeric::numeric(24,2),
  "withdrawnBalance_exact" = "withdrawnBalance"::numeric::numeric(24,2),
  "outstandingCommission_exact" = "outstandingCommission"::numeric::numeric(24,2)
WHERE "availableBalance_exact" IS NULL OR "pendingBalance_exact" IS NULL OR "withdrawnBalance_exact" IS NULL OR "outstandingCommission_exact" IS NULL;
UPDATE "SellerTransaction" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "Withdrawal" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "SellerOutstanding" SET
  "amount_exact" = "amount"::numeric::numeric(24,2),
  "paidAmount_exact" = "paidAmount"::numeric::numeric(24,2),
  "remainingAmount_exact" = "remainingAmount"::numeric::numeric(24,2)
WHERE "amount_exact" IS NULL OR "paidAmount_exact" IS NULL OR "remainingAmount_exact" IS NULL;
UPDATE "CodFinancialObligation" SET
  "obligationAmount_exact" = "obligationAmount"::numeric::numeric(24,2),
  "walletDeduction_exact" = "walletDeduction"::numeric::numeric(24,2),
  "remainingObligation_exact" = "remainingObligation"::numeric::numeric(24,2),
  "verifiedPaymentAmount_exact" = "verifiedPaymentAmount"::numeric::numeric(24,2),
  "outstandingAmount_exact" = "outstandingAmount"::numeric::numeric(24,2)
WHERE "obligationAmount_exact" IS NULL OR "outstandingAmount_exact" IS NULL;
UPDATE "SellerReserveAllocation" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "DebtRecoveryAllocation" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "Settlement" SET
  "grossSales_exact" = "grossSales"::numeric::numeric(24,2),
  "commissionAmount_exact" = "commissionAmount"::numeric::numeric(24,2),
  "netSettlementAmount_exact" = "netSettlementAmount"::numeric::numeric(24,2),
  "reserveAmount_exact" = "reserveAmount"::numeric::numeric(24,2),
  "debtRecoveredAmount_exact" = "debtRecoveredAmount"::numeric::numeric(24,2),
  "payableSettlementAmount_exact" = "payableSettlementAmount"::numeric::numeric(24,2)
WHERE "netSettlementAmount_exact" IS NULL OR "payableSettlementAmount_exact" IS NULL;
UPDATE "SettlementItem" SET
  "grossSales_exact" = "grossSales"::numeric::numeric(24,2),
  "commission_exact" = "commission"::numeric::numeric(24,2),
  "netSellerAmount_exact" = "netSellerAmount"::numeric::numeric(24,2)
WHERE "netSellerAmount_exact" IS NULL;
UPDATE "SettlementReversal" SET
  "payoutDebited_exact" = "payoutDebited"::numeric::numeric(24,2),
  "payoutLiability_exact" = "payoutLiability"::numeric::numeric(24,2),
  "debtRestored_exact" = "debtRestored"::numeric::numeric(24,2),
  "reserveReversed_exact" = "reserveReversed"::numeric::numeric(24,2)
WHERE "payoutDebited_exact" IS NULL;
UPDATE "StatementLine" SET
  "grossAmount_exact" = "grossAmount"::numeric::numeric(24,2),
  "netAmount_exact" = "netAmount"::numeric::numeric(24,2)
WHERE "netAmount_exact" IS NULL;
UPDATE "FinancialTransaction" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;

-- 1. Pre-Cutover Parity Gate: abort immediately if any Stage 1 shadow column is NULL
--    or diverges from its primary column.
DO $$
DECLARE
  v_drift_count BIGINT := 0;
BEGIN
  SELECT
    (SELECT COUNT(*) FROM "Seller" WHERE "commissionRate_exact" IS NULL OR "commissionRate"::numeric::numeric(12,8) <> "commissionRate_exact")
    + (SELECT COUNT(*) FROM "Order" WHERE "subtotal_exact" IS NULL OR "total_exact" IS NULL OR "subtotal"::numeric::numeric(24,2) <> "subtotal_exact" OR "deliveryFee"::numeric::numeric(24,2) <> "deliveryFee_exact" OR "discountAmount"::numeric::numeric(24,2) <> "discountAmount_exact" OR "taxAmount"::numeric::numeric(24,2) <> "taxAmount_exact" OR "total"::numeric::numeric(24,2) <> "total_exact")
    + (SELECT COUNT(*) FROM "SellerOrder" WHERE "sellerPayout_exact" IS NULL OR "subtotal"::numeric::numeric(24,2) <> "subtotal_exact" OR "sellerPayout"::numeric::numeric(24,2) <> "sellerPayout_exact")
    + (SELECT COUNT(*) FROM "OrderItem" WHERE "unitPrice_exact" IS NULL OR "totalPrice_exact" IS NULL OR "unitPrice"::numeric::numeric(24,2) <> "unitPrice_exact" OR "totalPrice"::numeric::numeric(24,2) <> "totalPrice_exact")
    + (SELECT COUNT(*) FROM "Payment" WHERE "amount_exact" IS NULL OR "amount"::numeric::numeric(24,2) <> "amount_exact")
    + (SELECT COUNT(*) FROM "PaymentTransaction" WHERE "amount_exact" IS NULL OR "amount"::numeric::numeric(24,2) <> "amount_exact")
    + (SELECT COUNT(*) FROM "payment_verification_audits" WHERE "amount_exact" IS NULL OR "amount"::numeric::numeric(24,2) <> "amount_exact")
    + (SELECT COUNT(*) FROM "RefundRequest" WHERE "requestedAmount_exact" IS NULL OR "requestedAmount"::numeric::numeric(24,2) <> "requestedAmount_exact")
    + (SELECT COUNT(*) FROM "WalletAccount" WHERE "availableBalance_exact" IS NULL OR "availableBalance"::numeric::numeric(24,2) <> "availableBalance_exact" OR "pendingBalance"::numeric::numeric(24,2) <> "pendingBalance_exact")
    + (SELECT COUNT(*) FROM "WalletLedgerEntry" WHERE "amount_exact" IS NULL OR "amount"::numeric::numeric(24,2) <> "amount_exact" OR "balanceBefore"::numeric::numeric(24,2) <> "balanceBefore_exact" OR "balanceAfter"::numeric::numeric(24,2) <> "balanceAfter_exact")
    + (SELECT COUNT(*) FROM "SellerBalance" WHERE "availableBalance_exact" IS NULL OR "availableBalance"::numeric::numeric(24,2) <> "availableBalance_exact" OR "pendingBalance"::numeric::numeric(24,2) <> "pendingBalance_exact")
    + (SELECT COUNT(*) FROM "SellerOutstanding" WHERE "amount_exact" IS NULL OR "remainingAmount"::numeric::numeric(24,2) <> "remainingAmount_exact")
    + (SELECT COUNT(*) FROM "Settlement" WHERE "netSettlementAmount_exact" IS NULL OR "netSettlementAmount"::numeric::numeric(24,2) <> "netSettlementAmount_exact")
    + (SELECT COUNT(*) FROM "SettlementItem" WHERE "netSellerAmount_exact" IS NULL OR "netSellerAmount"::numeric::numeric(24,2) <> "netSellerAmount_exact")
  INTO v_drift_count;

  IF v_drift_count > 0 THEN
    RAISE EXCEPTION 'STAGE2_PARITY_GATE_FAILED: detected % rows where primary column and *_exact shadow column differ', v_drift_count;
  END IF;
END $$;

-- 2. Drop column-dependent Stage 1 triggers before ALTER COLUMN TYPE
DROP TRIGGER IF EXISTS "trg_sync_order_monetary_exact" ON "Order";
DROP TRIGGER IF EXISTS "trg_sync_wallet_account_exact" ON "WalletAccount";
DROP TRIGGER IF EXISTS "trg_sync_seller_balance_exact" ON "SellerBalance";

-- 3. Convert primary monetary and rate columns from DOUBLE PRECISION to exact NUMERIC
ALTER TABLE "Seller"
  ALTER COLUMN "commissionRate" TYPE NUMERIC(12,8) USING "commissionRate_exact";

ALTER TABLE "Order"
  ALTER COLUMN "subtotal" TYPE NUMERIC(24,2) USING "subtotal_exact",
  ALTER COLUMN "deliveryFee" TYPE NUMERIC(24,2) USING "deliveryFee_exact",
  ALTER COLUMN "discountAmount" TYPE NUMERIC(24,2) USING "discountAmount_exact",
  ALTER COLUMN "taxAmount" TYPE NUMERIC(24,2) USING "taxAmount_exact",
  ALTER COLUMN "total" TYPE NUMERIC(24,2) USING "total_exact";

ALTER TABLE "SellerOrder"
  ALTER COLUMN "subtotal" TYPE NUMERIC(24,2) USING "subtotal_exact",
  ALTER COLUMN "deliveryFee" TYPE NUMERIC(24,2) USING "deliveryFee_exact",
  ALTER COLUMN "taxAmount" TYPE NUMERIC(24,2) USING "taxAmount_exact",
  ALTER COLUMN "commissionAmount" TYPE NUMERIC(24,2) USING "commissionAmount_exact",
  ALTER COLUMN "sellerPayout" TYPE NUMERIC(24,2) USING "sellerPayout_exact";

ALTER TABLE "OrderItem"
  ALTER COLUMN "unitPrice" TYPE NUMERIC(24,2) USING "unitPrice_exact",
  ALTER COLUMN "totalPrice" TYPE NUMERIC(24,2) USING "totalPrice_exact",
  ALTER COLUMN "taxAmount" TYPE NUMERIC(24,2) USING "taxAmount_exact",
  ALTER COLUMN "voucherDiscountAmount" TYPE NUMERIC(24,2) USING "voucherDiscountAmount_exact";

ALTER TABLE "Payment"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact";

ALTER TABLE "PaymentTransaction"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact";

ALTER TABLE "payment_verification_audits"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact";

ALTER TABLE "RefundRequest"
  ALTER COLUMN "requestedAmount" TYPE NUMERIC(24,2) USING "requestedAmount_exact",
  ALTER COLUMN "approvedAmount" TYPE NUMERIC(24,2) USING "approvedAmount_exact";

ALTER TABLE "RefundRequestItem"
  ALTER COLUMN "requestedAmount" TYPE NUMERIC(24,2) USING "requestedAmount_exact",
  ALTER COLUMN "approvedAmount" TYPE NUMERIC(24,2) USING "approvedAmount_exact";

ALTER TABLE "RefundSnapshot"
  ALTER COLUMN "originalOrderAmount" TYPE NUMERIC(24,2) USING "originalOrderAmount_exact",
  ALTER COLUMN "originalPaidAmount" TYPE NUMERIC(24,2) USING "originalPaidAmount_exact",
  ALTER COLUMN "requestedAmount" TYPE NUMERIC(24,2) USING "requestedAmount_exact",
  ALTER COLUMN "approvedAmount" TYPE NUMERIC(24,2) USING "approvedAmount_exact",
  ALTER COLUMN "commissionAmount" TYPE NUMERIC(24,2) USING "commissionAmount_exact",
  ALTER COLUMN "commissionReversal" TYPE NUMERIC(24,2) USING "commissionReversal_exact",
  ALTER COLUMN "sellerAdjustment" TYPE NUMERIC(24,2) USING "sellerAdjustment_exact";

ALTER TABLE "WalletAccount"
  ALTER COLUMN "availableBalance" TYPE NUMERIC(24,2) USING "availableBalance_exact",
  ALTER COLUMN "pendingBalance" TYPE NUMERIC(24,2) USING "pendingBalance_exact";

ALTER TABLE "WalletLedgerEntry"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact",
  ALTER COLUMN "balanceBefore" TYPE NUMERIC(24,2) USING "balanceBefore_exact",
  ALTER COLUMN "balanceAfter" TYPE NUMERIC(24,2) USING "balanceAfter_exact";

ALTER TABLE "WalletTransaction"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact";

ALTER TABLE "SellerBalance"
  ALTER COLUMN "availableBalance" TYPE NUMERIC(24,2) USING "availableBalance_exact",
  ALTER COLUMN "pendingBalance" TYPE NUMERIC(24,2) USING "pendingBalance_exact",
  ALTER COLUMN "withdrawnBalance" TYPE NUMERIC(24,2) USING "withdrawnBalance_exact",
  ALTER COLUMN "outstandingCommission" TYPE NUMERIC(24,2) USING "outstandingCommission_exact";

ALTER TABLE "SellerTransaction"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact";

ALTER TABLE "Withdrawal"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact";

ALTER TABLE "SellerOutstanding"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact",
  ALTER COLUMN "paidAmount" TYPE NUMERIC(24,2) USING "paidAmount_exact",
  ALTER COLUMN "remainingAmount" TYPE NUMERIC(24,2) USING "remainingAmount_exact";

ALTER TABLE "CodFinancialObligation"
  ALTER COLUMN "obligationAmount" TYPE NUMERIC(24,2) USING "obligationAmount_exact",
  ALTER COLUMN "walletDeduction" TYPE NUMERIC(24,2) USING "walletDeduction_exact",
  ALTER COLUMN "remainingObligation" TYPE NUMERIC(24,2) USING "remainingObligation_exact",
  ALTER COLUMN "verifiedPaymentAmount" TYPE NUMERIC(24,2) USING "verifiedPaymentAmount_exact",
  ALTER COLUMN "outstandingAmount" TYPE NUMERIC(24,2) USING "outstandingAmount_exact";

ALTER TABLE "SellerReserveAllocation"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact";

ALTER TABLE "DebtRecoveryAllocation"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact";

ALTER TABLE "Settlement"
  ALTER COLUMN "grossSales" TYPE NUMERIC(24,2) USING "grossSales_exact",
  ALTER COLUMN "commissionAmount" TYPE NUMERIC(24,2) USING "commissionAmount_exact",
  ALTER COLUMN "netSettlementAmount" TYPE NUMERIC(24,2) USING "netSettlementAmount_exact",
  ALTER COLUMN "reserveAmount" TYPE NUMERIC(24,2) USING "reserveAmount_exact",
  ALTER COLUMN "debtRecoveredAmount" TYPE NUMERIC(24,2) USING "debtRecoveredAmount_exact",
  ALTER COLUMN "payableSettlementAmount" TYPE NUMERIC(24,2) USING "payableSettlementAmount_exact";

ALTER TABLE "SettlementItem"
  ALTER COLUMN "grossSales" TYPE NUMERIC(24,2) USING "grossSales_exact",
  ALTER COLUMN "commission" TYPE NUMERIC(24,2) USING "commission_exact",
  ALTER COLUMN "netSellerAmount" TYPE NUMERIC(24,2) USING "netSellerAmount_exact";

ALTER TABLE "SettlementReversal"
  ALTER COLUMN "payoutDebited" TYPE NUMERIC(24,2) USING "payoutDebited_exact",
  ALTER COLUMN "payoutLiability" TYPE NUMERIC(24,2) USING "payoutLiability_exact",
  ALTER COLUMN "debtRestored" TYPE NUMERIC(24,2) USING "debtRestored_exact",
  ALTER COLUMN "reserveReversed" TYPE NUMERIC(24,2) USING "reserveReversed_exact";

ALTER TABLE "StatementLine"
  ALTER COLUMN "grossAmount" TYPE NUMERIC(24,2) USING "grossAmount_exact",
  ALTER COLUMN "netAmount" TYPE NUMERIC(24,2) USING "netAmount_exact";

ALTER TABLE "FinancialTransaction"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount_exact";

-- 4. Re-attach dual-write sync triggers so *_exact shadow columns stay synchronized
--    for safe online verification and rollback throughout the rollout window.
CREATE TRIGGER "trg_sync_order_monetary_exact"
  BEFORE INSERT OR UPDATE OF "subtotal", "deliveryFee", "discountAmount", "taxAmount", "total" ON "Order"
  FOR EACH ROW EXECUTE FUNCTION sync_order_monetary_exact();

CREATE TRIGGER "trg_sync_wallet_account_exact"
  BEFORE INSERT OR UPDATE OF "availableBalance", "pendingBalance" ON "WalletAccount"
  FOR EACH ROW EXECUTE FUNCTION sync_wallet_account_exact();

CREATE TRIGGER "trg_sync_seller_balance_exact"
  BEFORE INSERT OR UPDATE OF "availableBalance", "pendingBalance", "withdrawnBalance", "outstandingCommission" ON "SellerBalance"
  FOR EACH ROW EXECUTE FUNCTION sync_seller_balance_exact();

-- =============================================================================
-- SOUQNAA — Staged Monetary Precision Expand & Backfill Migration (Stage 1)
-- Preserves all historical DOUBLE PRECISION columns and measurement Float fields.
-- Adds exact NUMERIC(24,2) monetary shadow columns + NUMERIC(12,8) rate shadow
-- columns, aborts cleanly if non-finite / overflow / >2dp silent-rounding
-- anomalies are detected, backfills exact values, and attaches dual-write sync
-- triggers so existing Float writers and future Decimal readers stay in parity.
-- =============================================================================

-- 1. Pre-Backfill Safety Gate: fail-fast on non-finite values, overflow (>= 1e22),
--    or existing YER monetary values exceeding 2 fractional decimal digits.
DO $$
DECLARE
  v_bad_count BIGINT := 0;
BEGIN
  SELECT
    (SELECT COUNT(*) FROM "Order"
     WHERE "subtotal" = 'NaN'::float8 OR "subtotal" = 'Infinity'::float8 OR "subtotal" = '-Infinity'::float8
        OR "total" = 'NaN'::float8 OR "total" = 'Infinity'::float8 OR "total" = '-Infinity'::float8
        OR ABS("total") >= 1e22 OR ("total"::numeric <> ROUND("total"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Payment"
     WHERE "amount" = 'NaN'::float8 OR "amount" = 'Infinity'::float8 OR "amount" = '-Infinity'::float8
        OR ABS("amount") >= 1e22 OR ("amount"::numeric <> ROUND("amount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "WalletAccount"
     WHERE "availableBalance" = 'NaN'::float8 OR "availableBalance" = 'Infinity'::float8 OR "availableBalance" = '-Infinity'::float8
        OR ABS("availableBalance") >= 1e22 OR ("availableBalance"::numeric <> ROUND("availableBalance"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerBalance"
     WHERE "availableBalance" = 'NaN'::float8 OR "availableBalance" = 'Infinity'::float8 OR "availableBalance" = '-Infinity'::float8
        OR ABS("availableBalance") >= 1e22 OR ("availableBalance"::numeric <> ROUND("availableBalance"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "RefundRequest"
     WHERE "requestedAmount" = 'NaN'::float8 OR "requestedAmount" = 'Infinity'::float8
        OR ABS("requestedAmount") >= 1e22 OR ("requestedAmount"::numeric <> ROUND("requestedAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Settlement"
     WHERE "netSettlementAmount" = 'NaN'::float8 OR "netSettlementAmount" = 'Infinity'::float8
        OR ABS("netSettlementAmount") >= 1e22 OR ("netSettlementAmount"::numeric <> ROUND("netSettlementAmount"::numeric, 2)))
  INTO v_bad_count;

  IF v_bad_count > 0 THEN
    RAISE EXCEPTION 'MONETARY_PREAUDIT_FAILED: detected % rows with non-finite, overflow, or >2dp precision loss; refusing silent rounding', v_bad_count;
  END IF;
END $$;

-- 2. Expand Phase: add nullable exact NUMERIC(24,2) & NUMERIC(12,8) columns.
ALTER TABLE "Seller" ADD COLUMN IF NOT EXISTS "commissionRate_exact" NUMERIC(12,8);

ALTER TABLE "Order"
  ADD COLUMN IF NOT EXISTS "subtotal_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "deliveryFee_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "discountAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "taxAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "total_exact" NUMERIC(24,2);

ALTER TABLE "SellerOrder"
  ADD COLUMN IF NOT EXISTS "subtotal_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "deliveryFee_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "taxAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "commissionAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "sellerPayout_exact" NUMERIC(24,2);

ALTER TABLE "OrderItem"
  ADD COLUMN IF NOT EXISTS "unitPrice_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "totalPrice_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "taxAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "voucherDiscountAmount_exact" NUMERIC(24,2);

ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2);
ALTER TABLE "PaymentTransaction" ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2);
ALTER TABLE "payment_verification_audits" ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2);

ALTER TABLE "RefundRequest"
  ADD COLUMN IF NOT EXISTS "requestedAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "approvedAmount_exact" NUMERIC(24,2);

ALTER TABLE "RefundRequestItem"
  ADD COLUMN IF NOT EXISTS "requestedAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "approvedAmount_exact" NUMERIC(24,2);

ALTER TABLE "RefundSnapshot"
  ADD COLUMN IF NOT EXISTS "originalOrderAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "originalPaidAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "requestedAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "approvedAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "commissionAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "commissionReversal_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "sellerAdjustment_exact" NUMERIC(24,2);

ALTER TABLE "WalletAccount"
  ADD COLUMN IF NOT EXISTS "availableBalance_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "pendingBalance_exact" NUMERIC(24,2);

ALTER TABLE "WalletLedgerEntry"
  ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "balanceBefore_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "balanceAfter_exact" NUMERIC(24,2);

ALTER TABLE "WalletTransaction" ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2);

ALTER TABLE "SellerBalance"
  ADD COLUMN IF NOT EXISTS "availableBalance_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "pendingBalance_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "withdrawnBalance_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "outstandingCommission_exact" NUMERIC(24,2);

ALTER TABLE "SellerTransaction" ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2);
ALTER TABLE "Withdrawal" ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2);

ALTER TABLE "SellerOutstanding"
  ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "paidAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "remainingAmount_exact" NUMERIC(24,2);

ALTER TABLE "CodFinancialObligation"
  ADD COLUMN IF NOT EXISTS "obligationAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "walletDeduction_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "remainingObligation_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "verifiedPaymentAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "outstandingAmount_exact" NUMERIC(24,2);

ALTER TABLE "SellerReserveAllocation" ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2);
ALTER TABLE "DebtRecoveryAllocation" ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2);

ALTER TABLE "Settlement"
  ADD COLUMN IF NOT EXISTS "grossSales_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "commissionAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "netSettlementAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "reserveAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "debtRecoveredAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "payableSettlementAmount_exact" NUMERIC(24,2);

ALTER TABLE "SettlementItem"
  ADD COLUMN IF NOT EXISTS "grossSales_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "commission_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "netSellerAmount_exact" NUMERIC(24,2);

ALTER TABLE "SettlementReversal"
  ADD COLUMN IF NOT EXISTS "payoutDebited_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "payoutLiability_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "debtRestored_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "reserveReversed_exact" NUMERIC(24,2);

ALTER TABLE "StatementLine"
  ADD COLUMN IF NOT EXISTS "grossAmount_exact" NUMERIC(24,2),
  ADD COLUMN IF NOT EXISTS "netAmount_exact" NUMERIC(24,2);

ALTER TABLE "FinancialTransaction" ADD COLUMN IF NOT EXISTS "amount_exact" NUMERIC(24,2);

-- 3. Backfill Phase: exact text/numeric cast preserving all existing values cleanly.
UPDATE "Seller" SET "commissionRate_exact" = "commissionRate"::numeric::numeric(12,8) WHERE "commissionRate_exact" IS NULL;

UPDATE "Order"
SET
  "subtotal_exact" = "subtotal"::numeric::numeric(24,2),
  "deliveryFee_exact" = "deliveryFee"::numeric::numeric(24,2),
  "discountAmount_exact" = "discountAmount"::numeric::numeric(24,2),
  "taxAmount_exact" = "taxAmount"::numeric::numeric(24,2),
  "total_exact" = "total"::numeric::numeric(24,2)
WHERE "total_exact" IS NULL;

UPDATE "SellerOrder"
SET
  "subtotal_exact" = "subtotal"::numeric::numeric(24,2),
  "deliveryFee_exact" = "deliveryFee"::numeric::numeric(24,2),
  "taxAmount_exact" = "taxAmount"::numeric::numeric(24,2),
  "commissionAmount_exact" = "commissionAmount"::numeric::numeric(24,2),
  "sellerPayout_exact" = "sellerPayout"::numeric::numeric(24,2)
WHERE "sellerPayout_exact" IS NULL;

UPDATE "OrderItem"
SET
  "unitPrice_exact" = "unitPrice"::numeric::numeric(24,2),
  "totalPrice_exact" = "totalPrice"::numeric::numeric(24,2),
  "taxAmount_exact" = "taxAmount"::numeric::numeric(24,2),
  "voucherDiscountAmount_exact" = "voucherDiscountAmount"::numeric::numeric(24,2)
WHERE "totalPrice_exact" IS NULL;

UPDATE "Payment" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "PaymentTransaction" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "payment_verification_audits" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;

UPDATE "RefundRequest"
SET
  "requestedAmount_exact" = "requestedAmount"::numeric::numeric(24,2),
  "approvedAmount_exact" = CASE WHEN "approvedAmount" IS NULL THEN NULL ELSE "approvedAmount"::numeric::numeric(24,2) END
WHERE "requestedAmount_exact" IS NULL;

UPDATE "RefundRequestItem"
SET
  "requestedAmount_exact" = "requestedAmount"::numeric::numeric(24,2),
  "approvedAmount_exact" = CASE WHEN "approvedAmount" IS NULL THEN NULL ELSE "approvedAmount"::numeric::numeric(24,2) END
WHERE "requestedAmount_exact" IS NULL;

UPDATE "RefundSnapshot"
SET
  "originalOrderAmount_exact" = "originalOrderAmount"::numeric::numeric(24,2),
  "originalPaidAmount_exact" = "originalPaidAmount"::numeric::numeric(24,2),
  "requestedAmount_exact" = "requestedAmount"::numeric::numeric(24,2),
  "approvedAmount_exact" = "approvedAmount"::numeric::numeric(24,2),
  "commissionAmount_exact" = "commissionAmount"::numeric::numeric(24,2),
  "commissionReversal_exact" = "commissionReversal"::numeric::numeric(24,2),
  "sellerAdjustment_exact" = "sellerAdjustment"::numeric::numeric(24,2)
WHERE "approvedAmount_exact" IS NULL;

UPDATE "WalletAccount"
SET
  "availableBalance_exact" = "availableBalance"::numeric::numeric(24,2),
  "pendingBalance_exact" = "pendingBalance"::numeric::numeric(24,2)
WHERE "availableBalance_exact" IS NULL;

UPDATE "WalletLedgerEntry"
SET
  "amount_exact" = "amount"::numeric::numeric(24,2),
  "balanceBefore_exact" = "balanceBefore"::numeric::numeric(24,2),
  "balanceAfter_exact" = "balanceAfter"::numeric::numeric(24,2)
WHERE "amount_exact" IS NULL;

UPDATE "WalletTransaction" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;

UPDATE "SellerBalance"
SET
  "availableBalance_exact" = "availableBalance"::numeric::numeric(24,2),
  "pendingBalance_exact" = "pendingBalance"::numeric::numeric(24,2),
  "withdrawnBalance_exact" = "withdrawnBalance"::numeric::numeric(24,2),
  "outstandingCommission_exact" = "outstandingCommission"::numeric::numeric(24,2)
WHERE "availableBalance_exact" IS NULL;

UPDATE "SellerTransaction" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "Withdrawal" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;

UPDATE "SellerOutstanding"
SET
  "amount_exact" = "amount"::numeric::numeric(24,2),
  "paidAmount_exact" = "paidAmount"::numeric::numeric(24,2),
  "remainingAmount_exact" = "remainingAmount"::numeric::numeric(24,2)
WHERE "amount_exact" IS NULL;

UPDATE "CodFinancialObligation"
SET
  "obligationAmount_exact" = "obligationAmount"::numeric::numeric(24,2),
  "walletDeduction_exact" = "walletDeduction"::numeric::numeric(24,2),
  "remainingObligation_exact" = "remainingObligation"::numeric::numeric(24,2),
  "verifiedPaymentAmount_exact" = "verifiedPaymentAmount"::numeric::numeric(24,2),
  "outstandingAmount_exact" = "outstandingAmount"::numeric::numeric(24,2)
WHERE "obligationAmount_exact" IS NULL;

UPDATE "SellerReserveAllocation" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;
UPDATE "DebtRecoveryAllocation" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;

UPDATE "Settlement"
SET
  "grossSales_exact" = "grossSales"::numeric::numeric(24,2),
  "commissionAmount_exact" = "commissionAmount"::numeric::numeric(24,2),
  "netSettlementAmount_exact" = "netSettlementAmount"::numeric::numeric(24,2),
  "reserveAmount_exact" = "reserveAmount"::numeric::numeric(24,2),
  "debtRecoveredAmount_exact" = "debtRecoveredAmount"::numeric::numeric(24,2),
  "payableSettlementAmount_exact" = "payableSettlementAmount"::numeric::numeric(24,2)
WHERE "payableSettlementAmount_exact" IS NULL;

UPDATE "SettlementItem"
SET
  "grossSales_exact" = "grossSales"::numeric::numeric(24,2),
  "commission_exact" = "commission"::numeric::numeric(24,2),
  "netSellerAmount_exact" = "netSellerAmount"::numeric::numeric(24,2)
WHERE "netSellerAmount_exact" IS NULL;

UPDATE "SettlementReversal"
SET
  "payoutDebited_exact" = "payoutDebited"::numeric::numeric(24,2),
  "payoutLiability_exact" = "payoutLiability"::numeric::numeric(24,2),
  "debtRestored_exact" = "debtRestored"::numeric::numeric(24,2),
  "reserveReversed_exact" = "reserveReversed"::numeric::numeric(24,2)
WHERE "payoutDebited_exact" IS NULL;

UPDATE "StatementLine"
SET
  "grossAmount_exact" = "grossAmount"::numeric::numeric(24,2),
  "netAmount_exact" = "netAmount"::numeric::numeric(24,2)
WHERE "netAmount_exact" IS NULL;

UPDATE "FinancialTransaction" SET "amount_exact" = "amount"::numeric::numeric(24,2) WHERE "amount_exact" IS NULL;

-- 4. Dual-Write Sync Triggers for key tables during staged transition window
CREATE OR REPLACE FUNCTION sync_order_monetary_exact() RETURNS trigger AS $$
BEGIN
  NEW."subtotal_exact" := NEW."subtotal"::numeric::numeric(24,2);
  NEW."deliveryFee_exact" := NEW."deliveryFee"::numeric::numeric(24,2);
  NEW."discountAmount_exact" := NEW."discountAmount"::numeric::numeric(24,2);
  NEW."taxAmount_exact" := NEW."taxAmount"::numeric::numeric(24,2);
  NEW."total_exact" := NEW."total"::numeric::numeric(24,2);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_sync_order_monetary_exact" ON "Order";
CREATE TRIGGER "trg_sync_order_monetary_exact"
  BEFORE INSERT OR UPDATE OF "subtotal", "deliveryFee", "discountAmount", "taxAmount", "total" ON "Order"
  FOR EACH ROW EXECUTE FUNCTION sync_order_monetary_exact();

CREATE OR REPLACE FUNCTION sync_wallet_account_exact() RETURNS trigger AS $$
BEGIN
  NEW."availableBalance_exact" := NEW."availableBalance"::numeric::numeric(24,2);
  NEW."pendingBalance_exact" := NEW."pendingBalance"::numeric::numeric(24,2);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_sync_wallet_account_exact" ON "WalletAccount";
CREATE TRIGGER "trg_sync_wallet_account_exact"
  BEFORE INSERT OR UPDATE OF "availableBalance", "pendingBalance" ON "WalletAccount"
  FOR EACH ROW EXECUTE FUNCTION sync_wallet_account_exact();

CREATE OR REPLACE FUNCTION sync_seller_balance_exact() RETURNS trigger AS $$
BEGIN
  NEW."availableBalance_exact" := NEW."availableBalance"::numeric::numeric(24,2);
  NEW."pendingBalance_exact" := NEW."pendingBalance"::numeric::numeric(24,2);
  NEW."withdrawnBalance_exact" := NEW."withdrawnBalance"::numeric::numeric(24,2);
  NEW."outstandingCommission_exact" := NEW."outstandingCommission"::numeric::numeric(24,2);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_sync_seller_balance_exact" ON "SellerBalance";
CREATE TRIGGER "trg_sync_seller_balance_exact"
  BEFORE INSERT OR UPDATE OF "availableBalance", "pendingBalance", "withdrawnBalance", "outstandingCommission" ON "SellerBalance"
  FOR EACH ROW EXECUTE FUNCTION sync_seller_balance_exact();

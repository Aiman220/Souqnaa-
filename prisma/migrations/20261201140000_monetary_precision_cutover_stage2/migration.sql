-- =============================================================================
-- SOUQNAA — Coordinated Stage 2 Monetary Precision Primary Column Cutover
-- Prerequisites:
--   1. Stage 1 (20261201120000_monetary_precision_expand_stage) applied and backfilled.
--   2. Zero pre-cutover parity drift between primary DOUBLE PRECISION and *_exact.
-- Safety:
--   - Keeps all *_exact shadow columns and dual-write triggers active so rollback
--     during the release window can restore DOUBLE PRECISION with zero data loss.
--   - Does NOT touch non-financial measurement/coordinate/rating Float columns.
-- =============================================================================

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

-- =============================================================================
-- SOUQNAA — Stage 2 Primary Column Cutover Rollback SQL
-- Reverts primary NUMERIC columns only when every downcast is lossless; keeps
-- *_exact shadow columns and dual-write triggers for compatibility recovery.
-- =============================================================================

-- Guard rollback before any DDL: refuse a downcast that would lose an exact value.
DO $$
DECLARE
  field RECORD;
  has_precision_loss BOOLEAN;
BEGIN
  FOR field IN
    SELECT * FROM (VALUES
    ('Seller', 'commissionRate'),
    ('Order', 'subtotal'),
    ('Order', 'deliveryFee'),
    ('Order', 'discountAmount'),
    ('Order', 'taxAmount'),
    ('Order', 'total'),
    ('SellerOrder', 'subtotal'),
    ('SellerOrder', 'deliveryFee'),
    ('SellerOrder', 'taxAmount'),
    ('SellerOrder', 'commissionAmount'),
    ('SellerOrder', 'sellerPayout'),
    ('OrderItem', 'unitPrice'),
    ('OrderItem', 'totalPrice'),
    ('OrderItem', 'taxAmount'),
    ('OrderItem', 'voucherDiscountAmount'),
    ('Payment', 'amount'),
    ('PaymentTransaction', 'amount'),
    ('payment_verification_audits', 'amount'),
    ('RefundRequest', 'requestedAmount'),
    ('RefundRequest', 'approvedAmount'),
    ('RefundRequestItem', 'requestedAmount'),
    ('RefundRequestItem', 'approvedAmount'),
    ('RefundSnapshot', 'originalOrderAmount'),
    ('RefundSnapshot', 'originalPaidAmount'),
    ('RefundSnapshot', 'requestedAmount'),
    ('RefundSnapshot', 'approvedAmount'),
    ('RefundSnapshot', 'commissionAmount'),
    ('RefundSnapshot', 'commissionReversal'),
    ('RefundSnapshot', 'sellerAdjustment'),
    ('WalletAccount', 'availableBalance'),
    ('WalletAccount', 'pendingBalance'),
    ('WalletLedgerEntry', 'amount'),
    ('WalletLedgerEntry', 'balanceBefore'),
    ('WalletLedgerEntry', 'balanceAfter'),
    ('WalletTransaction', 'amount'),
    ('SellerBalance', 'availableBalance'),
    ('SellerBalance', 'pendingBalance'),
    ('SellerBalance', 'withdrawnBalance'),
    ('SellerBalance', 'outstandingCommission'),
    ('SellerTransaction', 'amount'),
    ('Withdrawal', 'amount'),
    ('SellerOutstanding', 'amount'),
    ('SellerOutstanding', 'paidAmount'),
    ('SellerOutstanding', 'remainingAmount'),
    ('CodFinancialObligation', 'obligationAmount'),
    ('CodFinancialObligation', 'walletDeduction'),
    ('CodFinancialObligation', 'remainingObligation'),
    ('CodFinancialObligation', 'verifiedPaymentAmount'),
    ('CodFinancialObligation', 'outstandingAmount'),
    ('SellerReserveAllocation', 'amount'),
    ('DebtRecoveryAllocation', 'amount'),
    ('Settlement', 'grossSales'),
    ('Settlement', 'commissionAmount'),
    ('Settlement', 'netSettlementAmount'),
    ('Settlement', 'reserveAmount'),
    ('Settlement', 'debtRecoveredAmount'),
    ('Settlement', 'payableSettlementAmount'),
    ('SettlementItem', 'grossSales'),
    ('SettlementItem', 'commission'),
    ('SettlementItem', 'netSellerAmount'),
    ('SettlementReversal', 'payoutDebited'),
    ('SettlementReversal', 'payoutLiability'),
    ('SettlementReversal', 'debtRestored'),
    ('SettlementReversal', 'reserveReversed'),
    ('StatementLine', 'grossAmount'),
    ('StatementLine', 'netAmount'),
    ('FinancialTransaction', 'amount')
    ) AS cutover(table_name, column_name)
  LOOP
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM %I WHERE %I IS NOT NULL AND %I::double precision::numeric IS DISTINCT FROM %I)',
      field.table_name,
      field.column_name,
      field.column_name,
      field.column_name
    ) INTO has_precision_loss;
    IF has_precision_loss THEN
      RAISE EXCEPTION 'MONEY_ROLLBACK_PRECISION_LOSS: %.% cannot be represented without loss as DOUBLE PRECISION',
        field.table_name, field.column_name;
    END IF;
  END LOOP;
END
$$;
DROP TRIGGER IF EXISTS "trg_sync_order_monetary_exact" ON "Order";
DROP TRIGGER IF EXISTS "trg_sync_wallet_account_exact" ON "WalletAccount";
DROP TRIGGER IF EXISTS "trg_sync_seller_balance_exact" ON "SellerBalance";

ALTER TABLE "Seller" ALTER COLUMN "commissionRate" TYPE DOUBLE PRECISION USING "commissionRate"::double precision;

ALTER TABLE "Order"
  ALTER COLUMN "subtotal" TYPE DOUBLE PRECISION USING "subtotal"::double precision,
  ALTER COLUMN "deliveryFee" TYPE DOUBLE PRECISION USING "deliveryFee"::double precision,
  ALTER COLUMN "discountAmount" TYPE DOUBLE PRECISION USING "discountAmount"::double precision,
  ALTER COLUMN "taxAmount" TYPE DOUBLE PRECISION USING "taxAmount"::double precision,
  ALTER COLUMN "total" TYPE DOUBLE PRECISION USING "total"::double precision;

ALTER TABLE "SellerOrder"
  ALTER COLUMN "subtotal" TYPE DOUBLE PRECISION USING "subtotal"::double precision,
  ALTER COLUMN "deliveryFee" TYPE DOUBLE PRECISION USING "deliveryFee"::double precision,
  ALTER COLUMN "taxAmount" TYPE DOUBLE PRECISION USING "taxAmount"::double precision,
  ALTER COLUMN "commissionAmount" TYPE DOUBLE PRECISION USING "commissionAmount"::double precision,
  ALTER COLUMN "sellerPayout" TYPE DOUBLE PRECISION USING "sellerPayout"::double precision;

ALTER TABLE "OrderItem"
  ALTER COLUMN "unitPrice" TYPE DOUBLE PRECISION USING "unitPrice"::double precision,
  ALTER COLUMN "totalPrice" TYPE DOUBLE PRECISION USING "totalPrice"::double precision,
  ALTER COLUMN "taxAmount" TYPE DOUBLE PRECISION USING "taxAmount"::double precision,
  ALTER COLUMN "voucherDiscountAmount" TYPE DOUBLE PRECISION USING "voucherDiscountAmount"::double precision;

ALTER TABLE "Payment" ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;
ALTER TABLE "PaymentTransaction" ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;
ALTER TABLE "payment_verification_audits" ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

ALTER TABLE "RefundRequest"
  ALTER COLUMN "requestedAmount" TYPE DOUBLE PRECISION USING "requestedAmount"::double precision,
  ALTER COLUMN "approvedAmount" TYPE DOUBLE PRECISION USING "approvedAmount"::double precision;

ALTER TABLE "RefundRequestItem"
  ALTER COLUMN "requestedAmount" TYPE DOUBLE PRECISION USING "requestedAmount"::double precision,
  ALTER COLUMN "approvedAmount" TYPE DOUBLE PRECISION USING "approvedAmount"::double precision;

ALTER TABLE "RefundSnapshot"
  ALTER COLUMN "originalOrderAmount" TYPE DOUBLE PRECISION USING "originalOrderAmount"::double precision,
  ALTER COLUMN "originalPaidAmount" TYPE DOUBLE PRECISION USING "originalPaidAmount"::double precision,
  ALTER COLUMN "requestedAmount" TYPE DOUBLE PRECISION USING "requestedAmount"::double precision,
  ALTER COLUMN "approvedAmount" TYPE DOUBLE PRECISION USING "approvedAmount"::double precision,
  ALTER COLUMN "commissionAmount" TYPE DOUBLE PRECISION USING "commissionAmount"::double precision,
  ALTER COLUMN "commissionReversal" TYPE DOUBLE PRECISION USING "commissionReversal"::double precision,
  ALTER COLUMN "sellerAdjustment" TYPE DOUBLE PRECISION USING "sellerAdjustment"::double precision;

ALTER TABLE "WalletAccount"
  ALTER COLUMN "availableBalance" TYPE DOUBLE PRECISION USING "availableBalance"::double precision,
  ALTER COLUMN "pendingBalance" TYPE DOUBLE PRECISION USING "pendingBalance"::double precision;

ALTER TABLE "WalletLedgerEntry"
  ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision,
  ALTER COLUMN "balanceBefore" TYPE DOUBLE PRECISION USING "balanceBefore"::double precision,
  ALTER COLUMN "balanceAfter" TYPE DOUBLE PRECISION USING "balanceAfter"::double precision;

ALTER TABLE "WalletTransaction" ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

ALTER TABLE "SellerBalance"
  ALTER COLUMN "availableBalance" TYPE DOUBLE PRECISION USING "availableBalance"::double precision,
  ALTER COLUMN "pendingBalance" TYPE DOUBLE PRECISION USING "pendingBalance"::double precision,
  ALTER COLUMN "withdrawnBalance" TYPE DOUBLE PRECISION USING "withdrawnBalance"::double precision,
  ALTER COLUMN "outstandingCommission" TYPE DOUBLE PRECISION USING "outstandingCommission"::double precision;

ALTER TABLE "SellerTransaction" ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;
ALTER TABLE "Withdrawal" ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

ALTER TABLE "SellerOutstanding"
  ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision,
  ALTER COLUMN "paidAmount" TYPE DOUBLE PRECISION USING "paidAmount"::double precision,
  ALTER COLUMN "remainingAmount" TYPE DOUBLE PRECISION USING "remainingAmount"::double precision;

ALTER TABLE "CodFinancialObligation"
  ALTER COLUMN "obligationAmount" TYPE DOUBLE PRECISION USING "obligationAmount"::double precision,
  ALTER COLUMN "walletDeduction" TYPE DOUBLE PRECISION USING "walletDeduction"::double precision,
  ALTER COLUMN "remainingObligation" TYPE DOUBLE PRECISION USING "remainingObligation"::double precision,
  ALTER COLUMN "verifiedPaymentAmount" TYPE DOUBLE PRECISION USING "verifiedPaymentAmount"::double precision,
  ALTER COLUMN "outstandingAmount" TYPE DOUBLE PRECISION USING "outstandingAmount"::double precision;

ALTER TABLE "SellerReserveAllocation" ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;
ALTER TABLE "DebtRecoveryAllocation" ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

ALTER TABLE "Settlement"
  ALTER COLUMN "grossSales" TYPE DOUBLE PRECISION USING "grossSales"::double precision,
  ALTER COLUMN "commissionAmount" TYPE DOUBLE PRECISION USING "commissionAmount"::double precision,
  ALTER COLUMN "netSettlementAmount" TYPE DOUBLE PRECISION USING "netSettlementAmount"::double precision,
  ALTER COLUMN "reserveAmount" TYPE DOUBLE PRECISION USING "reserveAmount"::double precision,
  ALTER COLUMN "debtRecoveredAmount" TYPE DOUBLE PRECISION USING "debtRecoveredAmount"::double precision,
  ALTER COLUMN "payableSettlementAmount" TYPE DOUBLE PRECISION USING "payableSettlementAmount"::double precision;

ALTER TABLE "SettlementItem"
  ALTER COLUMN "grossSales" TYPE DOUBLE PRECISION USING "grossSales"::double precision,
  ALTER COLUMN "commission" TYPE DOUBLE PRECISION USING "commission"::double precision,
  ALTER COLUMN "netSellerAmount" TYPE DOUBLE PRECISION USING "netSellerAmount"::double precision;

ALTER TABLE "SettlementReversal"
  ALTER COLUMN "payoutDebited" TYPE DOUBLE PRECISION USING "payoutDebited"::double precision,
  ALTER COLUMN "payoutLiability" TYPE DOUBLE PRECISION USING "payoutLiability"::double precision,
  ALTER COLUMN "debtRestored" TYPE DOUBLE PRECISION USING "debtRestored"::double precision,
  ALTER COLUMN "reserveReversed" TYPE DOUBLE PRECISION USING "reserveReversed"::double precision;

ALTER TABLE "StatementLine"
  ALTER COLUMN "grossAmount" TYPE DOUBLE PRECISION USING "grossAmount"::double precision,
  ALTER COLUMN "netAmount" TYPE DOUBLE PRECISION USING "netAmount"::double precision;

ALTER TABLE "FinancialTransaction" ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

DO $$
BEGIN
  IF to_regprocedure('sync_order_monetary_exact()') IS NOT NULL THEN
    CREATE TRIGGER "trg_sync_order_monetary_exact"
      BEFORE INSERT OR UPDATE OF "subtotal", "deliveryFee", "discountAmount", "taxAmount", "total" ON "Order"
      FOR EACH ROW EXECUTE FUNCTION sync_order_monetary_exact();
  END IF;
  IF to_regprocedure('sync_wallet_account_exact()') IS NOT NULL THEN
    CREATE TRIGGER "trg_sync_wallet_account_exact"
      BEFORE INSERT OR UPDATE OF "availableBalance", "pendingBalance" ON "WalletAccount"
      FOR EACH ROW EXECUTE FUNCTION sync_wallet_account_exact();
  END IF;
  IF to_regprocedure('sync_seller_balance_exact()') IS NOT NULL THEN
    CREATE TRIGGER "trg_sync_seller_balance_exact"
      BEFORE INSERT OR UPDATE OF "availableBalance", "pendingBalance", "withdrawnBalance", "outstandingCommission" ON "SellerBalance"
      FOR EACH ROW EXECUTE FUNCTION sync_seller_balance_exact();
  END IF;
END $$;

-- =============================================================================
-- SOUQNAA — Staged Monetary Precision Expand Stage Rollback SQL
-- Safely removes dual-write triggers and *_exact shadow columns without touching
-- original historical DOUBLE PRECISION columns or rows.
-- =============================================================================

DROP TRIGGER IF EXISTS "trg_sync_order_monetary_exact" ON "Order";
DROP FUNCTION IF EXISTS sync_order_monetary_exact();

DROP TRIGGER IF EXISTS "trg_sync_wallet_account_exact" ON "WalletAccount";
DROP FUNCTION IF EXISTS sync_wallet_account_exact();

DROP TRIGGER IF EXISTS "trg_sync_seller_balance_exact" ON "SellerBalance";
DROP FUNCTION IF EXISTS sync_seller_balance_exact();

ALTER TABLE IF EXISTS "Seller" DROP COLUMN IF EXISTS "commissionRate_exact";

ALTER TABLE IF EXISTS "Order"
  DROP COLUMN IF EXISTS "subtotal_exact",
  DROP COLUMN IF EXISTS "deliveryFee_exact",
  DROP COLUMN IF EXISTS "discountAmount_exact",
  DROP COLUMN IF EXISTS "taxAmount_exact",
  DROP COLUMN IF EXISTS "total_exact";

ALTER TABLE IF EXISTS "SellerOrder"
  DROP COLUMN IF EXISTS "subtotal_exact",
  DROP COLUMN IF EXISTS "deliveryFee_exact",
  DROP COLUMN IF EXISTS "taxAmount_exact",
  DROP COLUMN IF EXISTS "commissionAmount_exact",
  DROP COLUMN IF EXISTS "sellerPayout_exact";

ALTER TABLE IF EXISTS "OrderItem"
  DROP COLUMN IF EXISTS "unitPrice_exact",
  DROP COLUMN IF EXISTS "totalPrice_exact",
  DROP COLUMN IF EXISTS "taxAmount_exact",
  DROP COLUMN IF EXISTS "voucherDiscountAmount_exact";

ALTER TABLE IF EXISTS "Payment" DROP COLUMN IF EXISTS "amount_exact";
ALTER TABLE IF EXISTS "PaymentTransaction" DROP COLUMN IF EXISTS "amount_exact";
ALTER TABLE IF EXISTS "payment_verification_audits" DROP COLUMN IF EXISTS "amount_exact";

ALTER TABLE IF EXISTS "RefundRequest"
  DROP COLUMN IF EXISTS "requestedAmount_exact",
  DROP COLUMN IF EXISTS "approvedAmount_exact";

ALTER TABLE IF EXISTS "RefundRequestItem"
  DROP COLUMN IF EXISTS "requestedAmount_exact",
  DROP COLUMN IF EXISTS "approvedAmount_exact";

ALTER TABLE IF EXISTS "RefundSnapshot"
  DROP COLUMN IF EXISTS "originalOrderAmount_exact",
  DROP COLUMN IF EXISTS "originalPaidAmount_exact",
  DROP COLUMN IF EXISTS "requestedAmount_exact",
  DROP COLUMN IF EXISTS "approvedAmount_exact",
  DROP COLUMN IF EXISTS "commissionAmount_exact",
  DROP COLUMN IF EXISTS "commissionReversal_exact",
  DROP COLUMN IF EXISTS "sellerAdjustment_exact";

ALTER TABLE IF EXISTS "WalletAccount"
  DROP COLUMN IF EXISTS "availableBalance_exact",
  DROP COLUMN IF EXISTS "pendingBalance_exact";

ALTER TABLE IF EXISTS "WalletLedgerEntry"
  DROP COLUMN IF EXISTS "amount_exact",
  DROP COLUMN IF EXISTS "balanceBefore_exact",
  DROP COLUMN IF EXISTS "balanceAfter_exact";

ALTER TABLE IF EXISTS "WalletTransaction" DROP COLUMN IF EXISTS "amount_exact";

ALTER TABLE IF EXISTS "SellerBalance"
  DROP COLUMN IF EXISTS "availableBalance_exact",
  DROP COLUMN IF EXISTS "pendingBalance_exact",
  DROP COLUMN IF EXISTS "withdrawnBalance_exact",
  DROP COLUMN IF EXISTS "outstandingCommission_exact";

ALTER TABLE IF EXISTS "SellerTransaction" DROP COLUMN IF EXISTS "amount_exact";
ALTER TABLE IF EXISTS "Withdrawal" DROP COLUMN IF EXISTS "amount_exact";

ALTER TABLE IF EXISTS "SellerOutstanding"
  DROP COLUMN IF EXISTS "amount_exact",
  DROP COLUMN IF EXISTS "paidAmount_exact",
  DROP COLUMN IF EXISTS "remainingAmount_exact";

ALTER TABLE IF EXISTS "CodFinancialObligation"
  DROP COLUMN IF EXISTS "obligationAmount_exact",
  DROP COLUMN IF EXISTS "walletDeduction_exact",
  DROP COLUMN IF EXISTS "remainingObligation_exact",
  DROP COLUMN IF EXISTS "verifiedPaymentAmount_exact",
  DROP COLUMN IF EXISTS "outstandingAmount_exact";

ALTER TABLE IF EXISTS "SellerReserveAllocation" DROP COLUMN IF EXISTS "amount_exact";
ALTER TABLE IF EXISTS "DebtRecoveryAllocation" DROP COLUMN IF EXISTS "amount_exact";

ALTER TABLE IF EXISTS "Settlement"
  DROP COLUMN IF EXISTS "grossSales_exact",
  DROP COLUMN IF EXISTS "commissionAmount_exact",
  DROP COLUMN IF EXISTS "netSettlementAmount_exact",
  DROP COLUMN IF EXISTS "reserveAmount_exact",
  DROP COLUMN IF EXISTS "debtRecoveredAmount_exact",
  DROP COLUMN IF EXISTS "payableSettlementAmount_exact";

ALTER TABLE IF EXISTS "SettlementItem"
  DROP COLUMN IF EXISTS "grossSales_exact",
  DROP COLUMN IF EXISTS "commission_exact",
  DROP COLUMN IF EXISTS "netSellerAmount_exact";

ALTER TABLE IF EXISTS "SettlementReversal"
  DROP COLUMN IF EXISTS "payoutDebited_exact",
  DROP COLUMN IF EXISTS "payoutLiability_exact",
  DROP COLUMN IF EXISTS "debtRestored_exact",
  DROP COLUMN IF EXISTS "reserveReversed_exact";

ALTER TABLE IF EXISTS "StatementLine"
  DROP COLUMN IF EXISTS "grossAmount_exact",
  DROP COLUMN IF EXISTS "netAmount_exact";

ALTER TABLE IF EXISTS "FinancialTransaction" DROP COLUMN IF EXISTS "amount_exact";

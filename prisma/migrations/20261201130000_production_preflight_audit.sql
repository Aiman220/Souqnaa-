-- =============================================================================
-- SOUQNAA — Read-Only Production / Staging Monetary Migration Preflight Audit
-- Never modifies rows or schema. Inspects migration state, column data types,
-- shadow columns, triggers, >2dp fractional YER values, currency distinct set,
-- balance vs ledger parity, and duplicate/inconsistent financial rows.
-- =============================================================================

-- 1. Applied / failed Prisma migrations (when _prisma_migrations exists)
SELECT
  to_regclass('public."_prisma_migrations"') IS NOT NULL AS has_prisma_migrations_table;

-- 2. Primary monetary column types across Stage 1/2 target tables
SELECT
  table_name,
  column_name,
  data_type,
  numeric_precision,
  numeric_scale
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
    (table_name = 'Order' AND column_name IN ('subtotal', 'deliveryFee', 'discountAmount', 'taxAmount', 'total', 'total_exact'))
    OR (table_name = 'SellerOrder' AND column_name IN ('subtotal', 'sellerPayout', 'commissionAmount', 'sellerPayout_exact'))
    OR (table_name = 'WalletAccount' AND column_name IN ('availableBalance', 'pendingBalance', 'availableBalance_exact', 'pendingBalance_exact'))
    OR (table_name = 'SellerBalance' AND column_name IN ('availableBalance', 'pendingBalance', 'withdrawnBalance', 'outstandingCommission', 'availableBalance_exact'))
    OR (table_name = 'Settlement' AND column_name IN ('netSettlementAmount', 'payableSettlementAmount', 'netSettlementAmount_exact'))
    OR (table_name = 'RefundRequest' AND column_name IN ('requestedAmount', 'approvedAmount', 'requestedAmount_exact'))
  )
ORDER BY table_name, column_name;

-- 3. Active triggers on critical financial tables
SELECT
  event_object_table AS table_name,
  trigger_name,
  event_manipulation,
  action_timing
FROM information_schema.triggers
WHERE trigger_schema = 'public'
  AND event_object_table IN ('Order', 'WalletAccount', 'WalletLedgerEntry', 'SellerBalance', 'RefundRequest', 'Settlement')
ORDER BY event_object_table, trigger_name;

-- 4. Distinct currencies in live financial records
SELECT 'Order' AS entity, currency, COUNT(*) AS rows FROM "Order" GROUP BY currency
UNION ALL
SELECT 'Payment', currency, COUNT(*) FROM "Payment" GROUP BY currency
UNION ALL
SELECT 'WalletAccount', currency, COUNT(*) FROM "WalletAccount" GROUP BY currency
UNION ALL
SELECT 'Settlement', currency, COUNT(*) FROM "Settlement" GROUP BY currency;

-- 5. Non-finite / overflow (>= 1e22) / >2 decimal places fractional YER anomalies
SELECT
  (SELECT COUNT(*) FROM "Order" WHERE "total" = 'NaN'::float8 OR ABS("total") >= 1e22 OR "total"::numeric <> ROUND("total"::numeric, 2)) AS order_total_anomalies,
  (SELECT COUNT(*) FROM "Payment" WHERE "amount" = 'NaN'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)) AS payment_amount_anomalies,
  (SELECT COUNT(*) FROM "WalletAccount" WHERE "availableBalance" = 'NaN'::float8 OR ABS("availableBalance") >= 1e22 OR "availableBalance"::numeric <> ROUND("availableBalance"::numeric, 2)) AS wallet_balance_anomalies,
  (SELECT COUNT(*) FROM "SellerBalance" WHERE "availableBalance" = 'NaN'::float8 OR ABS("availableBalance") >= 1e22 OR "availableBalance"::numeric <> ROUND("availableBalance"::numeric, 2)) AS seller_balance_anomalies,
  (SELECT COUNT(*) FROM "RefundRequest" WHERE "requestedAmount" = 'NaN'::float8 OR ABS("requestedAmount") >= 1e22 OR "requestedAmount"::numeric <> ROUND("requestedAmount"::numeric, 2)) AS refund_amount_anomalies,
  (SELECT COUNT(*) FROM "Settlement" WHERE "netSettlementAmount" = 'NaN'::float8 OR ABS("netSettlementAmount") >= 1e22 OR "netSettlementAmount"::numeric <> ROUND("netSettlementAmount"::numeric, 2)) AS settlement_amount_anomalies;

-- 6. Negative balance & wallet ledger consistency check
SELECT
  wa.id AS wallet_account_id,
  wa."userId",
  wa."availableBalance"::numeric(24,2) AS recorded_available,
  COALESCE(SUM(CASE WHEN wle.direction = 'CREDIT' THEN wle.amount::numeric WHEN wle.direction = 'DEBIT' THEN -wle.amount::numeric ELSE 0 END), 0)::numeric(24,2) AS ledger_net
FROM "WalletAccount" wa
LEFT JOIN "WalletLedgerEntry" wle ON wle."walletAccountId" = wa.id AND wle.status = 'COMPLETED'
GROUP BY wa.id, wa."userId", wa."availableBalance"
HAVING wa."availableBalance"::numeric < -0.01
    OR ABS(wa."availableBalance"::numeric - COALESCE(SUM(CASE WHEN wle.direction = 'CREDIT' THEN wle.amount::numeric WHEN wle.direction = 'DEBIT' THEN -wle.amount::numeric ELSE 0 END), 0)) > 0.01;

-- 7. Duplicate SettlementItem per SellerOrder check
SELECT "sellerOrderId", COUNT(*) AS settlement_item_count
FROM "SettlementItem"
WHERE "sellerOrderId" IS NOT NULL
GROUP BY "sellerOrderId"
HAVING COUNT(*) > 1;

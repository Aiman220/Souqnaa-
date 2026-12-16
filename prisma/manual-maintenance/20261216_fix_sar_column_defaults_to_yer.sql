-- MANUAL DBA SCRIPT: Change SAR column DEFAULTs to YER (schema defaults ONLY)
-- STRICT RULE: Does NOT modify any existing Product or Payment records.
-- Run read-only verification queries first and obtain Finance sign-off before any row-level backfill.

BEGIN;
ALTER TABLE "Payment" ALTER COLUMN "currency" SET DEFAULT 'YER';
ALTER TABLE "Product" ALTER COLUMN "currency" SET DEFAULT 'YER';
ALTER TABLE "Voucher" ALTER COLUMN "currency" SET DEFAULT 'YER';
ALTER TABLE "VoucherRedemption" ALTER COLUMN "currency" SET DEFAULT 'YER';
ALTER TABLE "WishlistAlert" ALTER COLUMN "currency" SET DEFAULT 'YER';
ALTER TABLE "WishlistItem" ALTER COLUMN "priceCurrency" SET DEFAULT 'YER';
-- Note: "Country"."currency" intentionally excluded pending multi-country business confirmation.
COMMIT;

-- Read-only audit queries for Finance review (do NOT run UPDATE without written approval):
-- SELECT "currency", count(*) FROM "Product" GROUP BY 1;
-- SELECT "currency", count(*) FROM "Payment" GROUP BY 1;

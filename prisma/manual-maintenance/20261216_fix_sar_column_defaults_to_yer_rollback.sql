-- ROLLBACK: Restore prior SAR column defaults
BEGIN;
ALTER TABLE "Payment" ALTER COLUMN "currency" SET DEFAULT 'SAR';
ALTER TABLE "Product" ALTER COLUMN "currency" SET DEFAULT 'SAR';
ALTER TABLE "Voucher" ALTER COLUMN "currency" SET DEFAULT 'SAR';
ALTER TABLE "VoucherRedemption" ALTER COLUMN "currency" SET DEFAULT 'SAR';
ALTER TABLE "WishlistAlert" ALTER COLUMN "currency" SET DEFAULT 'SAR';
ALTER TABLE "WishlistItem" ALTER COLUMN "priceCurrency" SET DEFAULT 'SAR';
COMMIT;

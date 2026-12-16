-- MANUAL DBA SCRIPT: Convert destructive ON DELETE CASCADE to ON DELETE RESTRICT on financial ledgers
-- Prevents accidental user/seller deletion from erasing immutable wallet, balance, or coin ledgers.
-- Prerequisite: Deploy admin.routes.ts soft-delete guard first (already implemented).
-- Note: Verify exact constraint names via pg_constraint before running in production.

BEGIN;
ALTER TABLE "WalletAccount" DROP CONSTRAINT IF EXISTS "WalletAccount_userId_fkey";
ALTER TABLE "WalletAccount" ADD CONSTRAINT "WalletAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "WalletAccount" VALIDATE CONSTRAINT "WalletAccount_userId_fkey";

ALTER TABLE "WalletLedgerEntry" DROP CONSTRAINT IF EXISTS "WalletLedgerEntry_walletAccountId_fkey";
ALTER TABLE "WalletLedgerEntry" ADD CONSTRAINT "WalletLedgerEntry_walletAccountId_fkey" FOREIGN KEY ("walletAccountId") REFERENCES "WalletAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "WalletLedgerEntry" VALIDATE CONSTRAINT "WalletLedgerEntry_walletAccountId_fkey";

ALTER TABLE "WalletTransaction" DROP CONSTRAINT IF EXISTS "WalletTransaction_walletAccountId_fkey";
ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_walletAccountId_fkey" FOREIGN KEY ("walletAccountId") REFERENCES "WalletAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "WalletTransaction" VALIDATE CONSTRAINT "WalletTransaction_walletAccountId_fkey";

ALTER TABLE "SellerBalance" DROP CONSTRAINT IF EXISTS "SellerBalance_sellerId_fkey";
ALTER TABLE "SellerBalance" ADD CONSTRAINT "SellerBalance_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "SellerBalance" VALIDATE CONSTRAINT "SellerBalance_sellerId_fkey";

ALTER TABLE "SellerTransaction" DROP CONSTRAINT IF EXISTS "SellerTransaction_sellerBalanceId_fkey";
ALTER TABLE "SellerTransaction" ADD CONSTRAINT "SellerTransaction_sellerBalanceId_fkey" FOREIGN KEY ("sellerBalanceId") REFERENCES "SellerBalance"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "SellerTransaction" VALIDATE CONSTRAINT "SellerTransaction_sellerBalanceId_fkey";

ALTER TABLE "CoinTransaction" DROP CONSTRAINT IF EXISTS "CoinTransaction_accountId_fkey";
ALTER TABLE "CoinTransaction" ADD CONSTRAINT "CoinTransaction_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "RewardAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "CoinTransaction" VALIDATE CONSTRAINT "CoinTransaction_accountId_fkey";

ALTER TABLE "CoinTransaction" DROP CONSTRAINT IF EXISTS "CoinTransaction_customerId_fkey";
ALTER TABLE "CoinTransaction" ADD CONSTRAINT "CoinTransaction_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "CoinTransaction" VALIDATE CONSTRAINT "CoinTransaction_customerId_fkey";
COMMIT;

-- SOUQNAA Database Scalability, Missing FK Indexes & Financial Ledger Guards
-- Additive & backward-compatible migration: ZERO drops, ZERO destructive changes, ZERO data rewrites.
-- For zero-downtime production rollouts on large tables, review CONCURRENTLY guidance in docs/database-deployment-and-rollback.md.

-- 1. Missing Foreign-Key Indexes (all 47 verified against live PostgreSQL 18.7)
CREATE INDEX IF NOT EXISTS "Address_districtId_idx" ON "Address" ("districtId");
CREATE INDEX IF NOT EXISTS "Address_neighborhoodId_idx" ON "Address" ("neighborhoodId");
CREATE INDEX IF NOT EXISTS "Address_storeId_idx" ON "Address" ("storeId");
CREATE INDEX IF NOT EXISTS "CampaignAttribution_placementId_idx" ON "CampaignAttribution" ("placementId");
CREATE INDEX IF NOT EXISTS "CampaignProduct_variantId_idx" ON "CampaignProduct" ("variantId");
CREATE INDEX IF NOT EXISTS "CampaignSeller_storeId_idx" ON "CampaignSeller" ("storeId");
CREATE INDEX IF NOT EXISTS "CartItem_variantId_idx" ON "CartItem" ("variantId");
CREATE INDEX IF NOT EXISTS "CodFinancialObligation_depositId_idx" ON "CodFinancialObligation" ("depositId");
CREATE INDEX IF NOT EXISTS "CodFinancialObligation_orderId_idx" ON "CodFinancialObligation" ("orderId");
CREATE INDEX IF NOT EXISTS "CodFinancialObligation_outstandingId_idx" ON "CodFinancialObligation" ("outstandingId");
CREATE INDEX IF NOT EXISTS "CodFinancialObligation_verifiedByAdminId_idx" ON "CodFinancialObligation" ("verifiedByAdminId");
CREATE INDEX IF NOT EXISTS "CustomerMissionProgress_missionId_idx" ON "CustomerMissionProgress" ("missionId");
CREATE INDEX IF NOT EXISTS "CustomerWalletWithdrawal_assignedAdminId_idx" ON "CustomerWalletWithdrawal" ("assignedAdminId");
CREATE INDEX IF NOT EXISTS "CustomerWalletWithdrawal_savedWalletId_idx" ON "CustomerWalletWithdrawal" ("savedWalletId");
CREATE INDEX IF NOT EXISTS "FeatureFlagAuditLog_featureFlagId_idx" ON "FeatureFlagAuditLog" ("featureFlagId");
CREATE INDEX IF NOT EXISTS "FlashSaleSellerSubmission_variantId_idx" ON "FlashSaleSellerSubmission" ("variantId");
CREATE INDEX IF NOT EXISTS "ManualWalletTransferRequest_assignedAdminId_idx" ON "ManualWalletTransferRequest" ("assignedAdminId");
CREATE INDEX IF NOT EXISTS "ManualWalletTransferRequest_verifiedByAdminId_idx" ON "ManualWalletTransferRequest" ("verifiedByAdminId");
CREATE INDEX IF NOT EXISTS "MembershipAuditLog_newTierId_idx" ON "MembershipAuditLog" ("newTierId");
CREATE INDEX IF NOT EXISTS "MembershipAuditLog_previousTierId_idx" ON "MembershipAuditLog" ("previousTierId");
CREATE INDEX IF NOT EXISTS "MembershipOverride_membershipId_idx" ON "MembershipOverride" ("membershipId");
CREATE INDEX IF NOT EXISTS "NotificationDelivery_deviceId_idx" ON "NotificationDelivery" ("deviceId");
CREATE INDEX IF NOT EXISTS "Order_deliveryAddressId_idx" ON "Order" ("deliveryAddressId");
CREATE INDEX IF NOT EXISTS "PromotionalBanner_deepLinkId_idx" ON "PromotionalBanner" ("deepLinkId");
CREATE INDEX IF NOT EXISTS "PromotionUsage_reservationId_idx" ON "PromotionUsage" ("reservationId");
CREATE INDEX IF NOT EXISTS "RefundRequest_reasonId_idx" ON "RefundRequest" ("reasonId");
CREATE INDEX IF NOT EXISTS "RefundRequestItem_productId_idx" ON "RefundRequestItem" ("productId");
CREATE INDEX IF NOT EXISTS "RefundRequestItem_variantId_idx" ON "RefundRequestItem" ("variantId");
CREATE INDEX IF NOT EXISTS "ReviewHelpfulVote_userId_idx" ON "ReviewHelpfulVote" ("userId");
CREATE INDEX IF NOT EXISTS "ReviewReport_reporterId_idx" ON "ReviewReport" ("reporterId");
CREATE INDEX IF NOT EXISTS "RolePermission_permissionId_idx" ON "RolePermission" ("permissionId");
CREATE INDEX IF NOT EXISTS "SellerOrder_deliveryMethodId_idx" ON "SellerOrder" ("deliveryMethodId");
CREATE INDEX IF NOT EXISTS "seller_performance_snapshots_sellerPerformanceId_idx" ON "seller_performance_snapshots" ("sellerPerformanceId");
CREATE INDEX IF NOT EXISTS "SellerPromotion_packageId_idx" ON "SellerPromotion" ("packageId");
CREATE INDEX IF NOT EXISTS "SupportCategory_departmentId_idx" ON "SupportCategory" ("departmentId");
CREATE INDEX IF NOT EXISTS "SupportConversation_categoryId_idx" ON "SupportConversation" ("categoryId");
CREATE INDEX IF NOT EXISTS "SupportConversationTransfer_fromAgentId_idx" ON "SupportConversationTransfer" ("fromAgentId");
CREATE INDEX IF NOT EXISTS "SupportConversationTransfer_fromDepartmentId_idx" ON "SupportConversationTransfer" ("fromDepartmentId");
CREATE INDEX IF NOT EXISTS "SupportConversationTransfer_toAgentId_idx" ON "SupportConversationTransfer" ("toAgentId");
CREATE INDEX IF NOT EXISTS "SupportConversationTransfer_toDepartmentId_idx" ON "SupportConversationTransfer" ("toDepartmentId");
CREATE INDEX IF NOT EXISTS "SupportRating_userId_idx" ON "SupportRating" ("userId");
CREATE INDEX IF NOT EXISTS "SupportTicket_categoryId_idx" ON "SupportTicket" ("categoryId");
CREATE INDEX IF NOT EXISTS "UserRole_roleId_idx" ON "UserRole" ("roleId");
CREATE INDEX IF NOT EXISTS "VoucherProduct_variantId_idx" ON "VoucherProduct" ("variantId");
CREATE INDEX IF NOT EXISTS "WalletDeposit_reviewedByAdminId_idx" ON "WalletDeposit" ("reviewedByAdminId");
CREATE INDEX IF NOT EXISTS "WalletLedgerEntry_createdBy_idx" ON "WalletLedgerEntry" ("createdBy");
CREATE INDEX IF NOT EXISTS "Withdrawal_savedWalletId_idx" ON "Withdrawal" ("savedWalletId");

-- 2. Justified Composite Indexes (from live EXPLAIN (ANALYZE, BUFFERS) baseline)
CREATE INDEX IF NOT EXISTS "Notification_recipientType_isRead_createdAt_idx" ON "Notification" ("recipientType", "isRead", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "SellerOrder_createdAt_idx" ON "SellerOrder" ("createdAt" DESC);
CREATE INDEX IF NOT EXISTS "WalletLedgerEntry_walletAccountId_status_createdAt_idx" ON "WalletLedgerEntry" ("walletAccountId", "status", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "FinancialTransaction_type_createdAt_idx" ON "FinancialTransaction" ("type", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "FinancialTransaction_sellerId_createdAt_idx" ON "FinancialTransaction" ("sellerId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "RefundRequest_status_createdAt_idx" ON "RefundRequest" ("status", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "Dispute_status_createdAt_idx" ON "Dispute" ("status", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "NotificationDelivery_status_createdAt_idx" ON "NotificationDelivery" ("status", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "Category_isActive_sortOrder_idx" ON "Category" ("isActive", "sortOrder");
CREATE INDEX IF NOT EXISTS "Withdrawal_status_createdAt_idx" ON "Withdrawal" ("status", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "WalletDeposit_status_createdAt_idx" ON "WalletDeposit" ("status", "createdAt" DESC);

-- 3. Nullable Idempotency Key on WalletLedgerEntry (backward-compatible)
ALTER TABLE "WalletLedgerEntry" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "WalletLedgerEntry_idempotencyKey_key" ON "WalletLedgerEntry" ("idempotencyKey");

-- 4. Append-Only Immutability Triggers on WalletLedgerEntry & CoinTransaction
CREATE OR REPLACE FUNCTION "guardWalletLedgerEntryImmutability"()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'WalletLedgerEntry rows are append-only and cannot be deleted';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."walletAccountId" IS DISTINCT FROM OLD."walletAccountId"
    OR NEW."type" IS DISTINCT FROM OLD."type"
    OR NEW."direction" IS DISTINCT FROM OLD."direction"
    OR NEW."amount" IS DISTINCT FROM OLD."amount"
    OR NEW."currency" IS DISTINCT FROM OLD."currency"
    OR NEW."balanceBefore" IS DISTINCT FROM OLD."balanceBefore"
    OR NEW."balanceAfter" IS DISTINCT FROM OLD."balanceAfter"
    OR NEW."referenceType" IS DISTINCT FROM OLD."referenceType"
    OR NEW."referenceId" IS DISTINCT FROM OLD."referenceId"
    OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'WalletLedgerEntry accounting payload is immutable; append a compensating entry';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "WalletLedgerEntry_immutable" ON "WalletLedgerEntry";
CREATE TRIGGER "WalletLedgerEntry_immutable"
BEFORE UPDATE OR DELETE ON "WalletLedgerEntry"
FOR EACH ROW EXECUTE FUNCTION "guardWalletLedgerEntryImmutability"();

CREATE OR REPLACE FUNCTION "guardCoinTransactionImmutability"()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CoinTransaction rows are append-only and cannot be deleted';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."accountId" IS DISTINCT FROM OLD."accountId"
    OR NEW."customerId" IS DISTINCT FROM OLD."customerId"
    OR NEW."type" IS DISTINCT FROM OLD."type"
    OR NEW."source" IS DISTINCT FROM OLD."source"
    OR NEW."coins" IS DISTINCT FROM OLD."coins"
    OR NEW."balanceBefore" IS DISTINCT FROM OLD."balanceBefore"
    OR NEW."balanceAfter" IS DISTINCT FROM OLD."balanceAfter"
    OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'CoinTransaction ledger payload is immutable; append a compensating entry';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "CoinTransaction_immutable" ON "CoinTransaction";
CREATE TRIGGER "CoinTransaction_immutable"
BEFORE UPDATE OR DELETE ON "CoinTransaction"
FOR EACH ROW EXECUTE FUNCTION "guardCoinTransactionImmutability"();

-- 5. Financial Integrity CHECK Constraints (NOT VALID first to avoid long table locks, then VALIDATE)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WalletAccount_availableBalance_non_negative') THEN
    ALTER TABLE "WalletAccount" ADD CONSTRAINT "WalletAccount_availableBalance_non_negative" CHECK ("availableBalance" >= 0) NOT VALID;
    ALTER TABLE "WalletAccount" VALIDATE CONSTRAINT "WalletAccount_availableBalance_non_negative";
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WalletAccount_pendingBalance_non_negative') THEN
    ALTER TABLE "WalletAccount" ADD CONSTRAINT "WalletAccount_pendingBalance_non_negative" CHECK ("pendingBalance" >= 0) NOT VALID;
    ALTER TABLE "WalletAccount" VALIDATE CONSTRAINT "WalletAccount_pendingBalance_non_negative";
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SellerBalance_availableBalance_non_negative') THEN
    ALTER TABLE "SellerBalance" ADD CONSTRAINT "SellerBalance_availableBalance_non_negative" CHECK ("availableBalance" >= 0) NOT VALID;
    ALTER TABLE "SellerBalance" VALIDATE CONSTRAINT "SellerBalance_availableBalance_non_negative";
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SellerBalance_pendingBalance_non_negative') THEN
    ALTER TABLE "SellerBalance" ADD CONSTRAINT "SellerBalance_pendingBalance_non_negative" CHECK ("pendingBalance" >= 0) NOT VALID;
    ALTER TABLE "SellerBalance" VALIDATE CONSTRAINT "SellerBalance_pendingBalance_non_negative";
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SellerBalance_withdrawnBalance_non_negative') THEN
    ALTER TABLE "SellerBalance" ADD CONSTRAINT "SellerBalance_withdrawnBalance_non_negative" CHECK ("withdrawnBalance" >= 0) NOT VALID;
    ALTER TABLE "SellerBalance" VALIDATE CONSTRAINT "SellerBalance_withdrawnBalance_non_negative";
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WalletTransaction_amount_positive') THEN
    ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_amount_positive" CHECK ("amount" > 0) NOT VALID;
    ALTER TABLE "WalletTransaction" VALIDATE CONSTRAINT "WalletTransaction_amount_positive";
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WalletLedgerEntry_amount_positive') THEN
    ALTER TABLE "WalletLedgerEntry" ADD CONSTRAINT "WalletLedgerEntry_amount_positive" CHECK ("amount" > 0) NOT VALID;
    ALTER TABLE "WalletLedgerEntry" VALIDATE CONSTRAINT "WalletLedgerEntry_amount_positive";
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FinancialTransaction_amount_positive') THEN
    ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_amount_positive" CHECK ("amount" > 0) NOT VALID;
    ALTER TABLE "FinancialTransaction" VALIDATE CONSTRAINT "FinancialTransaction_amount_positive";
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Withdrawal_amount_positive') THEN
    ALTER TABLE "Withdrawal" ADD CONSTRAINT "Withdrawal_amount_positive" CHECK ("amount" > 0) NOT VALID;
    ALTER TABLE "Withdrawal" VALIDATE CONSTRAINT "Withdrawal_amount_positive";
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WalletDeposit_amount_positive') THEN
    ALTER TABLE "WalletDeposit" ADD CONSTRAINT "WalletDeposit_amount_positive" CHECK ("amount" > 0) NOT VALID;
    ALTER TABLE "WalletDeposit" VALIDATE CONSTRAINT "WalletDeposit_amount_positive";
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CustomerWalletWithdrawal_amount_positive') THEN
    ALTER TABLE "CustomerWalletWithdrawal" ADD CONSTRAINT "CustomerWalletWithdrawal_amount_positive" CHECK ("amount" > 0) NOT VALID;
    ALTER TABLE "CustomerWalletWithdrawal" VALIDATE CONSTRAINT "CustomerWalletWithdrawal_amount_positive";
  END IF;
END $$;

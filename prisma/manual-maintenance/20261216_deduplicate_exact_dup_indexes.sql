-- MANUAL DBA SCRIPT: Drop 48 exact duplicate non-unique B-tree indexes
-- Each dropped index is 100% duplicated by an identical UNIQUE (_key) index on the same table & columns.
-- Run outside a transaction block during low traffic (PostgreSQL CONCURRENTLY avoids blocking writes).
-- Verify backup exists first. NEVER execute via Prisma migrate automatically.

-- Duplicate of "User_email_key"
DROP INDEX CONCURRENTLY IF EXISTS "User_email_idx";
-- Duplicate of "User_phone_key"
DROP INDEX CONCURRENTLY IF EXISTS "User_phone_idx";
-- Duplicate of "Store_slug_key"
DROP INDEX CONCURRENTLY IF EXISTS "Store_slug_idx";
-- Duplicate of "DeliveryQuoteSnapshot_sellerOrderId_key"
DROP INDEX CONCURRENTLY IF EXISTS "DeliveryQuoteSnapshot_sellerOrderId_idx";
-- Duplicate of "Category_slug_key"
DROP INDEX CONCURRENTLY IF EXISTS "Category_slug_idx";
-- Duplicate of "Brand_slug_key"
DROP INDEX CONCURRENTLY IF EXISTS "Brand_slug_idx";
-- Duplicate of "Product_slug_key"
DROP INDEX CONCURRENTLY IF EXISTS "Product_slug_idx";
-- Duplicate of "Order_orderNumber_key"
DROP INDEX CONCURRENTLY IF EXISTS "Order_orderNumber_idx";
-- Duplicate of "Order_orderSequence_key"
DROP INDEX CONCURRENTLY IF EXISTS "Order_orderSequence_idx";
-- Duplicate of "Order_idempotencyKey_key"
DROP INDEX CONCURRENTLY IF EXISTS "Order_idempotencyKey_idx";
-- Duplicate of "SellerOrder_sellerOrderNumber_key"
DROP INDEX CONCURRENTLY IF EXISTS "SellerOrder_sellerOrderNumber_idx";
-- Duplicate of "Coupon_code_key"
DROP INDEX CONCURRENTLY IF EXISTS "Coupon_code_idx";
-- Duplicate of "Voucher_normalizedCode_key"
DROP INDEX CONCURRENTLY IF EXISTS "Voucher_normalizedCode_idx";
-- Duplicate of "ShippingPromotion_code_key"
DROP INDEX CONCURRENTLY IF EXISTS "ShippingPromotion_code_idx";
-- Duplicate of "ReviewSellerResponse_reviewId_key"
DROP INDEX CONCURRENTLY IF EXISTS "ReviewSellerResponse_reviewId_idx";
-- Duplicate of "ProductRatingSummary_productId_key"
DROP INDEX CONCURRENTLY IF EXISTS "ProductRatingSummary_productId_idx";
-- Duplicate of "Message_clientMessageId_key"
DROP INDEX CONCURRENTLY IF EXISTS "Message_clientMessageId_idx";
-- Duplicate of "NotificationTemplate_code_key"
DROP INDEX CONCURRENTLY IF EXISTS "NotificationTemplate_code_idx";
-- Duplicate of "CodFinancialObligation_obligationNumber_key"
DROP INDEX CONCURRENTLY IF EXISTS "CodFinancialObligation_obligationNumber_idx";
-- Duplicate of "SellerRiskProfile_sellerId_key"
DROP INDEX CONCURRENTLY IF EXISTS "SellerRiskProfile_sellerId_idx";
-- Duplicate of "ReconciliationRun_runNumber_key"
DROP INDEX CONCURRENTLY IF EXISTS "ReconciliationRun_runNumber_idx";
-- Duplicate of "SystemSetting_key_key"
DROP INDEX CONCURRENTLY IF EXISTS "SystemSetting_key_idx";
-- Duplicate of "LauncherIconConfig_applicationType_platform_key"
DROP INDEX CONCURRENTLY IF EXISTS "LauncherIconConfig_applicationType_platform_idx";
-- Duplicate of "StoreEnhancement_storeId_key"
DROP INDEX CONCURRENTLY IF EXISTS "StoreEnhancement_storeId_idx";
-- Duplicate of "BannerPlacement_key_key"
DROP INDEX CONCURRENTLY IF EXISTS "BannerPlacement_key_idx";
-- Duplicate of "SellerPromotionPayment_idempotencyKey_key"
DROP INDEX CONCURRENTLY IF EXISTS "SellerPromotionPayment_idempotencyKey_idx";
-- Duplicate of "RefundExecutionLock_refundId_key"
DROP INDEX CONCURRENTLY IF EXISTS "RefundExecutionLock_refundId_idx";
-- Duplicate of "WalletAccount_userId_key"
DROP INDEX CONCURRENTLY IF EXISTS "WalletAccount_userId_idx";
-- Duplicate of "UserRecommendationProfile_userId_key"
DROP INDEX CONCURRENTLY IF EXISTS "UserRecommendationProfile_userId_idx";
-- Duplicate of "UserRecommendationProfile_sessionId_key"
DROP INDEX CONCURRENTLY IF EXISTS "UserRecommendationProfile_sessionId_idx";
-- Duplicate of "RecommendationCache_cacheKey_key"
DROP INDEX CONCURRENTLY IF EXISTS "RecommendationCache_cacheKey_idx";
-- Duplicate of "RecommendationModel_modelVersion_key"
DROP INDEX CONCURRENTLY IF EXISTS "RecommendationModel_modelVersion_idx";
-- Duplicate of "RecommendationExperiment_experimentName_key"
DROP INDEX CONCURRENTLY IF EXISTS "RecommendationExperiment_experimentName_idx";
-- Duplicate of "SupportTicket_ticketNumber_key"
DROP INDEX CONCURRENTLY IF EXISTS "SupportTicket_ticketNumber_idx";
-- Duplicate of "RewardAccount_customerId_key"
DROP INDEX CONCURRENTLY IF EXISTS "RewardAccount_customerId_idx";
-- Duplicate of "RewardAccount_referralCode_key"
DROP INDEX CONCURRENTLY IF EXISTS "RewardAccount_referralCode_idx";
-- Duplicate of "CoinTransaction_idempotencyKey_key"
DROP INDEX CONCURRENTLY IF EXISTS "CoinTransaction_idempotencyKey_idx";
-- Duplicate of "CoinReservation_idempotencyKey_key"
DROP INDEX CONCURRENTLY IF EXISTS "CoinReservation_idempotencyKey_idx";
-- Duplicate of "ReferralRecord_refereeId_key"
DROP INDEX CONCURRENTLY IF EXISTS "ReferralRecord_refereeId_idx";
-- Duplicate of "FeatureFlag_key_key"
DROP INDEX CONCURRENTLY IF EXISTS "FeatureFlag_key_idx";
-- Duplicate of "Settlement_settlementNumber_key"
DROP INDEX CONCURRENTLY IF EXISTS "Settlement_settlementNumber_idx";
-- Duplicate of "FinancialStatement_statementNumber_key"
DROP INDEX CONCURRENTLY IF EXISTS "FinancialStatement_statementNumber_idx";
-- Duplicate of "FinancialStatement_settlementId_key"
DROP INDEX CONCURRENTLY IF EXISTS "FinancialStatement_settlementId_idx";
-- Duplicate of "AnalyticsSnapshot_snapshotNumber_key"
DROP INDEX CONCURRENTLY IF EXISTS "AnalyticsSnapshot_snapshotNumber_idx";
-- Duplicate of "CustomerMembership_userId_key"
DROP INDEX CONCURRENTLY IF EXISTS "CustomerMembership_userId_idx";
-- Duplicate of "seller_performance_sellerId_key"
DROP INDEX CONCURRENTLY IF EXISTS "seller_performance_sellerId_idx";
-- Duplicate of "customer_cod_profiles_customerId_key"
DROP INDEX CONCURRENTLY IF EXISTS "customer_cod_profiles_customerId_idx";
-- Duplicate of "customer_cod_qualifying_orders_orderId_key"
DROP INDEX CONCURRENTLY IF EXISTS "customer_cod_qualifying_orders_orderId_idx";

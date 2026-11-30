-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserRoleType" AS ENUM ('CUSTOMER', 'SELLER', 'ADMIN', 'DELIVERY_AGENT');

-- CreateEnum
CREATE TYPE "SocialProvider" AS ENUM ('GOOGLE', 'FACEBOOK', 'APPLE');

-- CreateEnum
CREATE TYPE "SocialAccountType" AS ENUM ('CUSTOMER', 'SELLER');

-- CreateEnum
CREATE TYPE "SellerStatus" AS ENUM ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AddressType" AS ENUM ('HOME', 'WORK', 'OTHER');

-- CreateEnum
CREATE TYPE "DeliveryZoneType" AS ENUM ('CITY', 'DISTRICT', 'RADIUS', 'POLYGON');

-- CreateEnum
CREATE TYPE "DeliveryCalculationType" AS ENUM ('FLAT', 'DISTANCE_BASED', 'WEIGHT_BASED', 'TIERED');

-- CreateEnum
CREATE TYPE "RoutePricingMode" AS ENUM ('FIXED', 'DISTANCE_BASED');

-- CreateEnum
CREATE TYPE "RouteDirection" AS ENUM ('ONE_WAY', 'BIDIRECTIONAL');

-- CreateEnum
CREATE TYPE "ShippingPromotionCostBearer" AS ENUM ('PLATFORM', 'SELLER', 'SHARED');

-- CreateEnum
CREATE TYPE "ShippingPromotionType" AS ENUM ('FIRST_ORDER', 'SEASONAL', 'MINIMUM_SPEND', 'SELLER_FUNDED', 'PLATFORM_FUNDED', 'SHARED_FUNDED', 'CAMPAIGN', 'NEW_CUSTOMER', 'SELLER_FIRST_PURCHASE');

-- CreateEnum
CREATE TYPE "ShippingFundingType" AS ENUM ('PLATFORM', 'SELLER', 'SHARED');

-- CreateEnum
CREATE TYPE "ShippingPromotionStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'EXHAUSTED', 'EXPIRED', 'CANCELLED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ShippingPromotionStackingPolicy" AS ENUM ('NONE', 'BEST_SHIPPING_PROMOTION', 'PRIORITY', 'COMBINE_ALLOWED', 'EXCLUSIVE_CAMPAIGN');

-- CreateEnum
CREATE TYPE "PromotionReservationStatus" AS ENUM ('RESERVED', 'CONSUMED', 'RELEASED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FirstOrderEligibilityStatus" AS ENUM ('ELIGIBLE', 'NOT_ELIGIBLE', 'ALREADY_USED', 'ACCOUNT_RESTRICTED', 'ORDER_NOT_QUALIFIED', 'CAMPAIGN_DISABLED', 'OUTSIDE_ZONE', 'MINIMUM_ORDER_NOT_MET', 'DELIVERY_METHOD_NOT_SUPPORTED', 'BUDGET_EXHAUSTED');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'CONFIRMED', 'PROCESSING', 'READY_TO_SHIP', 'SHIPPED', 'DELIVERED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_SELLER', 'REJECTED_BY_SELLER', 'CANCELLED_BY_ADMIN', 'CANCELLATION_REQUESTED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURNED', 'REFUND_PENDING', 'REFUNDED');

-- CreateEnum
CREATE TYPE "SellerOrderStatus" AS ENUM ('PENDING', 'CONFIRMED', 'PROCESSING', 'READY_TO_SHIP', 'SHIPPED', 'DELIVERED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_SELLER', 'REJECTED_BY_SELLER', 'CANCELLED_BY_ADMIN', 'CANCELLATION_REQUESTED', 'RETURN_REQUESTED', 'RETURN_APPROVED', 'RETURNED', 'REFUND_PENDING', 'REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'AUTHORIZED', 'PAID', 'FAILED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "FulfillmentType" AS ENUM ('PHYSICAL', 'DIGITAL');

-- CreateEnum
CREATE TYPE "DigitalDeliveryType" AS ENUM ('CODE', 'LICENSE_KEY', 'MANUAL_OR_EXTERNAL_API', 'SUBSCRIPTION', 'FILE_DOWNLOAD');

-- CreateEnum
CREATE TYPE "DigitalFulfillmentStatus" AS ENUM ('PENDING', 'PROCESSING', 'FULFILLED', 'FAILED', 'REVOKED');

-- CreateEnum
CREATE TYPE "CancellationRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReturnRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "PaymentMethodType" AS ENUM ('CASH_ON_DELIVERY', 'CREDIT_CARD', 'MADA', 'APPLE_PAY', 'STC_PAY', 'WALLET', 'YEMENI_WALLET', 'KURAIMI', 'CASHPAY', 'ONECASH', 'JAWALI', 'JAIB', 'YEMEN_WALLET');

-- CreateEnum
CREATE TYPE "DiscountType" AS ENUM ('PERCENTAGE', 'FIXED_AMOUNT');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('ORDER_STATUS', 'PROMOTION', 'CHAT_MESSAGE', 'SYSTEM', 'PAYMENT', 'DELIVERY_UPDATE', 'WISHLIST_PRICE_DROP', 'WISHLIST_BACK_IN_STOCK', 'WISHLIST_REMINDER', 'NEW_FOLLOWER', 'SELLER_NEW_FOLLOWER', 'FOLLOWER_ACTIVITY', 'STORE_PROMOTION_TO_FOLLOWERS', 'SELLER_PROMOTION_SUBMITTED', 'SELLER_PROMOTION_APPROVED', 'SELLER_PROMOTION_REJECTED', 'SELLER_PROMOTION_STARTED', 'SELLER_PROMOTION_PAUSED', 'SELLER_PROMOTION_COMPLETED', 'SELLER_PROMOTION_BUDGET_LOW', 'SELLER_PROMOTION_CHANGES_REQUESTED', 'REFUND_REQUESTED', 'REFUND_SELLER_APPROVED', 'REFUND_SELLER_REJECTED', 'REFUND_DISPUTED', 'REFUND_ADMIN_APPROVED', 'REFUND_ADMIN_REJECTED', 'REFUND_PROCESSING', 'REFUND_COMPLETED', 'REFUND_FAILED', 'MANUAL_TRANSFER_PENDING', 'MANUAL_TRANSFER_COMPLETED', 'REWARD_COINS_EARNED', 'REWARD_COINS_REDEEMED', 'REWARD_COINS_EXPIRING', 'REWARD_COINS_REVERSED', 'REWARD_COINS_EXPIRED', 'REWARD_DAILY_CHECKIN', 'REWARD_MISSION_COMPLETED', 'REWARD_REFERRAL_BONUS');

-- CreateEnum
CREATE TYPE "FollowRelationshipType" AS ENUM ('CUSTOMER_TO_SELLER', 'SELLER_TO_CUSTOMER');

-- CreateEnum
CREATE TYPE "FollowStatus" AS ENUM ('FOLLOWING', 'REQUESTED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "FollowPrivacy" AS ENUM ('PUBLIC', 'PRIVATE', 'NOBODY');

-- CreateEnum
CREATE TYPE "WishlistAlertType" AS ENUM ('PRICE_DROP', 'BACK_IN_STOCK');

-- CreateEnum
CREATE TYPE "WishlistAlertStatus" AS ENUM ('PENDING', 'TRIGGERED', 'NOTIFIED', 'FAILED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('CREDIT', 'DEBIT', 'COMMISSION', 'WITHDRAWAL', 'REFUND', 'OUTSTANDING_PAYMENT');

-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('PENDING', 'PROCESSING', 'APPROVED', 'REJECTED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "DisputeStatus" AS ENUM ('OPEN', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'PUBLISHED', 'REJECTED', 'HIDDEN', 'DELETED');

-- CreateEnum
CREATE TYPE "ReviewMediaType" AS ENUM ('IMAGE', 'VIDEO');

-- CreateEnum
CREATE TYPE "ReviewMediaProcessingStatus" AS ENUM ('UPLOADING', 'PROCESSING', 'READY', 'FAILED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReviewMediaModerationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReviewSellerResponseStatus" AS ENUM ('PUBLISHED', 'HIDDEN', 'DELETED');

-- CreateEnum
CREATE TYPE "ReviewHelpfulVoteType" AS ENUM ('HELPFUL', 'NOT_HELPFUL');

-- CreateEnum
CREATE TYPE "ReviewReportReason" AS ENUM ('SPAM', 'OFFENSIVE', 'FAKE_REVIEW', 'IRRELEVANT', 'PERSONAL_INFORMATION', 'HARASSMENT', 'FRAUD', 'OTHER');

-- CreateEnum
CREATE TYPE "ReviewReportStatus" AS ENUM ('PENDING', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "MultiVendorDeliveryPolicy" AS ENUM ('PER_SELLER', 'MAXIMUM_FEE', 'COMBINED', 'FREE_ABOVE_ORDER_VALUE');

-- CreateEnum
CREATE TYPE "DeliveryDiscountFundedBy" AS ENUM ('MARKETPLACE', 'SELLER', 'COUPON');

-- CreateEnum
CREATE TYPE "DeliveryScheduleType" AS ENUM ('ASAP', 'SCHEDULED', 'EXPRESS');

-- CreateEnum
CREATE TYPE "DeliveryScheduleScope" AS ENUM ('ORDER', 'SELLER_ORDER');

-- CreateEnum
CREATE TYPE "FlashSaleStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'ENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FlashSaleDiscountType" AS ENUM ('PERCENTAGE', 'FIXED', 'SPECIAL_PRICE');

-- CreateEnum
CREATE TYPE "FlashSaleItemStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'ACTIVE', 'PAUSED', 'SOLD_OUT', 'ENDED');

-- CreateEnum
CREATE TYPE "FlashSaleSubmissionStatus" AS ENUM ('PENDING_REVIEW', 'APPROVED', 'REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "FlashSaleReservationStatus" AS ENUM ('RESERVED', 'CONVERTED', 'RELEASED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FlashSaleCouponPolicy" AS ENUM ('ALLOW_COUPONS', 'DISALLOW_COUPONS', 'SPECIFIC_COUPONS_ONLY');

-- CreateEnum
CREATE TYPE "VoucherType" AS ENUM ('DISCOUNT', 'FREE_SHIPPING', 'DISCOUNT_AND_FREE_SHIPPING', 'CASHBACK');

-- CreateEnum
CREATE TYPE "VoucherDiscountType" AS ENUM ('PERCENTAGE', 'FIXED');

-- CreateEnum
CREATE TYPE "VoucherScopeType" AS ENUM ('PLATFORM', 'SELLER', 'STORE', 'PRODUCT', 'CATEGORY', 'PRODUCT_SET', 'CART');

-- CreateEnum
CREATE TYPE "VoucherOwnerType" AS ENUM ('PLATFORM', 'SELLER');

-- CreateEnum
CREATE TYPE "VoucherFundingType" AS ENUM ('PLATFORM', 'SELLER');

-- CreateEnum
CREATE TYPE "VoucherStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'EXPIRED', 'DEPLETED', 'DISABLED');

-- CreateEnum
CREATE TYPE "CustomerVoucherStatus" AS ENUM ('AVAILABLE', 'CLAIMED', 'USED', 'EXPIRED', 'DEPLETED', 'REVOKED');

-- CreateEnum
CREATE TYPE "VoucherReservationStatus" AS ENUM ('RESERVED', 'CONSUMED', 'RELEASED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "MembershipStatus" AS ENUM ('ACTIVE', 'PENDING', 'EXPIRED', 'SUSPENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MembershipAuditChangeType" AS ENUM ('INITIAL_ASSIGNMENT', 'UPGRADE', 'DOWNGRADE', 'EXPIRE', 'SUSPEND', 'RESTORE', 'OVERRIDE_APPLIED', 'OVERRIDE_REMOVED', 'RULE_EVALUATION');

-- CreateEnum
CREATE TYPE "DepositStatus" AS ENUM ('PENDING', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "OutstandingStatus" AS ENUM ('OPEN', 'PARTIALLY_PAID', 'PAID', 'WAIVED', 'ADJUSTED');

-- CreateEnum
CREATE TYPE "CodObligationStatus" AS ENUM ('PENDING_PAYMENT', 'PAYMENT_SUBMITTED', 'UNDER_REVIEW', 'PAYMENT_VERIFIED', 'PARTIALLY_SETTLED', 'SETTLED', 'PAYMENT_REJECTED', 'CANCELLED', 'REVERSED');

-- CreateEnum
CREATE TYPE "SellerRiskTier" AS ENUM ('LOW', 'NORMAL', 'ELEVATED', 'HIGH', 'CRITICAL', 'UNDER_REVIEW');

-- CreateEnum
CREATE TYPE "ReserveStatus" AS ENUM ('RESERVED', 'RELEASED', 'APPLIED_TO_DEBT', 'EXTENDED', 'DISPUTED');

-- CreateEnum
CREATE TYPE "RestrictionType" AS ENUM ('WITHDRAWAL_PAUSED', 'NEW_ORDERS_PAUSED', 'COD_DISABLED', 'SETTLEMENT_HOLD');

-- CreateEnum
CREATE TYPE "RestrictionReasonCode" AS ENUM ('OUTSTANDING_REFUND_DEBT', 'EXPOSURE_LIMIT_EXCEEDED', 'INSUFFICIENT_RESERVE_COVERAGE', 'FINANCIAL_REVIEW_REQUIRED', 'REPAYMENT_FAILURE', 'COMPLIANCE_HOLD', 'MANUAL_FINANCE_REVIEW');

-- CreateEnum
CREATE TYPE "CampaignType" AS ENUM ('GENERAL', 'SEASONAL', 'FLASH_SALE', 'VOUCHER', 'CATEGORY', 'SELLER', 'PRODUCT', 'BRAND', 'NEW_CUSTOMER', 'RETARGETING', 'CLEARANCE', 'CUSTOM', 'MEGA_CAMPAIGN', 'PLATFORM', 'ANNOUNCEMENT', 'PRODUCT_COLLECTION');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'ENDED', 'CANCELLED', 'ARCHIVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CampaignProductStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'SOLD_OUT', 'COMPLETED');

-- CreateEnum
CREATE TYPE "BannerType" AS ENUM ('HERO', 'CAROUSEL', 'PROMOTIONAL', 'CATEGORY', 'PRODUCT', 'SELLER', 'BRAND', 'FLASH_SALE', 'VOUCHER', 'COLLECTION', 'GRID', 'STRIP', 'POPUP');

-- CreateEnum
CREATE TYPE "BannerStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'ACTIVE', 'PAUSED', 'ARCHIVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PlacementPageType" AS ENUM ('HOME', 'CATEGORY', 'SEARCH', 'PRODUCT', 'STORE', 'FLASH_SALE', 'CHECKOUT');

-- CreateEnum
CREATE TYPE "PlacementSlotType" AS ENUM ('CAROUSEL', 'BANNER', 'STRIP', 'GRID', 'POPUP');

-- CreateEnum
CREATE TYPE "DeepLinkType" AS ENUM ('PRODUCT', 'CATEGORY', 'BRAND', 'SELLER', 'STORE', 'CAMPAIGN', 'FLASH_SALE', 'VOUCHER', 'COLLECTION', 'SEARCH', 'HOME', 'EXTERNAL_URL');

-- CreateEnum
CREATE TYPE "BannerCtaType" AS ENUM ('SHOP_NOW', 'BUY_NOW', 'VIEW_PRODUCTS', 'VIEW_CATEGORY', 'VIEW_STORE', 'COLLECT_VOUCHER', 'VIEW_FLASH_SALE', 'VIEW_CAMPAIGN', 'VIEW_BRAND', 'SEARCH', 'OPEN_URL', 'NONE');

-- CreateEnum
CREATE TYPE "BannerAnalyticsEventType" AS ENUM ('IMPRESSION', 'VIEWABILITY', 'CLICK', 'CONVERSION');

-- CreateEnum
CREATE TYPE "SellerPromotionStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'PAYMENT_PENDING', 'PAID', 'ADMIN_REVIEW', 'APPROVED', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED', 'ADMIN_REJECTED');

-- CreateEnum
CREATE TYPE "SellerPromotionType" AS ENUM ('PRODUCT', 'STORE', 'COLLECTION', 'CAMPAIGN');

-- CreateEnum
CREATE TYPE "SellerPackageStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_SELLER_REVIEW', 'SELLER_ACCEPTED', 'SELLER_REJECTED', 'CUSTOMER_ACCEPTED', 'CUSTOMER_DISPUTED', 'ADMIN_REVIEW', 'ADMIN_APPROVED', 'ADMIN_REJECTED', 'REFUND_PENDING', 'REFUND_PROCESSING', 'REFUND_COMPLETED', 'REFUND_FAILED', 'EXPIRED', 'CANCELLED', 'CLOSED', 'REQUESTED', 'SELLER_REVIEW', 'APPROVED', 'REFUNDED', 'REJECTED', 'DISPUTED');

-- CreateEnum
CREATE TYPE "RefundDestination" AS ENUM ('ORIGINAL_PAYMENT_METHOD', 'CUSTOMER_WALLET', 'MANUAL_WALLET_TRANSFER', 'BANK_TRANSFER');

-- CreateEnum
CREATE TYPE "ManualTransferStatus" AS ENUM ('REQUESTED', 'ADMIN_REVIEW', 'APPROVED', 'PROCESSING', 'PROOF_REQUIRED', 'PROOF_SUBMITTED', 'VERIFICATION_PENDING', 'COMPLETED', 'REJECTED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WalletTxType" AS ENUM ('REFUND_CREDIT', 'REFUND_REVERSAL', 'MANUAL_TRANSFER_PENDING', 'MANUAL_TRANSFER_COMPLETED', 'MANUAL_TRANSFER_FAILED', 'ADJUSTMENT_CREDIT', 'ADJUSTMENT_DEBIT', 'WITHDRAWAL_REQUEST', 'WITHDRAWAL_COMPLETED', 'WITHDRAWAL_FAILED', 'ORDER_PAYMENT', 'ORDER_REFUND');

-- CreateEnum
CREATE TYPE "WalletTxStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'REVERSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RefundActorType" AS ENUM ('CUSTOMER', 'SELLER', 'ADMIN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "RefundMethod" AS ENUM ('ORIGINAL_PAYMENT', 'WALLET', 'BANK_TRANSFER', 'CASH', 'MANUAL_ADJUSTMENT');

-- CreateEnum
CREATE TYPE "FinancialTransactionType" AS ENUM ('REFUND_CUSTOMER', 'COMMISSION_REVERSAL', 'SELLER_BALANCE_ADJUSTMENT', 'PAYMENT_PROVIDER_REFUND', 'PAYOUT_SETTLEMENT', 'ORDER_PAYMENT', 'SHIPPING_SUBSIDY_PLATFORM', 'SELLER_DELIVERY_REIMBURSEMENT', 'SELLER_SHIPPING_CONTRIBUTION');

-- CreateEnum
CREATE TYPE "RecommendationEventType" AS ENUM ('PRODUCT_VIEW', 'PRODUCT_CLICK', 'SEARCH', 'SEARCH_RESULT_CLICK', 'ADD_TO_CART', 'REMOVE_FROM_CART', 'ADD_TO_WISHLIST', 'REMOVE_FROM_WISHLIST', 'PURCHASE', 'ORDER_COMPLETED', 'PRODUCT_SHARE', 'PRODUCT_IMAGE_VIEW', 'PRODUCT_REVIEW', 'PRODUCT_RATING', 'CATEGORY_VIEW', 'SELLER_VIEW', 'FOLLOW_SELLER', 'UNFOLLOW_SELLER', 'COUPON_USED', 'FLASH_SALE_CLICK', 'CAMPAIGN_CLICK');

-- CreateEnum
CREATE TYPE "RecommendationType" AS ENUM ('FOR_YOU', 'TRENDING', 'POPULAR', 'NEW_ARRIVALS', 'SIMILAR_PRODUCTS', 'FREQUENTLY_BOUGHT_TOGETHER', 'RECENTLY_VIEWED', 'BECAUSE_YOU_VIEWED', 'BECAUSE_YOU_BOUGHT', 'BASED_ON_WISHLIST', 'BASED_ON_CART', 'CATEGORY_RECOMMENDATIONS', 'SELLER_RECOMMENDATIONS', 'PRICE_DROP_RECOMMENDATIONS', 'BACK_IN_STOCK_RECOMMENDATIONS', 'CAMPAIGN_RECOMMENDATIONS', 'FLASH_SALE_RECOMMENDATIONS', 'MEGA_CAMPAIGN_RECOMMENDATIONS', 'PERSONALIZED_HOME');

-- CreateEnum
CREATE TYPE "SupportRequesterType" AS ENUM ('CUSTOMER', 'SELLER');

-- CreateEnum
CREATE TYPE "SupportPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "SupportConversationStatus" AS ENUM ('OPEN', 'QUEUED', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'WAITING_FOR_SELLER', 'WAITING_FOR_INTERNAL', 'ESCALATED', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "SupportAgentStatus" AS ENUM ('ONLINE', 'AWAY', 'BUSY', 'OFFLINE');

-- CreateEnum
CREATE TYPE "RewardTxType" AS ENUM ('EARN', 'REDEEM', 'EXPIRE', 'REVERSE', 'REFUND_REVERSAL', 'ORDER_CANCELLATION', 'ADMIN_ADJUSTMENT', 'CAMPAIGN_BONUS', 'CHECK_IN', 'MISSION_REWARD', 'REVIEW_REWARD', 'REFERRAL_REWARD', 'PURCHASE_REWARD', 'PROMOTIONAL_BONUS');

-- CreateEnum
CREATE TYPE "RewardTxSource" AS ENUM ('PURCHASE', 'CHECK_IN', 'MISSION', 'REVIEW', 'REFERRAL', 'CAMPAIGN', 'SELLER_PROMOTION', 'PLATFORM', 'SYSTEM', 'ADMIN');

-- CreateEnum
CREATE TYPE "RewardTxStatus" AS ENUM ('PENDING', 'COMPLETED', 'REVERSED', 'EXPIRED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "CoinLotStatus" AS ENUM ('ACTIVE', 'DEPLETED', 'EXPIRED', 'REVERSED');

-- CreateEnum
CREATE TYPE "RewardFundingSource" AS ENUM ('PLATFORM', 'SELLER', 'CAMPAIGN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "CoinReservationStatus" AS ENUM ('RESERVED', 'CONFIRMED', 'RELEASED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "MissionType" AS ENUM ('PURCHASE_COUNT', 'PURCHASE_AMOUNT', 'PRODUCT_VIEW', 'WISHLIST_ADD', 'FOLLOW_STORE', 'REVIEW', 'PHOTO_REVIEW', 'VIDEO_REVIEW', 'ORDER_COMPLETION', 'COUPON_USE', 'CATEGORY_PURCHASE', 'SELLER_PURCHASE', 'REFERRAL', 'PROFILE_COMPLETION');

-- CreateEnum
CREATE TYPE "MissionStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'ENDED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "CoinCampaignType" AS ENUM ('DOUBLE_DATE', 'MEGA_CAMPAIGN', 'SEASONAL', 'CATEGORY_BOOST', 'SELLER_BOOST', 'CUSTOM');

-- CreateEnum
CREATE TYPE "CoinCampaignStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'ACTIVE', 'PAUSED', 'ENDED', 'CANCELLED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ReferralRecordStatus" AS ENUM ('REGISTERED', 'FIRST_ORDER_PENDING', 'COMPLETED', 'FRAUD_SUSPECTED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "TaxCalculationMethod" AS ENUM ('PERCENTAGE', 'FIXED_AMOUNT');

-- CreateEnum
CREATE TYPE "TaxTargetType" AS ENUM ('DEFAULT', 'PRODUCT', 'CATEGORY', 'SELLER');

-- CreateEnum
CREATE TYPE "TaxExemptionEntityType" AS ENUM ('PRODUCT', 'CATEGORY', 'SELLER', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "TaxAuditAction" AS ENUM ('CREATE', 'UPDATE', 'ACTIVATE', 'DEACTIVATE', 'EXEMPT', 'REMOVE_EXEMPTION', 'VERSION_CREATED');

-- CreateEnum
CREATE TYPE "DiscountTaxTreatment" AS ENUM ('AFTER_DISCOUNT', 'BEFORE_DISCOUNT');

-- CreateEnum
CREATE TYPE "RoundingStrategy" AS ENUM ('HALF_UP', 'HALF_DOWN', 'FLOOR', 'CEILING');

-- CreateEnum
CREATE TYPE "RoundingLevel" AS ENUM ('LINE_ITEM', 'ORDER_LEVEL');

-- CreateEnum
CREATE TYPE "StatementType" AS ENUM ('SELLER_STATEMENT', 'SETTLEMENT_STATEMENT', 'COMMISSION_STATEMENT', 'TAX_STATEMENT');

-- CreateEnum
CREATE TYPE "StatementStatus" AS ENUM ('DRAFT', 'GENERATING', 'READY', 'FINALIZED', 'FAILED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "StatementPeriodType" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM');

-- CreateEnum
CREATE TYPE "StatementLineType" AS ENUM ('SALE', 'DISCOUNT', 'REFUND', 'TAX', 'COMMISSION', 'ADJUSTMENT', 'SETTLEMENT_PAYOUT', 'WITHDRAWAL', 'FEE');

-- CreateEnum
CREATE TYPE "StatementAuditAction" AS ENUM ('STATEMENT_CREATED', 'STATEMENT_GENERATED', 'STATEMENT_VIEWED', 'STATEMENT_DOWNLOADED', 'STATEMENT_EXPORTED', 'STATEMENT_FINALIZED', 'STATEMENT_SUPERSEDED');

-- CreateEnum
CREATE TYPE "SettlementStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'REVERSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AnalyticsFreshness" AS ENUM ('REAL_TIME', 'NEAR_REAL_TIME', 'DAILY_AGGREGATED', 'HISTORICAL');

-- CreateEnum
CREATE TYPE "AnalyticsTrendDirection" AS ENUM ('RISING', 'STABLE', 'DECLINING', 'VOLATILE');

-- CreateEnum
CREATE TYPE "AnalyticsAlertSeverity" AS ENUM ('INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "AnalyticsAlertStatus" AS ENUM ('NEW', 'ACKNOWLEDGED', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "AnalyticsAlertType" AS ENUM ('SALES_DROP', 'ORDER_DROP', 'REFUND_SPIKE', 'CANCELLATION_SPIKE', 'SELLER_PERFORMANCE_CHANGE', 'OUT_OF_STOCK_DEMAND', 'PAYMENT_FAILURE_SPIKE', 'SETTLEMENT_FAILURE_SPIKE', 'ANOMALY_DETECTED');

-- CreateEnum
CREATE TYPE "AnalyticsRecommendationType" AS ENUM ('RESTOCK_RECOMMENDATION', 'PRICE_REVIEW_RECOMMENDATION', 'PROMOTION_REVIEW', 'LOW_CONVERSION_PRODUCT', 'HIGH_REFUND_PRODUCT', 'CUSTOMER_RETENTION_OPPORTUNITY');

-- CreateEnum
CREATE TYPE "AnalyticsCustomerSegment" AS ENUM ('NEW_CUSTOMER', 'RETURNING_CUSTOMER', 'HIGH_VALUE', 'FREQUENT_BUYER', 'INACTIVE', 'AT_RISK', 'ONE_TIME_BUYER');

-- CreateEnum
CREATE TYPE "AppTypeEnum" AS ENUM ('CUSTOMER', 'SELLER', 'ADMIN');

-- CreateEnum
CREATE TYPE "AppPlatformEnum" AS ENUM ('ANDROID', 'IOS', 'WINDOWS', 'WEB');

-- CreateEnum
CREATE TYPE "AppDeviceTypeEnum" AS ENUM ('PHONE', 'TABLET', 'DESKTOP');

-- CreateEnum
CREATE TYPE "ReleaseStatusEnum" AS ENUM ('DRAFT', 'SCHEDULED', 'PUBLISHED', 'ROLLED_BACK', 'RETIRED');

-- CreateEnum
CREATE TYPE "ReleaseChannelEnum" AS ENUM ('DEVELOPMENT', 'STAGING', 'PRODUCTION');

-- CreateEnum
CREATE TYPE "PerformanceGrade" AS ENUM ('EXCELLENT', 'VERY_GOOD', 'GOOD', 'FAIR', 'NEEDS_IMPROVEMENT', 'INSUFFICIENT_DATA');

-- CreateEnum
CREATE TYPE "PerformanceDataStatus" AS ENUM ('INSUFFICIENT_DATA', 'PROVISIONAL', 'ESTABLISHED');

-- CreateEnum
CREATE TYPE "CustomerCodStatus" AS ENUM ('LOCKED', 'ELIGIBLE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "QualifyingOrderStatus" AS ENUM ('ACTIVE', 'INVALIDATED_REFUND', 'INVALIDATED_FRAUD', 'INVALIDATED_CANCEL');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "passwordHash" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "avatar" TEXT,
    "role" "UserRoleType" NOT NULL DEFAULT 'CUSTOMER',
    "isVerified" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SocialIdentity" (
    "id" TEXT NOT NULL,
    "provider" "SocialProvider" NOT NULL,
    "providerUserId" TEXT NOT NULL,
    "accountType" "SocialAccountType" NOT NULL,
    "userId" TEXT NOT NULL,
    "providerEmail" TEXT,
    "providerEmailVerified" BOOLEAN NOT NULL DEFAULT false,
    "displayName" TEXT,
    "avatarUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastLoginAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SocialIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Permission" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "description" TEXT,

    CONSTRAINT "Permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserRole" (
    "userId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,

    CONSTRAINT "UserRole_pkey" PRIMARY KEY ("userId","roleId")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "roleId" TEXT NOT NULL,
    "permissionId" TEXT NOT NULL,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("roleId","permissionId")
);

-- CreateTable
CREATE TABLE "Customer" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Seller" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "businessType" TEXT,
    "crNumber" TEXT,
    "taxNumber" TEXT,
    "status" "SellerStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "commissionRate" DOUBLE PRECISION NOT NULL DEFAULT 0.10,
    "idNumber" TEXT,
    "idFrontUrl" TEXT,
    "idBackUrl" TEXT,
    "idSelfieUrl" TEXT,
    "businessDocUrl" TEXT,
    "verificationNotes" TEXT,
    "rejectionReason" TEXT,
    "isOnboarded" BOOLEAN NOT NULL DEFAULT false,
    "verifiedAt" TIMESTAMP(3),
    "cashOnDeliveryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "isFinanciallyRestricted" BOOLEAN NOT NULL DEFAULT false,
    "financialRestrictionReason" TEXT,
    "financialRestrictedAt" TIMESTAMP(3),
    "financialRestrictionLevel" TEXT DEFAULT 'NORMAL',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Seller_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Store" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "logo" TEXT,
    "cover" TEXT,
    "rating" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "reviewCount" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isVerified" BOOLEAN NOT NULL DEFAULT false,
    "isOpen" BOOLEAN NOT NULL DEFAULT true,
    "openingTime" TEXT DEFAULT '08:00',
    "closingTime" TEXT DEFAULT '23:00',
    "acceptsExpress" BOOLEAN NOT NULL DEFAULT true,
    "acceptsScheduled" BOOLEAN NOT NULL DEFAULT true,
    "busyMode" BOOLEAN NOT NULL DEFAULT false,
    "closedReason" TEXT,
    "cashOnDeliveryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "locationUpdatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Store_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Country" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'SAR',
    "phoneCode" TEXT NOT NULL DEFAULT '+966',
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Country_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "City" (
    "id" TEXT NOT NULL,
    "countryId" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "City_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "District" (
    "id" TEXT NOT NULL,
    "cityId" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "District_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Neighborhood" (
    "id" TEXT NOT NULL,
    "districtId" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Neighborhood_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Address" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "storeId" TEXT,
    "type" "AddressType" NOT NULL DEFAULT 'HOME',
    "recipientName" TEXT NOT NULL,
    "recipientPhone" TEXT NOT NULL,
    "street" TEXT NOT NULL,
    "buildingNumber" TEXT,
    "apartmentNumber" TEXT,
    "floorNumber" TEXT,
    "postalCode" TEXT,
    "cityId" TEXT NOT NULL,
    "districtId" TEXT,
    "neighborhoodId" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Address_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryZone" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cityId" TEXT,
    "zoneType" "DeliveryZoneType" NOT NULL DEFAULT 'CITY',
    "radiusKm" DOUBLE PRECISION,
    "centerLat" DOUBLE PRECISION,
    "centerLng" DOUBLE PRECISION,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryZone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryZoneBoundary" (
    "id" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "DeliveryZoneBoundary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryZonePricing" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL DEFAULT '',
    "minDistanceKm" DOUBLE PRECISION NOT NULL,
    "maxDistanceKm" DOUBLE PRECISION,
    "baseFee" DOUBLE PRECISION NOT NULL,
    "extraFeePerKm" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryZonePricing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryQuoteSnapshot" (
    "id" TEXT NOT NULL,
    "sellerOrderId" TEXT NOT NULL,
    "zonePricingId" TEXT,
    "distanceKm" DOUBLE PRECISION NOT NULL,
    "durationMinutes" DOUBLE PRECISION,
    "zoneName" TEXT NOT NULL,
    "baseFee" DOUBLE PRECISION NOT NULL,
    "extraSellerFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "weightFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "expressFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "slotFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "deliveryDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "discountFundedBy" "DeliveryDiscountFundedBy",
    "deliveryFee" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "pricingVersion" TEXT NOT NULL,
    "isExpress" BOOLEAN NOT NULL DEFAULT false,
    "deliveryScheduleType" TEXT,
    "deliveryDate" TIMESTAMP(3),
    "timeSlotId" TEXT,
    "timeSlotNameAr" TEXT,
    "timeSlotStart" TEXT,
    "timeSlotEnd" TEXT,
    "isInterGovernorate" BOOLEAN NOT NULL DEFAULT false,
    "routeId" TEXT,
    "routeKey" TEXT,
    "deliveryMethodCode" TEXT,
    "shippingProvider" TEXT,
    "actualWeightKg" DOUBLE PRECISION,
    "volumetricWeightKg" DOUBLE PRECISION,
    "chargeableWeightKg" DOUBLE PRECISION,
    "packageLengthCm" DOUBLE PRECISION,
    "packageWidthCm" DOUBLE PRECISION,
    "packageHeightCm" DOUBLE PRECISION,
    "roadDistanceKm" DOUBLE PRECISION,
    "routeBaseFee" DOUBLE PRECISION,
    "distanceCharge" DOUBLE PRECISION,
    "weightSurcharge" DOUBLE PRECISION,
    "oversizedSurcharge" DOUBLE PRECISION,
    "deliveryMethodCharge" DOUBLE PRECISION,
    "expressCharge" DOUBLE PRECISION,
    "remoteAreaCharge" DOUBLE PRECISION,
    "specialHandlingCharge" DOUBLE PRECISION,
    "carrierCost" DOUBLE PRECISION DEFAULT 0.0,
    "sellerContribution" DOUBLE PRECISION DEFAULT 0.0,
    "marketplaceSubsidy" DOUBLE PRECISION DEFAULT 0.0,
    "pricingBreakdownJson" TEXT,
    "deliveryMode" TEXT,
    "vehicleClass" TEXT,
    "vehicleClassNameAr" TEXT,
    "vehicleClassNameEn" TEXT,
    "quoteType" TEXT,
    "quoteReason" TEXT,
    "palletCount" INTEGER,
    "loadingFee" DOUBLE PRECISION DEFAULT 0.0,
    "unloadingFee" DOUBLE PRECISION DEFAULT 0.0,
    "forkliftFee" DOUBLE PRECISION DEFAULT 0.0,
    "craneFee" DOUBLE PRECISION DEFAULT 0.0,
    "accessSurcharge" DOUBLE PRECISION DEFAULT 0.0,
    "requiresManualQuote" BOOLEAN DEFAULT false,
    "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryQuoteSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliverySettings" (
    "id" TEXT NOT NULL,
    "multiVendorPolicy" "MultiVendorDeliveryPolicy" NOT NULL DEFAULT 'PER_SELLER',
    "expressEnabled" BOOLEAN NOT NULL DEFAULT true,
    "expressFeeFixed" DOUBLE PRECISION NOT NULL DEFAULT 500.0,
    "maxDeliveryRadiusKm" DOUBLE PRECISION NOT NULL DEFAULT 50.0,
    "freeDeliveryThreshold" DOUBLE PRECISION,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "schedulingEnabled" BOOLEAN NOT NULL DEFAULT true,
    "deliveryScheduleScope" "DeliveryScheduleScope" NOT NULL DEFAULT 'ORDER',
    "schedulingAdvanceDays" INTEGER NOT NULL DEFAULT 7,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliverySettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryTimeSlot" (
    "id" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "slotFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "maxOrdersPerDay" INTEGER NOT NULL DEFAULT 50,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryTimeSlot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryScheduleRule" (
    "id" TEXT NOT NULL,
    "timeSlotId" TEXT NOT NULL,
    "dayOfWeek" INTEGER,
    "minAdvanceHours" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryScheduleRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliverySlotBooking" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "timeSlotId" TEXT NOT NULL,
    "deliveryDate" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliverySlotBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryMethod" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "description" TEXT,
    "basePrice" DOUBLE PRECISION NOT NULL DEFAULT 15.0,
    "calculationType" "DeliveryCalculationType" NOT NULL DEFAULT 'FLAT',
    "estimatedHoursMin" INTEGER NOT NULL DEFAULT 24,
    "estimatedHoursMax" INTEGER NOT NULL DEFAULT 72,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryRule" (
    "id" TEXT NOT NULL,
    "deliveryMethodId" TEXT NOT NULL,
    "deliveryZoneId" TEXT,
    "fee" DOUBLE PRECISION NOT NULL DEFAULT 15.0,
    "freeDeliveryThreshold" DOUBLE PRECISION,
    "pricePerKm" DOUBLE PRECISION,
    "pricePerKg" DOUBLE PRECISION,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "DeliveryRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryOrder" (
    "id" TEXT NOT NULL,
    "sellerOrderId" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "carrierName" TEXT,
    "driverName" TEXT,
    "driverPhone" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ASSIGNED',
    "deliveryMethodCode" TEXT,
    "originHubId" TEXT,
    "destinationHubId" TEXT,
    "currentHubId" TEXT,
    "carrierCost" DOUBLE PRECISION DEFAULT 0.0,
    "estimatedDeliveryAt" TIMESTAMP(3),
    "rescheduledAt" TIMESTAMP(3),
    "failedReason" TEXT,
    "pickupTime" TIMESTAMP(3),
    "deliveryTime" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterGovernorateRoute" (
    "id" TEXT NOT NULL,
    "originAreaId" TEXT NOT NULL,
    "destinationAreaId" TEXT NOT NULL,
    "originGovernorate" TEXT NOT NULL,
    "destinationGovernorate" TEXT NOT NULL,
    "originCityName" TEXT NOT NULL,
    "destinationCityName" TEXT NOT NULL,
    "routeKey" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "direction" "RouteDirection" NOT NULL DEFAULT 'BIDIRECTIONAL',
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "pricingMode" "RoutePricingMode" NOT NULL DEFAULT 'FIXED',
    "baseFee" DOUBLE PRECISION NOT NULL,
    "ratePerKm" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "roadDistanceKm" DOUBLE PRECISION,
    "minDeliveryFee" DOUBLE PRECISION,
    "maxDeliveryFee" DOUBLE PRECISION,
    "includedWeightKg" DOUBLE PRECISION NOT NULL DEFAULT 5.0,
    "extraWeightRatePerKg" DOUBLE PRECISION NOT NULL DEFAULT 100.0,
    "volumetricDivisor" DOUBLE PRECISION NOT NULL DEFAULT 5000.0,
    "oversizedMaxDimensionCm" DOUBLE PRECISION DEFAULT 100.0,
    "oversizedMaxWeightKg" DOUBLE PRECISION DEFAULT 30.0,
    "oversizedSurcharge" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "expressSupported" BOOLEAN NOT NULL DEFAULT true,
    "expressSurcharge" DOUBLE PRECISION NOT NULL DEFAULT 500.0,
    "estimatedHoursMin" INTEGER NOT NULL DEFAULT 24,
    "estimatedHoursMax" INTEGER NOT NULL DEFAULT 72,
    "expressHoursMin" INTEGER DEFAULT 12,
    "expressHoursMax" INTEGER DEFAULT 24,
    "remoteAreaSurcharge" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "specialHandlingSurcharge" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "allowedMethodCodes" TEXT NOT NULL DEFAULT '["seller_managed","third_party_courier","marketplace_managed","intercity_transport","pickup_point","hub_to_hub"]',
    "approvedProviderId" TEXT,
    "approvedProviderName" TEXT,
    "providerBaseCost" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "providerPerKmCost" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "providerPerKgCost" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterGovernorateRoute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterGovernorateRouteMethod" (
    "id" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "methodCode" TEXT NOT NULL,
    "methodNameAr" TEXT NOT NULL,
    "methodNameEn" TEXT NOT NULL,
    "isAvailable" BOOLEAN NOT NULL DEFAULT true,
    "methodSurcharge" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "estimatedHoursMin" INTEGER,
    "estimatedHoursMax" INTEGER,
    "providerId" TEXT,
    "providerName" TEXT,
    "carrierBaseCost" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterGovernorateRouteMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterGovernorateHub" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "governorate" TEXT NOT NULL,
    "areaId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "contactPhone" TEXT,
    "operatingHours" TEXT,
    "isPickupPoint" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterGovernorateHub_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterGovernorateTrackingCheckpoint" (
    "id" TEXT NOT NULL,
    "sellerOrderId" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "stageIndex" INTEGER NOT NULL DEFAULT 0,
    "hubId" TEXT,
    "hubName" TEXT,
    "locationName" TEXT NOT NULL,
    "descriptionAr" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT,
    "failedReason" TEXT,
    "rescheduledDate" TIMESTAMP(3),
    "notes" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InterGovernorateTrackingCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterGovernorateAuditLog" (
    "id" TEXT NOT NULL,
    "routeId" TEXT,
    "action" TEXT NOT NULL,
    "oldValue" TEXT,
    "newValue" TEXT,
    "reason" TEXT,
    "changedBy" TEXT,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InterGovernorateAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HeavyVehicleClass" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "maxWeightKg" DOUBLE PRECISION NOT NULL,
    "maxVolumeCbm" DOUBLE PRECISION NOT NULL,
    "maxLengthCm" DOUBLE PRECISION NOT NULL,
    "maxWidthCm" DOUBLE PRECISION NOT NULL,
    "maxHeightCm" DOUBLE PRECISION NOT NULL,
    "baseFee" DOUBLE PRECISION NOT NULL,
    "ratePerKm" DOUBLE PRECISION NOT NULL,
    "interGovernorateHireRate" DOUBLE PRECISION NOT NULL,
    "loadingFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "unloadingFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "supportedCargoTypes" TEXT,
    "requiresCrane" BOOLEAN NOT NULL DEFAULT false,
    "requiresForklift" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HeavyVehicleClass_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HeavyDeliveryQuote" (
    "id" TEXT NOT NULL,
    "orderId" TEXT,
    "sellerId" TEXT,
    "customerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "cargoType" TEXT,
    "originGovernorate" TEXT NOT NULL,
    "originCity" TEXT,
    "destinationGovernorate" TEXT NOT NULL,
    "destinationCity" TEXT,
    "totalWeightKg" DOUBLE PRECISION NOT NULL,
    "totalVolumeCbm" DOUBLE PRECISION,
    "palletCount" INTEGER,
    "specialEquipment" TEXT,
    "notes" TEXT,
    "quotedFee" DOUBLE PRECISION,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "validUntil" TIMESTAMP(3),
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HeavyDeliveryQuote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Category" (
    "id" TEXT NOT NULL,
    "parentId" TEXT,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "icon" TEXT,
    "image" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "commissionRate" DOUBLE PRECISION,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Brand" (
    "id" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "logo" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Brand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "brandId" TEXT,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "descriptionAr" TEXT,
    "descriptionEn" TEXT,
    "price" DOUBLE PRECISION NOT NULL,
    "compareAtPrice" DOUBLE PRECISION,
    "commissionRate" DOUBLE PRECISION,
    "currency" TEXT NOT NULL DEFAULT 'SAR',
    "sku" TEXT,
    "barcode" TEXT,
    "rating" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "reviewCount" INTEGER NOT NULL DEFAULT 0,
    "soldCount" INTEGER NOT NULL DEFAULT 0,
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isSuspended" BOOLEAN NOT NULL DEFAULT false,
    "weight" DOUBLE PRECISION,
    "lengthCm" DOUBLE PRECISION,
    "widthCm" DOUBLE PRECISION,
    "heightCm" DOUBLE PRECISION,
    "packageLengthCm" DOUBLE PRECISION,
    "packageWidthCm" DOUBLE PRECISION,
    "packageHeightCm" DOUBLE PRECISION,
    "packageWeightKg" DOUBLE PRECISION,
    "palletCount" INTEGER,
    "packagingType" TEXT,
    "isFragile" BOOLEAN DEFAULT false,
    "isOversized" BOOLEAN DEFAULT false,
    "requiresForklift" BOOLEAN DEFAULT false,
    "requiresCrane" BOOLEAN DEFAULT false,
    "requiresSpecialVehicle" BOOLEAN DEFAULT false,
    "specialVehicleType" TEXT,
    "loadingRequirements" TEXT,
    "unloadingRequirements" TEXT,
    "sellingUnit" TEXT,
    "unitDimensionsJson" TEXT,
    "hasWarranty" BOOLEAN NOT NULL DEFAULT false,
    "warrantyPeriod" TEXT,
    "warrantyPolicy" TEXT,
    "videoUrl" TEXT,
    "fulfillmentType" "FulfillmentType" NOT NULL DEFAULT 'PHYSICAL',
    "digitalDeliveryType" "DigitalDeliveryType",
    "digitalFileUrl" TEXT,
    "digitalInstructions" TEXT,
    "otherProductType" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductVariant" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "sku" TEXT,
    "price" DOUBLE PRECISION NOT NULL,
    "compareAtPrice" DOUBLE PRECISION,
    "stockQuantity" INTEGER NOT NULL DEFAULT 0,
    "image" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductImage" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "alt" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ProductImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductAttribute" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "keyAr" TEXT NOT NULL,
    "keyEn" TEXT NOT NULL,
    "valueAr" TEXT NOT NULL,
    "valueEn" TEXT NOT NULL,

    CONSTRAINT "ProductAttribute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Inventory" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "lowStockAlert" INTEGER NOT NULL DEFAULT 5,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Inventory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductReport" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "userId" TEXT,
    "reason" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Cart" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "couponCode" TEXT,
    "appliedVouchers" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Cart_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CartItem" (
    "id" TEXT NOT NULL,
    "cartId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "isFlashSale" BOOLEAN NOT NULL DEFAULT false,
    "flashSaleItemId" TEXT,
    "flashSaleReservationId" TEXT,
    "flashSaleUnitPrice" DOUBLE PRECISION,
    "reservationExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CartItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "orderSequence" INTEGER,
    "displayOrderNumber" TEXT,
    "idempotencyKey" TEXT,
    "userId" TEXT NOT NULL,
    "deliveryAddressId" TEXT,
    "deliveryMethodId" TEXT,
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "subtotal" DOUBLE PRECISION NOT NULL,
    "deliveryFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "discountAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "taxAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "total" DOUBLE PRECISION NOT NULL,
    "couponCode" TEXT,
    "notes" TEXT,
    "voucherId" TEXT,
    "voucherCode" TEXT,
    "platformDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sellerDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "shippingDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "platformFunding" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sellerFunding" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "originalShippingAmount" DOUBLE PRECISION DEFAULT 0.0,
    "shippingPromotionDiscount" DOUBLE PRECISION DEFAULT 0.0,
    "customerShippingCharge" DOUBLE PRECISION DEFAULT 0.0,
    "platformShippingSubsidy" DOUBLE PRECISION DEFAULT 0.0,
    "sellerShippingContribution" DOUBLE PRECISION DEFAULT 0.0,
    "sellerDeliveryReimbursement" DOUBLE PRECISION DEFAULT 0.0,
    "shippingCostBearer" TEXT,
    "shippingPromotionId" TEXT,
    "shippingPromotionType" TEXT,
    "shippingPromotionName" TEXT,
    "shippingPromotionAppliedAt" TIMESTAMP(3),
    "deliveryScheduleType" "DeliveryScheduleType" NOT NULL DEFAULT 'ASAP',
    "deliveryDate" TIMESTAMP(3),
    "deliveryTimeSlotId" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "isDigitalOnly" BOOLEAN NOT NULL DEFAULT false,
    "hasDigitalItems" BOOLEAN NOT NULL DEFAULT false,
    "coinsUsed" INTEGER NOT NULL DEFAULT 0,
    "coinDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "coinConversionRate" DOUBLE PRECISION NOT NULL DEFAULT 100.0,
    "rewardPolicyVersion" TEXT,
    "coinCampaignId" TEXT,
    "coinTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerOrder" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "sellerOrderNumber" TEXT,
    "subOrderIndex" INTEGER,
    "deliveryMethodId" TEXT,
    "status" "SellerOrderStatus" NOT NULL DEFAULT 'PENDING',
    "subtotal" DOUBLE PRECISION NOT NULL,
    "deliveryFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "taxAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "commissionAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sellerPayout" DOUBLE PRECISION NOT NULL,
    "voucherDiscountAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sellerFundedDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "platformFundedDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "originalDeliveryFee" DOUBLE PRECISION DEFAULT 0.0,
    "shippingPromotionDiscount" DOUBLE PRECISION DEFAULT 0.0,
    "customerDeliveryCharge" DOUBLE PRECISION DEFAULT 0.0,
    "platformShippingSubsidy" DOUBLE PRECISION DEFAULT 0.0,
    "sellerShippingContribution" DOUBLE PRECISION DEFAULT 0.0,
    "sellerDeliveryReimbursement" DOUBLE PRECISION DEFAULT 0.0,
    "shippingCostBearer" TEXT,
    "distanceKm" DOUBLE PRECISION,
    "durationMinutes" DOUBLE PRECISION,
    "deliveryZoneName" TEXT,
    "isInterGovernorate" BOOLEAN NOT NULL DEFAULT false,
    "interGovernorateRouteKey" TEXT,
    "trackingNumber" TEXT,
    "carrierCost" DOUBLE PRECISION DEFAULT 0.0,
    "carrierName" TEXT,
    "pickupPointId" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "isDigitalOnly" BOOLEAN NOT NULL DEFAULT false,
    "hasDigitalItems" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "printCount" INTEGER NOT NULL DEFAULT 0,
    "lastPrintedAt" TIMESTAMP(3),

    CONSTRAINT "SellerOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerOrderPrintLog" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerOrderId" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "printedBy" TEXT,
    "printedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SellerOrderPrintLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderCounter" (
    "name" TEXT NOT NULL DEFAULT 'order_number',
    "value" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderCounter_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "OrderItem" (
    "id" TEXT NOT NULL,
    "sellerOrderId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "productNameAr" TEXT NOT NULL,
    "productNameEn" TEXT NOT NULL,
    "unitPrice" DOUBLE PRECISION NOT NULL,
    "quantity" INTEGER NOT NULL,
    "totalPrice" DOUBLE PRECISION NOT NULL,
    "taxAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "isFlashSale" BOOLEAN NOT NULL DEFAULT false,
    "campaignId" TEXT,
    "flashSaleItemId" TEXT,
    "originalPrice" DOUBLE PRECISION,
    "flashSalePrice" DOUBLE PRECISION,
    "discountType" TEXT,
    "discountValue" DOUBLE PRECISION,
    "discountAmount" DOUBLE PRECISION,
    "allocatedStock" INTEGER,
    "voucherDiscountAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "fulfillmentType" "FulfillmentType" NOT NULL DEFAULT 'PHYSICAL',
    "digitalFulfillmentStatus" "DigitalFulfillmentStatus",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DigitalProductCode" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "encryptedCode" TEXT NOT NULL,
    "codeMasked" TEXT NOT NULL,
    "isUsed" BOOLEAN NOT NULL DEFAULT false,
    "usedAt" TIMESTAMP(3),
    "orderItemId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DigitalProductCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DigitalFulfillment" (
    "id" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerOrderId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "deliveryType" "DigitalDeliveryType" NOT NULL,
    "status" "DigitalFulfillmentStatus" NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" TEXT,
    "encryptedPayload" TEXT,
    "maskedPayload" TEXT,
    "downloadUrl" TEXT,
    "downloadExpiresAt" TIMESTAMP(3),
    "downloadCount" INTEGER NOT NULL DEFAULT 0,
    "maxDownloads" INTEGER NOT NULL DEFAULT 5,
    "failureReason" TEXT,
    "providerRef" TEXT,
    "fulfilledAt" TIMESTAMP(3),
    "photoUrl" TEXT,
    "notes" TEXT,
    "firstAccessedAt" TIMESTAMP(3),
    "sellerNotifiedOfAccess" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DigitalFulfillment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DigitalFulfillmentAuditLog" (
    "id" TEXT NOT NULL,
    "digitalFulfillmentId" TEXT,
    "orderId" TEXT NOT NULL,
    "orderItemId" TEXT,
    "action" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "details" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DigitalFulfillmentAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderStatusHistory" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerOrderId" TEXT,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "changedBy" TEXT,
    "changedByRole" TEXT,
    "reason" TEXT,
    "metadata" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderStatusHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CancellationRequest" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerOrderId" TEXT,
    "requestedBy" TEXT NOT NULL,
    "requestedByRole" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "description" TEXT,
    "status" "CancellationRequestStatus" NOT NULL DEFAULT 'PENDING',
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "adminNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CancellationRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnRequest" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerOrderId" TEXT,
    "customerId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "description" TEXT,
    "status" "ReturnRequestStatus" NOT NULL DEFAULT 'PENDING',
    "refundAmount" DOUBLE PRECISION,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderDeliveryAddress" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "recipientName" TEXT NOT NULL,
    "recipientPhone" TEXT NOT NULL,
    "street" TEXT NOT NULL,
    "buildingNumber" TEXT,
    "apartmentNumber" TEXT,
    "cityName" TEXT NOT NULL,
    "districtName" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,

    CONSTRAINT "OrderDeliveryAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "method" "PaymentMethodType" NOT NULL DEFAULT 'CASH_ON_DELIVERY',
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'SAR',
    "transactionId" TEXT,
    "paidAt" TIMESTAMP(3),
    "walletProvider" TEXT,
    "walletSenderNumber" TEXT,
    "walletTransactionRef" TEXT,
    "walletReceiptUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentTransaction" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "gateway" TEXT NOT NULL,
    "referenceId" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "status" "PaymentStatus" NOT NULL,
    "rawResponse" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Coupon" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "discountType" "DiscountType" NOT NULL DEFAULT 'PERCENTAGE',
    "discountValue" DOUBLE PRECISION NOT NULL,
    "minOrderValue" DOUBLE PRECISION,
    "maxDiscount" DOUBLE PRECISION,
    "usageLimit" INTEGER,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Coupon_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Voucher" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "normalizedCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "ownerType" "VoucherOwnerType" NOT NULL DEFAULT 'PLATFORM',
    "ownerId" TEXT,
    "voucherType" "VoucherType" NOT NULL DEFAULT 'DISCOUNT',
    "discountType" "VoucherDiscountType" NOT NULL DEFAULT 'PERCENTAGE',
    "discountValue" DOUBLE PRECISION NOT NULL,
    "maximumDiscount" DOUBLE PRECISION,
    "minimumOrderAmount" DOUBLE PRECISION DEFAULT 0.0,
    "minimumEligibleAmount" DOUBLE PRECISION DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'SAR',
    "scopeType" "VoucherScopeType" NOT NULL DEFAULT 'PLATFORM',
    "isClaimable" BOOLEAN NOT NULL DEFAULT true,
    "isAutoApply" BOOLEAN NOT NULL DEFAULT false,
    "isStackable" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "usageLimit" INTEGER,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "claimLimit" INTEGER,
    "claimCount" INTEGER NOT NULL DEFAULT 0,
    "perCustomerClaimLimit" INTEGER NOT NULL DEFAULT 1,
    "perCustomerUsageLimit" INTEGER NOT NULL DEFAULT 1,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "status" "VoucherStatus" NOT NULL DEFAULT 'ACTIVE',
    "firstOrderOnly" BOOLEAN NOT NULL DEFAULT false,
    "newCustomerOnly" BOOLEAN NOT NULL DEFAULT false,
    "sellerId" TEXT,
    "fundingType" "VoucherFundingType" NOT NULL DEFAULT 'PLATFORM',
    "freeShipping" BOOLEAN NOT NULL DEFAULT false,
    "maximumShippingDiscount" DOUBLE PRECISION,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Voucher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerVoucher" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "voucherId" TEXT NOT NULL,
    "status" "CustomerVoucherStatus" NOT NULL DEFAULT 'CLAIMED',
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "claimSource" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerVoucher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VoucherProduct" (
    "id" TEXT NOT NULL,
    "voucherId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoucherProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VoucherCategory" (
    "id" TEXT NOT NULL,
    "voucherId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "includeDescendants" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoucherCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VoucherReservation" (
    "id" TEXT NOT NULL,
    "voucherId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "checkoutId" TEXT,
    "cartId" TEXT,
    "status" "VoucherReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VoucherReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VoucherRedemption" (
    "id" TEXT NOT NULL,
    "voucherId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerId" TEXT,
    "discountAmount" DOUBLE PRECISION NOT NULL,
    "fundingType" "VoucherFundingType" NOT NULL,
    "eligibleAmount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'SAR',
    "idempotencyKey" TEXT,
    "redeemedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoucherRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VoucherDiscountAllocation" (
    "id" TEXT NOT NULL,
    "voucherId" TEXT NOT NULL,
    "cartItemId" TEXT,
    "orderItemId" TEXT,
    "sellerId" TEXT,
    "productId" TEXT,
    "discountAmount" DOUBLE PRECISION NOT NULL,
    "fundingType" "VoucherFundingType" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoucherDiscountAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Promotion" (
    "id" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "bannerImage" TEXT,
    "targetUrl" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Promotion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FirstOrderFreeShippingConfig" (
    "id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "minOrderAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "maxDiscount" DOUBLE PRECISION,
    "costBearer" "ShippingPromotionCostBearer" NOT NULL DEFAULT 'PLATFORM',
    "platformSubsidyLimit" DOUBLE PRECISION,
    "sellerContributionLimit" DOUBLE PRECISION,
    "sharedPlatformPercentage" DOUBLE PRECISION DEFAULT 70.0,
    "allowedDeliveryMethods" TEXT[] DEFAULT ARRAY['standard', 'asap', 'scheduled']::TEXT[],
    "allowedZones" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowedSellers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "usageLimit" INTEGER,
    "customerLimit" INTEGER NOT NULL DEFAULT 1,
    "platformBudget" DOUBLE PRECISION,
    "consumedBudget" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "requireVerifiedPhone" BOOLEAN NOT NULL DEFAULT false,
    "requireVerifiedEmail" BOOLEAN NOT NULL DEFAULT false,
    "abuseProtectionEnabled" BOOLEAN NOT NULL DEFAULT true,
    "eligibleOrderStatuses" TEXT[] DEFAULT ARRAY['CONFIRMED', 'PROCESSING', 'READY_TO_SHIP', 'SHIPPED', 'DELIVERED']::TEXT[],
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FirstOrderFreeShippingConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromotionReservation" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "promotionType" TEXT NOT NULL DEFAULT 'FIRST_ORDER_FREE_SHIPPING',
    "shippingPromotionId" TEXT,
    "orderId" TEXT,
    "cartId" TEXT,
    "checkoutId" TEXT,
    "status" "PromotionReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "originalShippingAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "discountAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "platformSubsidy" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sellerContribution" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "costBearer" "ShippingPromotionCostBearer" NOT NULL DEFAULT 'PLATFORM',
    "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "releasedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PromotionReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromotionUsage" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "promotionType" TEXT NOT NULL DEFAULT 'FIRST_ORDER_FREE_SHIPPING',
    "shippingPromotionId" TEXT,
    "orderId" TEXT NOT NULL,
    "reservationId" TEXT,
    "costBearer" "ShippingPromotionCostBearer" NOT NULL DEFAULT 'PLATFORM',
    "originalShippingAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "discountAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "platformSubsidy" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sellerContribution" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sellerDeliveryReimbursement" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "status" TEXT NOT NULL DEFAULT 'CONSUMED',
    "consumedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "restoredAt" TIMESTAMP(3),
    "restoredBy" TEXT,
    "restorationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PromotionUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromotionEligibilityAudit" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "promotionType" TEXT NOT NULL DEFAULT 'FIRST_ORDER_FREE_SHIPPING',
    "status" "FirstOrderEligibilityStatus" NOT NULL,
    "reason" TEXT,
    "signals" TEXT,
    "cartTotal" DOUBLE PRECISION,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PromotionEligibilityAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromotionConfigAuditLog" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "promotionType" TEXT NOT NULL DEFAULT 'FIRST_ORDER_FREE_SHIPPING',
    "action" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "previousValue" TEXT NOT NULL,
    "newValue" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PromotionConfigAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShippingPromotion" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "description" TEXT,
    "descriptionAr" TEXT,
    "type" "ShippingPromotionType" NOT NULL DEFAULT 'FIRST_ORDER',
    "fundingType" "ShippingFundingType" NOT NULL DEFAULT 'PLATFORM',
    "status" "ShippingPromotionStatus" NOT NULL DEFAULT 'ACTIVE',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "minimumOrderAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "maximumDiscountAmount" DOUBLE PRECISION,
    "percentageDiscount" DOUBLE PRECISION DEFAULT 100.0,
    "fixedDiscount" DOUBLE PRECISION,
    "customerEligibilityRules" JSONB DEFAULT '{}',
    "sellerEligibilityRules" JSONB DEFAULT '{}',
    "orderEligibilityRules" JSONB DEFAULT '{}',
    "deliveryEligibilityRules" JSONB DEFAULT '{}',
    "locationEligibilityRules" JSONB DEFAULT '{}',
    "allowedDeliveryMethods" TEXT[] DEFAULT ARRAY['standard', 'asap', 'scheduled']::TEXT[],
    "allowedZones" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowedSellers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowedProducts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowedCategories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "platformSubsidyRate" DOUBLE PRECISION DEFAULT 70.0,
    "sellerContributionRate" DOUBLE PRECISION DEFAULT 30.0,
    "platformSubsidyLimit" DOUBLE PRECISION,
    "sellerContributionLimit" DOUBLE PRECISION,
    "customerUsageLimit" INTEGER DEFAULT 1,
    "sellerUsageLimit" INTEGER,
    "globalUsageLimit" INTEGER,
    "currentUsageCount" INTEGER NOT NULL DEFAULT 0,
    "campaignId" TEXT,
    "campaignBudget" DOUBLE PRECISION,
    "consumedBudget" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "remainingBudget" DOUBLE PRECISION,
    "requiresVerifiedPhone" BOOLEAN NOT NULL DEFAULT false,
    "requiresVerifiedEmail" BOOLEAN NOT NULL DEFAULT false,
    "abuseProtectionEnabled" BOOLEAN NOT NULL DEFAULT true,
    "stackingPolicy" "ShippingPromotionStackingPolicy" NOT NULL DEFAULT 'BEST_SHIPPING_PROMOTION',
    "reservationRequired" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShippingPromotion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShippingPromotionBudgetTransaction" (
    "id" TEXT NOT NULL,
    "promotionId" TEXT NOT NULL,
    "orderId" TEXT,
    "reservationId" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "type" TEXT NOT NULL,
    "balanceBefore" DOUBLE PRECISION NOT NULL,
    "balanceAfter" DOUBLE PRECISION NOT NULL,
    "reference" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShippingPromotionBudgetTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShippingPromotionAuditLog" (
    "id" TEXT NOT NULL,
    "promotionId" TEXT,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousValue" TEXT,
    "newValue" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShippingPromotionAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlashSale" (
    "id" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlashSale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlashSaleProduct" (
    "id" TEXT NOT NULL,
    "flashSaleId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "discountPrice" DOUBLE PRECISION NOT NULL,
    "discountPercent" DOUBLE PRECISION NOT NULL,
    "limitPerUser" INTEGER NOT NULL DEFAULT 1,
    "soldQuantity" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FlashSaleProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlashSaleCampaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "bannerImage" TEXT,
    "mobileBanner" TEXT,
    "desktopBanner" TEXT,
    "campaignColor" TEXT,
    "campaignBadge" TEXT,
    "status" "FlashSaleStatus" NOT NULL DEFAULT 'DRAFT',
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "maxProducts" INTEGER,
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "customerEligibility" TEXT DEFAULT 'ALL',
    "minimumAppVersion" TEXT,
    "termsAndConditions" TEXT,
    "couponPolicy" "FlashSaleCouponPolicy" NOT NULL DEFAULT 'ALLOW_COUPONS',
    "allowedCustomerSegments" TEXT,
    "allowedCountries" TEXT,
    "allowedCities" TEXT,
    "minimumOrderAmount" DOUBLE PRECISION,
    "maximumOrders" INTEGER,
    "publishedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FlashSaleCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlashSaleItem" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "skuId" TEXT,
    "originalPrice" DOUBLE PRECISION NOT NULL,
    "flashSalePrice" DOUBLE PRECISION NOT NULL,
    "discountType" "FlashSaleDiscountType" NOT NULL DEFAULT 'PERCENTAGE',
    "discountValue" DOUBLE PRECISION NOT NULL,
    "maximumDiscount" DOUBLE PRECISION,
    "allocatedStock" INTEGER NOT NULL,
    "reservedStock" INTEGER NOT NULL DEFAULT 0,
    "soldStock" INTEGER NOT NULL DEFAULT 0,
    "remainingStock" INTEGER NOT NULL DEFAULT 0,
    "perCustomerLimit" INTEGER NOT NULL DEFAULT 1,
    "minimumPurchaseQuantity" INTEGER NOT NULL DEFAULT 1,
    "maximumPurchaseQuantity" INTEGER,
    "status" "FlashSaleItemStatus" NOT NULL DEFAULT 'ACTIVE',
    "sellerProposedPrice" DOUBLE PRECISION,
    "sellerProposedStock" INTEGER,
    "submittedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FlashSaleItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlashSaleSellerSubmission" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "proposedPrice" DOUBLE PRECISION NOT NULL,
    "proposedStock" INTEGER NOT NULL,
    "proposedPurchaseLimit" INTEGER NOT NULL DEFAULT 1,
    "notes" TEXT,
    "status" "FlashSaleSubmissionStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "rejectionReason" TEXT,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FlashSaleSellerSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlashSaleReservation" (
    "id" TEXT NOT NULL,
    "flashSaleItemId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "cartId" TEXT,
    "checkoutId" TEXT,
    "orderId" TEXT,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DOUBLE PRECISION NOT NULL,
    "totalAmount" DOUBLE PRECISION NOT NULL,
    "status" "FlashSaleReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "idempotencyKey" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FlashSaleReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Banner" (
    "id" TEXT NOT NULL,
    "titleAr" TEXT,
    "titleEn" TEXT,
    "imageUrl" TEXT NOT NULL,
    "targetType" TEXT,
    "targetId" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Banner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Wishlist" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Wishlist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WishlistItem" (
    "id" TEXT NOT NULL,
    "wishlistId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "addedPrice" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "currentPrice" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "priceCurrency" TEXT NOT NULL DEFAULT 'SAR',
    "priceDropAlertEnabled" BOOLEAN NOT NULL DEFAULT true,
    "backInStockAlertEnabled" BOOLEAN NOT NULL DEFAULT true,
    "lastNotifiedPrice" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WishlistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WishlistAlert" (
    "id" TEXT NOT NULL,
    "wishlistItemId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "alertType" "WishlistAlertType" NOT NULL,
    "oldPrice" DOUBLE PRECISION,
    "newPrice" DOUBLE PRECISION,
    "currency" TEXT NOT NULL DEFAULT 'SAR',
    "threshold" DOUBLE PRECISION,
    "status" "WishlistAlertStatus" NOT NULL DEFAULT 'PENDING',
    "triggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WishlistAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductReview" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerOrderId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "title" TEXT,
    "body" TEXT,
    "locale" TEXT DEFAULT 'ar',
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "verifiedPurchase" BOOLEAN NOT NULL DEFAULT false,
    "helpfulCount" INTEGER NOT NULL DEFAULT 0,
    "reportCount" INTEGER NOT NULL DEFAULT 0,
    "sellerResponseExists" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "ProductReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewMedia" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "mediaType" "ReviewMediaType" NOT NULL,
    "storageKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "thumbnailKey" TEXT,
    "thumbnailUrl" TEXT,
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL DEFAULT 0,
    "width" INTEGER,
    "height" INTEGER,
    "durationSeconds" DOUBLE PRECISION,
    "processingStatus" "ReviewMediaProcessingStatus" NOT NULL DEFAULT 'READY',
    "moderationStatus" "ReviewMediaModerationStatus" NOT NULL DEFAULT 'APPROVED',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewMedia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewSellerResponse" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "ReviewSellerResponseStatus" NOT NULL DEFAULT 'PUBLISHED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewSellerResponse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewHelpfulVote" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vote" "ReviewHelpfulVoteType" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewHelpfulVote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewReport" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "reason" "ReviewReportReason" NOT NULL,
    "description" TEXT,
    "status" "ReviewReportStatus" NOT NULL DEFAULT 'PENDING',
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "adminNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewModerationHistory" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT,
    "sellerResponseId" TEXT,
    "adminUserId" TEXT,
    "previousStatus" TEXT,
    "newStatus" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewModerationHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductRatingSummary" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "averageRating" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "ratingCount" INTEGER NOT NULL DEFAULT 0,
    "oneStarCount" INTEGER NOT NULL DEFAULT 0,
    "twoStarCount" INTEGER NOT NULL DEFAULT 0,
    "threeStarCount" INTEGER NOT NULL DEFAULT 0,
    "fourStarCount" INTEGER NOT NULL DEFAULT 0,
    "fiveStarCount" INTEGER NOT NULL DEFAULT 0,
    "reviewCount" INTEGER NOT NULL DEFAULT 0,
    "photoReviewCount" INTEGER NOT NULL DEFAULT 0,
    "videoReviewCount" INTEGER NOT NULL DEFAULT 0,
    "verifiedReviewCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductRatingSummary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL,
    "title" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "type" TEXT NOT NULL DEFAULT 'DIRECT_CUSTOMER_SELLER',
    "lastMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationMember" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "muted" BOOLEAN NOT NULL DEFAULT false,
    "blocked" BOOLEAN NOT NULL DEFAULT false,
    "lastReadAt" TIMESTAMP(3),

    CONSTRAINT "ConversationMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'text',
    "text" TEXT NOT NULL,
    "attachmentUrl" TEXT,
    "metadata" TEXT,
    "clientMessageId" TEXT,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "isInternal" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageReport" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "reportedBy" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "MessageReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recipientType" TEXT DEFAULT 'CUSTOMER',
    "category" TEXT DEFAULT 'SYSTEM',
    "priority" TEXT DEFAULT 'NORMAL',
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "bodyAr" TEXT NOT NULL,
    "bodyEn" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL DEFAULT 'SYSTEM',
    "imageUrl" TEXT,
    "data" TEXT,
    "deepLink" TEXT,
    "entityType" TEXT,
    "entityId" TEXT,
    "channels" TEXT,
    "status" TEXT DEFAULT 'SENT',
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "scheduledAt" TIMESTAMP(3),
    "templateId" TEXT,
    "eventId" TEXT,
    "idempotencyKey" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationDevice" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "appType" TEXT NOT NULL DEFAULT 'CUSTOMER',
    "deviceToken" TEXT NOT NULL,
    "pushProvider" TEXT NOT NULL DEFAULT 'FCM',
    "browserInfo" TEXT,
    "appVersion" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Riyadh',
    "permissionStatus" TEXT NOT NULL DEFAULT 'GRANTED',
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastTokenRefreshAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "pushEnabled" BOOLEAN NOT NULL DEFAULT true,
    "emailEnabled" BOOLEAN NOT NULL DEFAULT true,
    "smsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "inAppEnabled" BOOLEAN NOT NULL DEFAULT true,
    "quietHoursEnabled" BOOLEAN NOT NULL DEFAULT false,
    "quietHoursStart" TEXT DEFAULT '22:00',
    "quietHoursEnd" TEXT DEFAULT '08:00',
    "timezone" TEXT DEFAULT 'Asia/Riyadh',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationTemplate" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "bodyAr" TEXT NOT NULL,
    "bodyEn" TEXT NOT NULL,
    "defaultPriority" TEXT NOT NULL DEFAULT 'NORMAL',
    "channels" TEXT NOT NULL DEFAULT '["PUSH","IN_APP"]',
    "deepLinkPattern" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
    "variables" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationTemplateVersion" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "bodyAr" TEXT NOT NULL,
    "bodyEn" TEXT NOT NULL,
    "channels" TEXT NOT NULL,
    "deepLinkPattern" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
    "changeNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationTemplateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationDelivery" (
    "id" TEXT NOT NULL,
    "notificationId" TEXT,
    "recipientId" TEXT NOT NULL,
    "deviceId" TEXT,
    "channel" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "clickedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationAuditLog" (
    "id" TEXT NOT NULL,
    "adminId" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT,
    "details" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "fcmToken" TEXT NOT NULL,
    "device" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BroadcastCampaign" (
    "id" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "bodyAr" TEXT NOT NULL,
    "bodyEn" TEXT NOT NULL,
    "target" TEXT NOT NULL DEFAULT 'ALL',
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "scheduledAt" TIMESTAMP(3),
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BroadcastCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerBalance" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "availableBalance" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "pendingBalance" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "withdrawnBalance" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "outstandingCommission" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerTransaction" (
    "id" TEXT NOT NULL,
    "sellerBalanceId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "type" "TransactionType" NOT NULL,
    "referenceId" TEXT,
    "idempotencyKey" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SellerTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Withdrawal" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "bankName" TEXT,
    "iban" TEXT,
    "accountName" TEXT,
    "walletProvider" TEXT,
    "walletNumberMasked" TEXT,
    "walletNumberFull" TEXT,
    "holderName" TEXT,
    "savedWalletId" TEXT,
    "status" "WithdrawalStatus" NOT NULL DEFAULT 'PENDING',
    "adminNote" TEXT,
    "rejectionReason" TEXT,
    "proofImageUrl" TEXT,
    "externalRef" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Withdrawal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletDeposit" (
    "id" TEXT NOT NULL,
    "userType" "UserRoleType" NOT NULL,
    "userId" TEXT NOT NULL,
    "sellerId" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "approvedAmount" DOUBLE PRECISION,
    "outstandingBefore" DOUBLE PRECISION,
    "outstandingAfter" DOUBLE PRECISION,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "walletProvider" TEXT NOT NULL,
    "transferReference" TEXT NOT NULL,
    "senderName" TEXT,
    "senderPhone" TEXT,
    "proofImageUrl" TEXT NOT NULL,
    "status" "DepositStatus" NOT NULL DEFAULT 'PENDING',
    "adminNote" TEXT,
    "rejectionReason" TEXT,
    "reviewedByAdminId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalletDeposit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerOutstanding" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL DEFAULT 'ORDER_COMMISSION',
    "sourceReference" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "paidAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "remainingAmount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "status" "OutstandingStatus" NOT NULL DEFAULT 'OPEN',
    "warningLevel" TEXT NOT NULL DEFAULT 'NORMAL',
    "dueAt" TIMESTAMP(3),
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerOutstanding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodFinancialObligation" (
    "id" TEXT NOT NULL,
    "obligationNumber" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "sellerOrderId" TEXT,
    "orderId" TEXT,
    "orderNumber" TEXT NOT NULL,
    "obligationAmount" DOUBLE PRECISION NOT NULL,
    "walletDeduction" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "remainingObligation" DOUBLE PRECISION NOT NULL,
    "verifiedPaymentAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "outstandingAmount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "status" "CodObligationStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "walletTransactionId" TEXT,
    "depositId" TEXT,
    "outstandingId" TEXT,
    "paymentMethod" TEXT,
    "paymentReference" TEXT,
    "proofImageUrl" TEXT,
    "rejectionReason" TEXT,
    "adminNote" TEXT,
    "verifiedByAdminId" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),
    "reversedAt" TIMESTAMP(3),
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodFinancialObligation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerRiskProfile" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "riskTier" "SellerRiskTier" NOT NULL DEFAULT 'NORMAL',
    "riskScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "reservePercentage" DOUBLE PRECISION NOT NULL DEFAULT 0.10,
    "reserveHoldingDays" INTEGER NOT NULL DEFAULT 30,
    "maxReservePercentage" DOUBLE PRECISION NOT NULL DEFAULT 0.30,
    "maxExposureLimit" DOUBLE PRECISION NOT NULL DEFAULT 50000.0,
    "totalReservedBalance" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "totalUnsecuredExposure" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "totalDebtRecovered" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "newOrdersPaused" BOOLEAN NOT NULL DEFAULT false,
    "withdrawalsRestricted" BOOLEAN NOT NULL DEFAULT false,
    "lastEvaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "evaluationNotes" TEXT,
    "policyVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerRiskProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerReserveAllocation" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "settlementId" TEXT,
    "originatingSellerOrderId" TEXT,
    "idempotencyKey" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "reservePercentage" DOUBLE PRECISION NOT NULL DEFAULT 0.10,
    "riskTier" TEXT NOT NULL DEFAULT 'NORMAL',
    "holdingDays" INTEGER NOT NULL DEFAULT 30,
    "releaseEligibleAt" TIMESTAMP(3) NOT NULL,
    "status" "ReserveStatus" NOT NULL DEFAULT 'RESERVED',
    "reason" TEXT,
    "releasedAt" TIMESTAMP(3),
    "releasedByAdminId" TEXT,
    "appliedToDebtAt" TIMESTAMP(3),
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerReserveAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DebtRecoveryAllocation" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "settlementId" TEXT,
    "depositId" TEXT,
    "outstandingId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "recoveredFrom" TEXT NOT NULL,
    "transactionRef" TEXT,
    "idempotencyKey" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DebtRecoveryAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialRestriction" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "restrictionType" "RestrictionType" NOT NULL,
    "reasonCode" "RestrictionReasonCode" NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "triggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    "releasedByAdminId" TEXT,
    "releaseReason" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancialRestriction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReconciliationRun" (
    "id" TEXT NOT NULL,
    "runNumber" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "totalSellersChecked" INTEGER NOT NULL DEFAULT 0,
    "totalDiscrepancies" INTEGER NOT NULL DEFAULT 0,
    "totalExposure" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "totalReserves" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "totalDebt" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "summary" TEXT,

    CONSTRAINT "ReconciliationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReconciliationException" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "sellerId" TEXT,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "expectedAmount" DOUBLE PRECISION,
    "actualAmount" DOUBLE PRECISION,
    "discrepancy" DOUBLE PRECISION,
    "description" TEXT NOT NULL,
    "resolvedByAdminId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReconciliationException_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerSavedWallet" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "walletNumberMasked" TEXT NOT NULL,
    "walletNumberFull" TEXT,
    "holderName" TEXT,
    "isVerified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerSavedWallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Commission" (
    "id" TEXT NOT NULL,
    "sellerOrderId" TEXT NOT NULL,
    "rate" DOUBLE PRECISION NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Commission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dispute" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "DisputeStatus" NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "decision" TEXT,
    "refundAmount" DOUBLE PRECISION,
    "adminNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Dispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "details" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SystemSetting" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'string',
    "group" TEXT NOT NULL DEFAULT 'general',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LauncherIconConfig" (
    "id" TEXT NOT NULL,
    "applicationType" "AppTypeEnum" NOT NULL,
    "platform" "AppPlatformEnum" NOT NULL,
    "defaultIconId" TEXT NOT NULL DEFAULT 'default',
    "defaultIconUrl" TEXT NOT NULL,
    "seasonalIconId" TEXT,
    "seasonalIconUrl" TEXT,
    "seasonalEnabled" BOOLEAN NOT NULL DEFAULT false,
    "campaignName" TEXT,
    "campaignDeepLink" TEXT,
    "campaignStartAt" TIMESTAMP(3),
    "campaignEndAt" TIMESTAMP(3),
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Aden',
    "publishedVersion" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "LauncherIconConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SocialFollow" (
    "id" TEXT NOT NULL,
    "followerUserId" TEXT NOT NULL,
    "followedUserId" TEXT NOT NULL,
    "relationshipType" "FollowRelationshipType" NOT NULL,
    "status" "FollowStatus" NOT NULL DEFAULT 'FOLLOWING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SocialFollow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowCounter" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "relationshipType" "FollowRelationshipType" NOT NULL,
    "followerCount" INTEGER NOT NULL DEFAULT 0,
    "followingCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FollowCounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserFollowPrivacy" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "whoCanFollow" "FollowPrivacy" NOT NULL DEFAULT 'PUBLIC',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserFollowPrivacy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserBlock" (
    "id" TEXT NOT NULL,
    "blockerUserId" TEXT NOT NULL,
    "blockedUserId" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoreEnhancement" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "bannerDesktop" TEXT,
    "bannerTablet" TEXT,
    "bannerMobile" TEXT,
    "bannerTitleAr" TEXT,
    "bannerTitleEn" TEXT,
    "bannerSubtitleAr" TEXT,
    "bannerSubtitleEn" TEXT,
    "bannerCtaTextAr" TEXT,
    "bannerCtaTextEn" TEXT,
    "bannerCtaUrl" TEXT,
    "logoOriginal" TEXT,
    "logoThumbnail" TEXT,
    "logoSmall" TEXT,
    "logoMedium" TEXT,
    "followerCount" INTEGER NOT NULL DEFAULT 0,
    "followingCount" INTEGER NOT NULL DEFAULT 0,
    "joinedDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "responseRate" DOUBLE PRECISION,
    "responseTimeMinutes" INTEGER,
    "totalSoldCount" INTEGER NOT NULL DEFAULT 0,
    "newFollowersToday" INTEGER NOT NULL DEFAULT 0,
    "newFollowersWeek" INTEGER NOT NULL DEFAULT 0,
    "newFollowersMonth" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreEnhancement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "campaignType" "CampaignType" NOT NULL DEFAULT 'GENERAL',
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "ownerType" TEXT NOT NULL DEFAULT 'ADMIN',
    "ownerId" TEXT,
    "budget" DOUBLE PRECISION DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Aden',
    "targetingEnabled" BOOLEAN NOT NULL DEFAULT false,
    "analyticsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "heroAsset" TEXT,
    "mobileAsset" TEXT,
    "tabletAsset" TEXT,
    "desktopAsset" TEXT,
    "landingPageConfig" JSONB DEFAULT '{}',
    "eligibilityRules" JSONB DEFAULT '{}',
    "nameAr" TEXT,
    "nameEn" TEXT,
    "code" TEXT,
    "targetingMode" TEXT NOT NULL DEFAULT 'ALL_ELIGIBLE_PRODUCTS',
    "badgeEnabled" BOOLEAN NOT NULL DEFAULT false,
    "badgePosition" TEXT NOT NULL DEFAULT 'BOTTOM_LEFT',
    "badgeDisplayMode" TEXT NOT NULL DEFAULT 'PRIMARY_BADGE',
    "badgeClickable" BOOLEAN NOT NULL DEFAULT true,
    "landingPageUri" TEXT,
    "badgeAssetVersion" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignBadgeAsset" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'UNIVERSAL',
    "assetUrl" TEXT NOT NULL,
    "thumbnailUrl" TEXT,
    "mobileUrl" TEXT,
    "tabletUrl" TEXT,
    "webUrl" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "mimeType" TEXT,
    "fileSize" INTEGER,
    "assetVersion" TEXT NOT NULL DEFAULT 'v1',
    "altText" TEXT,
    "altTextAr" TEXT,
    "altTextEn" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignBadgeAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BannerPlacement" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "pageType" "PlacementPageType" NOT NULL DEFAULT 'HOME',
    "slotType" "PlacementSlotType" NOT NULL DEFAULT 'CAROUSEL',
    "maxItems" INTEGER NOT NULL DEFAULT 5,
    "carouselEnabled" BOOLEAN NOT NULL DEFAULT true,
    "autoplayEnabled" BOOLEAN NOT NULL DEFAULT true,
    "autoplayInterval" INTEGER NOT NULL DEFAULT 4000,
    "desktopEnabled" BOOLEAN NOT NULL DEFAULT true,
    "tabletEnabled" BOOLEAN NOT NULL DEFAULT true,
    "mobileEnabled" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BannerPlacement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeepLink" (
    "id" TEXT NOT NULL,
    "type" "DeepLinkType" NOT NULL DEFAULT 'PRODUCT',
    "targetId" TEXT,
    "path" TEXT NOT NULL,
    "queryParameters" JSONB DEFAULT '{}',
    "metadata" JSONB DEFAULT '{}',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeepLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromotionalBanner" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT,
    "subtitle" TEXT,
    "description" TEXT,
    "desktopImageUrl" TEXT,
    "tabletImageUrl" TEXT,
    "mobileImageUrl" TEXT NOT NULL,
    "thumbnailUrl" TEXT,
    "altText" TEXT,
    "placementId" TEXT NOT NULL,
    "bannerType" "BannerType" NOT NULL DEFAULT 'CAROUSEL',
    "status" "BannerStatus" NOT NULL DEFAULT 'DRAFT',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "targetingEnabled" BOOLEAN NOT NULL DEFAULT false,
    "deepLinkId" TEXT,
    "ctaText" TEXT,
    "ctaType" "BannerCtaType" NOT NULL DEFAULT 'SHOP_NOW',
    "backgroundColor" TEXT DEFAULT '#FFFFFF',
    "textColor" TEXT DEFAULT '#000000',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "impressionCount" INTEGER NOT NULL DEFAULT 0,
    "clickCount" INTEGER NOT NULL DEFAULT 0,
    "conversionCount" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PromotionalBanner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BannerTranslation" (
    "id" TEXT NOT NULL,
    "bannerId" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "title" TEXT,
    "subtitle" TEXT,
    "description" TEXT,
    "ctaText" TEXT,
    "imageUrl" TEXT,
    "altText" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BannerTranslation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignTargetingRule" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT,
    "bannerId" TEXT,
    "ruleGroup" TEXT NOT NULL DEFAULT 'ALL',
    "ruleType" TEXT NOT NULL,
    "operator" TEXT NOT NULL DEFAULT 'EQUALS',
    "value" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignTargetingRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignAudienceSegment" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "segmentType" TEXT NOT NULL DEFAULT 'ALL_USERS',
    "rules" JSONB DEFAULT '[]',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignAudienceSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignSchedule" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "scheduleType" TEXT NOT NULL DEFAULT 'ONCE',
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "startTimeOfDay" TEXT DEFAULT '00:00',
    "endTimeOfDay" TEXT DEFAULT '23:59',
    "daysOfWeek" TEXT DEFAULT '[]',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Aden',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BannerAnalyticsEvent" (
    "id" TEXT NOT NULL,
    "bannerId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "placementId" TEXT NOT NULL,
    "eventType" "BannerAnalyticsEventType" NOT NULL,
    "customerId" TEXT,
    "sessionId" TEXT,
    "anonymousId" TEXT,
    "platform" TEXT DEFAULT 'MOBILE',
    "deviceType" TEXT,
    "locale" TEXT DEFAULT 'ar',
    "ipAddress" TEXT,
    "metadata" JSONB DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BannerAnalyticsEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignAttribution" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "bannerId" TEXT NOT NULL,
    "placementId" TEXT NOT NULL,
    "customerId" TEXT,
    "sessionId" TEXT,
    "orderId" TEXT,
    "touchpointType" TEXT NOT NULL DEFAULT 'CLICK',
    "revenue" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "attributionWindowDays" INTEGER NOT NULL DEFAULT 7,
    "convertedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignAttribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BannerFrequencyCap" (
    "id" TEXT NOT NULL,
    "bannerId" TEXT,
    "campaignId" TEXT,
    "maxImpressionsPerDay" INTEGER NOT NULL DEFAULT 3,
    "maxImpressionsPerSession" INTEGER NOT NULL DEFAULT 2,
    "cooldownMinutes" INTEGER NOT NULL DEFAULT 60,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BannerFrequencyCap_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignVariant" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "bannerId" TEXT NOT NULL,
    "variantName" TEXT NOT NULL DEFAULT 'A',
    "trafficAllocation" INTEGER NOT NULL DEFAULT 50,
    "isControl" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignProduct" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "status" "CampaignProductStatus" NOT NULL DEFAULT 'SUBMITTED',
    "originalPrice" DOUBLE PRECISION NOT NULL,
    "campaignPrice" DOUBLE PRECISION NOT NULL,
    "discountPercent" DOUBLE PRECISION NOT NULL,
    "campaignStock" INTEGER NOT NULL DEFAULT 0,
    "reservedStock" INTEGER NOT NULL DEFAULT 0,
    "soldStock" INTEGER NOT NULL DEFAULT 0,
    "purchaseLimit" INTEGER NOT NULL DEFAULT 1,
    "adminNote" TEXT,
    "rejectionReason" TEXT,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignSeller" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'APPROVED',
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignSeller_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerPromotionPackage" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "description" TEXT,
    "descriptionAr" TEXT,
    "placementKey" TEXT NOT NULL,
    "promotionType" "SellerPromotionType" NOT NULL DEFAULT 'PRODUCT',
    "status" "SellerPackageStatus" NOT NULL DEFAULT 'ACTIVE',
    "price" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "durationDays" INTEGER NOT NULL DEFAULT 7,
    "impressionLimit" INTEGER,
    "clickLimit" INTEGER,
    "dailyImpressionLimit" INTEGER,
    "requiresAdminApproval" BOOLEAN NOT NULL DEFAULT true,
    "allowsCategoryTarget" BOOLEAN NOT NULL DEFAULT false,
    "allowsGeoTarget" BOOLEAN NOT NULL DEFAULT false,
    "allowsCustomCreative" BOOLEAN NOT NULL DEFAULT false,
    "maxConcurrent" INTEGER NOT NULL DEFAULT 1,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerPromotionPackage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerPromotion" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "promotionType" "SellerPromotionType" NOT NULL DEFAULT 'PRODUCT',
    "status" "SellerPromotionStatus" NOT NULL DEFAULT 'DRAFT',
    "placementKey" TEXT NOT NULL,
    "totalBudget" DOUBLE PRECISION NOT NULL,
    "spentAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "remainingBudget" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "mobileImageUrl" TEXT,
    "tabletImageUrl" TEXT,
    "desktopImageUrl" TEXT,
    "customCreativeEnabled" BOOLEAN NOT NULL DEFAULT false,
    "deepLinkType" TEXT,
    "deepLinkTargetId" TEXT,
    "deepLinkPath" TEXT,
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "impressionCount" INTEGER NOT NULL DEFAULT 0,
    "clickCount" INTEGER NOT NULL DEFAULT 0,
    "conversionCount" INTEGER NOT NULL DEFAULT 0,
    "orderCount" INTEGER NOT NULL DEFAULT 0,
    "revenue" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "adminNote" TEXT,
    "rejectionReason" TEXT,
    "submittedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "pausedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerPromotion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerPromotionItem" (
    "id" TEXT NOT NULL,
    "promotionId" TEXT NOT NULL,
    "productId" TEXT,
    "storeId" TEXT,
    "collectionTag" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SellerPromotionItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerPromotionPayment" (
    "id" TEXT NOT NULL,
    "promotionId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "sellerBalanceId" TEXT,
    "transactionRef" TEXT,
    "paymentType" TEXT NOT NULL DEFAULT 'CHARGE',
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "idempotencyKey" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SellerPromotionPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromotionDailyStats" (
    "id" TEXT NOT NULL,
    "promotionId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "addToCarts" INTEGER NOT NULL DEFAULT 0,
    "orders" INTEGER NOT NULL DEFAULT 0,
    "revenue" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "spend" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "ctr" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "conversionRate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "roas" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PromotionDailyStats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsoredProductServing" (
    "id" TEXT NOT NULL,
    "promotionId" TEXT NOT NULL,
    "productId" TEXT,
    "storeId" TEXT,
    "customerId" TEXT,
    "sessionId" TEXT,
    "anonymousId" TEXT,
    "platform" TEXT DEFAULT 'MOBILE',
    "deviceType" TEXT,
    "eventType" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SponsoredProductServing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchHistory" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SearchHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchQueryLog" (
    "id" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "normalizedQuery" TEXT NOT NULL,
    "userId" TEXT,
    "resultCount" INTEGER NOT NULL DEFAULT 0,
    "isVisual" BOOLEAN NOT NULL DEFAULT false,
    "hasResults" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SearchQueryLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundReason" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "requiresDescription" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RefundReason_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundPolicyConfig" (
    "id" TEXT NOT NULL,
    "refundWindowDays" INTEGER NOT NULL DEFAULT 14,
    "refundWindowEnabled" BOOLEAN NOT NULL DEFAULT true,
    "allowPartialRefund" BOOLEAN NOT NULL DEFAULT true,
    "allowFullRefund" BOOLEAN NOT NULL DEFAULT true,
    "allowShippingRefund" BOOLEAN NOT NULL DEFAULT false,
    "allowSellerDecision" BOOLEAN NOT NULL DEFAULT true,
    "allowCustomerDispute" BOOLEAN NOT NULL DEFAULT true,
    "adminEscalationEnabled" BOOLEAN NOT NULL DEFAULT true,
    "manualWalletRefundEnabled" BOOLEAN NOT NULL DEFAULT true,
    "dualApprovalEnabled" BOOLEAN NOT NULL DEFAULT false,
    "dualApprovalThresholdYER" DOUBLE PRECISION NOT NULL DEFAULT 50000.0,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundPolicyConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundRequest" (
    "id" TEXT NOT NULL,
    "refundNumber" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerOrderId" TEXT,
    "customerId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'SUBMITTED',
    "reasonId" TEXT,
    "reasonText" TEXT NOT NULL,
    "description" TEXT,
    "requestedAmount" DOUBLE PRECISION NOT NULL,
    "approvedAmount" DOUBLE PRECISION,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "refundMethod" "RefundMethod",
    "destination" "RefundDestination" DEFAULT 'CUSTOMER_WALLET',
    "customerNote" TEXT,
    "sellerResponse" TEXT,
    "sellerRejectionReason" TEXT,
    "adminDecision" TEXT,
    "adminDecisionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "RefundRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerRefundDecision" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,

    CONSTRAINT "SellerRefundDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerRefundDecision" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerRefundDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundExecutionLock" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "destination" "RefundDestination" NOT NULL,
    "lockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'LOCKED',

    CONSTRAINT "RefundExecutionLock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundAdjustment" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "originalRequestedAmount" DOUBLE PRECISION NOT NULL,
    "approvedAmount" DOUBLE PRECISION NOT NULL,
    "difference" DOUBLE PRECISION NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSavedWallet" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "walletNumberMasked" TEXT NOT NULL,
    "walletNumberFull" TEXT,
    "holderName" TEXT,
    "isVerified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerSavedWallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerWalletWithdrawal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "savedWalletId" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "walletProvider" TEXT NOT NULL,
    "walletNumberMasked" TEXT NOT NULL,
    "walletNumberFull" TEXT NOT NULL,
    "holderName" TEXT,
    "adminNote" TEXT,
    "rejectionReason" TEXT,
    "proofImageUrl" TEXT,
    "externalRef" TEXT,
    "assignedAdminId" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerWalletWithdrawal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "availableBalance" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "pendingBalance" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalletAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletLedgerEntry" (
    "id" TEXT NOT NULL,
    "walletAccountId" TEXT NOT NULL,
    "type" "WalletTxType" NOT NULL,
    "direction" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "balanceBefore" DOUBLE PRECISION NOT NULL,
    "balanceAfter" DOUBLE PRECISION NOT NULL,
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT,
    "status" "WalletTxStatus" NOT NULL DEFAULT 'COMPLETED',
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT,

    CONSTRAINT "WalletLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletTransaction" (
    "id" TEXT NOT NULL,
    "walletAccountId" TEXT NOT NULL,
    "refundId" TEXT,
    "type" "WalletTxType" NOT NULL,
    "status" "WalletTxStatus" NOT NULL DEFAULT 'PENDING',
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "referenceNumber" TEXT NOT NULL,
    "externalReference" TEXT,
    "description" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "WalletTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ManualWalletTransferRequest" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "walletProvider" TEXT NOT NULL,
    "walletNumberMasked" TEXT NOT NULL,
    "walletNumberEncrypted" TEXT,
    "holderName" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "status" "ManualTransferStatus" NOT NULL DEFAULT 'REQUESTED',
    "externalTransactionReference" TEXT,
    "adminNote" TEXT,
    "rejectionReason" TEXT,
    "assignedAdminId" TEXT,
    "verifiedByAdminId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ManualWalletTransferRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransferProof" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "fileType" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL DEFAULT 0,
    "uploadedBy" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TransferProof_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundRequestItem" (
    "id" TEXT NOT NULL,
    "refundRequestId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "quantity" INTEGER NOT NULL,
    "requestedAmount" DOUBLE PRECISION NOT NULL,
    "approvedAmount" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundRequestItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundEvidence" (
    "id" TEXT NOT NULL,
    "refundRequestId" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "uploadedByRole" "RefundActorType" NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "fileType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL DEFAULT 0,
    "mimeType" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundStatusHistory" (
    "id" TEXT NOT NULL,
    "refundRequestId" TEXT NOT NULL,
    "fromStatus" "RefundStatus",
    "toStatus" "RefundStatus" NOT NULL,
    "changedBy" TEXT NOT NULL,
    "actorType" "RefundActorType" NOT NULL,
    "reason" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundStatusHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundMessage" (
    "id" TEXT NOT NULL,
    "refundRequestId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "senderRole" "RefundActorType" NOT NULL,
    "message" TEXT NOT NULL,
    "isPrivateAdminNote" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialTransaction" (
    "id" TEXT NOT NULL,
    "transactionNumber" TEXT NOT NULL,
    "type" "FinancialTransactionType" NOT NULL,
    "orderId" TEXT,
    "refundRequestId" TEXT,
    "sellerId" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "direction" TEXT NOT NULL,
    "referenceId" TEXT,
    "description" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinancialTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundSnapshot" (
    "id" TEXT NOT NULL,
    "refundRequestId" TEXT NOT NULL,
    "originalOrderAmount" DOUBLE PRECISION NOT NULL,
    "originalPaidAmount" DOUBLE PRECISION NOT NULL,
    "requestedAmount" DOUBLE PRECISION NOT NULL,
    "approvedAmount" DOUBLE PRECISION NOT NULL,
    "commissionAmount" DOUBLE PRECISION NOT NULL,
    "commissionReversal" DOUBLE PRECISION NOT NULL,
    "sellerAdjustment" DOUBLE PRECISION NOT NULL,
    "refundMethod" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "pricingVersion" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecommendationEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "sessionId" TEXT NOT NULL,
    "eventType" "RecommendationEventType" NOT NULL,
    "productId" TEXT,
    "categoryId" TEXT,
    "sellerId" TEXT,
    "searchQuery" TEXT,
    "orderId" TEXT,
    "platform" TEXT DEFAULT 'flutter_customer',
    "appVersion" TEXT,
    "metadata" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecommendationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserRecommendationProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "sessionId" TEXT,
    "favoriteCategories" TEXT,
    "favoriteSellers" TEXT,
    "preferredPriceMin" DOUBLE PRECISION DEFAULT 0.0,
    "preferredPriceMax" DOUBLE PRECISION DEFAULT 1000000.0,
    "frequentlyViewedBrands" TEXT,
    "frequentlyPurchasedCategories" TEXT,
    "recentSearches" TEXT,
    "recentProductIds" TEXT,
    "engagementFrequency" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "totalInteractions" INTEGER NOT NULL DEFAULT 0,
    "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserRecommendationProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductFeature" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "subcategoryId" TEXT,
    "sellerId" TEXT NOT NULL,
    "brandId" TEXT,
    "price" DOUBLE PRECISION NOT NULL,
    "discount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "rating" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "reviewCount" INTEGER NOT NULL DEFAULT 0,
    "soldCount" INTEGER NOT NULL DEFAULT 0,
    "stock" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isCampaign" BOOLEAN NOT NULL DEFAULT false,
    "isFlashSale" BOOLEAN NOT NULL DEFAULT false,
    "isMegaCampaign" BOOLEAN NOT NULL DEFAULT false,
    "bayesianRating" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "popularityScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "trendingScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "freshnessScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "qualityScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "tags" TEXT,
    "attributes" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductFeature_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductSimilarity" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "similarProductId" TEXT NOT NULL,
    "similarityScore" DOUBLE PRECISION NOT NULL,
    "categoryScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "brandScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "priceScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "textScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductSimilarity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductAssociation" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "relatedProductId" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "purchaseCount" INTEGER NOT NULL DEFAULT 1,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "lift" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductAssociation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecommendationCache" (
    "id" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "cacheType" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecommendationCache_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecommendationModel" (
    "id" TEXT NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "artifactPath" TEXT,
    "parameters" TEXT,
    "metrics" TEXT,
    "trainingDataRange" TEXT,
    "trainedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isProduction" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "RecommendationModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecommendationExperiment" (
    "id" TEXT NOT NULL,
    "experimentName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "controlModelVersion" TEXT NOT NULL,
    "variantModelVersion" TEXT NOT NULL,
    "trafficSplit" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "startDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endDate" TIMESTAMP(3),
    "metadata" TEXT,

    CONSTRAINT "RecommendationExperiment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecommendationMetric" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "modelVersion" TEXT,
    "experimentId" TEXT,
    "variant" TEXT,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "cartAdditions" INTEGER NOT NULL DEFAULT 0,
    "purchases" INTEGER NOT NULL DEFAULT 0,
    "revenue" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "ctr" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "conversionRate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "coverage" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "coldStartPercentage" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "fallbackPercentage" DOUBLE PRECISION NOT NULL DEFAULT 0.0,

    CONSTRAINT "RecommendationMetric_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportConversation" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "requesterType" "SupportRequesterType" NOT NULL DEFAULT 'CUSTOMER',
    "requesterId" TEXT NOT NULL,
    "assignedAgentId" TEXT,
    "departmentId" TEXT,
    "categoryId" TEXT,
    "priority" "SupportPriority" NOT NULL DEFAULT 'NORMAL',
    "status" "SupportConversationStatus" NOT NULL DEFAULT 'OPEN',
    "subject" TEXT NOT NULL,
    "lastMessageId" TEXT,
    "lastMessageAt" TIMESTAMP(3),
    "unreadCustomerCount" INTEGER NOT NULL DEFAULT 0,
    "unreadSellerCount" INTEGER NOT NULL DEFAULT 0,
    "unreadAgentCount" INTEGER NOT NULL DEFAULT 0,
    "firstResponseDueAt" TIMESTAMP(3),
    "resolutionDueAt" TIMESTAMP(3),
    "firstResponseAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "escalatedAt" TIMESTAMP(3),
    "escalatedBy" TEXT,

    CONSTRAINT "SupportConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportTicket" (
    "id" TEXT NOT NULL,
    "ticketNumber" TEXT NOT NULL,
    "supportConversationId" TEXT NOT NULL,
    "requesterType" "SupportRequesterType" NOT NULL DEFAULT 'CUSTOMER',
    "requesterId" TEXT NOT NULL,
    "categoryId" TEXT,
    "subcategoryId" TEXT,
    "subject" TEXT NOT NULL,
    "priority" "SupportPriority" NOT NULL DEFAULT 'NORMAL',
    "status" "SupportConversationStatus" NOT NULL DEFAULT 'OPEN',
    "assignedAgentId" TEXT,
    "departmentId" TEXT,
    "relatedOrderId" TEXT,
    "relatedSellerOrderId" TEXT,
    "relatedProductId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "SupportTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportCategory" (
    "id" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "descriptionAr" TEXT,
    "descriptionEn" TEXT,
    "requesterType" TEXT NOT NULL DEFAULT 'BOTH',
    "icon" TEXT,
    "priority" "SupportPriority" NOT NULL DEFAULT 'NORMAL',
    "departmentId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportDepartment" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "workingHours" TEXT,
    "autoAssignmentEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportDepartment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportAgent" (
    "id" TEXT NOT NULL,
    "adminUserId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "avatar" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "online" BOOLEAN NOT NULL DEFAULT false,
    "maxConcurrentChats" INTEGER NOT NULL DEFAULT 5,
    "currentActiveChats" INTEGER NOT NULL DEFAULT 0,
    "status" "SupportAgentStatus" NOT NULL DEFAULT 'OFFLINE',
    "lastSeenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportAgent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportAgentDepartment" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportAgentDepartment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportConversationTransfer" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "fromAgentId" TEXT,
    "toAgentId" TEXT,
    "fromDepartmentId" TEXT,
    "toDepartmentId" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportConversationTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportQuickReply" (
    "id" TEXT NOT NULL,
    "departmentId" TEXT,
    "title" TEXT NOT NULL,
    "titleAr" TEXT,
    "message" TEXT NOT NULL,
    "messageAr" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportQuickReply_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportFaq" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT,
    "questionAr" TEXT NOT NULL,
    "questionEn" TEXT NOT NULL,
    "answerAr" TEXT NOT NULL,
    "answerEn" TEXT NOT NULL,
    "helpfulCount" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportFaq_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportRating" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "ticketId" TEXT,
    "userId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportRating_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportSlaPolicy" (
    "id" TEXT NOT NULL,
    "priority" "SupportPriority" NOT NULL,
    "firstResponseMinutes" INTEGER NOT NULL DEFAULT 15,
    "resolutionMinutes" INTEGER NOT NULL DEFAULT 120,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportSlaPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardAccount" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "availableCoins" INTEGER NOT NULL DEFAULT 0,
    "pendingCoins" INTEGER NOT NULL DEFAULT 0,
    "expiringSoonCoins" INTEGER NOT NULL DEFAULT 0,
    "lifetimeEarned" INTEGER NOT NULL DEFAULT 0,
    "lifetimeRedeemed" INTEGER NOT NULL DEFAULT 0,
    "lifetimeExpired" INTEGER NOT NULL DEFAULT 0,
    "referralCode" TEXT,
    "currentStreak" INTEGER NOT NULL DEFAULT 0,
    "longestStreak" INTEGER NOT NULL DEFAULT 0,
    "lastCheckInDate" TEXT,
    "lastCheckInAt" TIMESTAMP(3),
    "riskFlag" BOOLEAN NOT NULL DEFAULT false,
    "riskReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RewardAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CoinLot" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "initialCoins" INTEGER NOT NULL,
    "remainingCoins" INTEGER NOT NULL,
    "status" "CoinLotStatus" NOT NULL DEFAULT 'ACTIVE',
    "fundingSource" "RewardFundingSource" NOT NULL DEFAULT 'PLATFORM',
    "sellerId" TEXT,
    "campaignId" TEXT,
    "transactionId" TEXT,
    "earnedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CoinLot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CoinTransaction" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "type" "RewardTxType" NOT NULL,
    "source" "RewardTxSource" NOT NULL,
    "fundingSource" "RewardFundingSource" NOT NULL DEFAULT 'PLATFORM',
    "sellerId" TEXT,
    "campaignId" TEXT,
    "missionId" TEXT,
    "coins" INTEGER NOT NULL,
    "balanceBefore" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "idempotencyKey" TEXT,
    "status" "RewardTxStatus" NOT NULL DEFAULT 'COMPLETED',
    "descriptionAr" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CoinTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CoinReservation" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "orderId" TEXT,
    "coins" INTEGER NOT NULL,
    "discountAmount" DOUBLE PRECISION NOT NULL,
    "conversionRate" DOUBLE PRECISION NOT NULL DEFAULT 100.0,
    "status" "CoinReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "quoteVersion" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CoinReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardRuleConfig" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL DEFAULT 'global_reward_rules',
    "purchaseRewardRate" DOUBLE PRECISION NOT NULL DEFAULT 0.01,
    "minPurchaseForReward" DOUBLE PRECISION NOT NULL DEFAULT 500.0,
    "maxRewardPerOrder" INTEGER NOT NULL DEFAULT 5000,
    "reviewTextReward" INTEGER NOT NULL DEFAULT 20,
    "reviewPhotoReward" INTEGER NOT NULL DEFAULT 50,
    "reviewVideoReward" INTEGER NOT NULL DEFAULT 100,
    "referralReferrerReward" INTEGER NOT NULL DEFAULT 100,
    "referralRefereeReward" INTEGER NOT NULL DEFAULT 50,
    "referralMinOrderAmount" DOUBLE PRECISION NOT NULL DEFAULT 1000.0,
    "redemptionRatio" DOUBLE PRECISION NOT NULL DEFAULT 100.0,
    "maxOrderPercentage" DOUBLE PRECISION NOT NULL DEFAULT 0.20,
    "maxCoinsPerOrder" INTEGER NOT NULL DEFAULT 2000,
    "minCoinsRequired" INTEGER NOT NULL DEFAULT 50,
    "minOrderAmount" DOUBLE PRECISION NOT NULL DEFAULT 200.0,
    "defaultExpirationDays" INTEGER NOT NULL DEFAULT 180,
    "warningDays" INTEGER NOT NULL DEFAULT 7,
    "coinsCoverDelivery" BOOLEAN NOT NULL DEFAULT false,
    "negativeBalanceAllowed" BOOLEAN NOT NULL DEFAULT false,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RewardRuleConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardMission" (
    "id" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "descriptionAr" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL,
    "type" "MissionType" NOT NULL,
    "target" INTEGER NOT NULL DEFAULT 1,
    "rewardCoins" INTEGER NOT NULL,
    "badgeIcon" TEXT,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "status" "MissionStatus" NOT NULL DEFAULT 'ACTIVE',
    "eligibility" TEXT,
    "maxCompletions" INTEGER,
    "currentCompletions" INTEGER NOT NULL DEFAULT 0,
    "perCustomerLimit" INTEGER NOT NULL DEFAULT 1,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RewardMission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerMissionProgress" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "missionId" TEXT NOT NULL,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "target" INTEGER NOT NULL,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "completedAt" TIMESTAMP(3),
    "claimed" BOOLEAN NOT NULL DEFAULT false,
    "claimedAt" TIMESTAMP(3),
    "rewardTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerMissionProgress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyCheckin" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "checkinDate" TEXT NOT NULL,
    "dayIndex" INTEGER NOT NULL,
    "coinsAwarded" INTEGER NOT NULL,
    "streakCount" INTEGER NOT NULL,
    "rewardTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DailyCheckin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyCheckinSchedule" (
    "id" TEXT NOT NULL,
    "dayNumber" INTEGER NOT NULL,
    "rewardCoins" INTEGER NOT NULL,
    "bonusCoins" INTEGER NOT NULL DEFAULT 0,
    "labelAr" TEXT NOT NULL,
    "labelEn" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyCheckinSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReferralRecord" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "refereeId" TEXT NOT NULL,
    "referralCode" TEXT NOT NULL,
    "status" "ReferralRecordStatus" NOT NULL DEFAULT 'REGISTERED',
    "firstOrderId" TEXT,
    "firstOrderAmount" DOUBLE PRECISION,
    "referrerRewardCoins" INTEGER NOT NULL DEFAULT 0,
    "refereeRewardCoins" INTEGER NOT NULL DEFAULT 0,
    "referrerRewardTxId" TEXT,
    "refereeRewardTxId" TEXT,
    "completedAt" TIMESTAMP(3),
    "fraudSuspected" BOOLEAN NOT NULL DEFAULT false,
    "fraudReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferralRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CoinCampaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "slug" TEXT NOT NULL,
    "descriptionAr" TEXT,
    "descriptionEn" TEXT,
    "campaignType" "CoinCampaignType" NOT NULL DEFAULT 'MEGA_CAMPAIGN',
    "fundingSource" "RewardFundingSource" NOT NULL DEFAULT 'PLATFORM',
    "sellerId" TEXT,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "multiplier" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "bonusCoins" INTEGER NOT NULL DEFAULT 0,
    "minOrderAmount" DOUBLE PRECISION,
    "maxRewardPerOrder" INTEGER,
    "allocatedBudget" DOUBLE PRECISION,
    "spentBudget" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "totalCoinsIssued" INTEGER NOT NULL DEFAULT 0,
    "maxParticipants" INTEGER,
    "participantCount" INTEGER NOT NULL DEFAULT 0,
    "eligibleProducts" TEXT,
    "eligibleCategories" TEXT,
    "eligibleSellers" TEXT,
    "status" "CoinCampaignStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CoinCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerRewardBudget" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "allocatedBudget" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "spentBudget" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "remainingBudget" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "maxRewardPerCustomer" INTEGER NOT NULL DEFAULT 500,
    "maxRewardPerOrder" INTEGER NOT NULL DEFAULT 200,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerRewardBudget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardAuditLog" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "targetCustomerId" TEXT,
    "details" TEXT NOT NULL,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RewardAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeatureFlag" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "displayNameAr" TEXT NOT NULL,
    "displayNameEn" TEXT NOT NULL,
    "descriptionAr" TEXT,
    "descriptionEn" TEXT,
    "maintenanceMessageAr" TEXT,
    "maintenanceMessageEn" TEXT,
    "rolloutPercentage" INTEGER NOT NULL DEFAULT 100,
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "platforms" TEXT NOT NULL DEFAULT '["android","ios","web"]',
    "dependencies" TEXT NOT NULL DEFAULT '[]',
    "metadata" TEXT NOT NULL DEFAULT '{}',
    "configVersion" INTEGER NOT NULL DEFAULT 1,
    "isSensitive" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeatureFlag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeatureFlagAuditLog" (
    "id" TEXT NOT NULL,
    "featureFlagId" TEXT,
    "featureKey" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "oldValue" TEXT,
    "newValue" TEXT,
    "reason" TEXT,
    "changedBy" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeatureFlagAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxRule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "rate" DOUBLE PRECISION NOT NULL,
    "calculationMethod" "TaxCalculationMethod" NOT NULL DEFAULT 'PERCENTAGE',
    "priceIncludesTax" BOOLEAN NOT NULL DEFAULT false,
    "appliesToProducts" BOOLEAN NOT NULL DEFAULT true,
    "appliesToShipping" BOOLEAN NOT NULL DEFAULT false,
    "appliesToPlatformFees" BOOLEAN NOT NULL DEFAULT false,
    "appliesToPaymentFees" BOOLEAN NOT NULL DEFAULT false,
    "appliesToDiscounts" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "targetType" "TaxTargetType" NOT NULL DEFAULT 'DEFAULT',
    "targetId" TEXT,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveUntil" TIMESTAMP(3),
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "parentRuleId" TEXT,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaxRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxExemption" (
    "id" TEXT NOT NULL,
    "entityType" "TaxExemptionEntityType" NOT NULL,
    "entityId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaxExemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderTaxSnapshot" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerOrderId" TEXT,
    "orderItemId" TEXT,
    "sellerId" TEXT,
    "taxRuleId" TEXT,
    "taxRuleVersion" INTEGER NOT NULL DEFAULT 1,
    "taxName" TEXT NOT NULL,
    "taxRate" DOUBLE PRECISION NOT NULL,
    "taxableAmount" DOUBLE PRECISION NOT NULL,
    "taxAmount" DOUBLE PRECISION NOT NULL,
    "calculationMethod" TEXT NOT NULL DEFAULT 'PERCENTAGE',
    "priceIncludesTax" BOOLEAN NOT NULL DEFAULT false,
    "discountAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "shippingTax" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "feeTax" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" TEXT,

    CONSTRAINT "OrderTaxSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundTaxRecord" (
    "id" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerOrderId" TEXT,
    "orderItemId" TEXT,
    "originalTax" DOUBLE PRECISION NOT NULL,
    "refundedTax" DOUBLE PRECISION NOT NULL,
    "remainingTax" DOUBLE PRECISION NOT NULL,
    "calculationReference" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefundTaxRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxAuditLog" (
    "id" TEXT NOT NULL,
    "adminId" TEXT,
    "action" "TaxAuditAction" NOT NULL,
    "ruleId" TEXT,
    "exemptionId" TEXT,
    "previousValue" TEXT,
    "newValue" TEXT,
    "reason" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaxAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaxConfiguration" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "taxEnabled" BOOLEAN NOT NULL DEFAULT true,
    "taxInclusivePrices" BOOLEAN NOT NULL DEFAULT false,
    "taxOnShippingEnabled" BOOLEAN NOT NULL DEFAULT false,
    "taxOnPlatformFeesEnabled" BOOLEAN NOT NULL DEFAULT false,
    "taxOnPaymentFeesEnabled" BOOLEAN NOT NULL DEFAULT false,
    "discountTreatment" "DiscountTaxTreatment" NOT NULL DEFAULT 'AFTER_DISCOUNT',
    "roundingStrategy" "RoundingStrategy" NOT NULL DEFAULT 'HALF_UP',
    "roundingLevel" "RoundingLevel" NOT NULL DEFAULT 'LINE_ITEM',
    "defaultTaxRuleId" TEXT,
    "defaultRate" DOUBLE PRECISION NOT NULL DEFAULT 0.05,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaxConfiguration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Settlement" (
    "id" TEXT NOT NULL,
    "settlementNumber" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "settlementDate" TIMESTAMP(3),
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "status" "SettlementStatus" NOT NULL DEFAULT 'PENDING',
    "grossSales" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "discounts" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "refunds" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "commissionAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "taxAdjustments" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "feeAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "authorizedAdjustments" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "deliveryReimbursementTotal" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sellerShippingContributionTotal" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "netSettlementAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "reserveAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "debtRecoveredAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "payableSettlementAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "paymentReference" TEXT,
    "payoutMethod" TEXT,
    "withdrawalId" TEXT,
    "notes" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Settlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SettlementItem" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "sellerOrderId" TEXT,
    "orderId" TEXT,
    "orderNumber" TEXT,
    "orderDate" TIMESTAMP(3) NOT NULL,
    "grossSales" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "discount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "refund" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "tax" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "commission" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "otherFees" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "originalDeliveryFee" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "deliveryReimbursement" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sellerShippingContribution" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "netSellerAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SettlementItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialStatement" (
    "id" TEXT NOT NULL,
    "statementNumber" TEXT NOT NULL,
    "statementType" "StatementType" NOT NULL,
    "status" "StatementStatus" NOT NULL DEFAULT 'DRAFT',
    "periodType" "StatementPeriodType",
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Aden',
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "sellerId" TEXT NOT NULL,
    "settlementId" TEXT,
    "withdrawalId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "statementEngineVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "taxEngineVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "commissionEngineVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "settlementEngineVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "pdfUrl" TEXT,
    "finalizedAt" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),
    "supersededById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancialStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatementSnapshot" (
    "id" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "statementNumber" TEXT NOT NULL,
    "statementType" "StatementType" NOT NULL,
    "sellerId" TEXT NOT NULL,
    "settlementId" TEXT,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "summary" TEXT NOT NULL,
    "lineItems" TEXT NOT NULL,
    "sourceReferences" TEXT NOT NULL,
    "calculationVersions" TEXT NOT NULL,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatementSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatementLine" (
    "id" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "lineIndex" INTEGER NOT NULL,
    "transactionDate" TIMESTAMP(3) NOT NULL,
    "reference" TEXT NOT NULL,
    "orderId" TEXT,
    "sellerOrderId" TEXT,
    "transactionId" TEXT,
    "type" "StatementLineType" NOT NULL,
    "description" TEXT NOT NULL,
    "grossAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "discountAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "taxAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "commissionAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "adjustmentAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "feeAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "netAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "sourceType" TEXT,
    "sourceId" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatementSequence" (
    "id" TEXT NOT NULL,
    "statementType" "StatementType" NOT NULL,
    "year" INTEGER NOT NULL,
    "currentValue" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StatementSequence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatementVersionHistory" (
    "id" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "statementEngineVersion" TEXT NOT NULL,
    "taxEngineVersion" TEXT NOT NULL,
    "commissionEngineVersion" TEXT NOT NULL,
    "settlementEngineVersion" TEXT NOT NULL,
    "changeReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatementVersionHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatementAuditLog" (
    "id" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "statementType" "StatementType" NOT NULL,
    "action" "StatementAuditAction" NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorRole" TEXT,
    "reason" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatementAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsDailyMetric" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "sellerId" TEXT,
    "grossSales" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "netSales" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "totalOrders" INTEGER NOT NULL DEFAULT 0,
    "completedOrders" INTEGER NOT NULL DEFAULT 0,
    "cancelledOrders" INTEGER NOT NULL DEFAULT 0,
    "refundedOrders" INTEGER NOT NULL DEFAULT 0,
    "unitsSold" INTEGER NOT NULL DEFAULT 0,
    "aov" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "commissionAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "taxAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "deliveryFeeAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "discountAmount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsDailyMetric_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsProductMetric" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "productId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "unitsSold" INTEGER NOT NULL DEFAULT 0,
    "revenue" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "ordersCount" INTEGER NOT NULL DEFAULT 0,
    "viewsCount" INTEGER NOT NULL DEFAULT 0,
    "cartAddsCount" INTEGER NOT NULL DEFAULT 0,
    "wishlistAddsCount" INTEGER NOT NULL DEFAULT 0,
    "refundsCount" INTEGER NOT NULL DEFAULT 0,
    "conversionRate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "refundRate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsProductMetric_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsAlert" (
    "id" TEXT NOT NULL,
    "alertType" "AnalyticsAlertType" NOT NULL,
    "sellerId" TEXT,
    "metric" TEXT NOT NULL,
    "threshold" DOUBLE PRECISION NOT NULL,
    "observedValue" DOUBLE PRECISION NOT NULL,
    "comparisonValue" DOUBLE PRECISION,
    "severity" "AnalyticsAlertSeverity" NOT NULL DEFAULT 'MEDIUM',
    "status" "AnalyticsAlertStatus" NOT NULL DEFAULT 'NEW',
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "messageAr" TEXT NOT NULL,
    "messageEn" TEXT NOT NULL,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,

    CONSTRAINT "AnalyticsAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsInsight" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT,
    "type" "AnalyticsRecommendationType",
    "category" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "calculation" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "descriptionAr" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL,
    "recommendationAr" TEXT,
    "recommendationEn" TEXT,
    "comparisonPeriod" TEXT,
    "confidenceScore" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "AnalyticsInsight_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsSnapshot" (
    "id" TEXT NOT NULL,
    "snapshotNumber" TEXT NOT NULL,
    "snapshotType" TEXT NOT NULL,
    "sellerId" TEXT,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "dataVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "sourceVersions" TEXT,
    "filters" TEXT,
    "metrics" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsAuditLog" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "sellerId" TEXT,
    "action" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "filters" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsEvent" (
    "id" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "customerId" TEXT,
    "sellerId" TEXT,
    "productId" TEXT,
    "categoryId" TEXT,
    "orderId" TEXT,
    "sessionId" TEXT,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MembershipTier" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "descriptionAr" TEXT,
    "descriptionEn" TEXT,
    "level" INTEGER NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "icon" TEXT,
    "badgeAssetUrl" TEXT,
    "qualificationRules" TEXT NOT NULL,
    "benefitConfiguration" TEXT NOT NULL,
    "validityConfiguration" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MembershipTier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerMembership" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "renewedAt" TIMESTAMP(3),
    "gracePeriodEnd" TIMESTAMP(3),
    "qualificationPeriodStart" TIMESTAMP(3),
    "qualificationPeriodEnd" TIMESTAMP(3),
    "lifetimeSpend" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "periodSpend" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "completedOrders" INTEGER NOT NULL DEFAULT 0,
    "periodCompletedOrders" INTEGER NOT NULL DEFAULT 0,
    "pointsBalance" INTEGER NOT NULL DEFAULT 0,
    "lastEvaluatedAt" TIMESTAMP(3),
    "nextEvaluationAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MembershipOverride" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "membershipId" TEXT,
    "overrideTierId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MembershipOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MembershipAuditLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "changeType" "MembershipAuditChangeType" NOT NULL,
    "previousTierId" TEXT,
    "newTierId" TEXT NOT NULL,
    "reason" TEXT,
    "metricsSnapshot" TEXT,
    "correlationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MembershipAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_releases" (
    "id" TEXT NOT NULL,
    "appType" "AppTypeEnum" NOT NULL,
    "platform" "AppPlatformEnum" NOT NULL,
    "deviceType" "AppDeviceTypeEnum",
    "version" TEXT NOT NULL,
    "buildNumber" INTEGER NOT NULL,
    "releaseDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releaseNotesAr" TEXT,
    "releaseNotesEn" TEXT,
    "status" "ReleaseStatusEnum" NOT NULL DEFAULT 'DRAFT',
    "isLatest" BOOLEAN NOT NULL DEFAULT false,
    "isRecommended" BOOLEAN NOT NULL DEFAULT true,
    "minimumSupported" BOOLEAN NOT NULL DEFAULT false,
    "storeUrl" TEXT,
    "releaseChannel" "ReleaseChannelEnum" NOT NULL DEFAULT 'PRODUCTION',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_releases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_version_policies" (
    "id" TEXT NOT NULL,
    "appType" "AppTypeEnum" NOT NULL,
    "platform" "AppPlatformEnum" NOT NULL,
    "deviceType" "AppDeviceTypeEnum",
    "latestVersion" TEXT NOT NULL,
    "latestBuild" INTEGER NOT NULL,
    "minimumSupportedVersion" TEXT NOT NULL,
    "minimumSupportedBuild" INTEGER NOT NULL,
    "forceUpdateEnabled" BOOLEAN NOT NULL DEFAULT true,
    "optionalUpdateEnabled" BOOLEAN NOT NULL DEFAULT true,
    "releaseNotesEnabled" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "environment" "ReleaseChannelEnum" NOT NULL DEFAULT 'PRODUCTION',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_version_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_store_links" (
    "id" TEXT NOT NULL,
    "appType" "AppTypeEnum" NOT NULL,
    "platform" "AppPlatformEnum" NOT NULL,
    "storeName" TEXT NOT NULL,
    "storeUrl" TEXT NOT NULL,
    "packageIdentifier" TEXT,
    "bundleIdentifier" TEXT,
    "windowsAppIdentifier" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_store_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_update_events" (
    "id" TEXT NOT NULL,
    "appType" "AppTypeEnum" NOT NULL,
    "platform" "AppPlatformEnum" NOT NULL,
    "deviceType" "AppDeviceTypeEnum",
    "currentVersion" TEXT NOT NULL,
    "currentBuild" INTEGER NOT NULL,
    "targetVersion" TEXT,
    "targetBuild" INTEGER,
    "eventType" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sessionId" TEXT,
    "environment" "ReleaseChannelEnum" NOT NULL DEFAULT 'PRODUCTION',

    CONSTRAINT "app_update_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_rating_events" (
    "id" TEXT NOT NULL,
    "appType" "AppTypeEnum" NOT NULL,
    "platform" "AppPlatformEnum" NOT NULL,
    "deviceType" "AppDeviceTypeEnum",
    "currentVersion" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sessionId" TEXT,
    "environment" "ReleaseChannelEnum" NOT NULL DEFAULT 'PRODUCTION',

    CONSTRAINT "app_rating_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_release_audit_logs" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityId" TEXT,
    "oldValue" TEXT,
    "newValue" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestId" TEXT,

    CONSTRAINT "app_release_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_maintenance_rules" (
    "id" TEXT NOT NULL,
    "appType" "AppTypeEnum",
    "platform" "AppPlatformEnum",
    "deviceType" "AppDeviceTypeEnum",
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "isEmergency" BOOLEAN NOT NULL DEFAULT false,
    "maintenanceStart" TIMESTAMP(3),
    "maintenanceEnd" TIMESTAMP(3),
    "maintenanceMessageAr" TEXT,
    "maintenanceMessageEn" TEXT,
    "allowBrowsing" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_maintenance_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_action_dismissals" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deduplicationKey" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "dismissedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "snoozedUntil" TIMESTAMP(3),

    CONSTRAINT "customer_action_dismissals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_action_announcements" (
    "id" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "descriptionAr" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'PLATFORM',
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "ctaLabelAr" TEXT,
    "ctaLabelEn" TEXT,
    "deepLink" TEXT,
    "icon" TEXT DEFAULT 'campaign',
    "imageUrl" TEXT,
    "targetTier" TEXT,
    "targetSegment" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "dismissible" BOOLEAN NOT NULL DEFAULT true,
    "snoozable" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_action_announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_performance" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "grade" "PerformanceGrade" NOT NULL DEFAULT 'INSUFFICIENT_DATA',
    "dataStatus" "PerformanceDataStatus" NOT NULL DEFAULT 'INSUFFICIENT_DATA',
    "customerSatisfactionScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "responseTimeScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "orderCompletionScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "onTimeFulfillmentScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "issueRateScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "ratingAverage" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "responseRate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "medianResponseMinutes" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "orderCompletionRate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "onTimeFulfillmentRate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "sellerCancellationRate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "issueRate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "eligibleOrderCount" INTEGER NOT NULL DEFAULT 0,
    "eligibleReviewCount" INTEGER NOT NULL DEFAULT 0,
    "totalConversationsCount" INTEGER NOT NULL DEFAULT 0,
    "answeredConversationsCount" INTEGER NOT NULL DEFAULT 0,
    "calculationWindowDays" INTEGER NOT NULL DEFAULT 30,
    "calculationWindow" TEXT NOT NULL DEFAULT 'LAST_30_DAYS',
    "algorithmVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "configVersion" INTEGER NOT NULL DEFAULT 1,
    "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "seller_performance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_performance_snapshots" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "sellerPerformanceId" TEXT,
    "score" DOUBLE PRECISION NOT NULL,
    "grade" "PerformanceGrade" NOT NULL,
    "dataStatus" "PerformanceDataStatus" NOT NULL,
    "customerSatisfactionScore" DOUBLE PRECISION NOT NULL,
    "responseTimeScore" DOUBLE PRECISION NOT NULL,
    "orderCompletionScore" DOUBLE PRECISION NOT NULL,
    "onTimeFulfillmentScore" DOUBLE PRECISION NOT NULL,
    "issueRateScore" DOUBLE PRECISION NOT NULL,
    "ratingAverage" DOUBLE PRECISION NOT NULL,
    "responseRate" DOUBLE PRECISION NOT NULL,
    "medianResponseMinutes" DOUBLE PRECISION NOT NULL,
    "orderCompletionRate" DOUBLE PRECISION NOT NULL,
    "onTimeFulfillmentRate" DOUBLE PRECISION NOT NULL,
    "sellerCancellationRate" DOUBLE PRECISION NOT NULL,
    "issueRate" DOUBLE PRECISION NOT NULL,
    "eligibleOrderCount" INTEGER NOT NULL,
    "eligibleReviewCount" INTEGER NOT NULL,
    "calculationWindow" TEXT NOT NULL,
    "algorithmVersion" TEXT NOT NULL,
    "configVersion" INTEGER NOT NULL,
    "triggerReason" TEXT,
    "metadata" TEXT,
    "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seller_performance_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_performance_events" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" TEXT,
    "processed" BOOLEAN NOT NULL DEFAULT false,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seller_performance_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_cod_profiles" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "status" "CustomerCodStatus" NOT NULL DEFAULT 'LOCKED',
    "qualifyingOrdersCount" INTEGER NOT NULL DEFAULT 0,
    "isSuspended" BOOLEAN NOT NULL DEFAULT false,
    "suspensionReason" TEXT,
    "suspendedAt" TIMESTAMP(3),
    "suspendedBy" TEXT,
    "reinstatedAt" TIMESTAMP(3),
    "reinstatedBy" TEXT,
    "reinstateReason" TEXT,
    "lastEvaluatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_cod_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_cod_qualifying_orders" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "paymentId" TEXT,
    "paymentMethod" "PaymentMethodType" NOT NULL,
    "paymentProvider" TEXT,
    "transactionReference" TEXT,
    "orderTotal" DOUBLE PRECISION NOT NULL,
    "deliveredAt" TIMESTAMP(3) NOT NULL,
    "status" "QualifyingOrderStatus" NOT NULL DEFAULT 'ACTIVE',
    "invalidationReason" TEXT,
    "invalidatedAt" TIMESTAMP(3),
    "qualifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_cod_qualifying_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_cod_eligibility_histories" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "previousStatus" "CustomerCodStatus" NOT NULL,
    "newStatus" "CustomerCodStatus" NOT NULL,
    "previousOrderCount" INTEGER NOT NULL,
    "newOrderCount" INTEGER NOT NULL,
    "changeReason" TEXT NOT NULL,
    "triggeredBy" TEXT NOT NULL,
    "operatorId" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_cod_eligibility_histories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_verification_audits" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "paymentProvider" TEXT NOT NULL,
    "transactionReference" TEXT NOT NULL,
    "verificationOperator" TEXT NOT NULL,
    "previousPaymentStatus" "PaymentStatus" NOT NULL,
    "newPaymentStatus" "PaymentStatus" NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'YER',
    "note" TEXT,
    "verificationTimestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_verification_audits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_phone_key" ON "User"("phone");

-- CreateIndex
CREATE INDEX "User_email_idx" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_phone_idx" ON "User"("phone");

-- CreateIndex
CREATE INDEX "User_role_idx" ON "User"("role");

-- CreateIndex
CREATE INDEX "SocialIdentity_userId_idx" ON "SocialIdentity"("userId");

-- CreateIndex
CREATE INDEX "SocialIdentity_provider_providerUserId_idx" ON "SocialIdentity"("provider", "providerUserId");

-- CreateIndex
CREATE INDEX "SocialIdentity_providerEmail_idx" ON "SocialIdentity"("providerEmail");

-- CreateIndex
CREATE UNIQUE INDEX "SocialIdentity_provider_providerUserId_accountType_key" ON "SocialIdentity"("provider", "providerUserId", "accountType");

-- CreateIndex
CREATE UNIQUE INDEX "Role_name_key" ON "Role"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_userId_key" ON "Customer"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Seller_userId_key" ON "Seller"("userId");

-- CreateIndex
CREATE INDEX "Seller_status_idx" ON "Seller"("status");

-- CreateIndex
CREATE INDEX "Seller_isFinanciallyRestricted_idx" ON "Seller"("isFinanciallyRestricted");

-- CreateIndex
CREATE UNIQUE INDEX "Store_slug_key" ON "Store"("slug");

-- CreateIndex
CREATE INDEX "Store_sellerId_idx" ON "Store"("sellerId");

-- CreateIndex
CREATE INDEX "Store_slug_idx" ON "Store"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Country_code_key" ON "Country"("code");

-- CreateIndex
CREATE INDEX "City_countryId_idx" ON "City"("countryId");

-- CreateIndex
CREATE INDEX "District_cityId_idx" ON "District"("cityId");

-- CreateIndex
CREATE INDEX "Neighborhood_districtId_idx" ON "Neighborhood"("districtId");

-- CreateIndex
CREATE INDEX "Address_userId_idx" ON "Address"("userId");

-- CreateIndex
CREATE INDEX "Address_cityId_idx" ON "Address"("cityId");

-- CreateIndex
CREATE INDEX "DeliveryZone_cityId_idx" ON "DeliveryZone"("cityId");

-- CreateIndex
CREATE INDEX "DeliveryZoneBoundary_zoneId_idx" ON "DeliveryZoneBoundary"("zoneId");

-- CreateIndex
CREATE INDEX "DeliveryZonePricing_isActive_idx" ON "DeliveryZonePricing"("isActive");

-- CreateIndex
CREATE INDEX "DeliveryZonePricing_priority_idx" ON "DeliveryZonePricing"("priority");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryQuoteSnapshot_sellerOrderId_key" ON "DeliveryQuoteSnapshot"("sellerOrderId");

-- CreateIndex
CREATE INDEX "DeliveryQuoteSnapshot_sellerOrderId_idx" ON "DeliveryQuoteSnapshot"("sellerOrderId");

-- CreateIndex
CREATE INDEX "DeliveryQuoteSnapshot_zonePricingId_idx" ON "DeliveryQuoteSnapshot"("zonePricingId");

-- CreateIndex
CREATE INDEX "DeliveryQuoteSnapshot_routeId_idx" ON "DeliveryQuoteSnapshot"("routeId");

-- CreateIndex
CREATE INDEX "DeliveryTimeSlot_isActive_idx" ON "DeliveryTimeSlot"("isActive");

-- CreateIndex
CREATE INDEX "DeliveryTimeSlot_priority_idx" ON "DeliveryTimeSlot"("priority");

-- CreateIndex
CREATE INDEX "DeliveryScheduleRule_timeSlotId_idx" ON "DeliveryScheduleRule"("timeSlotId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliverySlotBooking_orderId_key" ON "DeliverySlotBooking"("orderId");

-- CreateIndex
CREATE INDEX "DeliverySlotBooking_timeSlotId_deliveryDate_idx" ON "DeliverySlotBooking"("timeSlotId", "deliveryDate");

-- CreateIndex
CREATE UNIQUE INDEX "DeliverySlotBooking_timeSlotId_deliveryDate_orderId_key" ON "DeliverySlotBooking"("timeSlotId", "deliveryDate", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryMethod_code_key" ON "DeliveryMethod"("code");

-- CreateIndex
CREATE INDEX "DeliveryRule_deliveryMethodId_idx" ON "DeliveryRule"("deliveryMethodId");

-- CreateIndex
CREATE INDEX "DeliveryRule_deliveryZoneId_idx" ON "DeliveryRule"("deliveryZoneId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryOrder_sellerOrderId_key" ON "DeliveryOrder"("sellerOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryOrder_trackingNumber_key" ON "DeliveryOrder"("trackingNumber");

-- CreateIndex
CREATE UNIQUE INDEX "InterGovernorateRoute_routeKey_key" ON "InterGovernorateRoute"("routeKey");

-- CreateIndex
CREATE INDEX "InterGovernorateRoute_originAreaId_idx" ON "InterGovernorateRoute"("originAreaId");

-- CreateIndex
CREATE INDEX "InterGovernorateRoute_destinationAreaId_idx" ON "InterGovernorateRoute"("destinationAreaId");

-- CreateIndex
CREATE INDEX "InterGovernorateRoute_isActive_idx" ON "InterGovernorateRoute"("isActive");

-- CreateIndex
CREATE INDEX "InterGovernorateRouteMethod_routeId_idx" ON "InterGovernorateRouteMethod"("routeId");

-- CreateIndex
CREATE UNIQUE INDEX "InterGovernorateRouteMethod_routeId_methodCode_key" ON "InterGovernorateRouteMethod"("routeId", "methodCode");

-- CreateIndex
CREATE UNIQUE INDEX "InterGovernorateHub_code_key" ON "InterGovernorateHub"("code");

-- CreateIndex
CREATE INDEX "InterGovernorateHub_areaId_idx" ON "InterGovernorateHub"("areaId");

-- CreateIndex
CREATE INDEX "InterGovernorateHub_isActive_idx" ON "InterGovernorateHub"("isActive");

-- CreateIndex
CREATE INDEX "InterGovernorateTrackingCheckpoint_sellerOrderId_idx" ON "InterGovernorateTrackingCheckpoint"("sellerOrderId");

-- CreateIndex
CREATE INDEX "InterGovernorateTrackingCheckpoint_trackingNumber_idx" ON "InterGovernorateTrackingCheckpoint"("trackingNumber");

-- CreateIndex
CREATE INDEX "InterGovernorateTrackingCheckpoint_createdAt_idx" ON "InterGovernorateTrackingCheckpoint"("createdAt");

-- CreateIndex
CREATE INDEX "InterGovernorateAuditLog_routeId_idx" ON "InterGovernorateAuditLog"("routeId");

-- CreateIndex
CREATE INDEX "InterGovernorateAuditLog_action_idx" ON "InterGovernorateAuditLog"("action");

-- CreateIndex
CREATE INDEX "InterGovernorateAuditLog_createdAt_idx" ON "InterGovernorateAuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "HeavyVehicleClass_code_key" ON "HeavyVehicleClass"("code");

-- CreateIndex
CREATE INDEX "HeavyVehicleClass_isActive_idx" ON "HeavyVehicleClass"("isActive");

-- CreateIndex
CREATE INDEX "HeavyVehicleClass_priority_idx" ON "HeavyVehicleClass"("priority");

-- CreateIndex
CREATE INDEX "HeavyDeliveryQuote_status_idx" ON "HeavyDeliveryQuote"("status");

-- CreateIndex
CREATE INDEX "HeavyDeliveryQuote_customerId_idx" ON "HeavyDeliveryQuote"("customerId");

-- CreateIndex
CREATE INDEX "HeavyDeliveryQuote_sellerId_idx" ON "HeavyDeliveryQuote"("sellerId");

-- CreateIndex
CREATE INDEX "HeavyDeliveryQuote_createdAt_idx" ON "HeavyDeliveryQuote"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Category_slug_key" ON "Category"("slug");

-- CreateIndex
CREATE INDEX "Category_slug_idx" ON "Category"("slug");

-- CreateIndex
CREATE INDEX "Category_parentId_idx" ON "Category"("parentId");

-- CreateIndex
CREATE UNIQUE INDEX "Brand_slug_key" ON "Brand"("slug");

-- CreateIndex
CREATE INDEX "Brand_slug_idx" ON "Brand"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Product_slug_key" ON "Product"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Product_sku_key" ON "Product"("sku");

-- CreateIndex
CREATE INDEX "Product_storeId_idx" ON "Product"("storeId");

-- CreateIndex
CREATE INDEX "Product_categoryId_idx" ON "Product"("categoryId");

-- CreateIndex
CREATE INDEX "Product_slug_idx" ON "Product"("slug");

-- CreateIndex
CREATE INDEX "Product_isFeatured_idx" ON "Product"("isFeatured");

-- CreateIndex
CREATE INDEX "Product_isActive_idx" ON "Product"("isActive");

-- CreateIndex
CREATE INDEX "Product_brandId_idx" ON "Product"("brandId");

-- CreateIndex
CREATE INDEX "Product_price_idx" ON "Product"("price");

-- CreateIndex
CREATE INDEX "Product_soldCount_idx" ON "Product"("soldCount" DESC);

-- CreateIndex
CREATE INDEX "Product_isActive_soldCount_idx" ON "Product"("isActive", "soldCount" DESC);

-- CreateIndex
CREATE INDEX "Product_isActive_createdAt_idx" ON "Product"("isActive", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Product_categoryId_isActive_createdAt_idx" ON "Product"("categoryId", "isActive", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Product_categoryId_isActive_soldCount_idx" ON "Product"("categoryId", "isActive", "soldCount" DESC);

-- CreateIndex
CREATE INDEX "Product_storeId_isActive_createdAt_idx" ON "Product"("storeId", "isActive", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Product_isActive_isFeatured_soldCount_idx" ON "Product"("isActive", "isFeatured", "soldCount" DESC);

-- CreateIndex
CREATE INDEX "Product_isActive_price_idx" ON "Product"("isActive", "price");

-- CreateIndex
CREATE INDEX "Product_isActive_rating_idx" ON "Product"("isActive", "rating" DESC);

-- CreateIndex
CREATE INDEX "Product_otherProductType_idx" ON "Product"("otherProductType");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_sku_key" ON "ProductVariant"("sku");

-- CreateIndex
CREATE INDEX "ProductVariant_productId_idx" ON "ProductVariant"("productId");

-- CreateIndex
CREATE INDEX "ProductImage_productId_idx" ON "ProductImage"("productId");

-- CreateIndex
CREATE INDEX "ProductImage_productId_isPrimary_idx" ON "ProductImage"("productId", "isPrimary");

-- CreateIndex
CREATE INDEX "ProductAttribute_productId_idx" ON "ProductAttribute"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "Inventory_productId_key" ON "Inventory"("productId");

-- CreateIndex
CREATE INDEX "ProductReport_productId_idx" ON "ProductReport"("productId");

-- CreateIndex
CREATE INDEX "ProductReport_userId_idx" ON "ProductReport"("userId");

-- CreateIndex
CREATE INDEX "ProductReport_status_idx" ON "ProductReport"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Cart_userId_key" ON "Cart"("userId");

-- CreateIndex
CREATE INDEX "CartItem_cartId_idx" ON "CartItem"("cartId");

-- CreateIndex
CREATE INDEX "CartItem_productId_idx" ON "CartItem"("productId");

-- CreateIndex
CREATE INDEX "CartItem_cartId_productId_variantId_idx" ON "CartItem"("cartId", "productId", "variantId");

-- CreateIndex
CREATE INDEX "CartItem_flashSaleItemId_idx" ON "CartItem"("flashSaleItemId");

-- CreateIndex
CREATE INDEX "CartItem_flashSaleReservationId_idx" ON "CartItem"("flashSaleReservationId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_orderNumber_key" ON "Order"("orderNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Order_orderSequence_key" ON "Order"("orderSequence");

-- CreateIndex
CREATE UNIQUE INDEX "Order_idempotencyKey_key" ON "Order"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Order_userId_idx" ON "Order"("userId");

-- CreateIndex
CREATE INDEX "Order_orderNumber_idx" ON "Order"("orderNumber");

-- CreateIndex
CREATE INDEX "Order_orderSequence_idx" ON "Order"("orderSequence");

-- CreateIndex
CREATE INDEX "Order_idempotencyKey_idx" ON "Order"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Order_status_idx" ON "Order"("status");

-- CreateIndex
CREATE INDEX "Order_deliveryTimeSlotId_idx" ON "Order"("deliveryTimeSlotId");

-- CreateIndex
CREATE INDEX "Order_deliveryMethodId_idx" ON "Order"("deliveryMethodId");

-- CreateIndex
CREATE INDEX "Order_deliveredAt_idx" ON "Order"("deliveredAt");

-- CreateIndex
CREATE INDEX "Order_userId_createdAt_idx" ON "Order"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Order_userId_status_createdAt_idx" ON "Order"("userId", "status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Order_status_createdAt_idx" ON "Order"("status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Order_createdAt_idx" ON "Order"("createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "SellerOrder_sellerOrderNumber_key" ON "SellerOrder"("sellerOrderNumber");

-- CreateIndex
CREATE INDEX "SellerOrder_orderId_idx" ON "SellerOrder"("orderId");

-- CreateIndex
CREATE INDEX "SellerOrder_sellerId_idx" ON "SellerOrder"("sellerId");

-- CreateIndex
CREATE INDEX "SellerOrder_sellerOrderNumber_idx" ON "SellerOrder"("sellerOrderNumber");

-- CreateIndex
CREATE INDEX "SellerOrder_status_idx" ON "SellerOrder"("status");

-- CreateIndex
CREATE INDEX "SellerOrder_deliveredAt_idx" ON "SellerOrder"("deliveredAt");

-- CreateIndex
CREATE INDEX "SellerOrder_sellerId_createdAt_idx" ON "SellerOrder"("sellerId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "SellerOrder_sellerId_status_idx" ON "SellerOrder"("sellerId", "status");

-- CreateIndex
CREATE INDEX "SellerOrder_sellerId_status_createdAt_idx" ON "SellerOrder"("sellerId", "status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "SellerOrder_status_createdAt_idx" ON "SellerOrder"("status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "SellerOrderPrintLog_sellerId_idx" ON "SellerOrderPrintLog"("sellerId");

-- CreateIndex
CREATE INDEX "SellerOrderPrintLog_sellerOrderId_idx" ON "SellerOrderPrintLog"("sellerOrderId");

-- CreateIndex
CREATE INDEX "SellerOrderPrintLog_orderId_idx" ON "SellerOrderPrintLog"("orderId");

-- CreateIndex
CREATE INDEX "OrderItem_sellerOrderId_idx" ON "OrderItem"("sellerOrderId");

-- CreateIndex
CREATE INDEX "OrderItem_productId_idx" ON "OrderItem"("productId");

-- CreateIndex
CREATE INDEX "OrderItem_variantId_idx" ON "OrderItem"("variantId");

-- CreateIndex
CREATE INDEX "OrderItem_flashSaleItemId_idx" ON "OrderItem"("flashSaleItemId");

-- CreateIndex
CREATE INDEX "OrderItem_productId_createdAt_idx" ON "OrderItem"("productId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "DigitalProductCode_productId_isUsed_idx" ON "DigitalProductCode"("productId", "isUsed");

-- CreateIndex
CREATE INDEX "DigitalProductCode_orderItemId_idx" ON "DigitalProductCode"("orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "DigitalFulfillment_orderItemId_key" ON "DigitalFulfillment"("orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "DigitalFulfillment_idempotencyKey_key" ON "DigitalFulfillment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "DigitalFulfillment_orderId_idx" ON "DigitalFulfillment"("orderId");

-- CreateIndex
CREATE INDEX "DigitalFulfillment_sellerOrderId_idx" ON "DigitalFulfillment"("sellerOrderId");

-- CreateIndex
CREATE INDEX "DigitalFulfillment_productId_idx" ON "DigitalFulfillment"("productId");

-- CreateIndex
CREATE INDEX "DigitalFulfillment_customerId_idx" ON "DigitalFulfillment"("customerId");

-- CreateIndex
CREATE INDEX "DigitalFulfillment_status_idx" ON "DigitalFulfillment"("status");

-- CreateIndex
CREATE INDEX "DigitalFulfillmentAuditLog_digitalFulfillmentId_idx" ON "DigitalFulfillmentAuditLog"("digitalFulfillmentId");

-- CreateIndex
CREATE INDEX "DigitalFulfillmentAuditLog_orderId_idx" ON "DigitalFulfillmentAuditLog"("orderId");

-- CreateIndex
CREATE INDEX "DigitalFulfillmentAuditLog_actorId_idx" ON "DigitalFulfillmentAuditLog"("actorId");

-- CreateIndex
CREATE INDEX "DigitalFulfillmentAuditLog_createdAt_idx" ON "DigitalFulfillmentAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "OrderStatusHistory_orderId_idx" ON "OrderStatusHistory"("orderId");

-- CreateIndex
CREATE INDEX "OrderStatusHistory_sellerOrderId_idx" ON "OrderStatusHistory"("sellerOrderId");

-- CreateIndex
CREATE INDEX "CancellationRequest_orderId_idx" ON "CancellationRequest"("orderId");

-- CreateIndex
CREATE INDEX "CancellationRequest_sellerOrderId_idx" ON "CancellationRequest"("sellerOrderId");

-- CreateIndex
CREATE INDEX "CancellationRequest_status_idx" ON "CancellationRequest"("status");

-- CreateIndex
CREATE INDEX "ReturnRequest_orderId_idx" ON "ReturnRequest"("orderId");

-- CreateIndex
CREATE INDEX "ReturnRequest_sellerOrderId_idx" ON "ReturnRequest"("sellerOrderId");

-- CreateIndex
CREATE INDEX "ReturnRequest_status_idx" ON "ReturnRequest"("status");

-- CreateIndex
CREATE UNIQUE INDEX "OrderDeliveryAddress_orderId_key" ON "OrderDeliveryAddress"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_orderId_key" ON "Payment"("orderId");

-- CreateIndex
CREATE INDEX "Payment_status_idx" ON "Payment"("status");

-- CreateIndex
CREATE INDEX "Payment_status_createdAt_idx" ON "Payment"("status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Payment_walletTransactionRef_idx" ON "Payment"("walletTransactionRef");

-- CreateIndex
CREATE INDEX "PaymentTransaction_paymentId_idx" ON "PaymentTransaction"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "Coupon_code_key" ON "Coupon"("code");

-- CreateIndex
CREATE INDEX "Coupon_code_idx" ON "Coupon"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Voucher_normalizedCode_key" ON "Voucher"("normalizedCode");

-- CreateIndex
CREATE INDEX "Voucher_normalizedCode_idx" ON "Voucher"("normalizedCode");

-- CreateIndex
CREATE INDEX "Voucher_ownerType_ownerId_idx" ON "Voucher"("ownerType", "ownerId");

-- CreateIndex
CREATE INDEX "Voucher_status_startAt_endAt_idx" ON "Voucher"("status", "startAt", "endAt");

-- CreateIndex
CREATE INDEX "Voucher_sellerId_idx" ON "Voucher"("sellerId");

-- CreateIndex
CREATE INDEX "Voucher_scopeType_idx" ON "Voucher"("scopeType");

-- CreateIndex
CREATE INDEX "Voucher_voucherType_idx" ON "Voucher"("voucherType");

-- CreateIndex
CREATE INDEX "CustomerVoucher_customerId_status_idx" ON "CustomerVoucher"("customerId", "status");

-- CreateIndex
CREATE INDEX "CustomerVoucher_voucherId_idx" ON "CustomerVoucher"("voucherId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerVoucher_customerId_voucherId_key" ON "CustomerVoucher"("customerId", "voucherId");

-- CreateIndex
CREATE INDEX "VoucherProduct_voucherId_idx" ON "VoucherProduct"("voucherId");

-- CreateIndex
CREATE INDEX "VoucherProduct_productId_idx" ON "VoucherProduct"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "VoucherProduct_voucherId_productId_variantId_key" ON "VoucherProduct"("voucherId", "productId", "variantId");

-- CreateIndex
CREATE INDEX "VoucherCategory_voucherId_idx" ON "VoucherCategory"("voucherId");

-- CreateIndex
CREATE INDEX "VoucherCategory_categoryId_idx" ON "VoucherCategory"("categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "VoucherCategory_voucherId_categoryId_key" ON "VoucherCategory"("voucherId", "categoryId");

-- CreateIndex
CREATE INDEX "VoucherReservation_voucherId_status_idx" ON "VoucherReservation"("voucherId", "status");

-- CreateIndex
CREATE INDEX "VoucherReservation_customerId_status_idx" ON "VoucherReservation"("customerId", "status");

-- CreateIndex
CREATE INDEX "VoucherReservation_expiresAt_idx" ON "VoucherReservation"("expiresAt");

-- CreateIndex
CREATE INDEX "VoucherRedemption_voucherId_idx" ON "VoucherRedemption"("voucherId");

-- CreateIndex
CREATE INDEX "VoucherRedemption_customerId_idx" ON "VoucherRedemption"("customerId");

-- CreateIndex
CREATE INDEX "VoucherRedemption_orderId_idx" ON "VoucherRedemption"("orderId");

-- CreateIndex
CREATE INDEX "VoucherRedemption_sellerId_idx" ON "VoucherRedemption"("sellerId");

-- CreateIndex
CREATE INDEX "VoucherRedemption_idempotencyKey_idx" ON "VoucherRedemption"("idempotencyKey");

-- CreateIndex
CREATE INDEX "VoucherDiscountAllocation_voucherId_idx" ON "VoucherDiscountAllocation"("voucherId");

-- CreateIndex
CREATE INDEX "VoucherDiscountAllocation_orderItemId_idx" ON "VoucherDiscountAllocation"("orderItemId");

-- CreateIndex
CREATE INDEX "VoucherDiscountAllocation_sellerId_idx" ON "VoucherDiscountAllocation"("sellerId");

-- CreateIndex
CREATE INDEX "VoucherDiscountAllocation_productId_idx" ON "VoucherDiscountAllocation"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "PromotionReservation_idempotencyKey_key" ON "PromotionReservation"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PromotionReservation_customerId_promotionType_status_idx" ON "PromotionReservation"("customerId", "promotionType", "status");

-- CreateIndex
CREATE INDEX "PromotionReservation_shippingPromotionId_idx" ON "PromotionReservation"("shippingPromotionId");

-- CreateIndex
CREATE INDEX "PromotionReservation_orderId_idx" ON "PromotionReservation"("orderId");

-- CreateIndex
CREATE INDEX "PromotionReservation_expiresAt_idx" ON "PromotionReservation"("expiresAt");

-- CreateIndex
CREATE INDEX "PromotionUsage_customerId_promotionType_idx" ON "PromotionUsage"("customerId", "promotionType");

-- CreateIndex
CREATE INDEX "PromotionUsage_shippingPromotionId_idx" ON "PromotionUsage"("shippingPromotionId");

-- CreateIndex
CREATE INDEX "PromotionUsage_orderId_idx" ON "PromotionUsage"("orderId");

-- CreateIndex
CREATE INDEX "PromotionUsage_status_idx" ON "PromotionUsage"("status");

-- CreateIndex
CREATE INDEX "PromotionEligibilityAudit_customerId_promotionType_idx" ON "PromotionEligibilityAudit"("customerId", "promotionType");

-- CreateIndex
CREATE INDEX "PromotionEligibilityAudit_createdAt_idx" ON "PromotionEligibilityAudit"("createdAt");

-- CreateIndex
CREATE INDEX "PromotionConfigAuditLog_actorId_idx" ON "PromotionConfigAuditLog"("actorId");

-- CreateIndex
CREATE INDEX "PromotionConfigAuditLog_promotionType_idx" ON "PromotionConfigAuditLog"("promotionType");

-- CreateIndex
CREATE INDEX "PromotionConfigAuditLog_createdAt_idx" ON "PromotionConfigAuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShippingPromotion_code_key" ON "ShippingPromotion"("code");

-- CreateIndex
CREATE INDEX "ShippingPromotion_status_type_idx" ON "ShippingPromotion"("status", "type");

-- CreateIndex
CREATE INDEX "ShippingPromotion_campaignId_idx" ON "ShippingPromotion"("campaignId");

-- CreateIndex
CREATE INDEX "ShippingPromotion_code_idx" ON "ShippingPromotion"("code");

-- CreateIndex
CREATE INDEX "ShippingPromotion_startAt_endAt_idx" ON "ShippingPromotion"("startAt", "endAt");

-- CreateIndex
CREATE INDEX "ShippingPromotionBudgetTransaction_promotionId_idx" ON "ShippingPromotionBudgetTransaction"("promotionId");

-- CreateIndex
CREATE INDEX "ShippingPromotionBudgetTransaction_orderId_idx" ON "ShippingPromotionBudgetTransaction"("orderId");

-- CreateIndex
CREATE INDEX "ShippingPromotionBudgetTransaction_createdAt_idx" ON "ShippingPromotionBudgetTransaction"("createdAt");

-- CreateIndex
CREATE INDEX "ShippingPromotionAuditLog_promotionId_idx" ON "ShippingPromotionAuditLog"("promotionId");

-- CreateIndex
CREATE INDEX "ShippingPromotionAuditLog_actorId_idx" ON "ShippingPromotionAuditLog"("actorId");

-- CreateIndex
CREATE INDEX "ShippingPromotionAuditLog_createdAt_idx" ON "ShippingPromotionAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "FlashSaleProduct_flashSaleId_idx" ON "FlashSaleProduct"("flashSaleId");

-- CreateIndex
CREATE INDEX "FlashSaleProduct_productId_idx" ON "FlashSaleProduct"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "FlashSaleCampaign_slug_key" ON "FlashSaleCampaign"("slug");

-- CreateIndex
CREATE INDEX "FlashSaleCampaign_status_idx" ON "FlashSaleCampaign"("status");

-- CreateIndex
CREATE INDEX "FlashSaleCampaign_startAt_idx" ON "FlashSaleCampaign"("startAt");

-- CreateIndex
CREATE INDEX "FlashSaleCampaign_endAt_idx" ON "FlashSaleCampaign"("endAt");

-- CreateIndex
CREATE INDEX "FlashSaleCampaign_priority_idx" ON "FlashSaleCampaign"("priority");

-- CreateIndex
CREATE INDEX "FlashSaleCampaign_isFeatured_idx" ON "FlashSaleCampaign"("isFeatured");

-- CreateIndex
CREATE INDEX "FlashSaleItem_campaignId_idx" ON "FlashSaleItem"("campaignId");

-- CreateIndex
CREATE INDEX "FlashSaleItem_sellerId_idx" ON "FlashSaleItem"("sellerId");

-- CreateIndex
CREATE INDEX "FlashSaleItem_productId_idx" ON "FlashSaleItem"("productId");

-- CreateIndex
CREATE INDEX "FlashSaleItem_variantId_idx" ON "FlashSaleItem"("variantId");

-- CreateIndex
CREATE INDEX "FlashSaleItem_status_idx" ON "FlashSaleItem"("status");

-- CreateIndex
CREATE UNIQUE INDEX "FlashSaleItem_campaignId_productId_variantId_key" ON "FlashSaleItem"("campaignId", "productId", "variantId");

-- CreateIndex
CREATE INDEX "FlashSaleSellerSubmission_campaignId_idx" ON "FlashSaleSellerSubmission"("campaignId");

-- CreateIndex
CREATE INDEX "FlashSaleSellerSubmission_sellerId_idx" ON "FlashSaleSellerSubmission"("sellerId");

-- CreateIndex
CREATE INDEX "FlashSaleSellerSubmission_productId_idx" ON "FlashSaleSellerSubmission"("productId");

-- CreateIndex
CREATE INDEX "FlashSaleSellerSubmission_status_idx" ON "FlashSaleSellerSubmission"("status");

-- CreateIndex
CREATE UNIQUE INDEX "FlashSaleReservation_idempotencyKey_key" ON "FlashSaleReservation"("idempotencyKey");

-- CreateIndex
CREATE INDEX "FlashSaleReservation_flashSaleItemId_idx" ON "FlashSaleReservation"("flashSaleItemId");

-- CreateIndex
CREATE INDEX "FlashSaleReservation_campaignId_idx" ON "FlashSaleReservation"("campaignId");

-- CreateIndex
CREATE INDEX "FlashSaleReservation_customerId_idx" ON "FlashSaleReservation"("customerId");

-- CreateIndex
CREATE INDEX "FlashSaleReservation_status_idx" ON "FlashSaleReservation"("status");

-- CreateIndex
CREATE INDEX "FlashSaleReservation_expiresAt_idx" ON "FlashSaleReservation"("expiresAt");

-- CreateIndex
CREATE INDEX "FlashSaleReservation_orderId_idx" ON "FlashSaleReservation"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "Wishlist_userId_key" ON "Wishlist"("userId");

-- CreateIndex
CREATE INDEX "WishlistItem_wishlistId_idx" ON "WishlistItem"("wishlistId");

-- CreateIndex
CREATE INDEX "WishlistItem_productId_idx" ON "WishlistItem"("productId");

-- CreateIndex
CREATE INDEX "WishlistItem_variantId_idx" ON "WishlistItem"("variantId");

-- CreateIndex
CREATE INDEX "WishlistItem_createdAt_idx" ON "WishlistItem"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WishlistItem_wishlistId_productId_variantId_key" ON "WishlistItem"("wishlistId", "productId", "variantId");

-- CreateIndex
CREATE INDEX "WishlistAlert_userId_status_idx" ON "WishlistAlert"("userId", "status");

-- CreateIndex
CREATE INDEX "WishlistAlert_wishlistItemId_alertType_idx" ON "WishlistAlert"("wishlistItemId", "alertType");

-- CreateIndex
CREATE INDEX "WishlistAlert_triggeredAt_idx" ON "WishlistAlert"("triggeredAt");

-- CreateIndex
CREATE INDEX "ProductReview_productId_status_createdAt_idx" ON "ProductReview"("productId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ProductReview_productId_status_helpfulCount_idx" ON "ProductReview"("productId", "status", "helpfulCount" DESC);

-- CreateIndex
CREATE INDEX "ProductReview_productId_status_rating_idx" ON "ProductReview"("productId", "status", "rating" DESC);

-- CreateIndex
CREATE INDEX "ProductReview_productId_rating_status_idx" ON "ProductReview"("productId", "rating", "status");

-- CreateIndex
CREATE INDEX "ProductReview_userId_createdAt_idx" ON "ProductReview"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ProductReview_sellerId_createdAt_idx" ON "ProductReview"("sellerId", "createdAt");

-- CreateIndex
CREATE INDEX "ProductReview_status_createdAt_idx" ON "ProductReview"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ProductReview_orderItemId_idx" ON "ProductReview"("orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductReview_userId_orderItemId_key" ON "ProductReview"("userId", "orderItemId");

-- CreateIndex
CREATE INDEX "ReviewMedia_reviewId_idx" ON "ReviewMedia"("reviewId");

-- CreateIndex
CREATE INDEX "ReviewMedia_mediaType_moderationStatus_idx" ON "ReviewMedia"("mediaType", "moderationStatus");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewSellerResponse_reviewId_key" ON "ReviewSellerResponse"("reviewId");

-- CreateIndex
CREATE INDEX "ReviewSellerResponse_reviewId_idx" ON "ReviewSellerResponse"("reviewId");

-- CreateIndex
CREATE INDEX "ReviewSellerResponse_sellerId_idx" ON "ReviewSellerResponse"("sellerId");

-- CreateIndex
CREATE INDEX "ReviewHelpfulVote_reviewId_idx" ON "ReviewHelpfulVote"("reviewId");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewHelpfulVote_reviewId_userId_key" ON "ReviewHelpfulVote"("reviewId", "userId");

-- CreateIndex
CREATE INDEX "ReviewReport_reviewId_status_idx" ON "ReviewReport"("reviewId", "status");

-- CreateIndex
CREATE INDEX "ReviewReport_status_createdAt_idx" ON "ReviewReport"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewReport_reviewId_reporterId_key" ON "ReviewReport"("reviewId", "reporterId");

-- CreateIndex
CREATE INDEX "ReviewModerationHistory_reviewId_idx" ON "ReviewModerationHistory"("reviewId");

-- CreateIndex
CREATE INDEX "ReviewModerationHistory_sellerResponseId_idx" ON "ReviewModerationHistory"("sellerResponseId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductRatingSummary_productId_key" ON "ProductRatingSummary"("productId");

-- CreateIndex
CREATE INDEX "ProductRatingSummary_productId_idx" ON "ProductRatingSummary"("productId");

-- CreateIndex
CREATE INDEX "ConversationMember_conversationId_idx" ON "ConversationMember"("conversationId");

-- CreateIndex
CREATE INDEX "ConversationMember_userId_idx" ON "ConversationMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationMember_conversationId_userId_key" ON "ConversationMember"("conversationId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Message_clientMessageId_key" ON "Message"("clientMessageId");

-- CreateIndex
CREATE INDEX "Message_conversationId_idx" ON "Message"("conversationId");

-- CreateIndex
CREATE INDEX "Message_senderId_idx" ON "Message"("senderId");

-- CreateIndex
CREATE INDEX "Message_clientMessageId_idx" ON "Message"("clientMessageId");

-- CreateIndex
CREATE INDEX "Message_createdAt_idx" ON "Message"("createdAt");

-- CreateIndex
CREATE INDEX "Message_isInternal_idx" ON "Message"("isInternal");

-- CreateIndex
CREATE INDEX "Message_conversationId_createdAt_idx" ON "Message"("conversationId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Message_conversationId_isRead_idx" ON "Message"("conversationId", "isRead");

-- CreateIndex
CREATE INDEX "MessageReport_messageId_idx" ON "MessageReport"("messageId");

-- CreateIndex
CREATE INDEX "MessageReport_reportedBy_idx" ON "MessageReport"("reportedBy");

-- CreateIndex
CREATE INDEX "MessageReport_status_idx" ON "MessageReport"("status");

-- CreateIndex
CREATE INDEX "Notification_userId_idx" ON "Notification"("userId");

-- CreateIndex
CREATE INDEX "Notification_isRead_idx" ON "Notification"("isRead");

-- CreateIndex
CREATE INDEX "Notification_category_idx" ON "Notification"("category");

-- CreateIndex
CREATE INDEX "Notification_status_idx" ON "Notification"("status");

-- CreateIndex
CREATE INDEX "Notification_recipientType_idx" ON "Notification"("recipientType");

-- CreateIndex
CREATE INDEX "Notification_recipientType_isRead_idx" ON "Notification"("recipientType", "isRead");

-- CreateIndex
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");

-- CreateIndex
CREATE INDEX "Notification_eventId_idx" ON "Notification"("eventId");

-- CreateIndex
CREATE INDEX "Notification_idempotencyKey_idx" ON "Notification"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Notification_userId_isRead_idx" ON "Notification"("userId", "isRead");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Notification_userId_recipientType_createdAt_idx" ON "Notification"("userId", "recipientType", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "Notification_userId_idempotencyKey_key" ON "Notification"("userId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "NotificationDevice_userId_idx" ON "NotificationDevice"("userId");

-- CreateIndex
CREATE INDEX "NotificationDevice_deviceToken_idx" ON "NotificationDevice"("deviceToken");

-- CreateIndex
CREATE INDEX "NotificationDevice_platform_idx" ON "NotificationDevice"("platform");

-- CreateIndex
CREATE INDEX "NotificationDevice_isActive_idx" ON "NotificationDevice"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationDevice_userId_deviceId_appType_key" ON "NotificationDevice"("userId", "deviceId", "appType");

-- CreateIndex
CREATE INDEX "NotificationPreference_userId_idx" ON "NotificationPreference"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationPreference_userId_category_key" ON "NotificationPreference"("userId", "category");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationTemplate_code_key" ON "NotificationTemplate"("code");

-- CreateIndex
CREATE INDEX "NotificationTemplate_code_idx" ON "NotificationTemplate"("code");

-- CreateIndex
CREATE INDEX "NotificationTemplate_category_idx" ON "NotificationTemplate"("category");

-- CreateIndex
CREATE INDEX "NotificationTemplateVersion_templateId_idx" ON "NotificationTemplateVersion"("templateId");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationTemplateVersion_templateId_version_key" ON "NotificationTemplateVersion"("templateId", "version");

-- CreateIndex
CREATE INDEX "NotificationDelivery_notificationId_idx" ON "NotificationDelivery"("notificationId");

-- CreateIndex
CREATE INDEX "NotificationDelivery_recipientId_idx" ON "NotificationDelivery"("recipientId");

-- CreateIndex
CREATE INDEX "NotificationDelivery_status_idx" ON "NotificationDelivery"("status");

-- CreateIndex
CREATE INDEX "NotificationDelivery_channel_idx" ON "NotificationDelivery"("channel");

-- CreateIndex
CREATE INDEX "NotificationAuditLog_adminId_idx" ON "NotificationAuditLog"("adminId");

-- CreateIndex
CREATE INDEX "NotificationAuditLog_action_idx" ON "NotificationAuditLog"("action");

-- CreateIndex
CREATE INDEX "NotificationAuditLog_createdAt_idx" ON "NotificationAuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationToken_fcmToken_key" ON "NotificationToken"("fcmToken");

-- CreateIndex
CREATE INDEX "NotificationToken_userId_idx" ON "NotificationToken"("userId");

-- CreateIndex
CREATE INDEX "BroadcastCampaign_status_idx" ON "BroadcastCampaign"("status");

-- CreateIndex
CREATE UNIQUE INDEX "SellerBalance_sellerId_key" ON "SellerBalance"("sellerId");

-- CreateIndex
CREATE UNIQUE INDEX "SellerTransaction_idempotencyKey_key" ON "SellerTransaction"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SellerTransaction_sellerBalanceId_idx" ON "SellerTransaction"("sellerBalanceId");

-- CreateIndex
CREATE INDEX "Withdrawal_sellerId_idx" ON "Withdrawal"("sellerId");

-- CreateIndex
CREATE INDEX "Withdrawal_status_idx" ON "Withdrawal"("status");

-- CreateIndex
CREATE INDEX "Withdrawal_createdAt_idx" ON "Withdrawal"("createdAt");

-- CreateIndex
CREATE INDEX "WalletDeposit_userId_idx" ON "WalletDeposit"("userId");

-- CreateIndex
CREATE INDEX "WalletDeposit_sellerId_idx" ON "WalletDeposit"("sellerId");

-- CreateIndex
CREATE INDEX "WalletDeposit_userType_idx" ON "WalletDeposit"("userType");

-- CreateIndex
CREATE INDEX "WalletDeposit_status_idx" ON "WalletDeposit"("status");

-- CreateIndex
CREATE INDEX "WalletDeposit_createdAt_idx" ON "WalletDeposit"("createdAt");

-- CreateIndex
CREATE INDEX "SellerOutstanding_sellerId_idx" ON "SellerOutstanding"("sellerId");

-- CreateIndex
CREATE INDEX "SellerOutstanding_status_idx" ON "SellerOutstanding"("status");

-- CreateIndex
CREATE INDEX "SellerOutstanding_createdAt_idx" ON "SellerOutstanding"("createdAt");

-- CreateIndex
CREATE INDEX "SellerOutstanding_sellerId_status_idx" ON "SellerOutstanding"("sellerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CodFinancialObligation_obligationNumber_key" ON "CodFinancialObligation"("obligationNumber");

-- CreateIndex
CREATE INDEX "CodFinancialObligation_sellerId_idx" ON "CodFinancialObligation"("sellerId");

-- CreateIndex
CREATE INDEX "CodFinancialObligation_sellerOrderId_idx" ON "CodFinancialObligation"("sellerOrderId");

-- CreateIndex
CREATE INDEX "CodFinancialObligation_orderNumber_idx" ON "CodFinancialObligation"("orderNumber");

-- CreateIndex
CREATE INDEX "CodFinancialObligation_status_idx" ON "CodFinancialObligation"("status");

-- CreateIndex
CREATE INDEX "CodFinancialObligation_obligationNumber_idx" ON "CodFinancialObligation"("obligationNumber");

-- CreateIndex
CREATE INDEX "CodFinancialObligation_createdAt_idx" ON "CodFinancialObligation"("createdAt");

-- CreateIndex
CREATE INDEX "CodFinancialObligation_sellerId_status_idx" ON "CodFinancialObligation"("sellerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SellerRiskProfile_sellerId_key" ON "SellerRiskProfile"("sellerId");

-- CreateIndex
CREATE INDEX "SellerRiskProfile_sellerId_idx" ON "SellerRiskProfile"("sellerId");

-- CreateIndex
CREATE INDEX "SellerRiskProfile_riskTier_idx" ON "SellerRiskProfile"("riskTier");

-- CreateIndex
CREATE INDEX "SellerRiskProfile_newOrdersPaused_idx" ON "SellerRiskProfile"("newOrdersPaused");

-- CreateIndex
CREATE INDEX "SellerRiskProfile_withdrawalsRestricted_idx" ON "SellerRiskProfile"("withdrawalsRestricted");

-- CreateIndex
CREATE UNIQUE INDEX "SellerReserveAllocation_originatingSellerOrderId_key" ON "SellerReserveAllocation"("originatingSellerOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "SellerReserveAllocation_idempotencyKey_key" ON "SellerReserveAllocation"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SellerReserveAllocation_sellerId_idx" ON "SellerReserveAllocation"("sellerId");

-- CreateIndex
CREATE INDEX "SellerReserveAllocation_settlementId_idx" ON "SellerReserveAllocation"("settlementId");

-- CreateIndex
CREATE INDEX "SellerReserveAllocation_status_idx" ON "SellerReserveAllocation"("status");

-- CreateIndex
CREATE INDEX "SellerReserveAllocation_releaseEligibleAt_idx" ON "SellerReserveAllocation"("releaseEligibleAt");

-- CreateIndex
CREATE INDEX "SellerReserveAllocation_sellerId_status_idx" ON "SellerReserveAllocation"("sellerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DebtRecoveryAllocation_idempotencyKey_key" ON "DebtRecoveryAllocation"("idempotencyKey");

-- CreateIndex
CREATE INDEX "DebtRecoveryAllocation_sellerId_idx" ON "DebtRecoveryAllocation"("sellerId");

-- CreateIndex
CREATE INDEX "DebtRecoveryAllocation_settlementId_idx" ON "DebtRecoveryAllocation"("settlementId");

-- CreateIndex
CREATE INDEX "DebtRecoveryAllocation_depositId_idx" ON "DebtRecoveryAllocation"("depositId");

-- CreateIndex
CREATE INDEX "DebtRecoveryAllocation_outstandingId_idx" ON "DebtRecoveryAllocation"("outstandingId");

-- CreateIndex
CREATE INDEX "DebtRecoveryAllocation_createdAt_idx" ON "DebtRecoveryAllocation"("createdAt");

-- CreateIndex
CREATE INDEX "FinancialRestriction_sellerId_idx" ON "FinancialRestriction"("sellerId");

-- CreateIndex
CREATE INDEX "FinancialRestriction_restrictionType_idx" ON "FinancialRestriction"("restrictionType");

-- CreateIndex
CREATE INDEX "FinancialRestriction_status_idx" ON "FinancialRestriction"("status");

-- CreateIndex
CREATE INDEX "FinancialRestriction_sellerId_status_idx" ON "FinancialRestriction"("sellerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReconciliationRun_runNumber_key" ON "ReconciliationRun"("runNumber");

-- CreateIndex
CREATE INDEX "ReconciliationRun_runNumber_idx" ON "ReconciliationRun"("runNumber");

-- CreateIndex
CREATE INDEX "ReconciliationRun_status_idx" ON "ReconciliationRun"("status");

-- CreateIndex
CREATE INDEX "ReconciliationRun_startedAt_idx" ON "ReconciliationRun"("startedAt");

-- CreateIndex
CREATE INDEX "ReconciliationException_runId_idx" ON "ReconciliationException"("runId");

-- CreateIndex
CREATE INDEX "ReconciliationException_sellerId_idx" ON "ReconciliationException"("sellerId");

-- CreateIndex
CREATE INDEX "ReconciliationException_status_idx" ON "ReconciliationException"("status");

-- CreateIndex
CREATE INDEX "ReconciliationException_severity_idx" ON "ReconciliationException"("severity");

-- CreateIndex
CREATE INDEX "SellerSavedWallet_sellerId_idx" ON "SellerSavedWallet"("sellerId");

-- CreateIndex
CREATE UNIQUE INDEX "Commission_sellerOrderId_key" ON "Commission"("sellerOrderId");

-- CreateIndex
CREATE INDEX "Refund_orderId_idx" ON "Refund"("orderId");

-- CreateIndex
CREATE INDEX "Dispute_customerId_idx" ON "Dispute"("customerId");

-- CreateIndex
CREATE INDEX "Dispute_sellerId_idx" ON "Dispute"("sellerId");

-- CreateIndex
CREATE INDEX "Dispute_status_idx" ON "Dispute"("status");

-- CreateIndex
CREATE INDEX "Dispute_orderId_idx" ON "Dispute"("orderId");

-- CreateIndex
CREATE INDEX "Dispute_createdAt_idx" ON "Dispute"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_userId_idx" ON "AuditLog"("userId");

-- CreateIndex
CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SystemSetting_key_key" ON "SystemSetting"("key");

-- CreateIndex
CREATE INDEX "SystemSetting_key_idx" ON "SystemSetting"("key");

-- CreateIndex
CREATE INDEX "LauncherIconConfig_applicationType_platform_idx" ON "LauncherIconConfig"("applicationType", "platform");

-- CreateIndex
CREATE INDEX "LauncherIconConfig_seasonalEnabled_idx" ON "LauncherIconConfig"("seasonalEnabled");

-- CreateIndex
CREATE UNIQUE INDEX "LauncherIconConfig_applicationType_platform_key" ON "LauncherIconConfig"("applicationType", "platform");

-- CreateIndex
CREATE INDEX "SocialFollow_followedUserId_relationshipType_idx" ON "SocialFollow"("followedUserId", "relationshipType");

-- CreateIndex
CREATE INDEX "SocialFollow_followerUserId_relationshipType_idx" ON "SocialFollow"("followerUserId", "relationshipType");

-- CreateIndex
CREATE INDEX "SocialFollow_status_idx" ON "SocialFollow"("status");

-- CreateIndex
CREATE INDEX "SocialFollow_createdAt_idx" ON "SocialFollow"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SocialFollow_followerUserId_followedUserId_relationshipType_key" ON "SocialFollow"("followerUserId", "followedUserId", "relationshipType");

-- CreateIndex
CREATE INDEX "FollowCounter_userId_idx" ON "FollowCounter"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "FollowCounter_userId_relationshipType_key" ON "FollowCounter"("userId", "relationshipType");

-- CreateIndex
CREATE UNIQUE INDEX "UserFollowPrivacy_userId_key" ON "UserFollowPrivacy"("userId");

-- CreateIndex
CREATE INDEX "UserBlock_blockerUserId_idx" ON "UserBlock"("blockerUserId");

-- CreateIndex
CREATE INDEX "UserBlock_blockedUserId_idx" ON "UserBlock"("blockedUserId");

-- CreateIndex
CREATE UNIQUE INDEX "UserBlock_blockerUserId_blockedUserId_key" ON "UserBlock"("blockerUserId", "blockedUserId");

-- CreateIndex
CREATE UNIQUE INDEX "StoreEnhancement_storeId_key" ON "StoreEnhancement"("storeId");

-- CreateIndex
CREATE INDEX "StoreEnhancement_storeId_idx" ON "StoreEnhancement"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_slug_key" ON "Campaign"("slug");

-- CreateIndex
CREATE INDEX "Campaign_status_idx" ON "Campaign"("status");

-- CreateIndex
CREATE INDEX "Campaign_startAt_idx" ON "Campaign"("startAt");

-- CreateIndex
CREATE INDEX "Campaign_endAt_idx" ON "Campaign"("endAt");

-- CreateIndex
CREATE INDEX "Campaign_priority_idx" ON "Campaign"("priority");

-- CreateIndex
CREATE INDEX "Campaign_ownerId_idx" ON "Campaign"("ownerId");

-- CreateIndex
CREATE INDEX "Campaign_campaignType_idx" ON "Campaign"("campaignType");

-- CreateIndex
CREATE INDEX "Campaign_badgeEnabled_idx" ON "Campaign"("badgeEnabled");

-- CreateIndex
CREATE INDEX "CampaignBadgeAsset_campaignId_idx" ON "CampaignBadgeAsset"("campaignId");

-- CreateIndex
CREATE INDEX "CampaignBadgeAsset_campaignId_locale_idx" ON "CampaignBadgeAsset"("campaignId", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "BannerPlacement_key_key" ON "BannerPlacement"("key");

-- CreateIndex
CREATE INDEX "BannerPlacement_key_idx" ON "BannerPlacement"("key");

-- CreateIndex
CREATE INDEX "BannerPlacement_pageType_idx" ON "BannerPlacement"("pageType");

-- CreateIndex
CREATE INDEX "BannerPlacement_isActive_idx" ON "BannerPlacement"("isActive");

-- CreateIndex
CREATE INDEX "DeepLink_type_idx" ON "DeepLink"("type");

-- CreateIndex
CREATE INDEX "DeepLink_targetId_idx" ON "DeepLink"("targetId");

-- CreateIndex
CREATE INDEX "PromotionalBanner_campaignId_idx" ON "PromotionalBanner"("campaignId");

-- CreateIndex
CREATE INDEX "PromotionalBanner_placementId_idx" ON "PromotionalBanner"("placementId");

-- CreateIndex
CREATE INDEX "PromotionalBanner_status_idx" ON "PromotionalBanner"("status");

-- CreateIndex
CREATE INDEX "PromotionalBanner_startAt_idx" ON "PromotionalBanner"("startAt");

-- CreateIndex
CREATE INDEX "PromotionalBanner_endAt_idx" ON "PromotionalBanner"("endAt");

-- CreateIndex
CREATE INDEX "PromotionalBanner_priority_idx" ON "PromotionalBanner"("priority");

-- CreateIndex
CREATE INDEX "PromotionalBanner_displayOrder_idx" ON "PromotionalBanner"("displayOrder");

-- CreateIndex
CREATE INDEX "PromotionalBanner_isActive_idx" ON "PromotionalBanner"("isActive");

-- CreateIndex
CREATE INDEX "BannerTranslation_bannerId_idx" ON "BannerTranslation"("bannerId");

-- CreateIndex
CREATE INDEX "BannerTranslation_locale_idx" ON "BannerTranslation"("locale");

-- CreateIndex
CREATE UNIQUE INDEX "BannerTranslation_bannerId_locale_key" ON "BannerTranslation"("bannerId", "locale");

-- CreateIndex
CREATE INDEX "CampaignTargetingRule_campaignId_idx" ON "CampaignTargetingRule"("campaignId");

-- CreateIndex
CREATE INDEX "CampaignTargetingRule_bannerId_idx" ON "CampaignTargetingRule"("bannerId");

-- CreateIndex
CREATE INDEX "CampaignTargetingRule_ruleType_idx" ON "CampaignTargetingRule"("ruleType");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignAudienceSegment_slug_key" ON "CampaignAudienceSegment"("slug");

-- CreateIndex
CREATE INDEX "CampaignSchedule_campaignId_idx" ON "CampaignSchedule"("campaignId");

-- CreateIndex
CREATE INDEX "BannerAnalyticsEvent_bannerId_idx" ON "BannerAnalyticsEvent"("bannerId");

-- CreateIndex
CREATE INDEX "BannerAnalyticsEvent_campaignId_idx" ON "BannerAnalyticsEvent"("campaignId");

-- CreateIndex
CREATE INDEX "BannerAnalyticsEvent_placementId_idx" ON "BannerAnalyticsEvent"("placementId");

-- CreateIndex
CREATE INDEX "BannerAnalyticsEvent_eventType_idx" ON "BannerAnalyticsEvent"("eventType");

-- CreateIndex
CREATE INDEX "BannerAnalyticsEvent_customerId_idx" ON "BannerAnalyticsEvent"("customerId");

-- CreateIndex
CREATE INDEX "BannerAnalyticsEvent_sessionId_idx" ON "BannerAnalyticsEvent"("sessionId");

-- CreateIndex
CREATE INDEX "BannerAnalyticsEvent_createdAt_idx" ON "BannerAnalyticsEvent"("createdAt");

-- CreateIndex
CREATE INDEX "CampaignAttribution_campaignId_idx" ON "CampaignAttribution"("campaignId");

-- CreateIndex
CREATE INDEX "CampaignAttribution_bannerId_idx" ON "CampaignAttribution"("bannerId");

-- CreateIndex
CREATE INDEX "CampaignAttribution_customerId_idx" ON "CampaignAttribution"("customerId");

-- CreateIndex
CREATE INDEX "CampaignAttribution_orderId_idx" ON "CampaignAttribution"("orderId");

-- CreateIndex
CREATE INDEX "BannerFrequencyCap_bannerId_idx" ON "BannerFrequencyCap"("bannerId");

-- CreateIndex
CREATE INDEX "BannerFrequencyCap_campaignId_idx" ON "BannerFrequencyCap"("campaignId");

-- CreateIndex
CREATE INDEX "CampaignVariant_campaignId_idx" ON "CampaignVariant"("campaignId");

-- CreateIndex
CREATE INDEX "CampaignVariant_bannerId_idx" ON "CampaignVariant"("bannerId");

-- CreateIndex
CREATE INDEX "CampaignProduct_campaignId_status_idx" ON "CampaignProduct"("campaignId", "status");

-- CreateIndex
CREATE INDEX "CampaignProduct_sellerId_idx" ON "CampaignProduct"("sellerId");

-- CreateIndex
CREATE INDEX "CampaignProduct_storeId_idx" ON "CampaignProduct"("storeId");

-- CreateIndex
CREATE INDEX "CampaignProduct_productId_idx" ON "CampaignProduct"("productId");

-- CreateIndex
CREATE INDEX "CampaignProduct_status_idx" ON "CampaignProduct"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignProduct_campaignId_productId_variantId_key" ON "CampaignProduct"("campaignId", "productId", "variantId");

-- CreateIndex
CREATE INDEX "CampaignSeller_campaignId_idx" ON "CampaignSeller"("campaignId");

-- CreateIndex
CREATE INDEX "CampaignSeller_sellerId_idx" ON "CampaignSeller"("sellerId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSeller_campaignId_sellerId_key" ON "CampaignSeller"("campaignId", "sellerId");

-- CreateIndex
CREATE INDEX "SellerPromotionPackage_status_idx" ON "SellerPromotionPackage"("status");

-- CreateIndex
CREATE INDEX "SellerPromotionPackage_placementKey_idx" ON "SellerPromotionPackage"("placementKey");

-- CreateIndex
CREATE INDEX "SellerPromotion_sellerId_status_idx" ON "SellerPromotion"("sellerId", "status");

-- CreateIndex
CREATE INDEX "SellerPromotion_placementKey_status_idx" ON "SellerPromotion"("placementKey", "status");

-- CreateIndex
CREATE INDEX "SellerPromotion_startAt_endAt_idx" ON "SellerPromotion"("startAt", "endAt");

-- CreateIndex
CREATE INDEX "SellerPromotion_status_idx" ON "SellerPromotion"("status");

-- CreateIndex
CREATE INDEX "SellerPromotion_createdAt_idx" ON "SellerPromotion"("createdAt");

-- CreateIndex
CREATE INDEX "SellerPromotionItem_promotionId_idx" ON "SellerPromotionItem"("promotionId");

-- CreateIndex
CREATE INDEX "SellerPromotionItem_productId_idx" ON "SellerPromotionItem"("productId");

-- CreateIndex
CREATE INDEX "SellerPromotionItem_storeId_idx" ON "SellerPromotionItem"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "SellerPromotionPayment_idempotencyKey_key" ON "SellerPromotionPayment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SellerPromotionPayment_promotionId_idx" ON "SellerPromotionPayment"("promotionId");

-- CreateIndex
CREATE INDEX "SellerPromotionPayment_sellerId_idx" ON "SellerPromotionPayment"("sellerId");

-- CreateIndex
CREATE INDEX "SellerPromotionPayment_idempotencyKey_idx" ON "SellerPromotionPayment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SellerPromotionPayment_createdAt_idx" ON "SellerPromotionPayment"("createdAt");

-- CreateIndex
CREATE INDEX "PromotionDailyStats_promotionId_idx" ON "PromotionDailyStats"("promotionId");

-- CreateIndex
CREATE INDEX "PromotionDailyStats_date_idx" ON "PromotionDailyStats"("date");

-- CreateIndex
CREATE UNIQUE INDEX "PromotionDailyStats_promotionId_date_key" ON "PromotionDailyStats"("promotionId", "date");

-- CreateIndex
CREATE INDEX "SponsoredProductServing_promotionId_eventType_idx" ON "SponsoredProductServing"("promotionId", "eventType");

-- CreateIndex
CREATE INDEX "SponsoredProductServing_customerId_promotionId_idx" ON "SponsoredProductServing"("customerId", "promotionId");

-- CreateIndex
CREATE INDEX "SponsoredProductServing_sessionId_promotionId_idx" ON "SponsoredProductServing"("sessionId", "promotionId");

-- CreateIndex
CREATE INDEX "SponsoredProductServing_createdAt_idx" ON "SponsoredProductServing"("createdAt");

-- CreateIndex
CREATE INDEX "SponsoredProductServing_idempotencyKey_idx" ON "SponsoredProductServing"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SearchHistory_userId_updatedAt_idx" ON "SearchHistory"("userId", "updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "SearchHistory_userId_query_key" ON "SearchHistory"("userId", "query");

-- CreateIndex
CREATE INDEX "SearchQueryLog_normalizedQuery_createdAt_idx" ON "SearchQueryLog"("normalizedQuery", "createdAt");

-- CreateIndex
CREATE INDEX "SearchQueryLog_createdAt_idx" ON "SearchQueryLog"("createdAt");

-- CreateIndex
CREATE INDEX "SearchQueryLog_hasResults_createdAt_idx" ON "SearchQueryLog"("hasResults", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RefundReason_code_key" ON "RefundReason"("code");

-- CreateIndex
CREATE INDEX "RefundReason_isActive_idx" ON "RefundReason"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "RefundRequest_refundNumber_key" ON "RefundRequest"("refundNumber");

-- CreateIndex
CREATE INDEX "RefundRequest_orderId_idx" ON "RefundRequest"("orderId");

-- CreateIndex
CREATE INDEX "RefundRequest_sellerOrderId_idx" ON "RefundRequest"("sellerOrderId");

-- CreateIndex
CREATE INDEX "RefundRequest_customerId_idx" ON "RefundRequest"("customerId");

-- CreateIndex
CREATE INDEX "RefundRequest_sellerId_idx" ON "RefundRequest"("sellerId");

-- CreateIndex
CREATE INDEX "RefundRequest_status_idx" ON "RefundRequest"("status");

-- CreateIndex
CREATE INDEX "RefundRequest_createdAt_idx" ON "RefundRequest"("createdAt");

-- CreateIndex
CREATE INDEX "RefundRequest_customerId_createdAt_idx" ON "RefundRequest"("customerId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "RefundRequest_sellerId_status_createdAt_idx" ON "RefundRequest"("sellerId", "status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "SellerRefundDecision_refundId_idx" ON "SellerRefundDecision"("refundId");

-- CreateIndex
CREATE INDEX "SellerRefundDecision_sellerId_idx" ON "SellerRefundDecision"("sellerId");

-- CreateIndex
CREATE INDEX "CustomerRefundDecision_refundId_idx" ON "CustomerRefundDecision"("refundId");

-- CreateIndex
CREATE INDEX "CustomerRefundDecision_customerId_idx" ON "CustomerRefundDecision"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundExecutionLock_refundId_key" ON "RefundExecutionLock"("refundId");

-- CreateIndex
CREATE INDEX "RefundExecutionLock_refundId_idx" ON "RefundExecutionLock"("refundId");

-- CreateIndex
CREATE INDEX "RefundAdjustment_refundId_idx" ON "RefundAdjustment"("refundId");

-- CreateIndex
CREATE INDEX "RefundAdjustment_adminId_idx" ON "RefundAdjustment"("adminId");

-- CreateIndex
CREATE INDEX "CustomerSavedWallet_userId_idx" ON "CustomerSavedWallet"("userId");

-- CreateIndex
CREATE INDEX "CustomerWalletWithdrawal_userId_idx" ON "CustomerWalletWithdrawal"("userId");

-- CreateIndex
CREATE INDEX "CustomerWalletWithdrawal_status_idx" ON "CustomerWalletWithdrawal"("status");

-- CreateIndex
CREATE INDEX "CustomerWalletWithdrawal_createdAt_idx" ON "CustomerWalletWithdrawal"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WalletAccount_userId_key" ON "WalletAccount"("userId");

-- CreateIndex
CREATE INDEX "WalletAccount_userId_idx" ON "WalletAccount"("userId");

-- CreateIndex
CREATE INDEX "WalletLedgerEntry_walletAccountId_idx" ON "WalletLedgerEntry"("walletAccountId");

-- CreateIndex
CREATE INDEX "WalletLedgerEntry_referenceType_referenceId_idx" ON "WalletLedgerEntry"("referenceType", "referenceId");

-- CreateIndex
CREATE INDEX "WalletLedgerEntry_createdAt_idx" ON "WalletLedgerEntry"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WalletTransaction_referenceNumber_key" ON "WalletTransaction"("referenceNumber");

-- CreateIndex
CREATE INDEX "WalletTransaction_walletAccountId_idx" ON "WalletTransaction"("walletAccountId");

-- CreateIndex
CREATE INDEX "WalletTransaction_refundId_idx" ON "WalletTransaction"("refundId");

-- CreateIndex
CREATE INDEX "WalletTransaction_type_idx" ON "WalletTransaction"("type");

-- CreateIndex
CREATE INDEX "WalletTransaction_status_idx" ON "WalletTransaction"("status");

-- CreateIndex
CREATE INDEX "WalletTransaction_walletAccountId_createdAt_idx" ON "WalletTransaction"("walletAccountId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "WalletTransaction_refundId_type_key" ON "WalletTransaction"("refundId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "ManualWalletTransferRequest_refundId_key" ON "ManualWalletTransferRequest"("refundId");

-- CreateIndex
CREATE INDEX "ManualWalletTransferRequest_customerId_idx" ON "ManualWalletTransferRequest"("customerId");

-- CreateIndex
CREATE INDEX "ManualWalletTransferRequest_status_idx" ON "ManualWalletTransferRequest"("status");

-- CreateIndex
CREATE INDEX "ManualWalletTransferRequest_walletProvider_idx" ON "ManualWalletTransferRequest"("walletProvider");

-- CreateIndex
CREATE INDEX "ManualWalletTransferRequest_createdAt_idx" ON "ManualWalletTransferRequest"("createdAt");

-- CreateIndex
CREATE INDEX "TransferProof_transferId_idx" ON "TransferProof"("transferId");

-- CreateIndex
CREATE INDEX "TransferProof_uploadedBy_idx" ON "TransferProof"("uploadedBy");

-- CreateIndex
CREATE INDEX "RefundRequestItem_refundRequestId_idx" ON "RefundRequestItem"("refundRequestId");

-- CreateIndex
CREATE INDEX "RefundRequestItem_orderItemId_idx" ON "RefundRequestItem"("orderItemId");

-- CreateIndex
CREATE INDEX "RefundEvidence_refundRequestId_idx" ON "RefundEvidence"("refundRequestId");

-- CreateIndex
CREATE INDEX "RefundEvidence_uploadedBy_idx" ON "RefundEvidence"("uploadedBy");

-- CreateIndex
CREATE INDEX "RefundStatusHistory_refundRequestId_idx" ON "RefundStatusHistory"("refundRequestId");

-- CreateIndex
CREATE INDEX "RefundStatusHistory_changedBy_idx" ON "RefundStatusHistory"("changedBy");

-- CreateIndex
CREATE INDEX "RefundMessage_refundRequestId_idx" ON "RefundMessage"("refundRequestId");

-- CreateIndex
CREATE INDEX "RefundMessage_senderId_idx" ON "RefundMessage"("senderId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialTransaction_transactionNumber_key" ON "FinancialTransaction"("transactionNumber");

-- CreateIndex
CREATE INDEX "FinancialTransaction_orderId_idx" ON "FinancialTransaction"("orderId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_refundRequestId_idx" ON "FinancialTransaction"("refundRequestId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_sellerId_idx" ON "FinancialTransaction"("sellerId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_type_idx" ON "FinancialTransaction"("type");

-- CreateIndex
CREATE INDEX "FinancialTransaction_createdAt_idx" ON "FinancialTransaction"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RefundSnapshot_refundRequestId_key" ON "RefundSnapshot"("refundRequestId");

-- CreateIndex
CREATE INDEX "RecommendationEvent_userId_eventType_idx" ON "RecommendationEvent"("userId", "eventType");

-- CreateIndex
CREATE INDEX "RecommendationEvent_sessionId_eventType_idx" ON "RecommendationEvent"("sessionId", "eventType");

-- CreateIndex
CREATE INDEX "RecommendationEvent_productId_timestamp_idx" ON "RecommendationEvent"("productId", "timestamp");

-- CreateIndex
CREATE INDEX "RecommendationEvent_eventType_timestamp_idx" ON "RecommendationEvent"("eventType", "timestamp");

-- CreateIndex
CREATE INDEX "RecommendationEvent_categoryId_timestamp_idx" ON "RecommendationEvent"("categoryId", "timestamp");

-- CreateIndex
CREATE INDEX "RecommendationEvent_sellerId_timestamp_idx" ON "RecommendationEvent"("sellerId", "timestamp");

-- CreateIndex
CREATE INDEX "RecommendationEvent_timestamp_idx" ON "RecommendationEvent"("timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "UserRecommendationProfile_userId_key" ON "UserRecommendationProfile"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "UserRecommendationProfile_sessionId_key" ON "UserRecommendationProfile"("sessionId");

-- CreateIndex
CREATE INDEX "UserRecommendationProfile_userId_idx" ON "UserRecommendationProfile"("userId");

-- CreateIndex
CREATE INDEX "UserRecommendationProfile_sessionId_idx" ON "UserRecommendationProfile"("sessionId");

-- CreateIndex
CREATE INDEX "UserRecommendationProfile_lastActiveAt_idx" ON "UserRecommendationProfile"("lastActiveAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProductFeature_productId_key" ON "ProductFeature"("productId");

-- CreateIndex
CREATE INDEX "ProductFeature_popularityScore_idx" ON "ProductFeature"("popularityScore");

-- CreateIndex
CREATE INDEX "ProductFeature_trendingScore_idx" ON "ProductFeature"("trendingScore");

-- CreateIndex
CREATE INDEX "ProductFeature_categoryId_idx" ON "ProductFeature"("categoryId");

-- CreateIndex
CREATE INDEX "ProductFeature_sellerId_idx" ON "ProductFeature"("sellerId");

-- CreateIndex
CREATE INDEX "ProductFeature_isActive_idx" ON "ProductFeature"("isActive");

-- CreateIndex
CREATE INDEX "ProductSimilarity_productId_similarityScore_idx" ON "ProductSimilarity"("productId", "similarityScore");

-- CreateIndex
CREATE INDEX "ProductSimilarity_similarProductId_idx" ON "ProductSimilarity"("similarProductId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductSimilarity_productId_similarProductId_key" ON "ProductSimilarity"("productId", "similarProductId");

-- CreateIndex
CREATE INDEX "ProductAssociation_productId_score_idx" ON "ProductAssociation"("productId", "score");

-- CreateIndex
CREATE INDEX "ProductAssociation_relatedProductId_idx" ON "ProductAssociation"("relatedProductId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductAssociation_productId_relatedProductId_key" ON "ProductAssociation"("productId", "relatedProductId");

-- CreateIndex
CREATE UNIQUE INDEX "RecommendationCache_cacheKey_key" ON "RecommendationCache"("cacheKey");

-- CreateIndex
CREATE INDEX "RecommendationCache_cacheKey_idx" ON "RecommendationCache"("cacheKey");

-- CreateIndex
CREATE INDEX "RecommendationCache_cacheType_idx" ON "RecommendationCache"("cacheType");

-- CreateIndex
CREATE INDEX "RecommendationCache_expiresAt_idx" ON "RecommendationCache"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "RecommendationModel_modelVersion_key" ON "RecommendationModel"("modelVersion");

-- CreateIndex
CREATE INDEX "RecommendationModel_modelVersion_idx" ON "RecommendationModel"("modelVersion");

-- CreateIndex
CREATE INDEX "RecommendationModel_status_idx" ON "RecommendationModel"("status");

-- CreateIndex
CREATE INDEX "RecommendationModel_isProduction_idx" ON "RecommendationModel"("isProduction");

-- CreateIndex
CREATE UNIQUE INDEX "RecommendationExperiment_experimentName_key" ON "RecommendationExperiment"("experimentName");

-- CreateIndex
CREATE INDEX "RecommendationExperiment_experimentName_idx" ON "RecommendationExperiment"("experimentName");

-- CreateIndex
CREATE INDEX "RecommendationExperiment_status_idx" ON "RecommendationExperiment"("status");

-- CreateIndex
CREATE INDEX "RecommendationMetric_date_idx" ON "RecommendationMetric"("date");

-- CreateIndex
CREATE INDEX "RecommendationMetric_modelVersion_idx" ON "RecommendationMetric"("modelVersion");

-- CreateIndex
CREATE INDEX "RecommendationMetric_experimentId_idx" ON "RecommendationMetric"("experimentId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportConversation_conversationId_key" ON "SupportConversation"("conversationId");

-- CreateIndex
CREATE INDEX "SupportConversation_status_idx" ON "SupportConversation"("status");

-- CreateIndex
CREATE INDEX "SupportConversation_assignedAgentId_idx" ON "SupportConversation"("assignedAgentId");

-- CreateIndex
CREATE INDEX "SupportConversation_departmentId_idx" ON "SupportConversation"("departmentId");

-- CreateIndex
CREATE INDEX "SupportConversation_priority_idx" ON "SupportConversation"("priority");

-- CreateIndex
CREATE INDEX "SupportConversation_updatedAt_idx" ON "SupportConversation"("updatedAt");

-- CreateIndex
CREATE INDEX "SupportConversation_createdAt_idx" ON "SupportConversation"("createdAt");

-- CreateIndex
CREATE INDEX "SupportConversation_requesterId_idx" ON "SupportConversation"("requesterId");

-- CreateIndex
CREATE INDEX "SupportConversation_status_priority_createdAt_idx" ON "SupportConversation"("status", "priority", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupportTicket_ticketNumber_key" ON "SupportTicket"("ticketNumber");

-- CreateIndex
CREATE UNIQUE INDEX "SupportTicket_supportConversationId_key" ON "SupportTicket"("supportConversationId");

-- CreateIndex
CREATE INDEX "SupportTicket_ticketNumber_idx" ON "SupportTicket"("ticketNumber");

-- CreateIndex
CREATE INDEX "SupportTicket_requesterId_idx" ON "SupportTicket"("requesterId");

-- CreateIndex
CREATE INDEX "SupportTicket_status_idx" ON "SupportTicket"("status");

-- CreateIndex
CREATE INDEX "SupportTicket_assignedAgentId_idx" ON "SupportTicket"("assignedAgentId");

-- CreateIndex
CREATE INDEX "SupportTicket_departmentId_idx" ON "SupportTicket"("departmentId");

-- CreateIndex
CREATE INDEX "SupportTicket_relatedOrderId_idx" ON "SupportTicket"("relatedOrderId");

-- CreateIndex
CREATE INDEX "SupportTicket_relatedSellerOrderId_idx" ON "SupportTicket"("relatedSellerOrderId");

-- CreateIndex
CREATE INDEX "SupportTicket_relatedProductId_idx" ON "SupportTicket"("relatedProductId");

-- CreateIndex
CREATE INDEX "SupportCategory_active_idx" ON "SupportCategory"("active");

-- CreateIndex
CREATE INDEX "SupportCategory_requesterType_idx" ON "SupportCategory"("requesterType");

-- CreateIndex
CREATE UNIQUE INDEX "SupportDepartment_name_key" ON "SupportDepartment"("name");

-- CreateIndex
CREATE INDEX "SupportDepartment_active_idx" ON "SupportDepartment"("active");

-- CreateIndex
CREATE UNIQUE INDEX "SupportAgent_adminUserId_key" ON "SupportAgent"("adminUserId");

-- CreateIndex
CREATE INDEX "SupportAgent_active_idx" ON "SupportAgent"("active");

-- CreateIndex
CREATE INDEX "SupportAgent_status_idx" ON "SupportAgent"("status");

-- CreateIndex
CREATE INDEX "SupportAgent_online_idx" ON "SupportAgent"("online");

-- CreateIndex
CREATE INDEX "SupportAgentDepartment_agentId_idx" ON "SupportAgentDepartment"("agentId");

-- CreateIndex
CREATE INDEX "SupportAgentDepartment_departmentId_idx" ON "SupportAgentDepartment"("departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportAgentDepartment_agentId_departmentId_key" ON "SupportAgentDepartment"("agentId", "departmentId");

-- CreateIndex
CREATE INDEX "SupportConversationTransfer_conversationId_idx" ON "SupportConversationTransfer"("conversationId");

-- CreateIndex
CREATE INDEX "SupportQuickReply_departmentId_idx" ON "SupportQuickReply"("departmentId");

-- CreateIndex
CREATE INDEX "SupportQuickReply_active_idx" ON "SupportQuickReply"("active");

-- CreateIndex
CREATE INDEX "SupportFaq_categoryId_idx" ON "SupportFaq"("categoryId");

-- CreateIndex
CREATE INDEX "SupportFaq_active_idx" ON "SupportFaq"("active");

-- CreateIndex
CREATE INDEX "SupportRating_conversationId_idx" ON "SupportRating"("conversationId");

-- CreateIndex
CREATE INDEX "SupportRating_ticketId_idx" ON "SupportRating"("ticketId");

-- CreateIndex
CREATE INDEX "SupportRating_rating_idx" ON "SupportRating"("rating");

-- CreateIndex
CREATE UNIQUE INDEX "SupportRating_conversationId_userId_key" ON "SupportRating"("conversationId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportSlaPolicy_priority_key" ON "SupportSlaPolicy"("priority");

-- CreateIndex
CREATE UNIQUE INDEX "RewardAccount_customerId_key" ON "RewardAccount"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "RewardAccount_referralCode_key" ON "RewardAccount"("referralCode");

-- CreateIndex
CREATE INDEX "RewardAccount_customerId_idx" ON "RewardAccount"("customerId");

-- CreateIndex
CREATE INDEX "RewardAccount_referralCode_idx" ON "RewardAccount"("referralCode");

-- CreateIndex
CREATE INDEX "RewardAccount_riskFlag_idx" ON "RewardAccount"("riskFlag");

-- CreateIndex
CREATE INDEX "CoinLot_customerId_status_expiresAt_idx" ON "CoinLot"("customerId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "CoinLot_status_expiresAt_idx" ON "CoinLot"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "CoinLot_accountId_idx" ON "CoinLot"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "CoinTransaction_idempotencyKey_key" ON "CoinTransaction"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CoinTransaction_customerId_createdAt_idx" ON "CoinTransaction"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "CoinTransaction_type_createdAt_idx" ON "CoinTransaction"("type", "createdAt");

-- CreateIndex
CREATE INDEX "CoinTransaction_referenceType_referenceId_idx" ON "CoinTransaction"("referenceType", "referenceId");

-- CreateIndex
CREATE INDEX "CoinTransaction_idempotencyKey_idx" ON "CoinTransaction"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CoinTransaction_accountId_idx" ON "CoinTransaction"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "CoinReservation_idempotencyKey_key" ON "CoinReservation"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CoinReservation_customerId_status_idx" ON "CoinReservation"("customerId", "status");

-- CreateIndex
CREATE INDEX "CoinReservation_orderId_idx" ON "CoinReservation"("orderId");

-- CreateIndex
CREATE INDEX "CoinReservation_expiresAt_idx" ON "CoinReservation"("expiresAt");

-- CreateIndex
CREATE INDEX "CoinReservation_idempotencyKey_idx" ON "CoinReservation"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "RewardRuleConfig_key_key" ON "RewardRuleConfig"("key");

-- CreateIndex
CREATE INDEX "RewardMission_status_startAt_endAt_idx" ON "RewardMission"("status", "startAt", "endAt");

-- CreateIndex
CREATE INDEX "RewardMission_type_idx" ON "RewardMission"("type");

-- CreateIndex
CREATE INDEX "CustomerMissionProgress_customerId_completed_idx" ON "CustomerMissionProgress"("customerId", "completed");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerMissionProgress_customerId_missionId_key" ON "CustomerMissionProgress"("customerId", "missionId");

-- CreateIndex
CREATE INDEX "DailyCheckin_customerId_createdAt_idx" ON "DailyCheckin"("customerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DailyCheckin_customerId_checkinDate_key" ON "DailyCheckin"("customerId", "checkinDate");

-- CreateIndex
CREATE UNIQUE INDEX "DailyCheckinSchedule_dayNumber_key" ON "DailyCheckinSchedule"("dayNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ReferralRecord_refereeId_key" ON "ReferralRecord"("refereeId");

-- CreateIndex
CREATE INDEX "ReferralRecord_referrerId_idx" ON "ReferralRecord"("referrerId");

-- CreateIndex
CREATE INDEX "ReferralRecord_refereeId_idx" ON "ReferralRecord"("refereeId");

-- CreateIndex
CREATE INDEX "ReferralRecord_referralCode_idx" ON "ReferralRecord"("referralCode");

-- CreateIndex
CREATE INDEX "ReferralRecord_status_idx" ON "ReferralRecord"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CoinCampaign_slug_key" ON "CoinCampaign"("slug");

-- CreateIndex
CREATE INDEX "CoinCampaign_status_startAt_endAt_idx" ON "CoinCampaign"("status", "startAt", "endAt");

-- CreateIndex
CREATE INDEX "CoinCampaign_sellerId_idx" ON "CoinCampaign"("sellerId");

-- CreateIndex
CREATE UNIQUE INDEX "SellerRewardBudget_sellerId_key" ON "SellerRewardBudget"("sellerId");

-- CreateIndex
CREATE INDEX "RewardAuditLog_adminId_createdAt_idx" ON "RewardAuditLog"("adminId", "createdAt");

-- CreateIndex
CREATE INDEX "RewardAuditLog_targetCustomerId_idx" ON "RewardAuditLog"("targetCustomerId");

-- CreateIndex
CREATE UNIQUE INDEX "FeatureFlag_key_key" ON "FeatureFlag"("key");

-- CreateIndex
CREATE INDEX "FeatureFlag_key_idx" ON "FeatureFlag"("key");

-- CreateIndex
CREATE INDEX "FeatureFlag_enabled_idx" ON "FeatureFlag"("enabled");

-- CreateIndex
CREATE INDEX "FeatureFlag_updatedAt_idx" ON "FeatureFlag"("updatedAt");

-- CreateIndex
CREATE INDEX "FeatureFlagAuditLog_featureKey_idx" ON "FeatureFlagAuditLog"("featureKey");

-- CreateIndex
CREATE INDEX "FeatureFlagAuditLog_changedBy_idx" ON "FeatureFlagAuditLog"("changedBy");

-- CreateIndex
CREATE INDEX "FeatureFlagAuditLog_createdAt_idx" ON "FeatureFlagAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "TaxRule_code_idx" ON "TaxRule"("code");

-- CreateIndex
CREATE INDEX "TaxRule_active_idx" ON "TaxRule"("active");

-- CreateIndex
CREATE INDEX "TaxRule_targetType_targetId_idx" ON "TaxRule"("targetType", "targetId");

-- CreateIndex
CREATE INDEX "TaxRule_priority_idx" ON "TaxRule"("priority");

-- CreateIndex
CREATE INDEX "TaxRule_effectiveFrom_effectiveUntil_idx" ON "TaxRule"("effectiveFrom", "effectiveUntil");

-- CreateIndex
CREATE INDEX "TaxExemption_entityType_entityId_idx" ON "TaxExemption"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "TaxExemption_active_idx" ON "TaxExemption"("active");

-- CreateIndex
CREATE INDEX "OrderTaxSnapshot_orderId_idx" ON "OrderTaxSnapshot"("orderId");

-- CreateIndex
CREATE INDEX "OrderTaxSnapshot_sellerOrderId_idx" ON "OrderTaxSnapshot"("sellerOrderId");

-- CreateIndex
CREATE INDEX "OrderTaxSnapshot_orderItemId_idx" ON "OrderTaxSnapshot"("orderItemId");

-- CreateIndex
CREATE INDEX "OrderTaxSnapshot_sellerId_idx" ON "OrderTaxSnapshot"("sellerId");

-- CreateIndex
CREATE INDEX "OrderTaxSnapshot_taxRuleId_idx" ON "OrderTaxSnapshot"("taxRuleId");

-- CreateIndex
CREATE INDEX "OrderTaxSnapshot_calculatedAt_idx" ON "OrderTaxSnapshot"("calculatedAt");

-- CreateIndex
CREATE INDEX "RefundTaxRecord_refundId_idx" ON "RefundTaxRecord"("refundId");

-- CreateIndex
CREATE INDEX "RefundTaxRecord_orderId_idx" ON "RefundTaxRecord"("orderId");

-- CreateIndex
CREATE INDEX "RefundTaxRecord_orderItemId_idx" ON "RefundTaxRecord"("orderItemId");

-- CreateIndex
CREATE INDEX "TaxAuditLog_ruleId_idx" ON "TaxAuditLog"("ruleId");

-- CreateIndex
CREATE INDEX "TaxAuditLog_exemptionId_idx" ON "TaxAuditLog"("exemptionId");

-- CreateIndex
CREATE INDEX "TaxAuditLog_adminId_idx" ON "TaxAuditLog"("adminId");

-- CreateIndex
CREATE INDEX "TaxAuditLog_action_idx" ON "TaxAuditLog"("action");

-- CreateIndex
CREATE INDEX "TaxAuditLog_createdAt_idx" ON "TaxAuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Settlement_settlementNumber_key" ON "Settlement"("settlementNumber");

-- CreateIndex
CREATE INDEX "Settlement_sellerId_idx" ON "Settlement"("sellerId");

-- CreateIndex
CREATE INDEX "Settlement_status_idx" ON "Settlement"("status");

-- CreateIndex
CREATE INDEX "Settlement_settlementNumber_idx" ON "Settlement"("settlementNumber");

-- CreateIndex
CREATE INDEX "Settlement_periodStart_periodEnd_idx" ON "Settlement"("periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "Settlement_createdAt_idx" ON "Settlement"("createdAt");

-- CreateIndex
CREATE INDEX "Settlement_sellerId_status_createdAt_idx" ON "Settlement"("sellerId", "status", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "SettlementItem_sellerOrderId_key" ON "SettlementItem"("sellerOrderId");

-- CreateIndex
CREATE INDEX "SettlementItem_settlementId_idx" ON "SettlementItem"("settlementId");

-- CreateIndex
CREATE INDEX "SettlementItem_orderId_idx" ON "SettlementItem"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialStatement_statementNumber_key" ON "FinancialStatement"("statementNumber");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialStatement_settlementId_key" ON "FinancialStatement"("settlementId");

-- CreateIndex
CREATE INDEX "FinancialStatement_sellerId_statementType_periodStart_perio_idx" ON "FinancialStatement"("sellerId", "statementType", "periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "FinancialStatement_sellerId_idx" ON "FinancialStatement"("sellerId");

-- CreateIndex
CREATE INDEX "FinancialStatement_statementType_idx" ON "FinancialStatement"("statementType");

-- CreateIndex
CREATE INDEX "FinancialStatement_status_idx" ON "FinancialStatement"("status");

-- CreateIndex
CREATE INDEX "FinancialStatement_statementNumber_idx" ON "FinancialStatement"("statementNumber");

-- CreateIndex
CREATE INDEX "FinancialStatement_periodStart_periodEnd_idx" ON "FinancialStatement"("periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "FinancialStatement_settlementId_idx" ON "FinancialStatement"("settlementId");

-- CreateIndex
CREATE INDEX "FinancialStatement_withdrawalId_idx" ON "FinancialStatement"("withdrawalId");

-- CreateIndex
CREATE INDEX "FinancialStatement_createdAt_idx" ON "FinancialStatement"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StatementSnapshot_statementId_key" ON "StatementSnapshot"("statementId");

-- CreateIndex
CREATE INDEX "StatementSnapshot_sellerId_idx" ON "StatementSnapshot"("sellerId");

-- CreateIndex
CREATE INDEX "StatementSnapshot_statementType_idx" ON "StatementSnapshot"("statementType");

-- CreateIndex
CREATE INDEX "StatementSnapshot_createdAt_idx" ON "StatementSnapshot"("createdAt");

-- CreateIndex
CREATE INDEX "StatementLine_statementId_idx" ON "StatementLine"("statementId");

-- CreateIndex
CREATE INDEX "StatementLine_orderId_idx" ON "StatementLine"("orderId");

-- CreateIndex
CREATE INDEX "StatementLine_sellerOrderId_idx" ON "StatementLine"("sellerOrderId");

-- CreateIndex
CREATE INDEX "StatementLine_transactionId_idx" ON "StatementLine"("transactionId");

-- CreateIndex
CREATE INDEX "StatementLine_sourceId_idx" ON "StatementLine"("sourceId");

-- CreateIndex
CREATE INDEX "StatementLine_type_idx" ON "StatementLine"("type");

-- CreateIndex
CREATE INDEX "StatementLine_transactionDate_idx" ON "StatementLine"("transactionDate");

-- CreateIndex
CREATE UNIQUE INDEX "StatementSequence_statementType_year_key" ON "StatementSequence"("statementType", "year");

-- CreateIndex
CREATE INDEX "StatementVersionHistory_statementId_idx" ON "StatementVersionHistory"("statementId");

-- CreateIndex
CREATE INDEX "StatementAuditLog_statementId_idx" ON "StatementAuditLog"("statementId");

-- CreateIndex
CREATE INDEX "StatementAuditLog_statementType_idx" ON "StatementAuditLog"("statementType");

-- CreateIndex
CREATE INDEX "StatementAuditLog_actorId_idx" ON "StatementAuditLog"("actorId");

-- CreateIndex
CREATE INDEX "StatementAuditLog_action_idx" ON "StatementAuditLog"("action");

-- CreateIndex
CREATE INDEX "StatementAuditLog_createdAt_idx" ON "StatementAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "AnalyticsDailyMetric_date_idx" ON "AnalyticsDailyMetric"("date");

-- CreateIndex
CREATE INDEX "AnalyticsDailyMetric_sellerId_idx" ON "AnalyticsDailyMetric"("sellerId");

-- CreateIndex
CREATE UNIQUE INDEX "AnalyticsDailyMetric_date_sellerId_key" ON "AnalyticsDailyMetric"("date", "sellerId");

-- CreateIndex
CREATE INDEX "AnalyticsProductMetric_date_idx" ON "AnalyticsProductMetric"("date");

-- CreateIndex
CREATE INDEX "AnalyticsProductMetric_productId_idx" ON "AnalyticsProductMetric"("productId");

-- CreateIndex
CREATE INDEX "AnalyticsProductMetric_sellerId_idx" ON "AnalyticsProductMetric"("sellerId");

-- CreateIndex
CREATE UNIQUE INDEX "AnalyticsProductMetric_date_productId_key" ON "AnalyticsProductMetric"("date", "productId");

-- CreateIndex
CREATE INDEX "AnalyticsAlert_alertType_idx" ON "AnalyticsAlert"("alertType");

-- CreateIndex
CREATE INDEX "AnalyticsAlert_sellerId_idx" ON "AnalyticsAlert"("sellerId");

-- CreateIndex
CREATE INDEX "AnalyticsAlert_status_idx" ON "AnalyticsAlert"("status");

-- CreateIndex
CREATE INDEX "AnalyticsAlert_severity_idx" ON "AnalyticsAlert"("severity");

-- CreateIndex
CREATE INDEX "AnalyticsAlert_createdAt_idx" ON "AnalyticsAlert"("createdAt");

-- CreateIndex
CREATE INDEX "AnalyticsInsight_sellerId_idx" ON "AnalyticsInsight"("sellerId");

-- CreateIndex
CREATE INDEX "AnalyticsInsight_category_idx" ON "AnalyticsInsight"("category");

-- CreateIndex
CREATE INDEX "AnalyticsInsight_createdAt_idx" ON "AnalyticsInsight"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AnalyticsSnapshot_snapshotNumber_key" ON "AnalyticsSnapshot"("snapshotNumber");

-- CreateIndex
CREATE INDEX "AnalyticsSnapshot_snapshotNumber_idx" ON "AnalyticsSnapshot"("snapshotNumber");

-- CreateIndex
CREATE INDEX "AnalyticsSnapshot_snapshotType_idx" ON "AnalyticsSnapshot"("snapshotType");

-- CreateIndex
CREATE INDEX "AnalyticsSnapshot_sellerId_idx" ON "AnalyticsSnapshot"("sellerId");

-- CreateIndex
CREATE INDEX "AnalyticsSnapshot_createdAt_idx" ON "AnalyticsSnapshot"("createdAt");

-- CreateIndex
CREATE INDEX "AnalyticsAuditLog_actorId_idx" ON "AnalyticsAuditLog"("actorId");

-- CreateIndex
CREATE INDEX "AnalyticsAuditLog_sellerId_idx" ON "AnalyticsAuditLog"("sellerId");

-- CreateIndex
CREATE INDEX "AnalyticsAuditLog_action_idx" ON "AnalyticsAuditLog"("action");

-- CreateIndex
CREATE INDEX "AnalyticsAuditLog_resource_idx" ON "AnalyticsAuditLog"("resource");

-- CreateIndex
CREATE INDEX "AnalyticsAuditLog_createdAt_idx" ON "AnalyticsAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_eventType_idx" ON "AnalyticsEvent"("eventType");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_sellerId_idx" ON "AnalyticsEvent"("sellerId");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_productId_idx" ON "AnalyticsEvent"("productId");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_customerId_idx" ON "AnalyticsEvent"("customerId");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_createdAt_idx" ON "AnalyticsEvent"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MembershipTier_code_key" ON "MembershipTier"("code");

-- CreateIndex
CREATE INDEX "MembershipTier_level_idx" ON "MembershipTier"("level");

-- CreateIndex
CREATE INDEX "MembershipTier_isActive_idx" ON "MembershipTier"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerMembership_userId_key" ON "CustomerMembership"("userId");

-- CreateIndex
CREATE INDEX "CustomerMembership_userId_idx" ON "CustomerMembership"("userId");

-- CreateIndex
CREATE INDEX "CustomerMembership_tierId_idx" ON "CustomerMembership"("tierId");

-- CreateIndex
CREATE INDEX "CustomerMembership_status_idx" ON "CustomerMembership"("status");

-- CreateIndex
CREATE INDEX "CustomerMembership_nextEvaluationAt_idx" ON "CustomerMembership"("nextEvaluationAt");

-- CreateIndex
CREATE INDEX "CustomerMembership_qualificationPeriodStart_qualificationPe_idx" ON "CustomerMembership"("qualificationPeriodStart", "qualificationPeriodEnd");

-- CreateIndex
CREATE INDEX "MembershipOverride_userId_idx" ON "MembershipOverride"("userId");

-- CreateIndex
CREATE INDEX "MembershipOverride_overrideTierId_idx" ON "MembershipOverride"("overrideTierId");

-- CreateIndex
CREATE INDEX "MembershipOverride_isActive_idx" ON "MembershipOverride"("isActive");

-- CreateIndex
CREATE INDEX "MembershipAuditLog_userId_idx" ON "MembershipAuditLog"("userId");

-- CreateIndex
CREATE INDEX "MembershipAuditLog_actorId_idx" ON "MembershipAuditLog"("actorId");

-- CreateIndex
CREATE INDEX "MembershipAuditLog_changeType_idx" ON "MembershipAuditLog"("changeType");

-- CreateIndex
CREATE INDEX "MembershipAuditLog_createdAt_idx" ON "MembershipAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "app_releases_appType_platform_status_idx" ON "app_releases"("appType", "platform", "status");

-- CreateIndex
CREATE INDEX "app_releases_appType_platform_releaseChannel_idx" ON "app_releases"("appType", "platform", "releaseChannel");

-- CreateIndex
CREATE INDEX "app_releases_version_buildNumber_idx" ON "app_releases"("version", "buildNumber");

-- CreateIndex
CREATE INDEX "app_version_policies_appType_platform_deviceType_environmen_idx" ON "app_version_policies"("appType", "platform", "deviceType", "environment", "active");

-- CreateIndex
CREATE INDEX "app_version_policies_environment_active_idx" ON "app_version_policies"("environment", "active");

-- CreateIndex
CREATE INDEX "app_store_links_appType_platform_active_idx" ON "app_store_links"("appType", "platform", "active");

-- CreateIndex
CREATE INDEX "app_update_events_appType_platform_eventType_idx" ON "app_update_events"("appType", "platform", "eventType");

-- CreateIndex
CREATE INDEX "app_update_events_timestamp_idx" ON "app_update_events"("timestamp");

-- CreateIndex
CREATE INDEX "app_update_events_environment_idx" ON "app_update_events"("environment");

-- CreateIndex
CREATE INDEX "app_rating_events_appType_platform_eventType_idx" ON "app_rating_events"("appType", "platform", "eventType");

-- CreateIndex
CREATE INDEX "app_rating_events_timestamp_idx" ON "app_rating_events"("timestamp");

-- CreateIndex
CREATE INDEX "app_release_audit_logs_adminId_idx" ON "app_release_audit_logs"("adminId");

-- CreateIndex
CREATE INDEX "app_release_audit_logs_action_idx" ON "app_release_audit_logs"("action");

-- CreateIndex
CREATE INDEX "app_release_audit_logs_timestamp_idx" ON "app_release_audit_logs"("timestamp");

-- CreateIndex
CREATE INDEX "app_maintenance_rules_enabled_idx" ON "app_maintenance_rules"("enabled");

-- CreateIndex
CREATE INDEX "app_maintenance_rules_appType_platform_idx" ON "app_maintenance_rules"("appType", "platform");

-- CreateIndex
CREATE INDEX "customer_action_dismissals_userId_snoozedUntil_idx" ON "customer_action_dismissals"("userId", "snoozedUntil");

-- CreateIndex
CREATE UNIQUE INDEX "customer_action_dismissals_userId_deduplicationKey_key" ON "customer_action_dismissals"("userId", "deduplicationKey");

-- CreateIndex
CREATE INDEX "customer_action_announcements_isActive_startsAt_expiresAt_idx" ON "customer_action_announcements"("isActive", "startsAt", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "seller_performance_sellerId_key" ON "seller_performance"("sellerId");

-- CreateIndex
CREATE INDEX "seller_performance_sellerId_idx" ON "seller_performance"("sellerId");

-- CreateIndex
CREATE INDEX "seller_performance_score_idx" ON "seller_performance"("score");

-- CreateIndex
CREATE INDEX "seller_performance_grade_idx" ON "seller_performance"("grade");

-- CreateIndex
CREATE INDEX "seller_performance_dataStatus_idx" ON "seller_performance"("dataStatus");

-- CreateIndex
CREATE INDEX "seller_performance_calculatedAt_idx" ON "seller_performance"("calculatedAt");

-- CreateIndex
CREATE INDEX "seller_performance_snapshots_sellerId_idx" ON "seller_performance_snapshots"("sellerId");

-- CreateIndex
CREATE INDEX "seller_performance_snapshots_calculatedAt_idx" ON "seller_performance_snapshots"("calculatedAt" DESC);

-- CreateIndex
CREATE INDEX "seller_performance_snapshots_sellerId_calculatedAt_idx" ON "seller_performance_snapshots"("sellerId", "calculatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "seller_performance_events_idempotencyKey_key" ON "seller_performance_events"("idempotencyKey");

-- CreateIndex
CREATE INDEX "seller_performance_events_sellerId_processed_idx" ON "seller_performance_events"("sellerId", "processed");

-- CreateIndex
CREATE INDEX "seller_performance_events_createdAt_idx" ON "seller_performance_events"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "customer_cod_profiles_customerId_key" ON "customer_cod_profiles"("customerId");

-- CreateIndex
CREATE INDEX "customer_cod_profiles_customerId_idx" ON "customer_cod_profiles"("customerId");

-- CreateIndex
CREATE INDEX "customer_cod_profiles_status_idx" ON "customer_cod_profiles"("status");

-- CreateIndex
CREATE UNIQUE INDEX "customer_cod_qualifying_orders_orderId_key" ON "customer_cod_qualifying_orders"("orderId");

-- CreateIndex
CREATE INDEX "customer_cod_qualifying_orders_profileId_idx" ON "customer_cod_qualifying_orders"("profileId");

-- CreateIndex
CREATE INDEX "customer_cod_qualifying_orders_customerId_idx" ON "customer_cod_qualifying_orders"("customerId");

-- CreateIndex
CREATE INDEX "customer_cod_qualifying_orders_orderId_idx" ON "customer_cod_qualifying_orders"("orderId");

-- CreateIndex
CREATE INDEX "customer_cod_qualifying_orders_status_idx" ON "customer_cod_qualifying_orders"("status");

-- CreateIndex
CREATE INDEX "customer_cod_eligibility_histories_profileId_idx" ON "customer_cod_eligibility_histories"("profileId");

-- CreateIndex
CREATE INDEX "customer_cod_eligibility_histories_customerId_idx" ON "customer_cod_eligibility_histories"("customerId");

-- CreateIndex
CREATE INDEX "customer_cod_eligibility_histories_createdAt_idx" ON "customer_cod_eligibility_histories"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "payment_verification_audits_orderId_idx" ON "payment_verification_audits"("orderId");

-- CreateIndex
CREATE INDEX "payment_verification_audits_customerId_idx" ON "payment_verification_audits"("customerId");

-- CreateIndex
CREATE INDEX "payment_verification_audits_transactionReference_idx" ON "payment_verification_audits"("transactionReference");

-- CreateIndex
CREATE INDEX "payment_verification_audits_verificationOperator_idx" ON "payment_verification_audits"("verificationOperator");

-- CreateIndex
CREATE INDEX "payment_verification_audits_verificationTimestamp_idx" ON "payment_verification_audits"("verificationTimestamp" DESC);

-- AddForeignKey
ALTER TABLE "SocialIdentity" ADD CONSTRAINT "SocialIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "Permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Seller" ADD CONSTRAINT "Seller_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Store" ADD CONSTRAINT "Store_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "City" ADD CONSTRAINT "City_countryId_fkey" FOREIGN KEY ("countryId") REFERENCES "Country"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "District" ADD CONSTRAINT "District_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Neighborhood" ADD CONSTRAINT "Neighborhood_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "District"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Address" ADD CONSTRAINT "Address_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Address" ADD CONSTRAINT "Address_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Address" ADD CONSTRAINT "Address_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Address" ADD CONSTRAINT "Address_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "District"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Address" ADD CONSTRAINT "Address_neighborhoodId_fkey" FOREIGN KEY ("neighborhoodId") REFERENCES "Neighborhood"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryZone" ADD CONSTRAINT "DeliveryZone_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryZoneBoundary" ADD CONSTRAINT "DeliveryZoneBoundary_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "DeliveryZone"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryQuoteSnapshot" ADD CONSTRAINT "DeliveryQuoteSnapshot_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryQuoteSnapshot" ADD CONSTRAINT "DeliveryQuoteSnapshot_zonePricingId_fkey" FOREIGN KEY ("zonePricingId") REFERENCES "DeliveryZonePricing"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryQuoteSnapshot" ADD CONSTRAINT "DeliveryQuoteSnapshot_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "InterGovernorateRoute"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryScheduleRule" ADD CONSTRAINT "DeliveryScheduleRule_timeSlotId_fkey" FOREIGN KEY ("timeSlotId") REFERENCES "DeliveryTimeSlot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliverySlotBooking" ADD CONSTRAINT "DeliverySlotBooking_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliverySlotBooking" ADD CONSTRAINT "DeliverySlotBooking_timeSlotId_fkey" FOREIGN KEY ("timeSlotId") REFERENCES "DeliveryTimeSlot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryRule" ADD CONSTRAINT "DeliveryRule_deliveryMethodId_fkey" FOREIGN KEY ("deliveryMethodId") REFERENCES "DeliveryMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryRule" ADD CONSTRAINT "DeliveryRule_deliveryZoneId_fkey" FOREIGN KEY ("deliveryZoneId") REFERENCES "DeliveryZone"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryOrder" ADD CONSTRAINT "DeliveryOrder_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterGovernorateRouteMethod" ADD CONSTRAINT "InterGovernorateRouteMethod_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "InterGovernorateRoute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterGovernorateTrackingCheckpoint" ADD CONSTRAINT "InterGovernorateTrackingCheckpoint_trackingNumber_fkey" FOREIGN KEY ("trackingNumber") REFERENCES "DeliveryOrder"("trackingNumber") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterGovernorateAuditLog" ADD CONSTRAINT "InterGovernorateAuditLog_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "InterGovernorateRoute"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAttribute" ADD CONSTRAINT "ProductAttribute_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inventory" ADD CONSTRAINT "Inventory_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductReport" ADD CONSTRAINT "ProductReport_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductReport" ADD CONSTRAINT "ProductReport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_deliveryAddressId_fkey" FOREIGN KEY ("deliveryAddressId") REFERENCES "Address"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_deliveryMethodId_fkey" FOREIGN KEY ("deliveryMethodId") REFERENCES "DeliveryMethod"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_deliveryTimeSlotId_fkey" FOREIGN KEY ("deliveryTimeSlotId") REFERENCES "DeliveryTimeSlot"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerOrder" ADD CONSTRAINT "SellerOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerOrder" ADD CONSTRAINT "SellerOrder_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerOrder" ADD CONSTRAINT "SellerOrder_deliveryMethodId_fkey" FOREIGN KEY ("deliveryMethodId") REFERENCES "DeliveryMethod"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerOrderPrintLog" ADD CONSTRAINT "SellerOrderPrintLog_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigitalProductCode" ADD CONSTRAINT "DigitalProductCode_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigitalFulfillment" ADD CONSTRAINT "DigitalFulfillment_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigitalFulfillment" ADD CONSTRAINT "DigitalFulfillment_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigitalFulfillmentAuditLog" ADD CONSTRAINT "DigitalFulfillmentAuditLog_digitalFulfillmentId_fkey" FOREIGN KEY ("digitalFulfillmentId") REFERENCES "DigitalFulfillment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderStatusHistory" ADD CONSTRAINT "OrderStatusHistory_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderStatusHistory" ADD CONSTRAINT "OrderStatusHistory_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CancellationRequest" ADD CONSTRAINT "CancellationRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CancellationRequest" ADD CONSTRAINT "CancellationRequest_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderDeliveryAddress" ADD CONSTRAINT "OrderDeliveryAddress_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Voucher" ADD CONSTRAINT "Voucher_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerVoucher" ADD CONSTRAINT "CustomerVoucher_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerVoucher" ADD CONSTRAINT "CustomerVoucher_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherProduct" ADD CONSTRAINT "VoucherProduct_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherProduct" ADD CONSTRAINT "VoucherProduct_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherProduct" ADD CONSTRAINT "VoucherProduct_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherCategory" ADD CONSTRAINT "VoucherCategory_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherCategory" ADD CONSTRAINT "VoucherCategory_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherReservation" ADD CONSTRAINT "VoucherReservation_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherReservation" ADD CONSTRAINT "VoucherReservation_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherRedemption" ADD CONSTRAINT "VoucherRedemption_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherRedemption" ADD CONSTRAINT "VoucherRedemption_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherRedemption" ADD CONSTRAINT "VoucherRedemption_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherRedemption" ADD CONSTRAINT "VoucherRedemption_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherDiscountAllocation" ADD CONSTRAINT "VoucherDiscountAllocation_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherDiscountAllocation" ADD CONSTRAINT "VoucherDiscountAllocation_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionReservation" ADD CONSTRAINT "PromotionReservation_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionReservation" ADD CONSTRAINT "PromotionReservation_shippingPromotionId_fkey" FOREIGN KEY ("shippingPromotionId") REFERENCES "ShippingPromotion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionReservation" ADD CONSTRAINT "PromotionReservation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionUsage" ADD CONSTRAINT "PromotionUsage_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionUsage" ADD CONSTRAINT "PromotionUsage_shippingPromotionId_fkey" FOREIGN KEY ("shippingPromotionId") REFERENCES "ShippingPromotion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionUsage" ADD CONSTRAINT "PromotionUsage_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionUsage" ADD CONSTRAINT "PromotionUsage_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "PromotionReservation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionEligibilityAudit" ADD CONSTRAINT "PromotionEligibilityAudit_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionConfigAuditLog" ADD CONSTRAINT "PromotionConfigAuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingPromotion" ADD CONSTRAINT "ShippingPromotion_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingPromotionBudgetTransaction" ADD CONSTRAINT "ShippingPromotionBudgetTransaction_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "ShippingPromotion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingPromotionAuditLog" ADD CONSTRAINT "ShippingPromotionAuditLog_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "ShippingPromotion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingPromotionAuditLog" ADD CONSTRAINT "ShippingPromotionAuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleProduct" ADD CONSTRAINT "FlashSaleProduct_flashSaleId_fkey" FOREIGN KEY ("flashSaleId") REFERENCES "FlashSale"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleProduct" ADD CONSTRAINT "FlashSaleProduct_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleItem" ADD CONSTRAINT "FlashSaleItem_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "FlashSaleCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleItem" ADD CONSTRAINT "FlashSaleItem_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleItem" ADD CONSTRAINT "FlashSaleItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleItem" ADD CONSTRAINT "FlashSaleItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleSellerSubmission" ADD CONSTRAINT "FlashSaleSellerSubmission_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "FlashSaleCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleSellerSubmission" ADD CONSTRAINT "FlashSaleSellerSubmission_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleSellerSubmission" ADD CONSTRAINT "FlashSaleSellerSubmission_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleSellerSubmission" ADD CONSTRAINT "FlashSaleSellerSubmission_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleReservation" ADD CONSTRAINT "FlashSaleReservation_flashSaleItemId_fkey" FOREIGN KEY ("flashSaleItemId") REFERENCES "FlashSaleItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleReservation" ADD CONSTRAINT "FlashSaleReservation_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "FlashSaleCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlashSaleReservation" ADD CONSTRAINT "FlashSaleReservation_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Wishlist" ADD CONSTRAINT "Wishlist_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WishlistItem" ADD CONSTRAINT "WishlistItem_wishlistId_fkey" FOREIGN KEY ("wishlistId") REFERENCES "Wishlist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WishlistItem" ADD CONSTRAINT "WishlistItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WishlistItem" ADD CONSTRAINT "WishlistItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WishlistAlert" ADD CONSTRAINT "WishlistAlert_wishlistItemId_fkey" FOREIGN KEY ("wishlistItemId") REFERENCES "WishlistItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WishlistAlert" ADD CONSTRAINT "WishlistAlert_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductReview" ADD CONSTRAINT "ProductReview_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductReview" ADD CONSTRAINT "ProductReview_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductReview" ADD CONSTRAINT "ProductReview_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewMedia" ADD CONSTRAINT "ReviewMedia_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ProductReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewSellerResponse" ADD CONSTRAINT "ReviewSellerResponse_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ProductReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewSellerResponse" ADD CONSTRAINT "ReviewSellerResponse_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewHelpfulVote" ADD CONSTRAINT "ReviewHelpfulVote_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ProductReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewHelpfulVote" ADD CONSTRAINT "ReviewHelpfulVote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewReport" ADD CONSTRAINT "ReviewReport_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ProductReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewReport" ADD CONSTRAINT "ReviewReport_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewModerationHistory" ADD CONSTRAINT "ReviewModerationHistory_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ProductReview"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewModerationHistory" ADD CONSTRAINT "ReviewModerationHistory_sellerResponseId_fkey" FOREIGN KEY ("sellerResponseId") REFERENCES "ReviewSellerResponse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductRatingSummary" ADD CONSTRAINT "ProductRatingSummary_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationMember" ADD CONSTRAINT "ConversationMember_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationMember" ADD CONSTRAINT "ConversationMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_reportedBy_fkey" FOREIGN KEY ("reportedBy") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDevice" ADD CONSTRAINT "NotificationDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationTemplateVersion" ADD CONSTRAINT "NotificationTemplateVersion_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "NotificationTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NotificationDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationToken" ADD CONSTRAINT "NotificationToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerBalance" ADD CONSTRAINT "SellerBalance_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerTransaction" ADD CONSTRAINT "SellerTransaction_sellerBalanceId_fkey" FOREIGN KEY ("sellerBalanceId") REFERENCES "SellerBalance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Withdrawal" ADD CONSTRAINT "Withdrawal_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Withdrawal" ADD CONSTRAINT "Withdrawal_savedWalletId_fkey" FOREIGN KEY ("savedWalletId") REFERENCES "SellerSavedWallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletDeposit" ADD CONSTRAINT "WalletDeposit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletDeposit" ADD CONSTRAINT "WalletDeposit_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletDeposit" ADD CONSTRAINT "WalletDeposit_reviewedByAdminId_fkey" FOREIGN KEY ("reviewedByAdminId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerOutstanding" ADD CONSTRAINT "SellerOutstanding_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodFinancialObligation" ADD CONSTRAINT "CodFinancialObligation_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodFinancialObligation" ADD CONSTRAINT "CodFinancialObligation_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodFinancialObligation" ADD CONSTRAINT "CodFinancialObligation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodFinancialObligation" ADD CONSTRAINT "CodFinancialObligation_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "WalletDeposit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodFinancialObligation" ADD CONSTRAINT "CodFinancialObligation_outstandingId_fkey" FOREIGN KEY ("outstandingId") REFERENCES "SellerOutstanding"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodFinancialObligation" ADD CONSTRAINT "CodFinancialObligation_verifiedByAdminId_fkey" FOREIGN KEY ("verifiedByAdminId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerRiskProfile" ADD CONSTRAINT "SellerRiskProfile_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerReserveAllocation" ADD CONSTRAINT "SellerReserveAllocation_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerReserveAllocation" ADD CONSTRAINT "SellerReserveAllocation_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "Settlement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerReserveAllocation" ADD CONSTRAINT "SellerReserveAllocation_originatingSellerOrderId_fkey" FOREIGN KEY ("originatingSellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebtRecoveryAllocation" ADD CONSTRAINT "DebtRecoveryAllocation_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebtRecoveryAllocation" ADD CONSTRAINT "DebtRecoveryAllocation_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "Settlement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebtRecoveryAllocation" ADD CONSTRAINT "DebtRecoveryAllocation_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "WalletDeposit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebtRecoveryAllocation" ADD CONSTRAINT "DebtRecoveryAllocation_outstandingId_fkey" FOREIGN KEY ("outstandingId") REFERENCES "SellerOutstanding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialRestriction" ADD CONSTRAINT "FinancialRestriction_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReconciliationException" ADD CONSTRAINT "ReconciliationException_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ReconciliationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerSavedWallet" ADD CONSTRAINT "SellerSavedWallet_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SocialFollow" ADD CONSTRAINT "SocialFollow_followerUserId_fkey" FOREIGN KEY ("followerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SocialFollow" ADD CONSTRAINT "SocialFollow_followedUserId_fkey" FOREIGN KEY ("followedUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowCounter" ADD CONSTRAINT "FollowCounter_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserFollowPrivacy" ADD CONSTRAINT "UserFollowPrivacy_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserBlock" ADD CONSTRAINT "UserBlock_blockerUserId_fkey" FOREIGN KEY ("blockerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserBlock" ADD CONSTRAINT "UserBlock_blockedUserId_fkey" FOREIGN KEY ("blockedUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreEnhancement" ADD CONSTRAINT "StoreEnhancement_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignBadgeAsset" ADD CONSTRAINT "CampaignBadgeAsset_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionalBanner" ADD CONSTRAINT "PromotionalBanner_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionalBanner" ADD CONSTRAINT "PromotionalBanner_placementId_fkey" FOREIGN KEY ("placementId") REFERENCES "BannerPlacement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionalBanner" ADD CONSTRAINT "PromotionalBanner_deepLinkId_fkey" FOREIGN KEY ("deepLinkId") REFERENCES "DeepLink"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BannerTranslation" ADD CONSTRAINT "BannerTranslation_bannerId_fkey" FOREIGN KEY ("bannerId") REFERENCES "PromotionalBanner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignTargetingRule" ADD CONSTRAINT "CampaignTargetingRule_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignTargetingRule" ADD CONSTRAINT "CampaignTargetingRule_bannerId_fkey" FOREIGN KEY ("bannerId") REFERENCES "PromotionalBanner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSchedule" ADD CONSTRAINT "CampaignSchedule_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BannerAnalyticsEvent" ADD CONSTRAINT "BannerAnalyticsEvent_bannerId_fkey" FOREIGN KEY ("bannerId") REFERENCES "PromotionalBanner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BannerAnalyticsEvent" ADD CONSTRAINT "BannerAnalyticsEvent_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BannerAnalyticsEvent" ADD CONSTRAINT "BannerAnalyticsEvent_placementId_fkey" FOREIGN KEY ("placementId") REFERENCES "BannerPlacement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignAttribution" ADD CONSTRAINT "CampaignAttribution_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignAttribution" ADD CONSTRAINT "CampaignAttribution_bannerId_fkey" FOREIGN KEY ("bannerId") REFERENCES "PromotionalBanner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignAttribution" ADD CONSTRAINT "CampaignAttribution_placementId_fkey" FOREIGN KEY ("placementId") REFERENCES "BannerPlacement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BannerFrequencyCap" ADD CONSTRAINT "BannerFrequencyCap_bannerId_fkey" FOREIGN KEY ("bannerId") REFERENCES "PromotionalBanner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BannerFrequencyCap" ADD CONSTRAINT "BannerFrequencyCap_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignVariant" ADD CONSTRAINT "CampaignVariant_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignVariant" ADD CONSTRAINT "CampaignVariant_bannerId_fkey" FOREIGN KEY ("bannerId") REFERENCES "PromotionalBanner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignProduct" ADD CONSTRAINT "CampaignProduct_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignProduct" ADD CONSTRAINT "CampaignProduct_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignProduct" ADD CONSTRAINT "CampaignProduct_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignProduct" ADD CONSTRAINT "CampaignProduct_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignProduct" ADD CONSTRAINT "CampaignProduct_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSeller" ADD CONSTRAINT "CampaignSeller_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSeller" ADD CONSTRAINT "CampaignSeller_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSeller" ADD CONSTRAINT "CampaignSeller_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerPromotion" ADD CONSTRAINT "SellerPromotion_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerPromotion" ADD CONSTRAINT "SellerPromotion_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "SellerPromotionPackage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerPromotionItem" ADD CONSTRAINT "SellerPromotionItem_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "SellerPromotion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerPromotionPayment" ADD CONSTRAINT "SellerPromotionPayment_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "SellerPromotion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionDailyStats" ADD CONSTRAINT "PromotionDailyStats_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "SellerPromotion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsoredProductServing" ADD CONSTRAINT "SponsoredProductServing_promotionId_fkey" FOREIGN KEY ("promotionId") REFERENCES "SellerPromotion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchHistory" ADD CONSTRAINT "SearchHistory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_reasonId_fkey" FOREIGN KEY ("reasonId") REFERENCES "RefundReason"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerRefundDecision" ADD CONSTRAINT "SellerRefundDecision_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerRefundDecision" ADD CONSTRAINT "SellerRefundDecision_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerRefundDecision" ADD CONSTRAINT "CustomerRefundDecision_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerRefundDecision" ADD CONSTRAINT "CustomerRefundDecision_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundExecutionLock" ADD CONSTRAINT "RefundExecutionLock_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundAdjustment" ADD CONSTRAINT "RefundAdjustment_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundAdjustment" ADD CONSTRAINT "RefundAdjustment_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSavedWallet" ADD CONSTRAINT "CustomerSavedWallet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerWalletWithdrawal" ADD CONSTRAINT "CustomerWalletWithdrawal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerWalletWithdrawal" ADD CONSTRAINT "CustomerWalletWithdrawal_savedWalletId_fkey" FOREIGN KEY ("savedWalletId") REFERENCES "CustomerSavedWallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerWalletWithdrawal" ADD CONSTRAINT "CustomerWalletWithdrawal_assignedAdminId_fkey" FOREIGN KEY ("assignedAdminId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletAccount" ADD CONSTRAINT "WalletAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletLedgerEntry" ADD CONSTRAINT "WalletLedgerEntry_walletAccountId_fkey" FOREIGN KEY ("walletAccountId") REFERENCES "WalletAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletLedgerEntry" ADD CONSTRAINT "WalletLedgerEntry_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_walletAccountId_fkey" FOREIGN KEY ("walletAccountId") REFERENCES "WalletAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "RefundRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManualWalletTransferRequest" ADD CONSTRAINT "ManualWalletTransferRequest_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManualWalletTransferRequest" ADD CONSTRAINT "ManualWalletTransferRequest_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManualWalletTransferRequest" ADD CONSTRAINT "ManualWalletTransferRequest_assignedAdminId_fkey" FOREIGN KEY ("assignedAdminId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManualWalletTransferRequest" ADD CONSTRAINT "ManualWalletTransferRequest_verifiedByAdminId_fkey" FOREIGN KEY ("verifiedByAdminId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferProof" ADD CONSTRAINT "TransferProof_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "ManualWalletTransferRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferProof" ADD CONSTRAINT "TransferProof_uploadedBy_fkey" FOREIGN KEY ("uploadedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequestItem" ADD CONSTRAINT "RefundRequestItem_refundRequestId_fkey" FOREIGN KEY ("refundRequestId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequestItem" ADD CONSTRAINT "RefundRequestItem_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequestItem" ADD CONSTRAINT "RefundRequestItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequestItem" ADD CONSTRAINT "RefundRequestItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundEvidence" ADD CONSTRAINT "RefundEvidence_refundRequestId_fkey" FOREIGN KEY ("refundRequestId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundEvidence" ADD CONSTRAINT "RefundEvidence_uploadedBy_fkey" FOREIGN KEY ("uploadedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundStatusHistory" ADD CONSTRAINT "RefundStatusHistory_refundRequestId_fkey" FOREIGN KEY ("refundRequestId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundStatusHistory" ADD CONSTRAINT "RefundStatusHistory_changedBy_fkey" FOREIGN KEY ("changedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundMessage" ADD CONSTRAINT "RefundMessage_refundRequestId_fkey" FOREIGN KEY ("refundRequestId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundMessage" ADD CONSTRAINT "RefundMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_refundRequestId_fkey" FOREIGN KEY ("refundRequestId") REFERENCES "RefundRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundSnapshot" ADD CONSTRAINT "RefundSnapshot_refundRequestId_fkey" FOREIGN KEY ("refundRequestId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationEvent" ADD CONSTRAINT "RecommendationEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationEvent" ADD CONSTRAINT "RecommendationEvent_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationEvent" ADD CONSTRAINT "RecommendationEvent_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecommendationEvent" ADD CONSTRAINT "RecommendationEvent_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRecommendationProfile" ADD CONSTRAINT "UserRecommendationProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductFeature" ADD CONSTRAINT "ProductFeature_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductSimilarity" ADD CONSTRAINT "ProductSimilarity_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductSimilarity" ADD CONSTRAINT "ProductSimilarity_similarProductId_fkey" FOREIGN KEY ("similarProductId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAssociation" ADD CONSTRAINT "ProductAssociation_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAssociation" ADD CONSTRAINT "ProductAssociation_relatedProductId_fkey" FOREIGN KEY ("relatedProductId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportConversation" ADD CONSTRAINT "SupportConversation_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportConversation" ADD CONSTRAINT "SupportConversation_assignedAgentId_fkey" FOREIGN KEY ("assignedAgentId") REFERENCES "SupportAgent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportConversation" ADD CONSTRAINT "SupportConversation_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "SupportDepartment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportConversation" ADD CONSTRAINT "SupportConversation_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "SupportCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_supportConversationId_fkey" FOREIGN KEY ("supportConversationId") REFERENCES "SupportConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "SupportCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_assignedAgentId_fkey" FOREIGN KEY ("assignedAgentId") REFERENCES "SupportAgent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "SupportDepartment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportCategory" ADD CONSTRAINT "SupportCategory_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "SupportDepartment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportAgent" ADD CONSTRAINT "SupportAgent_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportAgentDepartment" ADD CONSTRAINT "SupportAgentDepartment_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SupportAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportAgentDepartment" ADD CONSTRAINT "SupportAgentDepartment_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "SupportDepartment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportConversationTransfer" ADD CONSTRAINT "SupportConversationTransfer_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "SupportConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportConversationTransfer" ADD CONSTRAINT "SupportConversationTransfer_fromAgentId_fkey" FOREIGN KEY ("fromAgentId") REFERENCES "SupportAgent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportConversationTransfer" ADD CONSTRAINT "SupportConversationTransfer_toAgentId_fkey" FOREIGN KEY ("toAgentId") REFERENCES "SupportAgent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportConversationTransfer" ADD CONSTRAINT "SupportConversationTransfer_fromDepartmentId_fkey" FOREIGN KEY ("fromDepartmentId") REFERENCES "SupportDepartment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportConversationTransfer" ADD CONSTRAINT "SupportConversationTransfer_toDepartmentId_fkey" FOREIGN KEY ("toDepartmentId") REFERENCES "SupportDepartment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportQuickReply" ADD CONSTRAINT "SupportQuickReply_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "SupportDepartment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportFaq" ADD CONSTRAINT "SupportFaq_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "SupportCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportRating" ADD CONSTRAINT "SupportRating_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "SupportConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportRating" ADD CONSTRAINT "SupportRating_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportRating" ADD CONSTRAINT "SupportRating_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RewardAccount" ADD CONSTRAINT "RewardAccount_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoinLot" ADD CONSTRAINT "CoinLot_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "RewardAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoinLot" ADD CONSTRAINT "CoinLot_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoinTransaction" ADD CONSTRAINT "CoinTransaction_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "RewardAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoinTransaction" ADD CONSTRAINT "CoinTransaction_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoinReservation" ADD CONSTRAINT "CoinReservation_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoinReservation" ADD CONSTRAINT "CoinReservation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerMissionProgress" ADD CONSTRAINT "CustomerMissionProgress_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerMissionProgress" ADD CONSTRAINT "CustomerMissionProgress_missionId_fkey" FOREIGN KEY ("missionId") REFERENCES "RewardMission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyCheckin" ADD CONSTRAINT "DailyCheckin_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralRecord" ADD CONSTRAINT "ReferralRecord_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReferralRecord" ADD CONSTRAINT "ReferralRecord_refereeId_fkey" FOREIGN KEY ("refereeId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoinCampaign" ADD CONSTRAINT "CoinCampaign_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SellerRewardBudget" ADD CONSTRAINT "SellerRewardBudget_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RewardAuditLog" ADD CONSTRAINT "RewardAuditLog_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RewardAuditLog" ADD CONSTRAINT "RewardAuditLog_targetCustomerId_fkey" FOREIGN KEY ("targetCustomerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeatureFlagAuditLog" ADD CONSTRAINT "FeatureFlagAuditLog_featureFlagId_fkey" FOREIGN KEY ("featureFlagId") REFERENCES "FeatureFlag"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderTaxSnapshot" ADD CONSTRAINT "OrderTaxSnapshot_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderTaxSnapshot" ADD CONSTRAINT "OrderTaxSnapshot_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderTaxSnapshot" ADD CONSTRAINT "OrderTaxSnapshot_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderTaxSnapshot" ADD CONSTRAINT "OrderTaxSnapshot_taxRuleId_fkey" FOREIGN KEY ("taxRuleId") REFERENCES "TaxRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundTaxRecord" ADD CONSTRAINT "RefundTaxRecord_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "RefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundTaxRecord" ADD CONSTRAINT "RefundTaxRecord_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxAuditLog" ADD CONSTRAINT "TaxAuditLog_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "TaxRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaxAuditLog" ADD CONSTRAINT "TaxAuditLog_exemptionId_fkey" FOREIGN KEY ("exemptionId") REFERENCES "TaxExemption"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Settlement" ADD CONSTRAINT "Settlement_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementItem" ADD CONSTRAINT "SettlementItem_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "Settlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementItem" ADD CONSTRAINT "SettlementItem_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialStatement" ADD CONSTRAINT "FinancialStatement_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialStatement" ADD CONSTRAINT "FinancialStatement_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "Settlement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialStatement" ADD CONSTRAINT "FinancialStatement_withdrawalId_fkey" FOREIGN KEY ("withdrawalId") REFERENCES "Withdrawal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementSnapshot" ADD CONSTRAINT "StatementSnapshot_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "FinancialStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementLine" ADD CONSTRAINT "StatementLine_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "FinancialStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementVersionHistory" ADD CONSTRAINT "StatementVersionHistory_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "FinancialStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementAuditLog" ADD CONSTRAINT "StatementAuditLog_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "FinancialStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerMembership" ADD CONSTRAINT "CustomerMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerMembership" ADD CONSTRAINT "CustomerMembership_tierId_fkey" FOREIGN KEY ("tierId") REFERENCES "MembershipTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembershipOverride" ADD CONSTRAINT "MembershipOverride_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembershipOverride" ADD CONSTRAINT "MembershipOverride_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "CustomerMembership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembershipOverride" ADD CONSTRAINT "MembershipOverride_overrideTierId_fkey" FOREIGN KEY ("overrideTierId") REFERENCES "MembershipTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembershipAuditLog" ADD CONSTRAINT "MembershipAuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembershipAuditLog" ADD CONSTRAINT "MembershipAuditLog_previousTierId_fkey" FOREIGN KEY ("previousTierId") REFERENCES "MembershipTier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembershipAuditLog" ADD CONSTRAINT "MembershipAuditLog_newTierId_fkey" FOREIGN KEY ("newTierId") REFERENCES "MembershipTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_action_dismissals" ADD CONSTRAINT "customer_action_dismissals_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_performance" ADD CONSTRAINT "seller_performance_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_performance_snapshots" ADD CONSTRAINT "seller_performance_snapshots_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_performance_snapshots" ADD CONSTRAINT "seller_performance_snapshots_sellerPerformanceId_fkey" FOREIGN KEY ("sellerPerformanceId") REFERENCES "seller_performance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_cod_profiles" ADD CONSTRAINT "customer_cod_profiles_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_cod_qualifying_orders" ADD CONSTRAINT "customer_cod_qualifying_orders_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "customer_cod_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_cod_eligibility_histories" ADD CONSTRAINT "customer_cod_eligibility_histories_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "customer_cod_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_cod_eligibility_histories" ADD CONSTRAINT "customer_cod_eligibility_histories_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_verification_audits" ADD CONSTRAINT "payment_verification_audits_verificationOperator_fkey" FOREIGN KEY ("verificationOperator") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_verification_audits" ADD CONSTRAINT "payment_verification_audits_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- SOUQNAA â€” Stage 2 Remainder Cutover Rollback SQL
-- Reverts Stage 2 remainder NUMERIC columns only after an exact round-trip gate.
-- =============================================================================

-- Execute with a client configured to stop on the first SQL error. This gate
-- deliberately checks every NUMERIC column in the current schema, so it may
-- conservatively block rollback when an unrelated NUMERIC value is not exactly
-- representable as DOUBLE PRECISION.
DO $$
DECLARE
  v_col RECORD;
  v_loss BIGINT;
BEGIN
  FOR v_col IN
    SELECT * FROM (VALUES
    ('DeliveryZonePricing', 'baseFee'),
    ('DeliveryZonePricing', 'extraFeePerKm'),
    ('DeliveryQuoteSnapshot', 'baseFee'),
    ('DeliveryQuoteSnapshot', 'extraSellerFee'),
    ('DeliveryQuoteSnapshot', 'weightFee'),
    ('DeliveryQuoteSnapshot', 'expressFee'),
    ('DeliveryQuoteSnapshot', 'slotFee'),
    ('DeliveryQuoteSnapshot', 'deliveryDiscount'),
    ('DeliveryQuoteSnapshot', 'deliveryFee'),
    ('DeliveryQuoteSnapshot', 'routeBaseFee'),
    ('DeliveryQuoteSnapshot', 'distanceCharge'),
    ('DeliveryQuoteSnapshot', 'weightSurcharge'),
    ('DeliveryQuoteSnapshot', 'oversizedSurcharge'),
    ('DeliveryQuoteSnapshot', 'deliveryMethodCharge'),
    ('DeliveryQuoteSnapshot', 'expressCharge'),
    ('DeliveryQuoteSnapshot', 'remoteAreaCharge'),
    ('DeliveryQuoteSnapshot', 'specialHandlingCharge'),
    ('DeliveryQuoteSnapshot', 'carrierCost'),
    ('DeliveryQuoteSnapshot', 'sellerContribution'),
    ('DeliveryQuoteSnapshot', 'marketplaceSubsidy'),
    ('DeliveryQuoteSnapshot', 'loadingFee'),
    ('DeliveryQuoteSnapshot', 'unloadingFee'),
    ('DeliveryQuoteSnapshot', 'forkliftFee'),
    ('DeliveryQuoteSnapshot', 'craneFee'),
    ('DeliveryQuoteSnapshot', 'accessSurcharge'),
    ('DeliverySettings', 'expressFeeFixed'),
    ('DeliverySettings', 'freeDeliveryThreshold'),
    ('DeliveryTimeSlot', 'slotFee'),
    ('DeliveryMethod', 'basePrice'),
    ('DeliveryRule', 'fee'),
    ('DeliveryRule', 'freeDeliveryThreshold'),
    ('DeliveryRule', 'pricePerKm'),
    ('DeliveryRule', 'pricePerKg'),
    ('DeliveryOrder', 'carrierCost'),
    ('InterGovernorateRoute', 'baseFee'),
    ('InterGovernorateRoute', 'ratePerKm'),
    ('InterGovernorateRoute', 'minDeliveryFee'),
    ('InterGovernorateRoute', 'maxDeliveryFee'),
    ('InterGovernorateRoute', 'extraWeightRatePerKg'),
    ('InterGovernorateRoute', 'oversizedSurcharge'),
    ('InterGovernorateRoute', 'expressSurcharge'),
    ('InterGovernorateRoute', 'remoteAreaSurcharge'),
    ('InterGovernorateRoute', 'specialHandlingSurcharge'),
    ('InterGovernorateRoute', 'providerBaseCost'),
    ('InterGovernorateRoute', 'providerPerKmCost'),
    ('InterGovernorateRoute', 'providerPerKgCost'),
    ('InterGovernorateRouteMethod', 'methodSurcharge'),
    ('InterGovernorateRouteMethod', 'carrierBaseCost'),
    ('HeavyVehicleClass', 'baseFee'),
    ('HeavyVehicleClass', 'ratePerKm'),
    ('HeavyVehicleClass', 'interGovernorateHireRate'),
    ('HeavyVehicleClass', 'loadingFee'),
    ('HeavyVehicleClass', 'unloadingFee'),
    ('HeavyDeliveryQuote', 'quotedFee'),
    ('Category', 'commissionRate'),
    ('Product', 'price'),
    ('Product', 'compareAtPrice'),
    ('Product', 'commissionRate'),
    ('ProductVariant', 'price'),
    ('ProductVariant', 'compareAtPrice'),
    ('CartItem', 'flashSaleUnitPrice'),
    ('Order', 'platformDiscount'),
    ('Order', 'sellerDiscount'),
    ('Order', 'shippingDiscount'),
    ('Order', 'platformFunding'),
    ('Order', 'sellerFunding'),
    ('Order', 'originalShippingAmount'),
    ('Order', 'shippingPromotionDiscount'),
    ('Order', 'customerShippingCharge'),
    ('Order', 'platformShippingSubsidy'),
    ('Order', 'sellerShippingContribution'),
    ('Order', 'sellerDeliveryReimbursement'),
    ('Order', 'coinDiscount'),
    ('Order', 'coinConversionRate'),
    ('SellerOrder', 'voucherDiscountAmount'),
    ('SellerOrder', 'sellerFundedDiscount'),
    ('SellerOrder', 'platformFundedDiscount'),
    ('SellerOrder', 'originalDeliveryFee'),
    ('SellerOrder', 'shippingPromotionDiscount'),
    ('SellerOrder', 'customerDeliveryCharge'),
    ('SellerOrder', 'platformShippingSubsidy'),
    ('SellerOrder', 'sellerShippingContribution'),
    ('SellerOrder', 'sellerDeliveryReimbursement'),
    ('SellerOrder', 'carrierCost'),
    ('OrderItem', 'originalPrice'),
    ('OrderItem', 'flashSalePrice'),
    ('OrderItem', 'discountValue'),
    ('OrderItem', 'discountAmount'),
    ('ReturnRequest', 'refundAmount'),
    ('Coupon', 'discountValue'),
    ('Coupon', 'minOrderValue'),
    ('Coupon', 'maxDiscount'),
    ('Voucher', 'discountValue'),
    ('Voucher', 'maximumDiscount'),
    ('Voucher', 'minimumOrderAmount'),
    ('Voucher', 'minimumEligibleAmount'),
    ('Voucher', 'maximumShippingDiscount'),
    ('VoucherRedemption', 'discountAmount'),
    ('VoucherRedemption', 'eligibleAmount'),
    ('VoucherDiscountAllocation', 'discountAmount'),
    ('FirstOrderFreeShippingConfig', 'minOrderAmount'),
    ('FirstOrderFreeShippingConfig', 'maxDiscount'),
    ('FirstOrderFreeShippingConfig', 'platformSubsidyLimit'),
    ('FirstOrderFreeShippingConfig', 'sellerContributionLimit'),
    ('FirstOrderFreeShippingConfig', 'sharedPlatformPercentage'),
    ('FirstOrderFreeShippingConfig', 'platformBudget'),
    ('FirstOrderFreeShippingConfig', 'consumedBudget'),
    ('PromotionReservation', 'originalShippingAmount'),
    ('PromotionReservation', 'discountAmount'),
    ('PromotionReservation', 'platformSubsidy'),
    ('PromotionReservation', 'sellerContribution'),
    ('PromotionUsage', 'originalShippingAmount'),
    ('PromotionUsage', 'discountAmount'),
    ('PromotionUsage', 'platformSubsidy'),
    ('PromotionUsage', 'sellerContribution'),
    ('PromotionUsage', 'sellerDeliveryReimbursement'),
    ('PromotionEligibilityAudit', 'cartTotal'),
    ('ShippingPromotion', 'minimumOrderAmount'),
    ('ShippingPromotion', 'maximumDiscountAmount'),
    ('ShippingPromotion', 'percentageDiscount'),
    ('ShippingPromotion', 'fixedDiscount'),
    ('ShippingPromotion', 'platformSubsidyRate'),
    ('ShippingPromotion', 'sellerContributionRate'),
    ('ShippingPromotion', 'platformSubsidyLimit'),
    ('ShippingPromotion', 'sellerContributionLimit'),
    ('ShippingPromotion', 'campaignBudget'),
    ('ShippingPromotion', 'consumedBudget'),
    ('ShippingPromotion', 'remainingBudget'),
    ('ShippingPromotionBudgetTransaction', 'amount'),
    ('ShippingPromotionBudgetTransaction', 'balanceBefore'),
    ('ShippingPromotionBudgetTransaction', 'balanceAfter'),
    ('FlashSaleProduct', 'discountPrice'),
    ('FlashSaleProduct', 'discountPercent'),
    ('FlashSaleCampaign', 'minimumOrderAmount'),
    ('FlashSaleItem', 'originalPrice'),
    ('FlashSaleItem', 'flashSalePrice'),
    ('FlashSaleItem', 'discountValue'),
    ('FlashSaleItem', 'maximumDiscount'),
    ('FlashSaleItem', 'sellerProposedPrice'),
    ('FlashSaleSellerSubmission', 'proposedPrice'),
    ('FlashSaleReservation', 'unitPrice'),
    ('FlashSaleReservation', 'totalAmount'),
    ('WishlistItem', 'addedPrice'),
    ('WishlistItem', 'currentPrice'),
    ('WishlistItem', 'lastNotifiedPrice'),
    ('WishlistAlert', 'oldPrice'),
    ('WishlistAlert', 'newPrice'),
    ('WalletDeposit', 'amount'),
    ('WalletDeposit', 'approvedAmount'),
    ('WalletDeposit', 'outstandingBefore'),
    ('WalletDeposit', 'outstandingAfter'),
    ('SellerRiskProfile', 'reservePercentage'),
    ('SellerRiskProfile', 'maxReservePercentage'),
    ('SellerRiskProfile', 'maxExposureLimit'),
    ('SellerRiskProfile', 'totalReservedBalance'),
    ('SellerRiskProfile', 'totalUnsecuredExposure'),
    ('SellerRiskProfile', 'totalDebtRecovered'),
    ('SellerReserveAllocation', 'reservePercentage'),
    ('ReconciliationRun', 'totalExposure'),
    ('ReconciliationRun', 'totalReserves'),
    ('ReconciliationRun', 'totalDebt'),
    ('ReconciliationException', 'expectedAmount'),
    ('ReconciliationException', 'actualAmount'),
    ('ReconciliationException', 'discrepancy'),
    ('Commission', 'rate'),
    ('Commission', 'amount'),
    ('Refund', 'amount'),
    ('Dispute', 'refundAmount'),
    ('Campaign', 'budget'),
    ('CampaignAttribution', 'revenue'),
    ('CampaignProduct', 'originalPrice'),
    ('CampaignProduct', 'campaignPrice'),
    ('CampaignProduct', 'discountPercent'),
    ('SellerPromotionPackage', 'price'),
    ('SellerPromotion', 'totalBudget'),
    ('SellerPromotion', 'spentAmount'),
    ('SellerPromotion', 'remainingBudget'),
    ('SellerPromotion', 'revenue'),
    ('SellerPromotionPayment', 'amount'),
    ('PromotionDailyStats', 'revenue'),
    ('PromotionDailyStats', 'spend'),
    ('RefundPolicyConfig', 'dualApprovalThresholdYER'),
    ('SellerRefundDecision', 'amount'),
    ('RefundAdjustment', 'originalRequestedAmount'),
    ('RefundAdjustment', 'approvedAmount'),
    ('RefundAdjustment', 'difference'),
    ('CustomerWalletWithdrawal', 'amount'),
    ('ManualWalletTransferRequest', 'amount'),
    ('UserRecommendationProfile', 'preferredPriceMin'),
    ('UserRecommendationProfile', 'preferredPriceMax'),
    ('ProductFeature', 'price'),
    ('ProductFeature', 'discount'),
    ('RecommendationMetric', 'revenue'),
    ('CoinReservation', 'discountAmount'),
    ('CoinReservation', 'conversionRate'),
    ('RewardRuleConfig', 'purchaseRewardRate'),
    ('RewardRuleConfig', 'minPurchaseForReward'),
    ('RewardRuleConfig', 'referralMinOrderAmount'),
    ('RewardRuleConfig', 'redemptionRatio'),
    ('RewardRuleConfig', 'maxOrderPercentage'),
    ('RewardRuleConfig', 'minOrderAmount'),
    ('ReferralRecord', 'firstOrderAmount'),
    ('CoinCampaign', 'minOrderAmount'),
    ('CoinCampaign', 'allocatedBudget'),
    ('CoinCampaign', 'spentBudget'),
    ('SellerRewardBudget', 'allocatedBudget'),
    ('SellerRewardBudget', 'spentBudget'),
    ('SellerRewardBudget', 'remainingBudget'),
    ('TaxRule', 'rate'),
    ('OrderTaxSnapshot', 'taxRate'),
    ('OrderTaxSnapshot', 'taxableAmount'),
    ('OrderTaxSnapshot', 'taxAmount'),
    ('OrderTaxSnapshot', 'discountAmount'),
    ('OrderTaxSnapshot', 'shippingTax'),
    ('OrderTaxSnapshot', 'feeTax'),
    ('RefundTaxRecord', 'originalTax'),
    ('RefundTaxRecord', 'refundedTax'),
    ('RefundTaxRecord', 'remainingTax'),
    ('TaxConfiguration', 'defaultRate'),
    ('Settlement', 'discounts'),
    ('Settlement', 'refunds'),
    ('Settlement', 'taxAdjustments'),
    ('Settlement', 'feeAmount'),
    ('Settlement', 'authorizedAdjustments'),
    ('Settlement', 'deliveryReimbursementTotal'),
    ('Settlement', 'sellerShippingContributionTotal'),
    ('SettlementItem', 'discount'),
    ('SettlementItem', 'refund'),
    ('SettlementItem', 'tax'),
    ('SettlementItem', 'otherFees'),
    ('SettlementItem', 'originalDeliveryFee'),
    ('SettlementItem', 'deliveryReimbursement'),
    ('SettlementItem', 'sellerShippingContribution'),
    ('StatementLine', 'discountAmount'),
    ('StatementLine', 'taxAmount'),
    ('StatementLine', 'commissionAmount'),
    ('StatementLine', 'adjustmentAmount'),
    ('StatementLine', 'feeAmount'),
    ('AnalyticsDailyMetric', 'grossSales'),
    ('AnalyticsDailyMetric', 'netSales'),
    ('AnalyticsDailyMetric', 'aov'),
    ('AnalyticsDailyMetric', 'commissionAmount'),
    ('AnalyticsDailyMetric', 'taxAmount'),
    ('AnalyticsDailyMetric', 'deliveryFeeAmount'),
    ('AnalyticsDailyMetric', 'discountAmount'),
    ('AnalyticsProductMetric', 'revenue'),
    ('CustomerMembership', 'lifetimeSpend'),
    ('CustomerMembership', 'periodSpend'),
    ('customer_cod_qualifying_orders', 'orderTotal')
    ) AS v_col(table_name, column_name)
  LOOP
    EXECUTE format(
      'SELECT COUNT(*) FROM %I WHERE %I IS NOT NULL AND ((%I::double precision)::numeric) IS DISTINCT FROM %I',
      v_col.table_name, v_col.column_name, v_col.column_name, v_col.column_name
    ) INTO v_loss;
    IF v_loss > 0 THEN
      RAISE EXCEPTION 'STAGE2_REMAINDER_ROLLBACK_PRECISION_LOSS: %.% has % values that cannot round-trip through DOUBLE PRECISION',
        v_col.table_name, v_col.column_name, v_loss;
    END IF;
  END LOOP;
END $$;

ALTER TABLE IF EXISTS "DeliveryZonePricing"
  ALTER COLUMN "baseFee" TYPE DOUBLE PRECISION USING "baseFee"::double precision,
  ALTER COLUMN "extraFeePerKm" TYPE DOUBLE PRECISION USING "extraFeePerKm"::double precision;

ALTER TABLE IF EXISTS "DeliveryQuoteSnapshot"
  ALTER COLUMN "baseFee" TYPE DOUBLE PRECISION USING "baseFee"::double precision,
  ALTER COLUMN "extraSellerFee" TYPE DOUBLE PRECISION USING "extraSellerFee"::double precision,
  ALTER COLUMN "weightFee" TYPE DOUBLE PRECISION USING "weightFee"::double precision,
  ALTER COLUMN "expressFee" TYPE DOUBLE PRECISION USING "expressFee"::double precision,
  ALTER COLUMN "slotFee" TYPE DOUBLE PRECISION USING "slotFee"::double precision,
  ALTER COLUMN "deliveryDiscount" TYPE DOUBLE PRECISION USING "deliveryDiscount"::double precision,
  ALTER COLUMN "deliveryFee" TYPE DOUBLE PRECISION USING "deliveryFee"::double precision,
  ALTER COLUMN "routeBaseFee" TYPE DOUBLE PRECISION USING "routeBaseFee"::double precision,
  ALTER COLUMN "distanceCharge" TYPE DOUBLE PRECISION USING "distanceCharge"::double precision,
  ALTER COLUMN "weightSurcharge" TYPE DOUBLE PRECISION USING "weightSurcharge"::double precision,
  ALTER COLUMN "oversizedSurcharge" TYPE DOUBLE PRECISION USING "oversizedSurcharge"::double precision,
  ALTER COLUMN "deliveryMethodCharge" TYPE DOUBLE PRECISION USING "deliveryMethodCharge"::double precision,
  ALTER COLUMN "expressCharge" TYPE DOUBLE PRECISION USING "expressCharge"::double precision,
  ALTER COLUMN "remoteAreaCharge" TYPE DOUBLE PRECISION USING "remoteAreaCharge"::double precision,
  ALTER COLUMN "specialHandlingCharge" TYPE DOUBLE PRECISION USING "specialHandlingCharge"::double precision,
  ALTER COLUMN "carrierCost" TYPE DOUBLE PRECISION USING "carrierCost"::double precision,
  ALTER COLUMN "sellerContribution" TYPE DOUBLE PRECISION USING "sellerContribution"::double precision,
  ALTER COLUMN "marketplaceSubsidy" TYPE DOUBLE PRECISION USING "marketplaceSubsidy"::double precision,
  ALTER COLUMN "loadingFee" TYPE DOUBLE PRECISION USING "loadingFee"::double precision,
  ALTER COLUMN "unloadingFee" TYPE DOUBLE PRECISION USING "unloadingFee"::double precision,
  ALTER COLUMN "forkliftFee" TYPE DOUBLE PRECISION USING "forkliftFee"::double precision,
  ALTER COLUMN "craneFee" TYPE DOUBLE PRECISION USING "craneFee"::double precision,
  ALTER COLUMN "accessSurcharge" TYPE DOUBLE PRECISION USING "accessSurcharge"::double precision;

ALTER TABLE IF EXISTS "DeliverySettings"
  ALTER COLUMN "expressFeeFixed" TYPE DOUBLE PRECISION USING "expressFeeFixed"::double precision,
  ALTER COLUMN "freeDeliveryThreshold" TYPE DOUBLE PRECISION USING "freeDeliveryThreshold"::double precision;

ALTER TABLE IF EXISTS "DeliveryTimeSlot"
  ALTER COLUMN "slotFee" TYPE DOUBLE PRECISION USING "slotFee"::double precision;

ALTER TABLE IF EXISTS "DeliveryMethod"
  ALTER COLUMN "basePrice" TYPE DOUBLE PRECISION USING "basePrice"::double precision;

ALTER TABLE IF EXISTS "DeliveryRule"
  ALTER COLUMN "fee" TYPE DOUBLE PRECISION USING "fee"::double precision,
  ALTER COLUMN "freeDeliveryThreshold" TYPE DOUBLE PRECISION USING "freeDeliveryThreshold"::double precision,
  ALTER COLUMN "pricePerKm" TYPE DOUBLE PRECISION USING "pricePerKm"::double precision,
  ALTER COLUMN "pricePerKg" TYPE DOUBLE PRECISION USING "pricePerKg"::double precision;

ALTER TABLE IF EXISTS "DeliveryOrder"
  ALTER COLUMN "carrierCost" TYPE DOUBLE PRECISION USING "carrierCost"::double precision;

ALTER TABLE IF EXISTS "InterGovernorateRoute"
  ALTER COLUMN "baseFee" TYPE DOUBLE PRECISION USING "baseFee"::double precision,
  ALTER COLUMN "ratePerKm" TYPE DOUBLE PRECISION USING "ratePerKm"::double precision,
  ALTER COLUMN "minDeliveryFee" TYPE DOUBLE PRECISION USING "minDeliveryFee"::double precision,
  ALTER COLUMN "maxDeliveryFee" TYPE DOUBLE PRECISION USING "maxDeliveryFee"::double precision,
  ALTER COLUMN "extraWeightRatePerKg" TYPE DOUBLE PRECISION USING "extraWeightRatePerKg"::double precision,
  ALTER COLUMN "oversizedSurcharge" TYPE DOUBLE PRECISION USING "oversizedSurcharge"::double precision,
  ALTER COLUMN "expressSurcharge" TYPE DOUBLE PRECISION USING "expressSurcharge"::double precision,
  ALTER COLUMN "remoteAreaSurcharge" TYPE DOUBLE PRECISION USING "remoteAreaSurcharge"::double precision,
  ALTER COLUMN "specialHandlingSurcharge" TYPE DOUBLE PRECISION USING "specialHandlingSurcharge"::double precision,
  ALTER COLUMN "providerBaseCost" TYPE DOUBLE PRECISION USING "providerBaseCost"::double precision,
  ALTER COLUMN "providerPerKmCost" TYPE DOUBLE PRECISION USING "providerPerKmCost"::double precision,
  ALTER COLUMN "providerPerKgCost" TYPE DOUBLE PRECISION USING "providerPerKgCost"::double precision;

ALTER TABLE IF EXISTS "InterGovernorateRouteMethod"
  ALTER COLUMN "methodSurcharge" TYPE DOUBLE PRECISION USING "methodSurcharge"::double precision,
  ALTER COLUMN "carrierBaseCost" TYPE DOUBLE PRECISION USING "carrierBaseCost"::double precision;

ALTER TABLE IF EXISTS "HeavyVehicleClass"
  ALTER COLUMN "baseFee" TYPE DOUBLE PRECISION USING "baseFee"::double precision,
  ALTER COLUMN "ratePerKm" TYPE DOUBLE PRECISION USING "ratePerKm"::double precision,
  ALTER COLUMN "interGovernorateHireRate" TYPE DOUBLE PRECISION USING "interGovernorateHireRate"::double precision,
  ALTER COLUMN "loadingFee" TYPE DOUBLE PRECISION USING "loadingFee"::double precision,
  ALTER COLUMN "unloadingFee" TYPE DOUBLE PRECISION USING "unloadingFee"::double precision;

ALTER TABLE IF EXISTS "HeavyDeliveryQuote"
  ALTER COLUMN "quotedFee" TYPE DOUBLE PRECISION USING "quotedFee"::double precision;

ALTER TABLE IF EXISTS "Category"
  ALTER COLUMN "commissionRate" TYPE DOUBLE PRECISION USING "commissionRate"::double precision;

ALTER TABLE IF EXISTS "Product"
  ALTER COLUMN "price" TYPE DOUBLE PRECISION USING "price"::double precision,
  ALTER COLUMN "compareAtPrice" TYPE DOUBLE PRECISION USING "compareAtPrice"::double precision,
  ALTER COLUMN "commissionRate" TYPE DOUBLE PRECISION USING "commissionRate"::double precision;

ALTER TABLE IF EXISTS "ProductVariant"
  ALTER COLUMN "price" TYPE DOUBLE PRECISION USING "price"::double precision,
  ALTER COLUMN "compareAtPrice" TYPE DOUBLE PRECISION USING "compareAtPrice"::double precision;

ALTER TABLE IF EXISTS "CartItem"
  ALTER COLUMN "flashSaleUnitPrice" TYPE DOUBLE PRECISION USING "flashSaleUnitPrice"::double precision;

ALTER TABLE IF EXISTS "Order"
  ALTER COLUMN "platformDiscount" TYPE DOUBLE PRECISION USING "platformDiscount"::double precision,
  ALTER COLUMN "sellerDiscount" TYPE DOUBLE PRECISION USING "sellerDiscount"::double precision,
  ALTER COLUMN "shippingDiscount" TYPE DOUBLE PRECISION USING "shippingDiscount"::double precision,
  ALTER COLUMN "platformFunding" TYPE DOUBLE PRECISION USING "platformFunding"::double precision,
  ALTER COLUMN "sellerFunding" TYPE DOUBLE PRECISION USING "sellerFunding"::double precision,
  ALTER COLUMN "originalShippingAmount" TYPE DOUBLE PRECISION USING "originalShippingAmount"::double precision,
  ALTER COLUMN "shippingPromotionDiscount" TYPE DOUBLE PRECISION USING "shippingPromotionDiscount"::double precision,
  ALTER COLUMN "customerShippingCharge" TYPE DOUBLE PRECISION USING "customerShippingCharge"::double precision,
  ALTER COLUMN "platformShippingSubsidy" TYPE DOUBLE PRECISION USING "platformShippingSubsidy"::double precision,
  ALTER COLUMN "sellerShippingContribution" TYPE DOUBLE PRECISION USING "sellerShippingContribution"::double precision,
  ALTER COLUMN "sellerDeliveryReimbursement" TYPE DOUBLE PRECISION USING "sellerDeliveryReimbursement"::double precision,
  ALTER COLUMN "coinDiscount" TYPE DOUBLE PRECISION USING "coinDiscount"::double precision,
  ALTER COLUMN "coinConversionRate" TYPE DOUBLE PRECISION USING "coinConversionRate"::double precision;

ALTER TABLE IF EXISTS "SellerOrder"
  ALTER COLUMN "voucherDiscountAmount" TYPE DOUBLE PRECISION USING "voucherDiscountAmount"::double precision,
  ALTER COLUMN "sellerFundedDiscount" TYPE DOUBLE PRECISION USING "sellerFundedDiscount"::double precision,
  ALTER COLUMN "platformFundedDiscount" TYPE DOUBLE PRECISION USING "platformFundedDiscount"::double precision,
  ALTER COLUMN "originalDeliveryFee" TYPE DOUBLE PRECISION USING "originalDeliveryFee"::double precision,
  ALTER COLUMN "shippingPromotionDiscount" TYPE DOUBLE PRECISION USING "shippingPromotionDiscount"::double precision,
  ALTER COLUMN "customerDeliveryCharge" TYPE DOUBLE PRECISION USING "customerDeliveryCharge"::double precision,
  ALTER COLUMN "platformShippingSubsidy" TYPE DOUBLE PRECISION USING "platformShippingSubsidy"::double precision,
  ALTER COLUMN "sellerShippingContribution" TYPE DOUBLE PRECISION USING "sellerShippingContribution"::double precision,
  ALTER COLUMN "sellerDeliveryReimbursement" TYPE DOUBLE PRECISION USING "sellerDeliveryReimbursement"::double precision,
  ALTER COLUMN "carrierCost" TYPE DOUBLE PRECISION USING "carrierCost"::double precision;

ALTER TABLE IF EXISTS "OrderItem"
  ALTER COLUMN "originalPrice" TYPE DOUBLE PRECISION USING "originalPrice"::double precision,
  ALTER COLUMN "flashSalePrice" TYPE DOUBLE PRECISION USING "flashSalePrice"::double precision,
  ALTER COLUMN "discountValue" TYPE DOUBLE PRECISION USING "discountValue"::double precision,
  ALTER COLUMN "discountAmount" TYPE DOUBLE PRECISION USING "discountAmount"::double precision;

ALTER TABLE IF EXISTS "ReturnRequest"
  ALTER COLUMN "refundAmount" TYPE DOUBLE PRECISION USING "refundAmount"::double precision;

ALTER TABLE IF EXISTS "Coupon"
  ALTER COLUMN "discountValue" TYPE DOUBLE PRECISION USING "discountValue"::double precision,
  ALTER COLUMN "minOrderValue" TYPE DOUBLE PRECISION USING "minOrderValue"::double precision,
  ALTER COLUMN "maxDiscount" TYPE DOUBLE PRECISION USING "maxDiscount"::double precision;

ALTER TABLE IF EXISTS "Voucher"
  ALTER COLUMN "discountValue" TYPE DOUBLE PRECISION USING "discountValue"::double precision,
  ALTER COLUMN "maximumDiscount" TYPE DOUBLE PRECISION USING "maximumDiscount"::double precision,
  ALTER COLUMN "minimumOrderAmount" TYPE DOUBLE PRECISION USING "minimumOrderAmount"::double precision,
  ALTER COLUMN "minimumEligibleAmount" TYPE DOUBLE PRECISION USING "minimumEligibleAmount"::double precision,
  ALTER COLUMN "maximumShippingDiscount" TYPE DOUBLE PRECISION USING "maximumShippingDiscount"::double precision;

ALTER TABLE IF EXISTS "VoucherRedemption"
  ALTER COLUMN "discountAmount" TYPE DOUBLE PRECISION USING "discountAmount"::double precision,
  ALTER COLUMN "eligibleAmount" TYPE DOUBLE PRECISION USING "eligibleAmount"::double precision;

ALTER TABLE IF EXISTS "VoucherDiscountAllocation"
  ALTER COLUMN "discountAmount" TYPE DOUBLE PRECISION USING "discountAmount"::double precision;

ALTER TABLE IF EXISTS "FirstOrderFreeShippingConfig"
  ALTER COLUMN "minOrderAmount" TYPE DOUBLE PRECISION USING "minOrderAmount"::double precision,
  ALTER COLUMN "maxDiscount" TYPE DOUBLE PRECISION USING "maxDiscount"::double precision,
  ALTER COLUMN "platformSubsidyLimit" TYPE DOUBLE PRECISION USING "platformSubsidyLimit"::double precision,
  ALTER COLUMN "sellerContributionLimit" TYPE DOUBLE PRECISION USING "sellerContributionLimit"::double precision,
  ALTER COLUMN "sharedPlatformPercentage" TYPE DOUBLE PRECISION USING "sharedPlatformPercentage"::double precision,
  ALTER COLUMN "platformBudget" TYPE DOUBLE PRECISION USING "platformBudget"::double precision,
  ALTER COLUMN "consumedBudget" TYPE DOUBLE PRECISION USING "consumedBudget"::double precision;

ALTER TABLE IF EXISTS "PromotionReservation"
  ALTER COLUMN "originalShippingAmount" TYPE DOUBLE PRECISION USING "originalShippingAmount"::double precision,
  ALTER COLUMN "discountAmount" TYPE DOUBLE PRECISION USING "discountAmount"::double precision,
  ALTER COLUMN "platformSubsidy" TYPE DOUBLE PRECISION USING "platformSubsidy"::double precision,
  ALTER COLUMN "sellerContribution" TYPE DOUBLE PRECISION USING "sellerContribution"::double precision;

ALTER TABLE IF EXISTS "PromotionUsage"
  ALTER COLUMN "originalShippingAmount" TYPE DOUBLE PRECISION USING "originalShippingAmount"::double precision,
  ALTER COLUMN "discountAmount" TYPE DOUBLE PRECISION USING "discountAmount"::double precision,
  ALTER COLUMN "platformSubsidy" TYPE DOUBLE PRECISION USING "platformSubsidy"::double precision,
  ALTER COLUMN "sellerContribution" TYPE DOUBLE PRECISION USING "sellerContribution"::double precision,
  ALTER COLUMN "sellerDeliveryReimbursement" TYPE DOUBLE PRECISION USING "sellerDeliveryReimbursement"::double precision;

ALTER TABLE IF EXISTS "PromotionEligibilityAudit"
  ALTER COLUMN "cartTotal" TYPE DOUBLE PRECISION USING "cartTotal"::double precision;

ALTER TABLE IF EXISTS "ShippingPromotion"
  ALTER COLUMN "minimumOrderAmount" TYPE DOUBLE PRECISION USING "minimumOrderAmount"::double precision,
  ALTER COLUMN "maximumDiscountAmount" TYPE DOUBLE PRECISION USING "maximumDiscountAmount"::double precision,
  ALTER COLUMN "percentageDiscount" TYPE DOUBLE PRECISION USING "percentageDiscount"::double precision,
  ALTER COLUMN "fixedDiscount" TYPE DOUBLE PRECISION USING "fixedDiscount"::double precision,
  ALTER COLUMN "platformSubsidyRate" TYPE DOUBLE PRECISION USING "platformSubsidyRate"::double precision,
  ALTER COLUMN "sellerContributionRate" TYPE DOUBLE PRECISION USING "sellerContributionRate"::double precision,
  ALTER COLUMN "platformSubsidyLimit" TYPE DOUBLE PRECISION USING "platformSubsidyLimit"::double precision,
  ALTER COLUMN "sellerContributionLimit" TYPE DOUBLE PRECISION USING "sellerContributionLimit"::double precision,
  ALTER COLUMN "campaignBudget" TYPE DOUBLE PRECISION USING "campaignBudget"::double precision,
  ALTER COLUMN "consumedBudget" TYPE DOUBLE PRECISION USING "consumedBudget"::double precision,
  ALTER COLUMN "remainingBudget" TYPE DOUBLE PRECISION USING "remainingBudget"::double precision;

ALTER TABLE IF EXISTS "ShippingPromotionBudgetTransaction"
  ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision,
  ALTER COLUMN "balanceBefore" TYPE DOUBLE PRECISION USING "balanceBefore"::double precision,
  ALTER COLUMN "balanceAfter" TYPE DOUBLE PRECISION USING "balanceAfter"::double precision;

ALTER TABLE IF EXISTS "FlashSaleProduct"
  ALTER COLUMN "discountPrice" TYPE DOUBLE PRECISION USING "discountPrice"::double precision,
  ALTER COLUMN "discountPercent" TYPE DOUBLE PRECISION USING "discountPercent"::double precision;

ALTER TABLE IF EXISTS "FlashSaleCampaign"
  ALTER COLUMN "minimumOrderAmount" TYPE DOUBLE PRECISION USING "minimumOrderAmount"::double precision;

ALTER TABLE IF EXISTS "FlashSaleItem"
  ALTER COLUMN "originalPrice" TYPE DOUBLE PRECISION USING "originalPrice"::double precision,
  ALTER COLUMN "flashSalePrice" TYPE DOUBLE PRECISION USING "flashSalePrice"::double precision,
  ALTER COLUMN "discountValue" TYPE DOUBLE PRECISION USING "discountValue"::double precision,
  ALTER COLUMN "maximumDiscount" TYPE DOUBLE PRECISION USING "maximumDiscount"::double precision,
  ALTER COLUMN "sellerProposedPrice" TYPE DOUBLE PRECISION USING "sellerProposedPrice"::double precision;

ALTER TABLE IF EXISTS "FlashSaleSellerSubmission"
  ALTER COLUMN "proposedPrice" TYPE DOUBLE PRECISION USING "proposedPrice"::double precision;

ALTER TABLE IF EXISTS "FlashSaleReservation"
  ALTER COLUMN "unitPrice" TYPE DOUBLE PRECISION USING "unitPrice"::double precision,
  ALTER COLUMN "totalAmount" TYPE DOUBLE PRECISION USING "totalAmount"::double precision;

ALTER TABLE IF EXISTS "WishlistItem"
  ALTER COLUMN "addedPrice" TYPE DOUBLE PRECISION USING "addedPrice"::double precision,
  ALTER COLUMN "currentPrice" TYPE DOUBLE PRECISION USING "currentPrice"::double precision,
  ALTER COLUMN "lastNotifiedPrice" TYPE DOUBLE PRECISION USING "lastNotifiedPrice"::double precision;

ALTER TABLE IF EXISTS "WishlistAlert"
  ALTER COLUMN "oldPrice" TYPE DOUBLE PRECISION USING "oldPrice"::double precision,
  ALTER COLUMN "newPrice" TYPE DOUBLE PRECISION USING "newPrice"::double precision;

ALTER TABLE IF EXISTS "WalletDeposit"
  ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision,
  ALTER COLUMN "approvedAmount" TYPE DOUBLE PRECISION USING "approvedAmount"::double precision,
  ALTER COLUMN "outstandingBefore" TYPE DOUBLE PRECISION USING "outstandingBefore"::double precision,
  ALTER COLUMN "outstandingAfter" TYPE DOUBLE PRECISION USING "outstandingAfter"::double precision;

ALTER TABLE IF EXISTS "SellerRiskProfile"
  ALTER COLUMN "reservePercentage" TYPE DOUBLE PRECISION USING "reservePercentage"::double precision,
  ALTER COLUMN "maxReservePercentage" TYPE DOUBLE PRECISION USING "maxReservePercentage"::double precision,
  ALTER COLUMN "maxExposureLimit" TYPE DOUBLE PRECISION USING "maxExposureLimit"::double precision,
  ALTER COLUMN "totalReservedBalance" TYPE DOUBLE PRECISION USING "totalReservedBalance"::double precision,
  ALTER COLUMN "totalUnsecuredExposure" TYPE DOUBLE PRECISION USING "totalUnsecuredExposure"::double precision,
  ALTER COLUMN "totalDebtRecovered" TYPE DOUBLE PRECISION USING "totalDebtRecovered"::double precision;

ALTER TABLE IF EXISTS "SellerReserveAllocation"
  ALTER COLUMN "reservePercentage" TYPE DOUBLE PRECISION USING "reservePercentage"::double precision;

ALTER TABLE IF EXISTS "ReconciliationRun"
  ALTER COLUMN "totalExposure" TYPE DOUBLE PRECISION USING "totalExposure"::double precision,
  ALTER COLUMN "totalReserves" TYPE DOUBLE PRECISION USING "totalReserves"::double precision,
  ALTER COLUMN "totalDebt" TYPE DOUBLE PRECISION USING "totalDebt"::double precision;

ALTER TABLE IF EXISTS "ReconciliationException"
  ALTER COLUMN "expectedAmount" TYPE DOUBLE PRECISION USING "expectedAmount"::double precision,
  ALTER COLUMN "actualAmount" TYPE DOUBLE PRECISION USING "actualAmount"::double precision,
  ALTER COLUMN "discrepancy" TYPE DOUBLE PRECISION USING "discrepancy"::double precision;

ALTER TABLE IF EXISTS "Commission"
  ALTER COLUMN "rate" TYPE DOUBLE PRECISION USING "rate"::double precision,
  ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

ALTER TABLE IF EXISTS "Refund"
  ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

ALTER TABLE IF EXISTS "Dispute"
  ALTER COLUMN "refundAmount" TYPE DOUBLE PRECISION USING "refundAmount"::double precision;

ALTER TABLE IF EXISTS "Campaign"
  ALTER COLUMN "budget" TYPE DOUBLE PRECISION USING "budget"::double precision;

ALTER TABLE IF EXISTS "CampaignAttribution"
  ALTER COLUMN "revenue" TYPE DOUBLE PRECISION USING "revenue"::double precision;

ALTER TABLE IF EXISTS "CampaignProduct"
  ALTER COLUMN "originalPrice" TYPE DOUBLE PRECISION USING "originalPrice"::double precision,
  ALTER COLUMN "campaignPrice" TYPE DOUBLE PRECISION USING "campaignPrice"::double precision,
  ALTER COLUMN "discountPercent" TYPE DOUBLE PRECISION USING "discountPercent"::double precision;

ALTER TABLE IF EXISTS "SellerPromotionPackage"
  ALTER COLUMN "price" TYPE DOUBLE PRECISION USING "price"::double precision;

ALTER TABLE IF EXISTS "SellerPromotion"
  ALTER COLUMN "totalBudget" TYPE DOUBLE PRECISION USING "totalBudget"::double precision,
  ALTER COLUMN "spentAmount" TYPE DOUBLE PRECISION USING "spentAmount"::double precision,
  ALTER COLUMN "remainingBudget" TYPE DOUBLE PRECISION USING "remainingBudget"::double precision,
  ALTER COLUMN "revenue" TYPE DOUBLE PRECISION USING "revenue"::double precision;

ALTER TABLE IF EXISTS "SellerPromotionPayment"
  ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

ALTER TABLE IF EXISTS "PromotionDailyStats"
  ALTER COLUMN "revenue" TYPE DOUBLE PRECISION USING "revenue"::double precision,
  ALTER COLUMN "spend" TYPE DOUBLE PRECISION USING "spend"::double precision;

ALTER TABLE IF EXISTS "RefundPolicyConfig"
  ALTER COLUMN "dualApprovalThresholdYER" TYPE DOUBLE PRECISION USING "dualApprovalThresholdYER"::double precision;

ALTER TABLE IF EXISTS "SellerRefundDecision"
  ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

ALTER TABLE IF EXISTS "RefundAdjustment"
  ALTER COLUMN "originalRequestedAmount" TYPE DOUBLE PRECISION USING "originalRequestedAmount"::double precision,
  ALTER COLUMN "approvedAmount" TYPE DOUBLE PRECISION USING "approvedAmount"::double precision,
  ALTER COLUMN "difference" TYPE DOUBLE PRECISION USING "difference"::double precision;

ALTER TABLE IF EXISTS "CustomerWalletWithdrawal"
  ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

ALTER TABLE IF EXISTS "ManualWalletTransferRequest"
  ALTER COLUMN "amount" TYPE DOUBLE PRECISION USING "amount"::double precision;

ALTER TABLE IF EXISTS "UserRecommendationProfile"
  ALTER COLUMN "preferredPriceMin" TYPE DOUBLE PRECISION USING "preferredPriceMin"::double precision,
  ALTER COLUMN "preferredPriceMax" TYPE DOUBLE PRECISION USING "preferredPriceMax"::double precision;

ALTER TABLE IF EXISTS "ProductFeature"
  ALTER COLUMN "price" TYPE DOUBLE PRECISION USING "price"::double precision,
  ALTER COLUMN "discount" TYPE DOUBLE PRECISION USING "discount"::double precision;

ALTER TABLE IF EXISTS "RecommendationMetric"
  ALTER COLUMN "revenue" TYPE DOUBLE PRECISION USING "revenue"::double precision;

ALTER TABLE IF EXISTS "CoinReservation"
  ALTER COLUMN "discountAmount" TYPE DOUBLE PRECISION USING "discountAmount"::double precision,
  ALTER COLUMN "conversionRate" TYPE DOUBLE PRECISION USING "conversionRate"::double precision;

ALTER TABLE IF EXISTS "RewardRuleConfig"
  ALTER COLUMN "purchaseRewardRate" TYPE DOUBLE PRECISION USING "purchaseRewardRate"::double precision,
  ALTER COLUMN "minPurchaseForReward" TYPE DOUBLE PRECISION USING "minPurchaseForReward"::double precision,
  ALTER COLUMN "referralMinOrderAmount" TYPE DOUBLE PRECISION USING "referralMinOrderAmount"::double precision,
  ALTER COLUMN "redemptionRatio" TYPE DOUBLE PRECISION USING "redemptionRatio"::double precision,
  ALTER COLUMN "maxOrderPercentage" TYPE DOUBLE PRECISION USING "maxOrderPercentage"::double precision,
  ALTER COLUMN "minOrderAmount" TYPE DOUBLE PRECISION USING "minOrderAmount"::double precision;

ALTER TABLE IF EXISTS "ReferralRecord"
  ALTER COLUMN "firstOrderAmount" TYPE DOUBLE PRECISION USING "firstOrderAmount"::double precision;

ALTER TABLE IF EXISTS "CoinCampaign"
  ALTER COLUMN "minOrderAmount" TYPE DOUBLE PRECISION USING "minOrderAmount"::double precision,
  ALTER COLUMN "allocatedBudget" TYPE DOUBLE PRECISION USING "allocatedBudget"::double precision,
  ALTER COLUMN "spentBudget" TYPE DOUBLE PRECISION USING "spentBudget"::double precision;

ALTER TABLE IF EXISTS "SellerRewardBudget"
  ALTER COLUMN "allocatedBudget" TYPE DOUBLE PRECISION USING "allocatedBudget"::double precision,
  ALTER COLUMN "spentBudget" TYPE DOUBLE PRECISION USING "spentBudget"::double precision,
  ALTER COLUMN "remainingBudget" TYPE DOUBLE PRECISION USING "remainingBudget"::double precision;

ALTER TABLE IF EXISTS "TaxRule"
  ALTER COLUMN "rate" TYPE DOUBLE PRECISION USING "rate"::double precision;

ALTER TABLE IF EXISTS "OrderTaxSnapshot"
  ALTER COLUMN "taxRate" TYPE DOUBLE PRECISION USING "taxRate"::double precision,
  ALTER COLUMN "taxableAmount" TYPE DOUBLE PRECISION USING "taxableAmount"::double precision,
  ALTER COLUMN "taxAmount" TYPE DOUBLE PRECISION USING "taxAmount"::double precision,
  ALTER COLUMN "discountAmount" TYPE DOUBLE PRECISION USING "discountAmount"::double precision,
  ALTER COLUMN "shippingTax" TYPE DOUBLE PRECISION USING "shippingTax"::double precision,
  ALTER COLUMN "feeTax" TYPE DOUBLE PRECISION USING "feeTax"::double precision;

ALTER TABLE IF EXISTS "RefundTaxRecord"
  ALTER COLUMN "originalTax" TYPE DOUBLE PRECISION USING "originalTax"::double precision,
  ALTER COLUMN "refundedTax" TYPE DOUBLE PRECISION USING "refundedTax"::double precision,
  ALTER COLUMN "remainingTax" TYPE DOUBLE PRECISION USING "remainingTax"::double precision;

ALTER TABLE IF EXISTS "TaxConfiguration"
  ALTER COLUMN "defaultRate" TYPE DOUBLE PRECISION USING "defaultRate"::double precision;

ALTER TABLE IF EXISTS "Settlement"
  ALTER COLUMN "discounts" TYPE DOUBLE PRECISION USING "discounts"::double precision,
  ALTER COLUMN "refunds" TYPE DOUBLE PRECISION USING "refunds"::double precision,
  ALTER COLUMN "taxAdjustments" TYPE DOUBLE PRECISION USING "taxAdjustments"::double precision,
  ALTER COLUMN "feeAmount" TYPE DOUBLE PRECISION USING "feeAmount"::double precision,
  ALTER COLUMN "authorizedAdjustments" TYPE DOUBLE PRECISION USING "authorizedAdjustments"::double precision,
  ALTER COLUMN "deliveryReimbursementTotal" TYPE DOUBLE PRECISION USING "deliveryReimbursementTotal"::double precision,
  ALTER COLUMN "sellerShippingContributionTotal" TYPE DOUBLE PRECISION USING "sellerShippingContributionTotal"::double precision;

ALTER TABLE IF EXISTS "SettlementItem"
  ALTER COLUMN "discount" TYPE DOUBLE PRECISION USING "discount"::double precision,
  ALTER COLUMN "refund" TYPE DOUBLE PRECISION USING "refund"::double precision,
  ALTER COLUMN "tax" TYPE DOUBLE PRECISION USING "tax"::double precision,
  ALTER COLUMN "otherFees" TYPE DOUBLE PRECISION USING "otherFees"::double precision,
  ALTER COLUMN "originalDeliveryFee" TYPE DOUBLE PRECISION USING "originalDeliveryFee"::double precision,
  ALTER COLUMN "deliveryReimbursement" TYPE DOUBLE PRECISION USING "deliveryReimbursement"::double precision,
  ALTER COLUMN "sellerShippingContribution" TYPE DOUBLE PRECISION USING "sellerShippingContribution"::double precision;

ALTER TABLE IF EXISTS "StatementLine"
  ALTER COLUMN "discountAmount" TYPE DOUBLE PRECISION USING "discountAmount"::double precision,
  ALTER COLUMN "taxAmount" TYPE DOUBLE PRECISION USING "taxAmount"::double precision,
  ALTER COLUMN "commissionAmount" TYPE DOUBLE PRECISION USING "commissionAmount"::double precision,
  ALTER COLUMN "adjustmentAmount" TYPE DOUBLE PRECISION USING "adjustmentAmount"::double precision,
  ALTER COLUMN "feeAmount" TYPE DOUBLE PRECISION USING "feeAmount"::double precision;

ALTER TABLE IF EXISTS "AnalyticsDailyMetric"
  ALTER COLUMN "grossSales" TYPE DOUBLE PRECISION USING "grossSales"::double precision,
  ALTER COLUMN "netSales" TYPE DOUBLE PRECISION USING "netSales"::double precision,
  ALTER COLUMN "aov" TYPE DOUBLE PRECISION USING "aov"::double precision,
  ALTER COLUMN "commissionAmount" TYPE DOUBLE PRECISION USING "commissionAmount"::double precision,
  ALTER COLUMN "taxAmount" TYPE DOUBLE PRECISION USING "taxAmount"::double precision,
  ALTER COLUMN "deliveryFeeAmount" TYPE DOUBLE PRECISION USING "deliveryFeeAmount"::double precision,
  ALTER COLUMN "discountAmount" TYPE DOUBLE PRECISION USING "discountAmount"::double precision;

ALTER TABLE IF EXISTS "AnalyticsProductMetric"
  ALTER COLUMN "revenue" TYPE DOUBLE PRECISION USING "revenue"::double precision;

ALTER TABLE IF EXISTS "CustomerMembership"
  ALTER COLUMN "lifetimeSpend" TYPE DOUBLE PRECISION USING "lifetimeSpend"::double precision,
  ALTER COLUMN "periodSpend" TYPE DOUBLE PRECISION USING "periodSpend"::double precision;

ALTER TABLE IF EXISTS "customer_cod_qualifying_orders"
  ALTER COLUMN "orderTotal" TYPE DOUBLE PRECISION USING "orderTotal"::double precision;

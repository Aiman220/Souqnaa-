-- =============================================================================
-- SOUQNAA — Stage 2 Remainder Monetary & Rate Precision Cutover
-- Converts all 249 remaining confirmed monetary (NUMERIC(24,2)),
-- financial rate (NUMERIC(12,8)), and per-unit/mixed (NUMERIC(24,8)) columns
-- so EVERY Decimal field in schema.prisma matches PostgreSQL 1:1.
-- Preserves all 116 non-financial Float measurement/coordinate/rating/score fields.
-- =============================================================================

-- 1. Pre-Cutover Validation Gate: refuse non-finite values, overflow, or >2dp YER monetary fractions
DO $$
DECLARE
  v_bad BIGINT := 0;
BEGIN
  SELECT
    (SELECT COUNT(*) FROM "DeliveryZonePricing" WHERE "baseFee" IS NOT NULL AND ("baseFee" = 'NaN'::float8 OR "baseFee" = 'Infinity'::float8 OR "baseFee" = '-Infinity'::float8 OR ABS("baseFee") >= 1e22 OR "baseFee"::numeric <> ROUND("baseFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryZonePricing" WHERE "extraFeePerKm" IS NOT NULL AND ("extraFeePerKm" = 'NaN'::float8 OR "extraFeePerKm" = 'Infinity'::float8 OR "extraFeePerKm" = '-Infinity'::float8 OR ABS("extraFeePerKm") >= 1e16))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "baseFee" IS NOT NULL AND ("baseFee" = 'NaN'::float8 OR "baseFee" = 'Infinity'::float8 OR "baseFee" = '-Infinity'::float8 OR ABS("baseFee") >= 1e22 OR "baseFee"::numeric <> ROUND("baseFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "extraSellerFee" IS NOT NULL AND ("extraSellerFee" = 'NaN'::float8 OR "extraSellerFee" = 'Infinity'::float8 OR "extraSellerFee" = '-Infinity'::float8 OR ABS("extraSellerFee") >= 1e22 OR "extraSellerFee"::numeric <> ROUND("extraSellerFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "weightFee" IS NOT NULL AND ("weightFee" = 'NaN'::float8 OR "weightFee" = 'Infinity'::float8 OR "weightFee" = '-Infinity'::float8 OR ABS("weightFee") >= 1e22 OR "weightFee"::numeric <> ROUND("weightFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "expressFee" IS NOT NULL AND ("expressFee" = 'NaN'::float8 OR "expressFee" = 'Infinity'::float8 OR "expressFee" = '-Infinity'::float8 OR ABS("expressFee") >= 1e22 OR "expressFee"::numeric <> ROUND("expressFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "slotFee" IS NOT NULL AND ("slotFee" = 'NaN'::float8 OR "slotFee" = 'Infinity'::float8 OR "slotFee" = '-Infinity'::float8 OR ABS("slotFee") >= 1e22 OR "slotFee"::numeric <> ROUND("slotFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "deliveryDiscount" IS NOT NULL AND ("deliveryDiscount" = 'NaN'::float8 OR "deliveryDiscount" = 'Infinity'::float8 OR "deliveryDiscount" = '-Infinity'::float8 OR ABS("deliveryDiscount") >= 1e22 OR "deliveryDiscount"::numeric <> ROUND("deliveryDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "deliveryFee" IS NOT NULL AND ("deliveryFee" = 'NaN'::float8 OR "deliveryFee" = 'Infinity'::float8 OR "deliveryFee" = '-Infinity'::float8 OR ABS("deliveryFee") >= 1e22 OR "deliveryFee"::numeric <> ROUND("deliveryFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "routeBaseFee" IS NOT NULL AND ("routeBaseFee" = 'NaN'::float8 OR "routeBaseFee" = 'Infinity'::float8 OR "routeBaseFee" = '-Infinity'::float8 OR ABS("routeBaseFee") >= 1e22 OR "routeBaseFee"::numeric <> ROUND("routeBaseFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "distanceCharge" IS NOT NULL AND ("distanceCharge" = 'NaN'::float8 OR "distanceCharge" = 'Infinity'::float8 OR "distanceCharge" = '-Infinity'::float8 OR ABS("distanceCharge") >= 1e22 OR "distanceCharge"::numeric <> ROUND("distanceCharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "weightSurcharge" IS NOT NULL AND ("weightSurcharge" = 'NaN'::float8 OR "weightSurcharge" = 'Infinity'::float8 OR "weightSurcharge" = '-Infinity'::float8 OR ABS("weightSurcharge") >= 1e22 OR "weightSurcharge"::numeric <> ROUND("weightSurcharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "oversizedSurcharge" IS NOT NULL AND ("oversizedSurcharge" = 'NaN'::float8 OR "oversizedSurcharge" = 'Infinity'::float8 OR "oversizedSurcharge" = '-Infinity'::float8 OR ABS("oversizedSurcharge") >= 1e22 OR "oversizedSurcharge"::numeric <> ROUND("oversizedSurcharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "deliveryMethodCharge" IS NOT NULL AND ("deliveryMethodCharge" = 'NaN'::float8 OR "deliveryMethodCharge" = 'Infinity'::float8 OR "deliveryMethodCharge" = '-Infinity'::float8 OR ABS("deliveryMethodCharge") >= 1e22 OR "deliveryMethodCharge"::numeric <> ROUND("deliveryMethodCharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "expressCharge" IS NOT NULL AND ("expressCharge" = 'NaN'::float8 OR "expressCharge" = 'Infinity'::float8 OR "expressCharge" = '-Infinity'::float8 OR ABS("expressCharge") >= 1e22 OR "expressCharge"::numeric <> ROUND("expressCharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "remoteAreaCharge" IS NOT NULL AND ("remoteAreaCharge" = 'NaN'::float8 OR "remoteAreaCharge" = 'Infinity'::float8 OR "remoteAreaCharge" = '-Infinity'::float8 OR ABS("remoteAreaCharge") >= 1e22 OR "remoteAreaCharge"::numeric <> ROUND("remoteAreaCharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "specialHandlingCharge" IS NOT NULL AND ("specialHandlingCharge" = 'NaN'::float8 OR "specialHandlingCharge" = 'Infinity'::float8 OR "specialHandlingCharge" = '-Infinity'::float8 OR ABS("specialHandlingCharge") >= 1e22 OR "specialHandlingCharge"::numeric <> ROUND("specialHandlingCharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "carrierCost" IS NOT NULL AND ("carrierCost" = 'NaN'::float8 OR "carrierCost" = 'Infinity'::float8 OR "carrierCost" = '-Infinity'::float8 OR ABS("carrierCost") >= 1e22 OR "carrierCost"::numeric <> ROUND("carrierCost"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "sellerContribution" IS NOT NULL AND ("sellerContribution" = 'NaN'::float8 OR "sellerContribution" = 'Infinity'::float8 OR "sellerContribution" = '-Infinity'::float8 OR ABS("sellerContribution") >= 1e22 OR "sellerContribution"::numeric <> ROUND("sellerContribution"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "marketplaceSubsidy" IS NOT NULL AND ("marketplaceSubsidy" = 'NaN'::float8 OR "marketplaceSubsidy" = 'Infinity'::float8 OR "marketplaceSubsidy" = '-Infinity'::float8 OR ABS("marketplaceSubsidy") >= 1e22 OR "marketplaceSubsidy"::numeric <> ROUND("marketplaceSubsidy"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "loadingFee" IS NOT NULL AND ("loadingFee" = 'NaN'::float8 OR "loadingFee" = 'Infinity'::float8 OR "loadingFee" = '-Infinity'::float8 OR ABS("loadingFee") >= 1e22 OR "loadingFee"::numeric <> ROUND("loadingFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "unloadingFee" IS NOT NULL AND ("unloadingFee" = 'NaN'::float8 OR "unloadingFee" = 'Infinity'::float8 OR "unloadingFee" = '-Infinity'::float8 OR ABS("unloadingFee") >= 1e22 OR "unloadingFee"::numeric <> ROUND("unloadingFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "forkliftFee" IS NOT NULL AND ("forkliftFee" = 'NaN'::float8 OR "forkliftFee" = 'Infinity'::float8 OR "forkliftFee" = '-Infinity'::float8 OR ABS("forkliftFee") >= 1e22 OR "forkliftFee"::numeric <> ROUND("forkliftFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "craneFee" IS NOT NULL AND ("craneFee" = 'NaN'::float8 OR "craneFee" = 'Infinity'::float8 OR "craneFee" = '-Infinity'::float8 OR ABS("craneFee") >= 1e22 OR "craneFee"::numeric <> ROUND("craneFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryQuoteSnapshot" WHERE "accessSurcharge" IS NOT NULL AND ("accessSurcharge" = 'NaN'::float8 OR "accessSurcharge" = 'Infinity'::float8 OR "accessSurcharge" = '-Infinity'::float8 OR ABS("accessSurcharge") >= 1e22 OR "accessSurcharge"::numeric <> ROUND("accessSurcharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliverySettings" WHERE "expressFeeFixed" IS NOT NULL AND ("expressFeeFixed" = 'NaN'::float8 OR "expressFeeFixed" = 'Infinity'::float8 OR "expressFeeFixed" = '-Infinity'::float8 OR ABS("expressFeeFixed") >= 1e22 OR "expressFeeFixed"::numeric <> ROUND("expressFeeFixed"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliverySettings" WHERE "freeDeliveryThreshold" IS NOT NULL AND ("freeDeliveryThreshold" = 'NaN'::float8 OR "freeDeliveryThreshold" = 'Infinity'::float8 OR "freeDeliveryThreshold" = '-Infinity'::float8 OR ABS("freeDeliveryThreshold") >= 1e22 OR "freeDeliveryThreshold"::numeric <> ROUND("freeDeliveryThreshold"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryTimeSlot" WHERE "slotFee" IS NOT NULL AND ("slotFee" = 'NaN'::float8 OR "slotFee" = 'Infinity'::float8 OR "slotFee" = '-Infinity'::float8 OR ABS("slotFee") >= 1e22 OR "slotFee"::numeric <> ROUND("slotFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryMethod" WHERE "basePrice" IS NOT NULL AND ("basePrice" = 'NaN'::float8 OR "basePrice" = 'Infinity'::float8 OR "basePrice" = '-Infinity'::float8 OR ABS("basePrice") >= 1e22 OR "basePrice"::numeric <> ROUND("basePrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryRule" WHERE "fee" IS NOT NULL AND ("fee" = 'NaN'::float8 OR "fee" = 'Infinity'::float8 OR "fee" = '-Infinity'::float8 OR ABS("fee") >= 1e22 OR "fee"::numeric <> ROUND("fee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryRule" WHERE "freeDeliveryThreshold" IS NOT NULL AND ("freeDeliveryThreshold" = 'NaN'::float8 OR "freeDeliveryThreshold" = 'Infinity'::float8 OR "freeDeliveryThreshold" = '-Infinity'::float8 OR ABS("freeDeliveryThreshold") >= 1e22 OR "freeDeliveryThreshold"::numeric <> ROUND("freeDeliveryThreshold"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "DeliveryRule" WHERE "pricePerKm" IS NOT NULL AND ("pricePerKm" = 'NaN'::float8 OR "pricePerKm" = 'Infinity'::float8 OR "pricePerKm" = '-Infinity'::float8 OR ABS("pricePerKm") >= 1e16))
    +
    (SELECT COUNT(*) FROM "DeliveryRule" WHERE "pricePerKg" IS NOT NULL AND ("pricePerKg" = 'NaN'::float8 OR "pricePerKg" = 'Infinity'::float8 OR "pricePerKg" = '-Infinity'::float8 OR ABS("pricePerKg") >= 1e16))
    +
    (SELECT COUNT(*) FROM "DeliveryOrder" WHERE "carrierCost" IS NOT NULL AND ("carrierCost" = 'NaN'::float8 OR "carrierCost" = 'Infinity'::float8 OR "carrierCost" = '-Infinity'::float8 OR ABS("carrierCost") >= 1e22 OR "carrierCost"::numeric <> ROUND("carrierCost"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "baseFee" IS NOT NULL AND ("baseFee" = 'NaN'::float8 OR "baseFee" = 'Infinity'::float8 OR "baseFee" = '-Infinity'::float8 OR ABS("baseFee") >= 1e22 OR "baseFee"::numeric <> ROUND("baseFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "ratePerKm" IS NOT NULL AND ("ratePerKm" = 'NaN'::float8 OR "ratePerKm" = 'Infinity'::float8 OR "ratePerKm" = '-Infinity'::float8 OR ABS("ratePerKm") >= 1e16))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "minDeliveryFee" IS NOT NULL AND ("minDeliveryFee" = 'NaN'::float8 OR "minDeliveryFee" = 'Infinity'::float8 OR "minDeliveryFee" = '-Infinity'::float8 OR ABS("minDeliveryFee") >= 1e22 OR "minDeliveryFee"::numeric <> ROUND("minDeliveryFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "maxDeliveryFee" IS NOT NULL AND ("maxDeliveryFee" = 'NaN'::float8 OR "maxDeliveryFee" = 'Infinity'::float8 OR "maxDeliveryFee" = '-Infinity'::float8 OR ABS("maxDeliveryFee") >= 1e22 OR "maxDeliveryFee"::numeric <> ROUND("maxDeliveryFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "extraWeightRatePerKg" IS NOT NULL AND ("extraWeightRatePerKg" = 'NaN'::float8 OR "extraWeightRatePerKg" = 'Infinity'::float8 OR "extraWeightRatePerKg" = '-Infinity'::float8 OR ABS("extraWeightRatePerKg") >= 1e16))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "oversizedSurcharge" IS NOT NULL AND ("oversizedSurcharge" = 'NaN'::float8 OR "oversizedSurcharge" = 'Infinity'::float8 OR "oversizedSurcharge" = '-Infinity'::float8 OR ABS("oversizedSurcharge") >= 1e22 OR "oversizedSurcharge"::numeric <> ROUND("oversizedSurcharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "expressSurcharge" IS NOT NULL AND ("expressSurcharge" = 'NaN'::float8 OR "expressSurcharge" = 'Infinity'::float8 OR "expressSurcharge" = '-Infinity'::float8 OR ABS("expressSurcharge") >= 1e22 OR "expressSurcharge"::numeric <> ROUND("expressSurcharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "remoteAreaSurcharge" IS NOT NULL AND ("remoteAreaSurcharge" = 'NaN'::float8 OR "remoteAreaSurcharge" = 'Infinity'::float8 OR "remoteAreaSurcharge" = '-Infinity'::float8 OR ABS("remoteAreaSurcharge") >= 1e22 OR "remoteAreaSurcharge"::numeric <> ROUND("remoteAreaSurcharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "specialHandlingSurcharge" IS NOT NULL AND ("specialHandlingSurcharge" = 'NaN'::float8 OR "specialHandlingSurcharge" = 'Infinity'::float8 OR "specialHandlingSurcharge" = '-Infinity'::float8 OR ABS("specialHandlingSurcharge") >= 1e22 OR "specialHandlingSurcharge"::numeric <> ROUND("specialHandlingSurcharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "providerBaseCost" IS NOT NULL AND ("providerBaseCost" = 'NaN'::float8 OR "providerBaseCost" = 'Infinity'::float8 OR "providerBaseCost" = '-Infinity'::float8 OR ABS("providerBaseCost") >= 1e22 OR "providerBaseCost"::numeric <> ROUND("providerBaseCost"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "providerPerKmCost" IS NOT NULL AND ("providerPerKmCost" = 'NaN'::float8 OR "providerPerKmCost" = 'Infinity'::float8 OR "providerPerKmCost" = '-Infinity'::float8 OR ABS("providerPerKmCost") >= 1e16))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRoute" WHERE "providerPerKgCost" IS NOT NULL AND ("providerPerKgCost" = 'NaN'::float8 OR "providerPerKgCost" = 'Infinity'::float8 OR "providerPerKgCost" = '-Infinity'::float8 OR ABS("providerPerKgCost") >= 1e16))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRouteMethod" WHERE "methodSurcharge" IS NOT NULL AND ("methodSurcharge" = 'NaN'::float8 OR "methodSurcharge" = 'Infinity'::float8 OR "methodSurcharge" = '-Infinity'::float8 OR ABS("methodSurcharge") >= 1e22 OR "methodSurcharge"::numeric <> ROUND("methodSurcharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "InterGovernorateRouteMethod" WHERE "carrierBaseCost" IS NOT NULL AND ("carrierBaseCost" = 'NaN'::float8 OR "carrierBaseCost" = 'Infinity'::float8 OR "carrierBaseCost" = '-Infinity'::float8 OR ABS("carrierBaseCost") >= 1e22 OR "carrierBaseCost"::numeric <> ROUND("carrierBaseCost"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "HeavyVehicleClass" WHERE "baseFee" IS NOT NULL AND ("baseFee" = 'NaN'::float8 OR "baseFee" = 'Infinity'::float8 OR "baseFee" = '-Infinity'::float8 OR ABS("baseFee") >= 1e22 OR "baseFee"::numeric <> ROUND("baseFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "HeavyVehicleClass" WHERE "ratePerKm" IS NOT NULL AND ("ratePerKm" = 'NaN'::float8 OR "ratePerKm" = 'Infinity'::float8 OR "ratePerKm" = '-Infinity'::float8 OR ABS("ratePerKm") >= 1e16))
    +
    (SELECT COUNT(*) FROM "HeavyVehicleClass" WHERE "interGovernorateHireRate" IS NOT NULL AND ("interGovernorateHireRate" = 'NaN'::float8 OR "interGovernorateHireRate" = 'Infinity'::float8 OR "interGovernorateHireRate" = '-Infinity'::float8 OR ABS("interGovernorateHireRate") >= 1e22 OR "interGovernorateHireRate"::numeric <> ROUND("interGovernorateHireRate"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "HeavyVehicleClass" WHERE "loadingFee" IS NOT NULL AND ("loadingFee" = 'NaN'::float8 OR "loadingFee" = 'Infinity'::float8 OR "loadingFee" = '-Infinity'::float8 OR ABS("loadingFee") >= 1e22 OR "loadingFee"::numeric <> ROUND("loadingFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "HeavyVehicleClass" WHERE "unloadingFee" IS NOT NULL AND ("unloadingFee" = 'NaN'::float8 OR "unloadingFee" = 'Infinity'::float8 OR "unloadingFee" = '-Infinity'::float8 OR ABS("unloadingFee") >= 1e22 OR "unloadingFee"::numeric <> ROUND("unloadingFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "HeavyDeliveryQuote" WHERE "quotedFee" IS NOT NULL AND ("quotedFee" = 'NaN'::float8 OR "quotedFee" = 'Infinity'::float8 OR "quotedFee" = '-Infinity'::float8 OR ABS("quotedFee") >= 1e22 OR "quotedFee"::numeric <> ROUND("quotedFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Category" WHERE "commissionRate" IS NOT NULL AND ("commissionRate" = 'NaN'::float8 OR "commissionRate" = 'Infinity'::float8 OR "commissionRate" = '-Infinity'::float8 OR ABS("commissionRate") >= 1e4))
    +
    (SELECT COUNT(*) FROM "Product" WHERE "price" IS NOT NULL AND ("price" = 'NaN'::float8 OR "price" = 'Infinity'::float8 OR "price" = '-Infinity'::float8 OR ABS("price") >= 1e22 OR "price"::numeric <> ROUND("price"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Product" WHERE "compareAtPrice" IS NOT NULL AND ("compareAtPrice" = 'NaN'::float8 OR "compareAtPrice" = 'Infinity'::float8 OR "compareAtPrice" = '-Infinity'::float8 OR ABS("compareAtPrice") >= 1e22 OR "compareAtPrice"::numeric <> ROUND("compareAtPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Product" WHERE "commissionRate" IS NOT NULL AND ("commissionRate" = 'NaN'::float8 OR "commissionRate" = 'Infinity'::float8 OR "commissionRate" = '-Infinity'::float8 OR ABS("commissionRate") >= 1e4))
    +
    (SELECT COUNT(*) FROM "ProductVariant" WHERE "price" IS NOT NULL AND ("price" = 'NaN'::float8 OR "price" = 'Infinity'::float8 OR "price" = '-Infinity'::float8 OR ABS("price") >= 1e22 OR "price"::numeric <> ROUND("price"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ProductVariant" WHERE "compareAtPrice" IS NOT NULL AND ("compareAtPrice" = 'NaN'::float8 OR "compareAtPrice" = 'Infinity'::float8 OR "compareAtPrice" = '-Infinity'::float8 OR ABS("compareAtPrice") >= 1e22 OR "compareAtPrice"::numeric <> ROUND("compareAtPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CartItem" WHERE "flashSaleUnitPrice" IS NOT NULL AND ("flashSaleUnitPrice" = 'NaN'::float8 OR "flashSaleUnitPrice" = 'Infinity'::float8 OR "flashSaleUnitPrice" = '-Infinity'::float8 OR ABS("flashSaleUnitPrice") >= 1e22 OR "flashSaleUnitPrice"::numeric <> ROUND("flashSaleUnitPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "platformDiscount" IS NOT NULL AND ("platformDiscount" = 'NaN'::float8 OR "platformDiscount" = 'Infinity'::float8 OR "platformDiscount" = '-Infinity'::float8 OR ABS("platformDiscount") >= 1e22 OR "platformDiscount"::numeric <> ROUND("platformDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "sellerDiscount" IS NOT NULL AND ("sellerDiscount" = 'NaN'::float8 OR "sellerDiscount" = 'Infinity'::float8 OR "sellerDiscount" = '-Infinity'::float8 OR ABS("sellerDiscount") >= 1e22 OR "sellerDiscount"::numeric <> ROUND("sellerDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "shippingDiscount" IS NOT NULL AND ("shippingDiscount" = 'NaN'::float8 OR "shippingDiscount" = 'Infinity'::float8 OR "shippingDiscount" = '-Infinity'::float8 OR ABS("shippingDiscount") >= 1e22 OR "shippingDiscount"::numeric <> ROUND("shippingDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "platformFunding" IS NOT NULL AND ("platformFunding" = 'NaN'::float8 OR "platformFunding" = 'Infinity'::float8 OR "platformFunding" = '-Infinity'::float8 OR ABS("platformFunding") >= 1e22 OR "platformFunding"::numeric <> ROUND("platformFunding"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "sellerFunding" IS NOT NULL AND ("sellerFunding" = 'NaN'::float8 OR "sellerFunding" = 'Infinity'::float8 OR "sellerFunding" = '-Infinity'::float8 OR ABS("sellerFunding") >= 1e22 OR "sellerFunding"::numeric <> ROUND("sellerFunding"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "originalShippingAmount" IS NOT NULL AND ("originalShippingAmount" = 'NaN'::float8 OR "originalShippingAmount" = 'Infinity'::float8 OR "originalShippingAmount" = '-Infinity'::float8 OR ABS("originalShippingAmount") >= 1e22 OR "originalShippingAmount"::numeric <> ROUND("originalShippingAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "shippingPromotionDiscount" IS NOT NULL AND ("shippingPromotionDiscount" = 'NaN'::float8 OR "shippingPromotionDiscount" = 'Infinity'::float8 OR "shippingPromotionDiscount" = '-Infinity'::float8 OR ABS("shippingPromotionDiscount") >= 1e22 OR "shippingPromotionDiscount"::numeric <> ROUND("shippingPromotionDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "customerShippingCharge" IS NOT NULL AND ("customerShippingCharge" = 'NaN'::float8 OR "customerShippingCharge" = 'Infinity'::float8 OR "customerShippingCharge" = '-Infinity'::float8 OR ABS("customerShippingCharge") >= 1e22 OR "customerShippingCharge"::numeric <> ROUND("customerShippingCharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "platformShippingSubsidy" IS NOT NULL AND ("platformShippingSubsidy" = 'NaN'::float8 OR "platformShippingSubsidy" = 'Infinity'::float8 OR "platformShippingSubsidy" = '-Infinity'::float8 OR ABS("platformShippingSubsidy") >= 1e22 OR "platformShippingSubsidy"::numeric <> ROUND("platformShippingSubsidy"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "sellerShippingContribution" IS NOT NULL AND ("sellerShippingContribution" = 'NaN'::float8 OR "sellerShippingContribution" = 'Infinity'::float8 OR "sellerShippingContribution" = '-Infinity'::float8 OR ABS("sellerShippingContribution") >= 1e22 OR "sellerShippingContribution"::numeric <> ROUND("sellerShippingContribution"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "sellerDeliveryReimbursement" IS NOT NULL AND ("sellerDeliveryReimbursement" = 'NaN'::float8 OR "sellerDeliveryReimbursement" = 'Infinity'::float8 OR "sellerDeliveryReimbursement" = '-Infinity'::float8 OR ABS("sellerDeliveryReimbursement") >= 1e22 OR "sellerDeliveryReimbursement"::numeric <> ROUND("sellerDeliveryReimbursement"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "coinDiscount" IS NOT NULL AND ("coinDiscount" = 'NaN'::float8 OR "coinDiscount" = 'Infinity'::float8 OR "coinDiscount" = '-Infinity'::float8 OR ABS("coinDiscount") >= 1e22 OR "coinDiscount"::numeric <> ROUND("coinDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Order" WHERE "coinConversionRate" IS NOT NULL AND ("coinConversionRate" = 'NaN'::float8 OR "coinConversionRate" = 'Infinity'::float8 OR "coinConversionRate" = '-Infinity'::float8 OR ABS("coinConversionRate") >= 1e4))
    +
    (SELECT COUNT(*) FROM "SellerOrder" WHERE "voucherDiscountAmount" IS NOT NULL AND ("voucherDiscountAmount" = 'NaN'::float8 OR "voucherDiscountAmount" = 'Infinity'::float8 OR "voucherDiscountAmount" = '-Infinity'::float8 OR ABS("voucherDiscountAmount") >= 1e22 OR "voucherDiscountAmount"::numeric <> ROUND("voucherDiscountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerOrder" WHERE "sellerFundedDiscount" IS NOT NULL AND ("sellerFundedDiscount" = 'NaN'::float8 OR "sellerFundedDiscount" = 'Infinity'::float8 OR "sellerFundedDiscount" = '-Infinity'::float8 OR ABS("sellerFundedDiscount") >= 1e22 OR "sellerFundedDiscount"::numeric <> ROUND("sellerFundedDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerOrder" WHERE "platformFundedDiscount" IS NOT NULL AND ("platformFundedDiscount" = 'NaN'::float8 OR "platformFundedDiscount" = 'Infinity'::float8 OR "platformFundedDiscount" = '-Infinity'::float8 OR ABS("platformFundedDiscount") >= 1e22 OR "platformFundedDiscount"::numeric <> ROUND("platformFundedDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerOrder" WHERE "originalDeliveryFee" IS NOT NULL AND ("originalDeliveryFee" = 'NaN'::float8 OR "originalDeliveryFee" = 'Infinity'::float8 OR "originalDeliveryFee" = '-Infinity'::float8 OR ABS("originalDeliveryFee") >= 1e22 OR "originalDeliveryFee"::numeric <> ROUND("originalDeliveryFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerOrder" WHERE "shippingPromotionDiscount" IS NOT NULL AND ("shippingPromotionDiscount" = 'NaN'::float8 OR "shippingPromotionDiscount" = 'Infinity'::float8 OR "shippingPromotionDiscount" = '-Infinity'::float8 OR ABS("shippingPromotionDiscount") >= 1e22 OR "shippingPromotionDiscount"::numeric <> ROUND("shippingPromotionDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerOrder" WHERE "customerDeliveryCharge" IS NOT NULL AND ("customerDeliveryCharge" = 'NaN'::float8 OR "customerDeliveryCharge" = 'Infinity'::float8 OR "customerDeliveryCharge" = '-Infinity'::float8 OR ABS("customerDeliveryCharge") >= 1e22 OR "customerDeliveryCharge"::numeric <> ROUND("customerDeliveryCharge"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerOrder" WHERE "platformShippingSubsidy" IS NOT NULL AND ("platformShippingSubsidy" = 'NaN'::float8 OR "platformShippingSubsidy" = 'Infinity'::float8 OR "platformShippingSubsidy" = '-Infinity'::float8 OR ABS("platformShippingSubsidy") >= 1e22 OR "platformShippingSubsidy"::numeric <> ROUND("platformShippingSubsidy"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerOrder" WHERE "sellerShippingContribution" IS NOT NULL AND ("sellerShippingContribution" = 'NaN'::float8 OR "sellerShippingContribution" = 'Infinity'::float8 OR "sellerShippingContribution" = '-Infinity'::float8 OR ABS("sellerShippingContribution") >= 1e22 OR "sellerShippingContribution"::numeric <> ROUND("sellerShippingContribution"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerOrder" WHERE "sellerDeliveryReimbursement" IS NOT NULL AND ("sellerDeliveryReimbursement" = 'NaN'::float8 OR "sellerDeliveryReimbursement" = 'Infinity'::float8 OR "sellerDeliveryReimbursement" = '-Infinity'::float8 OR ABS("sellerDeliveryReimbursement") >= 1e22 OR "sellerDeliveryReimbursement"::numeric <> ROUND("sellerDeliveryReimbursement"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerOrder" WHERE "carrierCost" IS NOT NULL AND ("carrierCost" = 'NaN'::float8 OR "carrierCost" = 'Infinity'::float8 OR "carrierCost" = '-Infinity'::float8 OR ABS("carrierCost") >= 1e22 OR "carrierCost"::numeric <> ROUND("carrierCost"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "OrderItem" WHERE "originalPrice" IS NOT NULL AND ("originalPrice" = 'NaN'::float8 OR "originalPrice" = 'Infinity'::float8 OR "originalPrice" = '-Infinity'::float8 OR ABS("originalPrice") >= 1e22 OR "originalPrice"::numeric <> ROUND("originalPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "OrderItem" WHERE "flashSalePrice" IS NOT NULL AND ("flashSalePrice" = 'NaN'::float8 OR "flashSalePrice" = 'Infinity'::float8 OR "flashSalePrice" = '-Infinity'::float8 OR ABS("flashSalePrice") >= 1e22 OR "flashSalePrice"::numeric <> ROUND("flashSalePrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "OrderItem" WHERE "discountValue" IS NOT NULL AND ("discountValue" = 'NaN'::float8 OR "discountValue" = 'Infinity'::float8 OR "discountValue" = '-Infinity'::float8 OR ABS("discountValue") >= 1e16))
    +
    (SELECT COUNT(*) FROM "OrderItem" WHERE "discountAmount" IS NOT NULL AND ("discountAmount" = 'NaN'::float8 OR "discountAmount" = 'Infinity'::float8 OR "discountAmount" = '-Infinity'::float8 OR ABS("discountAmount") >= 1e22 OR "discountAmount"::numeric <> ROUND("discountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ReturnRequest" WHERE "refundAmount" IS NOT NULL AND ("refundAmount" = 'NaN'::float8 OR "refundAmount" = 'Infinity'::float8 OR "refundAmount" = '-Infinity'::float8 OR ABS("refundAmount") >= 1e22 OR "refundAmount"::numeric <> ROUND("refundAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Coupon" WHERE "discountValue" IS NOT NULL AND ("discountValue" = 'NaN'::float8 OR "discountValue" = 'Infinity'::float8 OR "discountValue" = '-Infinity'::float8 OR ABS("discountValue") >= 1e16))
    +
    (SELECT COUNT(*) FROM "Coupon" WHERE "minOrderValue" IS NOT NULL AND ("minOrderValue" = 'NaN'::float8 OR "minOrderValue" = 'Infinity'::float8 OR "minOrderValue" = '-Infinity'::float8 OR ABS("minOrderValue") >= 1e22 OR "minOrderValue"::numeric <> ROUND("minOrderValue"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Coupon" WHERE "maxDiscount" IS NOT NULL AND ("maxDiscount" = 'NaN'::float8 OR "maxDiscount" = 'Infinity'::float8 OR "maxDiscount" = '-Infinity'::float8 OR ABS("maxDiscount") >= 1e22 OR "maxDiscount"::numeric <> ROUND("maxDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Voucher" WHERE "discountValue" IS NOT NULL AND ("discountValue" = 'NaN'::float8 OR "discountValue" = 'Infinity'::float8 OR "discountValue" = '-Infinity'::float8 OR ABS("discountValue") >= 1e16))
    +
    (SELECT COUNT(*) FROM "Voucher" WHERE "maximumDiscount" IS NOT NULL AND ("maximumDiscount" = 'NaN'::float8 OR "maximumDiscount" = 'Infinity'::float8 OR "maximumDiscount" = '-Infinity'::float8 OR ABS("maximumDiscount") >= 1e22 OR "maximumDiscount"::numeric <> ROUND("maximumDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Voucher" WHERE "minimumOrderAmount" IS NOT NULL AND ("minimumOrderAmount" = 'NaN'::float8 OR "minimumOrderAmount" = 'Infinity'::float8 OR "minimumOrderAmount" = '-Infinity'::float8 OR ABS("minimumOrderAmount") >= 1e22 OR "minimumOrderAmount"::numeric <> ROUND("minimumOrderAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Voucher" WHERE "minimumEligibleAmount" IS NOT NULL AND ("minimumEligibleAmount" = 'NaN'::float8 OR "minimumEligibleAmount" = 'Infinity'::float8 OR "minimumEligibleAmount" = '-Infinity'::float8 OR ABS("minimumEligibleAmount") >= 1e22 OR "minimumEligibleAmount"::numeric <> ROUND("minimumEligibleAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Voucher" WHERE "maximumShippingDiscount" IS NOT NULL AND ("maximumShippingDiscount" = 'NaN'::float8 OR "maximumShippingDiscount" = 'Infinity'::float8 OR "maximumShippingDiscount" = '-Infinity'::float8 OR ABS("maximumShippingDiscount") >= 1e22 OR "maximumShippingDiscount"::numeric <> ROUND("maximumShippingDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "VoucherRedemption" WHERE "discountAmount" IS NOT NULL AND ("discountAmount" = 'NaN'::float8 OR "discountAmount" = 'Infinity'::float8 OR "discountAmount" = '-Infinity'::float8 OR ABS("discountAmount") >= 1e22 OR "discountAmount"::numeric <> ROUND("discountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "VoucherRedemption" WHERE "eligibleAmount" IS NOT NULL AND ("eligibleAmount" = 'NaN'::float8 OR "eligibleAmount" = 'Infinity'::float8 OR "eligibleAmount" = '-Infinity'::float8 OR ABS("eligibleAmount") >= 1e22 OR "eligibleAmount"::numeric <> ROUND("eligibleAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "VoucherDiscountAllocation" WHERE "discountAmount" IS NOT NULL AND ("discountAmount" = 'NaN'::float8 OR "discountAmount" = 'Infinity'::float8 OR "discountAmount" = '-Infinity'::float8 OR ABS("discountAmount") >= 1e22 OR "discountAmount"::numeric <> ROUND("discountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FirstOrderFreeShippingConfig" WHERE "minOrderAmount" IS NOT NULL AND ("minOrderAmount" = 'NaN'::float8 OR "minOrderAmount" = 'Infinity'::float8 OR "minOrderAmount" = '-Infinity'::float8 OR ABS("minOrderAmount") >= 1e22 OR "minOrderAmount"::numeric <> ROUND("minOrderAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FirstOrderFreeShippingConfig" WHERE "maxDiscount" IS NOT NULL AND ("maxDiscount" = 'NaN'::float8 OR "maxDiscount" = 'Infinity'::float8 OR "maxDiscount" = '-Infinity'::float8 OR ABS("maxDiscount") >= 1e22 OR "maxDiscount"::numeric <> ROUND("maxDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FirstOrderFreeShippingConfig" WHERE "platformSubsidyLimit" IS NOT NULL AND ("platformSubsidyLimit" = 'NaN'::float8 OR "platformSubsidyLimit" = 'Infinity'::float8 OR "platformSubsidyLimit" = '-Infinity'::float8 OR ABS("platformSubsidyLimit") >= 1e22 OR "platformSubsidyLimit"::numeric <> ROUND("platformSubsidyLimit"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FirstOrderFreeShippingConfig" WHERE "sellerContributionLimit" IS NOT NULL AND ("sellerContributionLimit" = 'NaN'::float8 OR "sellerContributionLimit" = 'Infinity'::float8 OR "sellerContributionLimit" = '-Infinity'::float8 OR ABS("sellerContributionLimit") >= 1e22 OR "sellerContributionLimit"::numeric <> ROUND("sellerContributionLimit"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FirstOrderFreeShippingConfig" WHERE "sharedPlatformPercentage" IS NOT NULL AND ("sharedPlatformPercentage" = 'NaN'::float8 OR "sharedPlatformPercentage" = 'Infinity'::float8 OR "sharedPlatformPercentage" = '-Infinity'::float8 OR ABS("sharedPlatformPercentage") >= 1e4))
    +
    (SELECT COUNT(*) FROM "FirstOrderFreeShippingConfig" WHERE "platformBudget" IS NOT NULL AND ("platformBudget" = 'NaN'::float8 OR "platformBudget" = 'Infinity'::float8 OR "platformBudget" = '-Infinity'::float8 OR ABS("platformBudget") >= 1e22 OR "platformBudget"::numeric <> ROUND("platformBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FirstOrderFreeShippingConfig" WHERE "consumedBudget" IS NOT NULL AND ("consumedBudget" = 'NaN'::float8 OR "consumedBudget" = 'Infinity'::float8 OR "consumedBudget" = '-Infinity'::float8 OR ABS("consumedBudget") >= 1e22 OR "consumedBudget"::numeric <> ROUND("consumedBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionReservation" WHERE "originalShippingAmount" IS NOT NULL AND ("originalShippingAmount" = 'NaN'::float8 OR "originalShippingAmount" = 'Infinity'::float8 OR "originalShippingAmount" = '-Infinity'::float8 OR ABS("originalShippingAmount") >= 1e22 OR "originalShippingAmount"::numeric <> ROUND("originalShippingAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionReservation" WHERE "discountAmount" IS NOT NULL AND ("discountAmount" = 'NaN'::float8 OR "discountAmount" = 'Infinity'::float8 OR "discountAmount" = '-Infinity'::float8 OR ABS("discountAmount") >= 1e22 OR "discountAmount"::numeric <> ROUND("discountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionReservation" WHERE "platformSubsidy" IS NOT NULL AND ("platformSubsidy" = 'NaN'::float8 OR "platformSubsidy" = 'Infinity'::float8 OR "platformSubsidy" = '-Infinity'::float8 OR ABS("platformSubsidy") >= 1e22 OR "platformSubsidy"::numeric <> ROUND("platformSubsidy"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionReservation" WHERE "sellerContribution" IS NOT NULL AND ("sellerContribution" = 'NaN'::float8 OR "sellerContribution" = 'Infinity'::float8 OR "sellerContribution" = '-Infinity'::float8 OR ABS("sellerContribution") >= 1e22 OR "sellerContribution"::numeric <> ROUND("sellerContribution"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionUsage" WHERE "originalShippingAmount" IS NOT NULL AND ("originalShippingAmount" = 'NaN'::float8 OR "originalShippingAmount" = 'Infinity'::float8 OR "originalShippingAmount" = '-Infinity'::float8 OR ABS("originalShippingAmount") >= 1e22 OR "originalShippingAmount"::numeric <> ROUND("originalShippingAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionUsage" WHERE "discountAmount" IS NOT NULL AND ("discountAmount" = 'NaN'::float8 OR "discountAmount" = 'Infinity'::float8 OR "discountAmount" = '-Infinity'::float8 OR ABS("discountAmount") >= 1e22 OR "discountAmount"::numeric <> ROUND("discountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionUsage" WHERE "platformSubsidy" IS NOT NULL AND ("platformSubsidy" = 'NaN'::float8 OR "platformSubsidy" = 'Infinity'::float8 OR "platformSubsidy" = '-Infinity'::float8 OR ABS("platformSubsidy") >= 1e22 OR "platformSubsidy"::numeric <> ROUND("platformSubsidy"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionUsage" WHERE "sellerContribution" IS NOT NULL AND ("sellerContribution" = 'NaN'::float8 OR "sellerContribution" = 'Infinity'::float8 OR "sellerContribution" = '-Infinity'::float8 OR ABS("sellerContribution") >= 1e22 OR "sellerContribution"::numeric <> ROUND("sellerContribution"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionUsage" WHERE "sellerDeliveryReimbursement" IS NOT NULL AND ("sellerDeliveryReimbursement" = 'NaN'::float8 OR "sellerDeliveryReimbursement" = 'Infinity'::float8 OR "sellerDeliveryReimbursement" = '-Infinity'::float8 OR ABS("sellerDeliveryReimbursement") >= 1e22 OR "sellerDeliveryReimbursement"::numeric <> ROUND("sellerDeliveryReimbursement"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionEligibilityAudit" WHERE "cartTotal" IS NOT NULL AND ("cartTotal" = 'NaN'::float8 OR "cartTotal" = 'Infinity'::float8 OR "cartTotal" = '-Infinity'::float8 OR ABS("cartTotal") >= 1e22 OR "cartTotal"::numeric <> ROUND("cartTotal"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "minimumOrderAmount" IS NOT NULL AND ("minimumOrderAmount" = 'NaN'::float8 OR "minimumOrderAmount" = 'Infinity'::float8 OR "minimumOrderAmount" = '-Infinity'::float8 OR ABS("minimumOrderAmount") >= 1e22 OR "minimumOrderAmount"::numeric <> ROUND("minimumOrderAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "maximumDiscountAmount" IS NOT NULL AND ("maximumDiscountAmount" = 'NaN'::float8 OR "maximumDiscountAmount" = 'Infinity'::float8 OR "maximumDiscountAmount" = '-Infinity'::float8 OR ABS("maximumDiscountAmount") >= 1e22 OR "maximumDiscountAmount"::numeric <> ROUND("maximumDiscountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "percentageDiscount" IS NOT NULL AND ("percentageDiscount" = 'NaN'::float8 OR "percentageDiscount" = 'Infinity'::float8 OR "percentageDiscount" = '-Infinity'::float8 OR ABS("percentageDiscount") >= 1e4))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "fixedDiscount" IS NOT NULL AND ("fixedDiscount" = 'NaN'::float8 OR "fixedDiscount" = 'Infinity'::float8 OR "fixedDiscount" = '-Infinity'::float8 OR ABS("fixedDiscount") >= 1e22 OR "fixedDiscount"::numeric <> ROUND("fixedDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "platformSubsidyRate" IS NOT NULL AND ("platformSubsidyRate" = 'NaN'::float8 OR "platformSubsidyRate" = 'Infinity'::float8 OR "platformSubsidyRate" = '-Infinity'::float8 OR ABS("platformSubsidyRate") >= 1e4))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "sellerContributionRate" IS NOT NULL AND ("sellerContributionRate" = 'NaN'::float8 OR "sellerContributionRate" = 'Infinity'::float8 OR "sellerContributionRate" = '-Infinity'::float8 OR ABS("sellerContributionRate") >= 1e4))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "platformSubsidyLimit" IS NOT NULL AND ("platformSubsidyLimit" = 'NaN'::float8 OR "platformSubsidyLimit" = 'Infinity'::float8 OR "platformSubsidyLimit" = '-Infinity'::float8 OR ABS("platformSubsidyLimit") >= 1e22 OR "platformSubsidyLimit"::numeric <> ROUND("platformSubsidyLimit"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "sellerContributionLimit" IS NOT NULL AND ("sellerContributionLimit" = 'NaN'::float8 OR "sellerContributionLimit" = 'Infinity'::float8 OR "sellerContributionLimit" = '-Infinity'::float8 OR ABS("sellerContributionLimit") >= 1e22 OR "sellerContributionLimit"::numeric <> ROUND("sellerContributionLimit"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "campaignBudget" IS NOT NULL AND ("campaignBudget" = 'NaN'::float8 OR "campaignBudget" = 'Infinity'::float8 OR "campaignBudget" = '-Infinity'::float8 OR ABS("campaignBudget") >= 1e22 OR "campaignBudget"::numeric <> ROUND("campaignBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "consumedBudget" IS NOT NULL AND ("consumedBudget" = 'NaN'::float8 OR "consumedBudget" = 'Infinity'::float8 OR "consumedBudget" = '-Infinity'::float8 OR ABS("consumedBudget") >= 1e22 OR "consumedBudget"::numeric <> ROUND("consumedBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotion" WHERE "remainingBudget" IS NOT NULL AND ("remainingBudget" = 'NaN'::float8 OR "remainingBudget" = 'Infinity'::float8 OR "remainingBudget" = '-Infinity'::float8 OR ABS("remainingBudget") >= 1e22 OR "remainingBudget"::numeric <> ROUND("remainingBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotionBudgetTransaction" WHERE "amount" IS NOT NULL AND ("amount" = 'NaN'::float8 OR "amount" = 'Infinity'::float8 OR "amount" = '-Infinity'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotionBudgetTransaction" WHERE "balanceBefore" IS NOT NULL AND ("balanceBefore" = 'NaN'::float8 OR "balanceBefore" = 'Infinity'::float8 OR "balanceBefore" = '-Infinity'::float8 OR ABS("balanceBefore") >= 1e22 OR "balanceBefore"::numeric <> ROUND("balanceBefore"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ShippingPromotionBudgetTransaction" WHERE "balanceAfter" IS NOT NULL AND ("balanceAfter" = 'NaN'::float8 OR "balanceAfter" = 'Infinity'::float8 OR "balanceAfter" = '-Infinity'::float8 OR ABS("balanceAfter") >= 1e22 OR "balanceAfter"::numeric <> ROUND("balanceAfter"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FlashSaleProduct" WHERE "discountPrice" IS NOT NULL AND ("discountPrice" = 'NaN'::float8 OR "discountPrice" = 'Infinity'::float8 OR "discountPrice" = '-Infinity'::float8 OR ABS("discountPrice") >= 1e22 OR "discountPrice"::numeric <> ROUND("discountPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FlashSaleProduct" WHERE "discountPercent" IS NOT NULL AND ("discountPercent" = 'NaN'::float8 OR "discountPercent" = 'Infinity'::float8 OR "discountPercent" = '-Infinity'::float8 OR ABS("discountPercent") >= 1e4))
    +
    (SELECT COUNT(*) FROM "FlashSaleCampaign" WHERE "minimumOrderAmount" IS NOT NULL AND ("minimumOrderAmount" = 'NaN'::float8 OR "minimumOrderAmount" = 'Infinity'::float8 OR "minimumOrderAmount" = '-Infinity'::float8 OR ABS("minimumOrderAmount") >= 1e22 OR "minimumOrderAmount"::numeric <> ROUND("minimumOrderAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FlashSaleItem" WHERE "originalPrice" IS NOT NULL AND ("originalPrice" = 'NaN'::float8 OR "originalPrice" = 'Infinity'::float8 OR "originalPrice" = '-Infinity'::float8 OR ABS("originalPrice") >= 1e22 OR "originalPrice"::numeric <> ROUND("originalPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FlashSaleItem" WHERE "flashSalePrice" IS NOT NULL AND ("flashSalePrice" = 'NaN'::float8 OR "flashSalePrice" = 'Infinity'::float8 OR "flashSalePrice" = '-Infinity'::float8 OR ABS("flashSalePrice") >= 1e22 OR "flashSalePrice"::numeric <> ROUND("flashSalePrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FlashSaleItem" WHERE "discountValue" IS NOT NULL AND ("discountValue" = 'NaN'::float8 OR "discountValue" = 'Infinity'::float8 OR "discountValue" = '-Infinity'::float8 OR ABS("discountValue") >= 1e16))
    +
    (SELECT COUNT(*) FROM "FlashSaleItem" WHERE "maximumDiscount" IS NOT NULL AND ("maximumDiscount" = 'NaN'::float8 OR "maximumDiscount" = 'Infinity'::float8 OR "maximumDiscount" = '-Infinity'::float8 OR ABS("maximumDiscount") >= 1e22 OR "maximumDiscount"::numeric <> ROUND("maximumDiscount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FlashSaleItem" WHERE "sellerProposedPrice" IS NOT NULL AND ("sellerProposedPrice" = 'NaN'::float8 OR "sellerProposedPrice" = 'Infinity'::float8 OR "sellerProposedPrice" = '-Infinity'::float8 OR ABS("sellerProposedPrice") >= 1e22 OR "sellerProposedPrice"::numeric <> ROUND("sellerProposedPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FlashSaleSellerSubmission" WHERE "proposedPrice" IS NOT NULL AND ("proposedPrice" = 'NaN'::float8 OR "proposedPrice" = 'Infinity'::float8 OR "proposedPrice" = '-Infinity'::float8 OR ABS("proposedPrice") >= 1e22 OR "proposedPrice"::numeric <> ROUND("proposedPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FlashSaleReservation" WHERE "unitPrice" IS NOT NULL AND ("unitPrice" = 'NaN'::float8 OR "unitPrice" = 'Infinity'::float8 OR "unitPrice" = '-Infinity'::float8 OR ABS("unitPrice") >= 1e22 OR "unitPrice"::numeric <> ROUND("unitPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "FlashSaleReservation" WHERE "totalAmount" IS NOT NULL AND ("totalAmount" = 'NaN'::float8 OR "totalAmount" = 'Infinity'::float8 OR "totalAmount" = '-Infinity'::float8 OR ABS("totalAmount") >= 1e22 OR "totalAmount"::numeric <> ROUND("totalAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "WishlistItem" WHERE "addedPrice" IS NOT NULL AND ("addedPrice" = 'NaN'::float8 OR "addedPrice" = 'Infinity'::float8 OR "addedPrice" = '-Infinity'::float8 OR ABS("addedPrice") >= 1e22 OR "addedPrice"::numeric <> ROUND("addedPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "WishlistItem" WHERE "currentPrice" IS NOT NULL AND ("currentPrice" = 'NaN'::float8 OR "currentPrice" = 'Infinity'::float8 OR "currentPrice" = '-Infinity'::float8 OR ABS("currentPrice") >= 1e22 OR "currentPrice"::numeric <> ROUND("currentPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "WishlistItem" WHERE "lastNotifiedPrice" IS NOT NULL AND ("lastNotifiedPrice" = 'NaN'::float8 OR "lastNotifiedPrice" = 'Infinity'::float8 OR "lastNotifiedPrice" = '-Infinity'::float8 OR ABS("lastNotifiedPrice") >= 1e22 OR "lastNotifiedPrice"::numeric <> ROUND("lastNotifiedPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "WishlistAlert" WHERE "oldPrice" IS NOT NULL AND ("oldPrice" = 'NaN'::float8 OR "oldPrice" = 'Infinity'::float8 OR "oldPrice" = '-Infinity'::float8 OR ABS("oldPrice") >= 1e22 OR "oldPrice"::numeric <> ROUND("oldPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "WishlistAlert" WHERE "newPrice" IS NOT NULL AND ("newPrice" = 'NaN'::float8 OR "newPrice" = 'Infinity'::float8 OR "newPrice" = '-Infinity'::float8 OR ABS("newPrice") >= 1e22 OR "newPrice"::numeric <> ROUND("newPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "WalletDeposit" WHERE "amount" IS NOT NULL AND ("amount" = 'NaN'::float8 OR "amount" = 'Infinity'::float8 OR "amount" = '-Infinity'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "WalletDeposit" WHERE "approvedAmount" IS NOT NULL AND ("approvedAmount" = 'NaN'::float8 OR "approvedAmount" = 'Infinity'::float8 OR "approvedAmount" = '-Infinity'::float8 OR ABS("approvedAmount") >= 1e22 OR "approvedAmount"::numeric <> ROUND("approvedAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "WalletDeposit" WHERE "outstandingBefore" IS NOT NULL AND ("outstandingBefore" = 'NaN'::float8 OR "outstandingBefore" = 'Infinity'::float8 OR "outstandingBefore" = '-Infinity'::float8 OR ABS("outstandingBefore") >= 1e22 OR "outstandingBefore"::numeric <> ROUND("outstandingBefore"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "WalletDeposit" WHERE "outstandingAfter" IS NOT NULL AND ("outstandingAfter" = 'NaN'::float8 OR "outstandingAfter" = 'Infinity'::float8 OR "outstandingAfter" = '-Infinity'::float8 OR ABS("outstandingAfter") >= 1e22 OR "outstandingAfter"::numeric <> ROUND("outstandingAfter"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerRiskProfile" WHERE "reservePercentage" IS NOT NULL AND ("reservePercentage" = 'NaN'::float8 OR "reservePercentage" = 'Infinity'::float8 OR "reservePercentage" = '-Infinity'::float8 OR ABS("reservePercentage") >= 1e4))
    +
    (SELECT COUNT(*) FROM "SellerRiskProfile" WHERE "maxReservePercentage" IS NOT NULL AND ("maxReservePercentage" = 'NaN'::float8 OR "maxReservePercentage" = 'Infinity'::float8 OR "maxReservePercentage" = '-Infinity'::float8 OR ABS("maxReservePercentage") >= 1e4))
    +
    (SELECT COUNT(*) FROM "SellerRiskProfile" WHERE "maxExposureLimit" IS NOT NULL AND ("maxExposureLimit" = 'NaN'::float8 OR "maxExposureLimit" = 'Infinity'::float8 OR "maxExposureLimit" = '-Infinity'::float8 OR ABS("maxExposureLimit") >= 1e22 OR "maxExposureLimit"::numeric <> ROUND("maxExposureLimit"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerRiskProfile" WHERE "totalReservedBalance" IS NOT NULL AND ("totalReservedBalance" = 'NaN'::float8 OR "totalReservedBalance" = 'Infinity'::float8 OR "totalReservedBalance" = '-Infinity'::float8 OR ABS("totalReservedBalance") >= 1e22 OR "totalReservedBalance"::numeric <> ROUND("totalReservedBalance"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerRiskProfile" WHERE "totalUnsecuredExposure" IS NOT NULL AND ("totalUnsecuredExposure" = 'NaN'::float8 OR "totalUnsecuredExposure" = 'Infinity'::float8 OR "totalUnsecuredExposure" = '-Infinity'::float8 OR ABS("totalUnsecuredExposure") >= 1e22 OR "totalUnsecuredExposure"::numeric <> ROUND("totalUnsecuredExposure"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerRiskProfile" WHERE "totalDebtRecovered" IS NOT NULL AND ("totalDebtRecovered" = 'NaN'::float8 OR "totalDebtRecovered" = 'Infinity'::float8 OR "totalDebtRecovered" = '-Infinity'::float8 OR ABS("totalDebtRecovered") >= 1e22 OR "totalDebtRecovered"::numeric <> ROUND("totalDebtRecovered"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerReserveAllocation" WHERE "reservePercentage" IS NOT NULL AND ("reservePercentage" = 'NaN'::float8 OR "reservePercentage" = 'Infinity'::float8 OR "reservePercentage" = '-Infinity'::float8 OR ABS("reservePercentage") >= 1e4))
    +
    (SELECT COUNT(*) FROM "ReconciliationRun" WHERE "totalExposure" IS NOT NULL AND ("totalExposure" = 'NaN'::float8 OR "totalExposure" = 'Infinity'::float8 OR "totalExposure" = '-Infinity'::float8 OR ABS("totalExposure") >= 1e22 OR "totalExposure"::numeric <> ROUND("totalExposure"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ReconciliationRun" WHERE "totalReserves" IS NOT NULL AND ("totalReserves" = 'NaN'::float8 OR "totalReserves" = 'Infinity'::float8 OR "totalReserves" = '-Infinity'::float8 OR ABS("totalReserves") >= 1e22 OR "totalReserves"::numeric <> ROUND("totalReserves"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ReconciliationRun" WHERE "totalDebt" IS NOT NULL AND ("totalDebt" = 'NaN'::float8 OR "totalDebt" = 'Infinity'::float8 OR "totalDebt" = '-Infinity'::float8 OR ABS("totalDebt") >= 1e22 OR "totalDebt"::numeric <> ROUND("totalDebt"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ReconciliationException" WHERE "expectedAmount" IS NOT NULL AND ("expectedAmount" = 'NaN'::float8 OR "expectedAmount" = 'Infinity'::float8 OR "expectedAmount" = '-Infinity'::float8 OR ABS("expectedAmount") >= 1e22 OR "expectedAmount"::numeric <> ROUND("expectedAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ReconciliationException" WHERE "actualAmount" IS NOT NULL AND ("actualAmount" = 'NaN'::float8 OR "actualAmount" = 'Infinity'::float8 OR "actualAmount" = '-Infinity'::float8 OR ABS("actualAmount") >= 1e22 OR "actualAmount"::numeric <> ROUND("actualAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ReconciliationException" WHERE "discrepancy" IS NOT NULL AND ("discrepancy" = 'NaN'::float8 OR "discrepancy" = 'Infinity'::float8 OR "discrepancy" = '-Infinity'::float8 OR ABS("discrepancy") >= 1e22 OR "discrepancy"::numeric <> ROUND("discrepancy"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Commission" WHERE "rate" IS NOT NULL AND ("rate" = 'NaN'::float8 OR "rate" = 'Infinity'::float8 OR "rate" = '-Infinity'::float8 OR ABS("rate") >= 1e4))
    +
    (SELECT COUNT(*) FROM "Commission" WHERE "amount" IS NOT NULL AND ("amount" = 'NaN'::float8 OR "amount" = 'Infinity'::float8 OR "amount" = '-Infinity'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Refund" WHERE "amount" IS NOT NULL AND ("amount" = 'NaN'::float8 OR "amount" = 'Infinity'::float8 OR "amount" = '-Infinity'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Dispute" WHERE "refundAmount" IS NOT NULL AND ("refundAmount" = 'NaN'::float8 OR "refundAmount" = 'Infinity'::float8 OR "refundAmount" = '-Infinity'::float8 OR ABS("refundAmount") >= 1e22 OR "refundAmount"::numeric <> ROUND("refundAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Campaign" WHERE "budget" IS NOT NULL AND ("budget" = 'NaN'::float8 OR "budget" = 'Infinity'::float8 OR "budget" = '-Infinity'::float8 OR ABS("budget") >= 1e22 OR "budget"::numeric <> ROUND("budget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CampaignAttribution" WHERE "revenue" IS NOT NULL AND ("revenue" = 'NaN'::float8 OR "revenue" = 'Infinity'::float8 OR "revenue" = '-Infinity'::float8 OR ABS("revenue") >= 1e22 OR "revenue"::numeric <> ROUND("revenue"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CampaignProduct" WHERE "originalPrice" IS NOT NULL AND ("originalPrice" = 'NaN'::float8 OR "originalPrice" = 'Infinity'::float8 OR "originalPrice" = '-Infinity'::float8 OR ABS("originalPrice") >= 1e22 OR "originalPrice"::numeric <> ROUND("originalPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CampaignProduct" WHERE "campaignPrice" IS NOT NULL AND ("campaignPrice" = 'NaN'::float8 OR "campaignPrice" = 'Infinity'::float8 OR "campaignPrice" = '-Infinity'::float8 OR ABS("campaignPrice") >= 1e22 OR "campaignPrice"::numeric <> ROUND("campaignPrice"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CampaignProduct" WHERE "discountPercent" IS NOT NULL AND ("discountPercent" = 'NaN'::float8 OR "discountPercent" = 'Infinity'::float8 OR "discountPercent" = '-Infinity'::float8 OR ABS("discountPercent") >= 1e4))
    +
    (SELECT COUNT(*) FROM "SellerPromotionPackage" WHERE "price" IS NOT NULL AND ("price" = 'NaN'::float8 OR "price" = 'Infinity'::float8 OR "price" = '-Infinity'::float8 OR ABS("price") >= 1e22 OR "price"::numeric <> ROUND("price"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerPromotion" WHERE "totalBudget" IS NOT NULL AND ("totalBudget" = 'NaN'::float8 OR "totalBudget" = 'Infinity'::float8 OR "totalBudget" = '-Infinity'::float8 OR ABS("totalBudget") >= 1e22 OR "totalBudget"::numeric <> ROUND("totalBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerPromotion" WHERE "spentAmount" IS NOT NULL AND ("spentAmount" = 'NaN'::float8 OR "spentAmount" = 'Infinity'::float8 OR "spentAmount" = '-Infinity'::float8 OR ABS("spentAmount") >= 1e22 OR "spentAmount"::numeric <> ROUND("spentAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerPromotion" WHERE "remainingBudget" IS NOT NULL AND ("remainingBudget" = 'NaN'::float8 OR "remainingBudget" = 'Infinity'::float8 OR "remainingBudget" = '-Infinity'::float8 OR ABS("remainingBudget") >= 1e22 OR "remainingBudget"::numeric <> ROUND("remainingBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerPromotion" WHERE "revenue" IS NOT NULL AND ("revenue" = 'NaN'::float8 OR "revenue" = 'Infinity'::float8 OR "revenue" = '-Infinity'::float8 OR ABS("revenue") >= 1e22 OR "revenue"::numeric <> ROUND("revenue"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerPromotionPayment" WHERE "amount" IS NOT NULL AND ("amount" = 'NaN'::float8 OR "amount" = 'Infinity'::float8 OR "amount" = '-Infinity'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionDailyStats" WHERE "revenue" IS NOT NULL AND ("revenue" = 'NaN'::float8 OR "revenue" = 'Infinity'::float8 OR "revenue" = '-Infinity'::float8 OR ABS("revenue") >= 1e22 OR "revenue"::numeric <> ROUND("revenue"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "PromotionDailyStats" WHERE "spend" IS NOT NULL AND ("spend" = 'NaN'::float8 OR "spend" = 'Infinity'::float8 OR "spend" = '-Infinity'::float8 OR ABS("spend") >= 1e22 OR "spend"::numeric <> ROUND("spend"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "RefundPolicyConfig" WHERE "dualApprovalThresholdYER" IS NOT NULL AND ("dualApprovalThresholdYER" = 'NaN'::float8 OR "dualApprovalThresholdYER" = 'Infinity'::float8 OR "dualApprovalThresholdYER" = '-Infinity'::float8 OR ABS("dualApprovalThresholdYER") >= 1e22 OR "dualApprovalThresholdYER"::numeric <> ROUND("dualApprovalThresholdYER"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerRefundDecision" WHERE "amount" IS NOT NULL AND ("amount" = 'NaN'::float8 OR "amount" = 'Infinity'::float8 OR "amount" = '-Infinity'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "RefundAdjustment" WHERE "originalRequestedAmount" IS NOT NULL AND ("originalRequestedAmount" = 'NaN'::float8 OR "originalRequestedAmount" = 'Infinity'::float8 OR "originalRequestedAmount" = '-Infinity'::float8 OR ABS("originalRequestedAmount") >= 1e22 OR "originalRequestedAmount"::numeric <> ROUND("originalRequestedAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "RefundAdjustment" WHERE "approvedAmount" IS NOT NULL AND ("approvedAmount" = 'NaN'::float8 OR "approvedAmount" = 'Infinity'::float8 OR "approvedAmount" = '-Infinity'::float8 OR ABS("approvedAmount") >= 1e22 OR "approvedAmount"::numeric <> ROUND("approvedAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "RefundAdjustment" WHERE "difference" IS NOT NULL AND ("difference" = 'NaN'::float8 OR "difference" = 'Infinity'::float8 OR "difference" = '-Infinity'::float8 OR ABS("difference") >= 1e22 OR "difference"::numeric <> ROUND("difference"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CustomerWalletWithdrawal" WHERE "amount" IS NOT NULL AND ("amount" = 'NaN'::float8 OR "amount" = 'Infinity'::float8 OR "amount" = '-Infinity'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ManualWalletTransferRequest" WHERE "amount" IS NOT NULL AND ("amount" = 'NaN'::float8 OR "amount" = 'Infinity'::float8 OR "amount" = '-Infinity'::float8 OR ABS("amount") >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "UserRecommendationProfile" WHERE "preferredPriceMin" IS NOT NULL AND ("preferredPriceMin" = 'NaN'::float8 OR "preferredPriceMin" = 'Infinity'::float8 OR "preferredPriceMin" = '-Infinity'::float8 OR ABS("preferredPriceMin") >= 1e22 OR "preferredPriceMin"::numeric <> ROUND("preferredPriceMin"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "UserRecommendationProfile" WHERE "preferredPriceMax" IS NOT NULL AND ("preferredPriceMax" = 'NaN'::float8 OR "preferredPriceMax" = 'Infinity'::float8 OR "preferredPriceMax" = '-Infinity'::float8 OR ABS("preferredPriceMax") >= 1e22 OR "preferredPriceMax"::numeric <> ROUND("preferredPriceMax"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ProductFeature" WHERE "price" IS NOT NULL AND ("price" = 'NaN'::float8 OR "price" = 'Infinity'::float8 OR "price" = '-Infinity'::float8 OR ABS("price") >= 1e22 OR "price"::numeric <> ROUND("price"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ProductFeature" WHERE "discount" IS NOT NULL AND ("discount" = 'NaN'::float8 OR "discount" = 'Infinity'::float8 OR "discount" = '-Infinity'::float8 OR ABS("discount") >= 1e16))
    +
    (SELECT COUNT(*) FROM "RecommendationMetric" WHERE "revenue" IS NOT NULL AND ("revenue" = 'NaN'::float8 OR "revenue" = 'Infinity'::float8 OR "revenue" = '-Infinity'::float8 OR ABS("revenue") >= 1e22 OR "revenue"::numeric <> ROUND("revenue"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CoinReservation" WHERE "discountAmount" IS NOT NULL AND ("discountAmount" = 'NaN'::float8 OR "discountAmount" = 'Infinity'::float8 OR "discountAmount" = '-Infinity'::float8 OR ABS("discountAmount") >= 1e22 OR "discountAmount"::numeric <> ROUND("discountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CoinReservation" WHERE "conversionRate" IS NOT NULL AND ("conversionRate" = 'NaN'::float8 OR "conversionRate" = 'Infinity'::float8 OR "conversionRate" = '-Infinity'::float8 OR ABS("conversionRate") >= 1e4))
    +
    (SELECT COUNT(*) FROM "RewardRuleConfig" WHERE "purchaseRewardRate" IS NOT NULL AND ("purchaseRewardRate" = 'NaN'::float8 OR "purchaseRewardRate" = 'Infinity'::float8 OR "purchaseRewardRate" = '-Infinity'::float8 OR ABS("purchaseRewardRate") >= 1e4))
    +
    (SELECT COUNT(*) FROM "RewardRuleConfig" WHERE "minPurchaseForReward" IS NOT NULL AND ("minPurchaseForReward" = 'NaN'::float8 OR "minPurchaseForReward" = 'Infinity'::float8 OR "minPurchaseForReward" = '-Infinity'::float8 OR ABS("minPurchaseForReward") >= 1e22 OR "minPurchaseForReward"::numeric <> ROUND("minPurchaseForReward"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "RewardRuleConfig" WHERE "referralMinOrderAmount" IS NOT NULL AND ("referralMinOrderAmount" = 'NaN'::float8 OR "referralMinOrderAmount" = 'Infinity'::float8 OR "referralMinOrderAmount" = '-Infinity'::float8 OR ABS("referralMinOrderAmount") >= 1e22 OR "referralMinOrderAmount"::numeric <> ROUND("referralMinOrderAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "RewardRuleConfig" WHERE "redemptionRatio" IS NOT NULL AND ("redemptionRatio" = 'NaN'::float8 OR "redemptionRatio" = 'Infinity'::float8 OR "redemptionRatio" = '-Infinity'::float8 OR ABS("redemptionRatio") >= 1e4))
    +
    (SELECT COUNT(*) FROM "RewardRuleConfig" WHERE "maxOrderPercentage" IS NOT NULL AND ("maxOrderPercentage" = 'NaN'::float8 OR "maxOrderPercentage" = 'Infinity'::float8 OR "maxOrderPercentage" = '-Infinity'::float8 OR ABS("maxOrderPercentage") >= 1e4))
    +
    (SELECT COUNT(*) FROM "RewardRuleConfig" WHERE "minOrderAmount" IS NOT NULL AND ("minOrderAmount" = 'NaN'::float8 OR "minOrderAmount" = 'Infinity'::float8 OR "minOrderAmount" = '-Infinity'::float8 OR ABS("minOrderAmount") >= 1e22 OR "minOrderAmount"::numeric <> ROUND("minOrderAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "ReferralRecord" WHERE "firstOrderAmount" IS NOT NULL AND ("firstOrderAmount" = 'NaN'::float8 OR "firstOrderAmount" = 'Infinity'::float8 OR "firstOrderAmount" = '-Infinity'::float8 OR ABS("firstOrderAmount") >= 1e22 OR "firstOrderAmount"::numeric <> ROUND("firstOrderAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CoinCampaign" WHERE "minOrderAmount" IS NOT NULL AND ("minOrderAmount" = 'NaN'::float8 OR "minOrderAmount" = 'Infinity'::float8 OR "minOrderAmount" = '-Infinity'::float8 OR ABS("minOrderAmount") >= 1e22 OR "minOrderAmount"::numeric <> ROUND("minOrderAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CoinCampaign" WHERE "allocatedBudget" IS NOT NULL AND ("allocatedBudget" = 'NaN'::float8 OR "allocatedBudget" = 'Infinity'::float8 OR "allocatedBudget" = '-Infinity'::float8 OR ABS("allocatedBudget") >= 1e22 OR "allocatedBudget"::numeric <> ROUND("allocatedBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CoinCampaign" WHERE "spentBudget" IS NOT NULL AND ("spentBudget" = 'NaN'::float8 OR "spentBudget" = 'Infinity'::float8 OR "spentBudget" = '-Infinity'::float8 OR ABS("spentBudget") >= 1e22 OR "spentBudget"::numeric <> ROUND("spentBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerRewardBudget" WHERE "allocatedBudget" IS NOT NULL AND ("allocatedBudget" = 'NaN'::float8 OR "allocatedBudget" = 'Infinity'::float8 OR "allocatedBudget" = '-Infinity'::float8 OR ABS("allocatedBudget") >= 1e22 OR "allocatedBudget"::numeric <> ROUND("allocatedBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerRewardBudget" WHERE "spentBudget" IS NOT NULL AND ("spentBudget" = 'NaN'::float8 OR "spentBudget" = 'Infinity'::float8 OR "spentBudget" = '-Infinity'::float8 OR ABS("spentBudget") >= 1e22 OR "spentBudget"::numeric <> ROUND("spentBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SellerRewardBudget" WHERE "remainingBudget" IS NOT NULL AND ("remainingBudget" = 'NaN'::float8 OR "remainingBudget" = 'Infinity'::float8 OR "remainingBudget" = '-Infinity'::float8 OR ABS("remainingBudget") >= 1e22 OR "remainingBudget"::numeric <> ROUND("remainingBudget"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "TaxRule" WHERE "rate" IS NOT NULL AND ("rate" = 'NaN'::float8 OR "rate" = 'Infinity'::float8 OR "rate" = '-Infinity'::float8 OR ABS("rate") >= 1e16))
    +
    (SELECT COUNT(*) FROM "OrderTaxSnapshot" WHERE "taxRate" IS NOT NULL AND ("taxRate" = 'NaN'::float8 OR "taxRate" = 'Infinity'::float8 OR "taxRate" = '-Infinity'::float8 OR ABS("taxRate") >= 1e4))
    +
    (SELECT COUNT(*) FROM "OrderTaxSnapshot" WHERE "taxableAmount" IS NOT NULL AND ("taxableAmount" = 'NaN'::float8 OR "taxableAmount" = 'Infinity'::float8 OR "taxableAmount" = '-Infinity'::float8 OR ABS("taxableAmount") >= 1e22 OR "taxableAmount"::numeric <> ROUND("taxableAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "OrderTaxSnapshot" WHERE "taxAmount" IS NOT NULL AND ("taxAmount" = 'NaN'::float8 OR "taxAmount" = 'Infinity'::float8 OR "taxAmount" = '-Infinity'::float8 OR ABS("taxAmount") >= 1e22 OR "taxAmount"::numeric <> ROUND("taxAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "OrderTaxSnapshot" WHERE "discountAmount" IS NOT NULL AND ("discountAmount" = 'NaN'::float8 OR "discountAmount" = 'Infinity'::float8 OR "discountAmount" = '-Infinity'::float8 OR ABS("discountAmount") >= 1e22 OR "discountAmount"::numeric <> ROUND("discountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "OrderTaxSnapshot" WHERE "shippingTax" IS NOT NULL AND ("shippingTax" = 'NaN'::float8 OR "shippingTax" = 'Infinity'::float8 OR "shippingTax" = '-Infinity'::float8 OR ABS("shippingTax") >= 1e22 OR "shippingTax"::numeric <> ROUND("shippingTax"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "OrderTaxSnapshot" WHERE "feeTax" IS NOT NULL AND ("feeTax" = 'NaN'::float8 OR "feeTax" = 'Infinity'::float8 OR "feeTax" = '-Infinity'::float8 OR ABS("feeTax") >= 1e22 OR "feeTax"::numeric <> ROUND("feeTax"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "RefundTaxRecord" WHERE "originalTax" IS NOT NULL AND ("originalTax" = 'NaN'::float8 OR "originalTax" = 'Infinity'::float8 OR "originalTax" = '-Infinity'::float8 OR ABS("originalTax") >= 1e22 OR "originalTax"::numeric <> ROUND("originalTax"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "RefundTaxRecord" WHERE "refundedTax" IS NOT NULL AND ("refundedTax" = 'NaN'::float8 OR "refundedTax" = 'Infinity'::float8 OR "refundedTax" = '-Infinity'::float8 OR ABS("refundedTax") >= 1e22 OR "refundedTax"::numeric <> ROUND("refundedTax"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "RefundTaxRecord" WHERE "remainingTax" IS NOT NULL AND ("remainingTax" = 'NaN'::float8 OR "remainingTax" = 'Infinity'::float8 OR "remainingTax" = '-Infinity'::float8 OR ABS("remainingTax") >= 1e22 OR "remainingTax"::numeric <> ROUND("remainingTax"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "TaxConfiguration" WHERE "defaultRate" IS NOT NULL AND ("defaultRate" = 'NaN'::float8 OR "defaultRate" = 'Infinity'::float8 OR "defaultRate" = '-Infinity'::float8 OR ABS("defaultRate") >= 1e4))
    +
    (SELECT COUNT(*) FROM "Settlement" WHERE "discounts" IS NOT NULL AND ("discounts" = 'NaN'::float8 OR "discounts" = 'Infinity'::float8 OR "discounts" = '-Infinity'::float8 OR ABS("discounts") >= 1e22 OR "discounts"::numeric <> ROUND("discounts"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Settlement" WHERE "refunds" IS NOT NULL AND ("refunds" = 'NaN'::float8 OR "refunds" = 'Infinity'::float8 OR "refunds" = '-Infinity'::float8 OR ABS("refunds") >= 1e22 OR "refunds"::numeric <> ROUND("refunds"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Settlement" WHERE "taxAdjustments" IS NOT NULL AND ("taxAdjustments" = 'NaN'::float8 OR "taxAdjustments" = 'Infinity'::float8 OR "taxAdjustments" = '-Infinity'::float8 OR ABS("taxAdjustments") >= 1e22 OR "taxAdjustments"::numeric <> ROUND("taxAdjustments"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Settlement" WHERE "feeAmount" IS NOT NULL AND ("feeAmount" = 'NaN'::float8 OR "feeAmount" = 'Infinity'::float8 OR "feeAmount" = '-Infinity'::float8 OR ABS("feeAmount") >= 1e22 OR "feeAmount"::numeric <> ROUND("feeAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Settlement" WHERE "authorizedAdjustments" IS NOT NULL AND ("authorizedAdjustments" = 'NaN'::float8 OR "authorizedAdjustments" = 'Infinity'::float8 OR "authorizedAdjustments" = '-Infinity'::float8 OR ABS("authorizedAdjustments") >= 1e22 OR "authorizedAdjustments"::numeric <> ROUND("authorizedAdjustments"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Settlement" WHERE "deliveryReimbursementTotal" IS NOT NULL AND ("deliveryReimbursementTotal" = 'NaN'::float8 OR "deliveryReimbursementTotal" = 'Infinity'::float8 OR "deliveryReimbursementTotal" = '-Infinity'::float8 OR ABS("deliveryReimbursementTotal") >= 1e22 OR "deliveryReimbursementTotal"::numeric <> ROUND("deliveryReimbursementTotal"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "Settlement" WHERE "sellerShippingContributionTotal" IS NOT NULL AND ("sellerShippingContributionTotal" = 'NaN'::float8 OR "sellerShippingContributionTotal" = 'Infinity'::float8 OR "sellerShippingContributionTotal" = '-Infinity'::float8 OR ABS("sellerShippingContributionTotal") >= 1e22 OR "sellerShippingContributionTotal"::numeric <> ROUND("sellerShippingContributionTotal"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SettlementItem" WHERE "discount" IS NOT NULL AND ("discount" = 'NaN'::float8 OR "discount" = 'Infinity'::float8 OR "discount" = '-Infinity'::float8 OR ABS("discount") >= 1e22 OR "discount"::numeric <> ROUND("discount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SettlementItem" WHERE "refund" IS NOT NULL AND ("refund" = 'NaN'::float8 OR "refund" = 'Infinity'::float8 OR "refund" = '-Infinity'::float8 OR ABS("refund") >= 1e22 OR "refund"::numeric <> ROUND("refund"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SettlementItem" WHERE "tax" IS NOT NULL AND ("tax" = 'NaN'::float8 OR "tax" = 'Infinity'::float8 OR "tax" = '-Infinity'::float8 OR ABS("tax") >= 1e22 OR "tax"::numeric <> ROUND("tax"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SettlementItem" WHERE "otherFees" IS NOT NULL AND ("otherFees" = 'NaN'::float8 OR "otherFees" = 'Infinity'::float8 OR "otherFees" = '-Infinity'::float8 OR ABS("otherFees") >= 1e22 OR "otherFees"::numeric <> ROUND("otherFees"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SettlementItem" WHERE "originalDeliveryFee" IS NOT NULL AND ("originalDeliveryFee" = 'NaN'::float8 OR "originalDeliveryFee" = 'Infinity'::float8 OR "originalDeliveryFee" = '-Infinity'::float8 OR ABS("originalDeliveryFee") >= 1e22 OR "originalDeliveryFee"::numeric <> ROUND("originalDeliveryFee"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SettlementItem" WHERE "deliveryReimbursement" IS NOT NULL AND ("deliveryReimbursement" = 'NaN'::float8 OR "deliveryReimbursement" = 'Infinity'::float8 OR "deliveryReimbursement" = '-Infinity'::float8 OR ABS("deliveryReimbursement") >= 1e22 OR "deliveryReimbursement"::numeric <> ROUND("deliveryReimbursement"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "SettlementItem" WHERE "sellerShippingContribution" IS NOT NULL AND ("sellerShippingContribution" = 'NaN'::float8 OR "sellerShippingContribution" = 'Infinity'::float8 OR "sellerShippingContribution" = '-Infinity'::float8 OR ABS("sellerShippingContribution") >= 1e22 OR "sellerShippingContribution"::numeric <> ROUND("sellerShippingContribution"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "StatementLine" WHERE "discountAmount" IS NOT NULL AND ("discountAmount" = 'NaN'::float8 OR "discountAmount" = 'Infinity'::float8 OR "discountAmount" = '-Infinity'::float8 OR ABS("discountAmount") >= 1e22 OR "discountAmount"::numeric <> ROUND("discountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "StatementLine" WHERE "taxAmount" IS NOT NULL AND ("taxAmount" = 'NaN'::float8 OR "taxAmount" = 'Infinity'::float8 OR "taxAmount" = '-Infinity'::float8 OR ABS("taxAmount") >= 1e22 OR "taxAmount"::numeric <> ROUND("taxAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "StatementLine" WHERE "commissionAmount" IS NOT NULL AND ("commissionAmount" = 'NaN'::float8 OR "commissionAmount" = 'Infinity'::float8 OR "commissionAmount" = '-Infinity'::float8 OR ABS("commissionAmount") >= 1e22 OR "commissionAmount"::numeric <> ROUND("commissionAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "StatementLine" WHERE "adjustmentAmount" IS NOT NULL AND ("adjustmentAmount" = 'NaN'::float8 OR "adjustmentAmount" = 'Infinity'::float8 OR "adjustmentAmount" = '-Infinity'::float8 OR ABS("adjustmentAmount") >= 1e22 OR "adjustmentAmount"::numeric <> ROUND("adjustmentAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "StatementLine" WHERE "feeAmount" IS NOT NULL AND ("feeAmount" = 'NaN'::float8 OR "feeAmount" = 'Infinity'::float8 OR "feeAmount" = '-Infinity'::float8 OR ABS("feeAmount") >= 1e22 OR "feeAmount"::numeric <> ROUND("feeAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "AnalyticsDailyMetric" WHERE "grossSales" IS NOT NULL AND ("grossSales" = 'NaN'::float8 OR "grossSales" = 'Infinity'::float8 OR "grossSales" = '-Infinity'::float8 OR ABS("grossSales") >= 1e22 OR "grossSales"::numeric <> ROUND("grossSales"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "AnalyticsDailyMetric" WHERE "netSales" IS NOT NULL AND ("netSales" = 'NaN'::float8 OR "netSales" = 'Infinity'::float8 OR "netSales" = '-Infinity'::float8 OR ABS("netSales") >= 1e22 OR "netSales"::numeric <> ROUND("netSales"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "AnalyticsDailyMetric" WHERE "aov" IS NOT NULL AND ("aov" = 'NaN'::float8 OR "aov" = 'Infinity'::float8 OR "aov" = '-Infinity'::float8 OR ABS("aov") >= 1e22 OR "aov"::numeric <> ROUND("aov"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "AnalyticsDailyMetric" WHERE "commissionAmount" IS NOT NULL AND ("commissionAmount" = 'NaN'::float8 OR "commissionAmount" = 'Infinity'::float8 OR "commissionAmount" = '-Infinity'::float8 OR ABS("commissionAmount") >= 1e22 OR "commissionAmount"::numeric <> ROUND("commissionAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "AnalyticsDailyMetric" WHERE "taxAmount" IS NOT NULL AND ("taxAmount" = 'NaN'::float8 OR "taxAmount" = 'Infinity'::float8 OR "taxAmount" = '-Infinity'::float8 OR ABS("taxAmount") >= 1e22 OR "taxAmount"::numeric <> ROUND("taxAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "AnalyticsDailyMetric" WHERE "deliveryFeeAmount" IS NOT NULL AND ("deliveryFeeAmount" = 'NaN'::float8 OR "deliveryFeeAmount" = 'Infinity'::float8 OR "deliveryFeeAmount" = '-Infinity'::float8 OR ABS("deliveryFeeAmount") >= 1e22 OR "deliveryFeeAmount"::numeric <> ROUND("deliveryFeeAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "AnalyticsDailyMetric" WHERE "discountAmount" IS NOT NULL AND ("discountAmount" = 'NaN'::float8 OR "discountAmount" = 'Infinity'::float8 OR "discountAmount" = '-Infinity'::float8 OR ABS("discountAmount") >= 1e22 OR "discountAmount"::numeric <> ROUND("discountAmount"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "AnalyticsProductMetric" WHERE "revenue" IS NOT NULL AND ("revenue" = 'NaN'::float8 OR "revenue" = 'Infinity'::float8 OR "revenue" = '-Infinity'::float8 OR ABS("revenue") >= 1e22 OR "revenue"::numeric <> ROUND("revenue"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CustomerMembership" WHERE "lifetimeSpend" IS NOT NULL AND ("lifetimeSpend" = 'NaN'::float8 OR "lifetimeSpend" = 'Infinity'::float8 OR "lifetimeSpend" = '-Infinity'::float8 OR ABS("lifetimeSpend") >= 1e22 OR "lifetimeSpend"::numeric <> ROUND("lifetimeSpend"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "CustomerMembership" WHERE "periodSpend" IS NOT NULL AND ("periodSpend" = 'NaN'::float8 OR "periodSpend" = 'Infinity'::float8 OR "periodSpend" = '-Infinity'::float8 OR ABS("periodSpend") >= 1e22 OR "periodSpend"::numeric <> ROUND("periodSpend"::numeric, 2)))
    +
    (SELECT COUNT(*) FROM "customer_cod_qualifying_orders" WHERE "orderTotal" IS NOT NULL AND ("orderTotal" = 'NaN'::float8 OR "orderTotal" = 'Infinity'::float8 OR "orderTotal" = '-Infinity'::float8 OR ABS("orderTotal") >= 1e22 OR "orderTotal"::numeric <> ROUND("orderTotal"::numeric, 2)))
  INTO v_bad;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'STAGE2_REMAINDER_PREAUDIT_FAILED: detected % invalid, overflowing, or >2dp rows; refusing silent rounding', v_bad;
  END IF;
END $$;

-- 1b. Refuse scale-8 conversions that would round any historical value.
DO $$
DECLARE
  v_field RECORD;
  v_bad BIGINT;
BEGIN
  FOR v_field IN
    SELECT * FROM (VALUES
      ('DeliveryZonePricing', 'extraFeePerKm'),
      ('DeliveryRule', 'pricePerKm'),
      ('DeliveryRule', 'pricePerKg'),
      ('InterGovernorateRoute', 'ratePerKm'),
      ('InterGovernorateRoute', 'extraWeightRatePerKg'),
      ('InterGovernorateRoute', 'providerPerKmCost'),
      ('InterGovernorateRoute', 'providerPerKgCost'),
      ('HeavyVehicleClass', 'ratePerKm'),
      ('Category', 'commissionRate'),
      ('Product', 'commissionRate'),
      ('Order', 'coinConversionRate'),
      ('OrderItem', 'discountValue'),
      ('Coupon', 'discountValue'),
      ('Voucher', 'discountValue'),
      ('FirstOrderFreeShippingConfig', 'sharedPlatformPercentage'),
      ('ShippingPromotion', 'percentageDiscount'),
      ('ShippingPromotion', 'platformSubsidyRate'),
      ('ShippingPromotion', 'sellerContributionRate'),
      ('FlashSaleProduct', 'discountPercent'),
      ('FlashSaleItem', 'discountValue'),
      ('SellerRiskProfile', 'reservePercentage'),
      ('SellerRiskProfile', 'maxReservePercentage'),
      ('SellerReserveAllocation', 'reservePercentage'),
      ('Commission', 'rate'),
      ('CampaignProduct', 'discountPercent'),
      ('ProductFeature', 'discount'),
      ('CoinReservation', 'conversionRate'),
      ('RewardRuleConfig', 'purchaseRewardRate'),
      ('RewardRuleConfig', 'redemptionRatio'),
      ('RewardRuleConfig', 'maxOrderPercentage'),
      ('TaxRule', 'rate'),
      ('OrderTaxSnapshot', 'taxRate'),
      ('TaxConfiguration', 'defaultRate')
    ) AS scale8_fields(table_name, column_name)
  LOOP
    EXECUTE format(
      'SELECT COUNT(*) FROM %I.%I WHERE %I IS NOT NULL AND %I::numeric <> ROUND(%I::numeric, 8)',
      current_schema(), v_field.table_name, v_field.column_name,
      v_field.column_name, v_field.column_name
    ) INTO v_bad;
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'STAGE2_REMAINDER_SCALE_GATE_FAILED: %.% has % values with more than 8 decimal places',
        v_field.table_name, v_field.column_name, v_bad;
    END IF;
  END LOOP;
END $$;

-- 2. Convert remaining confirmed monetary and rate columns to exact NUMERIC
ALTER TABLE "DeliveryZonePricing"
  ALTER COLUMN "baseFee" TYPE NUMERIC(24,2) USING "baseFee"::numeric::numeric(24,2),
  ALTER COLUMN "extraFeePerKm" TYPE NUMERIC(24,8) USING "extraFeePerKm"::numeric::numeric(24,8);

ALTER TABLE "DeliveryQuoteSnapshot"
  ALTER COLUMN "baseFee" TYPE NUMERIC(24,2) USING "baseFee"::numeric::numeric(24,2),
  ALTER COLUMN "extraSellerFee" TYPE NUMERIC(24,2) USING "extraSellerFee"::numeric::numeric(24,2),
  ALTER COLUMN "weightFee" TYPE NUMERIC(24,2) USING "weightFee"::numeric::numeric(24,2),
  ALTER COLUMN "expressFee" TYPE NUMERIC(24,2) USING "expressFee"::numeric::numeric(24,2),
  ALTER COLUMN "slotFee" TYPE NUMERIC(24,2) USING "slotFee"::numeric::numeric(24,2),
  ALTER COLUMN "deliveryDiscount" TYPE NUMERIC(24,2) USING "deliveryDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "deliveryFee" TYPE NUMERIC(24,2) USING "deliveryFee"::numeric::numeric(24,2),
  ALTER COLUMN "routeBaseFee" TYPE NUMERIC(24,2) USING "routeBaseFee"::numeric::numeric(24,2),
  ALTER COLUMN "distanceCharge" TYPE NUMERIC(24,2) USING "distanceCharge"::numeric::numeric(24,2),
  ALTER COLUMN "weightSurcharge" TYPE NUMERIC(24,2) USING "weightSurcharge"::numeric::numeric(24,2),
  ALTER COLUMN "oversizedSurcharge" TYPE NUMERIC(24,2) USING "oversizedSurcharge"::numeric::numeric(24,2),
  ALTER COLUMN "deliveryMethodCharge" TYPE NUMERIC(24,2) USING "deliveryMethodCharge"::numeric::numeric(24,2),
  ALTER COLUMN "expressCharge" TYPE NUMERIC(24,2) USING "expressCharge"::numeric::numeric(24,2),
  ALTER COLUMN "remoteAreaCharge" TYPE NUMERIC(24,2) USING "remoteAreaCharge"::numeric::numeric(24,2),
  ALTER COLUMN "specialHandlingCharge" TYPE NUMERIC(24,2) USING "specialHandlingCharge"::numeric::numeric(24,2),
  ALTER COLUMN "carrierCost" TYPE NUMERIC(24,2) USING "carrierCost"::numeric::numeric(24,2),
  ALTER COLUMN "sellerContribution" TYPE NUMERIC(24,2) USING "sellerContribution"::numeric::numeric(24,2),
  ALTER COLUMN "marketplaceSubsidy" TYPE NUMERIC(24,2) USING "marketplaceSubsidy"::numeric::numeric(24,2),
  ALTER COLUMN "loadingFee" TYPE NUMERIC(24,2) USING "loadingFee"::numeric::numeric(24,2),
  ALTER COLUMN "unloadingFee" TYPE NUMERIC(24,2) USING "unloadingFee"::numeric::numeric(24,2),
  ALTER COLUMN "forkliftFee" TYPE NUMERIC(24,2) USING "forkliftFee"::numeric::numeric(24,2),
  ALTER COLUMN "craneFee" TYPE NUMERIC(24,2) USING "craneFee"::numeric::numeric(24,2),
  ALTER COLUMN "accessSurcharge" TYPE NUMERIC(24,2) USING "accessSurcharge"::numeric::numeric(24,2);

ALTER TABLE "DeliverySettings"
  ALTER COLUMN "expressFeeFixed" TYPE NUMERIC(24,2) USING "expressFeeFixed"::numeric::numeric(24,2),
  ALTER COLUMN "freeDeliveryThreshold" TYPE NUMERIC(24,2) USING "freeDeliveryThreshold"::numeric::numeric(24,2);

ALTER TABLE "DeliveryTimeSlot"
  ALTER COLUMN "slotFee" TYPE NUMERIC(24,2) USING "slotFee"::numeric::numeric(24,2);

ALTER TABLE "DeliveryMethod"
  ALTER COLUMN "basePrice" TYPE NUMERIC(24,2) USING "basePrice"::numeric::numeric(24,2);

ALTER TABLE "DeliveryRule"
  ALTER COLUMN "fee" TYPE NUMERIC(24,2) USING "fee"::numeric::numeric(24,2),
  ALTER COLUMN "freeDeliveryThreshold" TYPE NUMERIC(24,2) USING "freeDeliveryThreshold"::numeric::numeric(24,2),
  ALTER COLUMN "pricePerKm" TYPE NUMERIC(24,8) USING "pricePerKm"::numeric::numeric(24,8),
  ALTER COLUMN "pricePerKg" TYPE NUMERIC(24,8) USING "pricePerKg"::numeric::numeric(24,8);

ALTER TABLE "DeliveryOrder"
  ALTER COLUMN "carrierCost" TYPE NUMERIC(24,2) USING "carrierCost"::numeric::numeric(24,2);

ALTER TABLE "InterGovernorateRoute"
  ALTER COLUMN "baseFee" TYPE NUMERIC(24,2) USING "baseFee"::numeric::numeric(24,2),
  ALTER COLUMN "ratePerKm" TYPE NUMERIC(24,8) USING "ratePerKm"::numeric::numeric(24,8),
  ALTER COLUMN "minDeliveryFee" TYPE NUMERIC(24,2) USING "minDeliveryFee"::numeric::numeric(24,2),
  ALTER COLUMN "maxDeliveryFee" TYPE NUMERIC(24,2) USING "maxDeliveryFee"::numeric::numeric(24,2),
  ALTER COLUMN "extraWeightRatePerKg" TYPE NUMERIC(24,8) USING "extraWeightRatePerKg"::numeric::numeric(24,8),
  ALTER COLUMN "oversizedSurcharge" TYPE NUMERIC(24,2) USING "oversizedSurcharge"::numeric::numeric(24,2),
  ALTER COLUMN "expressSurcharge" TYPE NUMERIC(24,2) USING "expressSurcharge"::numeric::numeric(24,2),
  ALTER COLUMN "remoteAreaSurcharge" TYPE NUMERIC(24,2) USING "remoteAreaSurcharge"::numeric::numeric(24,2),
  ALTER COLUMN "specialHandlingSurcharge" TYPE NUMERIC(24,2) USING "specialHandlingSurcharge"::numeric::numeric(24,2),
  ALTER COLUMN "providerBaseCost" TYPE NUMERIC(24,2) USING "providerBaseCost"::numeric::numeric(24,2),
  ALTER COLUMN "providerPerKmCost" TYPE NUMERIC(24,8) USING "providerPerKmCost"::numeric::numeric(24,8),
  ALTER COLUMN "providerPerKgCost" TYPE NUMERIC(24,8) USING "providerPerKgCost"::numeric::numeric(24,8);

ALTER TABLE "InterGovernorateRouteMethod"
  ALTER COLUMN "methodSurcharge" TYPE NUMERIC(24,2) USING "methodSurcharge"::numeric::numeric(24,2),
  ALTER COLUMN "carrierBaseCost" TYPE NUMERIC(24,2) USING "carrierBaseCost"::numeric::numeric(24,2);

ALTER TABLE "HeavyVehicleClass"
  ALTER COLUMN "baseFee" TYPE NUMERIC(24,2) USING "baseFee"::numeric::numeric(24,2),
  ALTER COLUMN "ratePerKm" TYPE NUMERIC(24,8) USING "ratePerKm"::numeric::numeric(24,8),
  ALTER COLUMN "interGovernorateHireRate" TYPE NUMERIC(24,2) USING "interGovernorateHireRate"::numeric::numeric(24,2),
  ALTER COLUMN "loadingFee" TYPE NUMERIC(24,2) USING "loadingFee"::numeric::numeric(24,2),
  ALTER COLUMN "unloadingFee" TYPE NUMERIC(24,2) USING "unloadingFee"::numeric::numeric(24,2);

ALTER TABLE "HeavyDeliveryQuote"
  ALTER COLUMN "quotedFee" TYPE NUMERIC(24,2) USING "quotedFee"::numeric::numeric(24,2);

ALTER TABLE "Category"
  ALTER COLUMN "commissionRate" TYPE NUMERIC(12,8) USING "commissionRate"::numeric::numeric(12,8);

ALTER TABLE "Product"
  ALTER COLUMN "price" TYPE NUMERIC(24,2) USING "price"::numeric::numeric(24,2),
  ALTER COLUMN "compareAtPrice" TYPE NUMERIC(24,2) USING "compareAtPrice"::numeric::numeric(24,2),
  ALTER COLUMN "commissionRate" TYPE NUMERIC(12,8) USING "commissionRate"::numeric::numeric(12,8);

ALTER TABLE "ProductVariant"
  ALTER COLUMN "price" TYPE NUMERIC(24,2) USING "price"::numeric::numeric(24,2),
  ALTER COLUMN "compareAtPrice" TYPE NUMERIC(24,2) USING "compareAtPrice"::numeric::numeric(24,2);

ALTER TABLE "CartItem"
  ALTER COLUMN "flashSaleUnitPrice" TYPE NUMERIC(24,2) USING "flashSaleUnitPrice"::numeric::numeric(24,2);

ALTER TABLE "Order"
  ALTER COLUMN "platformDiscount" TYPE NUMERIC(24,2) USING "platformDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "sellerDiscount" TYPE NUMERIC(24,2) USING "sellerDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "shippingDiscount" TYPE NUMERIC(24,2) USING "shippingDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "platformFunding" TYPE NUMERIC(24,2) USING "platformFunding"::numeric::numeric(24,2),
  ALTER COLUMN "sellerFunding" TYPE NUMERIC(24,2) USING "sellerFunding"::numeric::numeric(24,2),
  ALTER COLUMN "originalShippingAmount" TYPE NUMERIC(24,2) USING "originalShippingAmount"::numeric::numeric(24,2),
  ALTER COLUMN "shippingPromotionDiscount" TYPE NUMERIC(24,2) USING "shippingPromotionDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "customerShippingCharge" TYPE NUMERIC(24,2) USING "customerShippingCharge"::numeric::numeric(24,2),
  ALTER COLUMN "platformShippingSubsidy" TYPE NUMERIC(24,2) USING "platformShippingSubsidy"::numeric::numeric(24,2),
  ALTER COLUMN "sellerShippingContribution" TYPE NUMERIC(24,2) USING "sellerShippingContribution"::numeric::numeric(24,2),
  ALTER COLUMN "sellerDeliveryReimbursement" TYPE NUMERIC(24,2) USING "sellerDeliveryReimbursement"::numeric::numeric(24,2),
  ALTER COLUMN "coinDiscount" TYPE NUMERIC(24,2) USING "coinDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "coinConversionRate" TYPE NUMERIC(12,8) USING "coinConversionRate"::numeric::numeric(12,8);

ALTER TABLE "SellerOrder"
  ALTER COLUMN "voucherDiscountAmount" TYPE NUMERIC(24,2) USING "voucherDiscountAmount"::numeric::numeric(24,2),
  ALTER COLUMN "sellerFundedDiscount" TYPE NUMERIC(24,2) USING "sellerFundedDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "platformFundedDiscount" TYPE NUMERIC(24,2) USING "platformFundedDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "originalDeliveryFee" TYPE NUMERIC(24,2) USING "originalDeliveryFee"::numeric::numeric(24,2),
  ALTER COLUMN "shippingPromotionDiscount" TYPE NUMERIC(24,2) USING "shippingPromotionDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "customerDeliveryCharge" TYPE NUMERIC(24,2) USING "customerDeliveryCharge"::numeric::numeric(24,2),
  ALTER COLUMN "platformShippingSubsidy" TYPE NUMERIC(24,2) USING "platformShippingSubsidy"::numeric::numeric(24,2),
  ALTER COLUMN "sellerShippingContribution" TYPE NUMERIC(24,2) USING "sellerShippingContribution"::numeric::numeric(24,2),
  ALTER COLUMN "sellerDeliveryReimbursement" TYPE NUMERIC(24,2) USING "sellerDeliveryReimbursement"::numeric::numeric(24,2),
  ALTER COLUMN "carrierCost" TYPE NUMERIC(24,2) USING "carrierCost"::numeric::numeric(24,2);

ALTER TABLE "OrderItem"
  ALTER COLUMN "originalPrice" TYPE NUMERIC(24,2) USING "originalPrice"::numeric::numeric(24,2),
  ALTER COLUMN "flashSalePrice" TYPE NUMERIC(24,2) USING "flashSalePrice"::numeric::numeric(24,2),
  ALTER COLUMN "discountValue" TYPE NUMERIC(24,8) USING "discountValue"::numeric::numeric(24,8),
  ALTER COLUMN "discountAmount" TYPE NUMERIC(24,2) USING "discountAmount"::numeric::numeric(24,2);

ALTER TABLE "ReturnRequest"
  ALTER COLUMN "refundAmount" TYPE NUMERIC(24,2) USING "refundAmount"::numeric::numeric(24,2);

ALTER TABLE "Coupon"
  ALTER COLUMN "discountValue" TYPE NUMERIC(24,8) USING "discountValue"::numeric::numeric(24,8),
  ALTER COLUMN "minOrderValue" TYPE NUMERIC(24,2) USING "minOrderValue"::numeric::numeric(24,2),
  ALTER COLUMN "maxDiscount" TYPE NUMERIC(24,2) USING "maxDiscount"::numeric::numeric(24,2);

ALTER TABLE "Voucher"
  ALTER COLUMN "discountValue" TYPE NUMERIC(24,8) USING "discountValue"::numeric::numeric(24,8),
  ALTER COLUMN "maximumDiscount" TYPE NUMERIC(24,2) USING "maximumDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "minimumOrderAmount" TYPE NUMERIC(24,2) USING "minimumOrderAmount"::numeric::numeric(24,2),
  ALTER COLUMN "minimumEligibleAmount" TYPE NUMERIC(24,2) USING "minimumEligibleAmount"::numeric::numeric(24,2),
  ALTER COLUMN "maximumShippingDiscount" TYPE NUMERIC(24,2) USING "maximumShippingDiscount"::numeric::numeric(24,2);

ALTER TABLE "VoucherRedemption"
  ALTER COLUMN "discountAmount" TYPE NUMERIC(24,2) USING "discountAmount"::numeric::numeric(24,2),
  ALTER COLUMN "eligibleAmount" TYPE NUMERIC(24,2) USING "eligibleAmount"::numeric::numeric(24,2);

ALTER TABLE "VoucherDiscountAllocation"
  ALTER COLUMN "discountAmount" TYPE NUMERIC(24,2) USING "discountAmount"::numeric::numeric(24,2);

ALTER TABLE "FirstOrderFreeShippingConfig"
  ALTER COLUMN "minOrderAmount" TYPE NUMERIC(24,2) USING "minOrderAmount"::numeric::numeric(24,2),
  ALTER COLUMN "maxDiscount" TYPE NUMERIC(24,2) USING "maxDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "platformSubsidyLimit" TYPE NUMERIC(24,2) USING "platformSubsidyLimit"::numeric::numeric(24,2),
  ALTER COLUMN "sellerContributionLimit" TYPE NUMERIC(24,2) USING "sellerContributionLimit"::numeric::numeric(24,2),
  ALTER COLUMN "sharedPlatformPercentage" TYPE NUMERIC(12,8) USING "sharedPlatformPercentage"::numeric::numeric(12,8),
  ALTER COLUMN "platformBudget" TYPE NUMERIC(24,2) USING "platformBudget"::numeric::numeric(24,2),
  ALTER COLUMN "consumedBudget" TYPE NUMERIC(24,2) USING "consumedBudget"::numeric::numeric(24,2);

ALTER TABLE "PromotionReservation"
  ALTER COLUMN "originalShippingAmount" TYPE NUMERIC(24,2) USING "originalShippingAmount"::numeric::numeric(24,2),
  ALTER COLUMN "discountAmount" TYPE NUMERIC(24,2) USING "discountAmount"::numeric::numeric(24,2),
  ALTER COLUMN "platformSubsidy" TYPE NUMERIC(24,2) USING "platformSubsidy"::numeric::numeric(24,2),
  ALTER COLUMN "sellerContribution" TYPE NUMERIC(24,2) USING "sellerContribution"::numeric::numeric(24,2);

ALTER TABLE "PromotionUsage"
  ALTER COLUMN "originalShippingAmount" TYPE NUMERIC(24,2) USING "originalShippingAmount"::numeric::numeric(24,2),
  ALTER COLUMN "discountAmount" TYPE NUMERIC(24,2) USING "discountAmount"::numeric::numeric(24,2),
  ALTER COLUMN "platformSubsidy" TYPE NUMERIC(24,2) USING "platformSubsidy"::numeric::numeric(24,2),
  ALTER COLUMN "sellerContribution" TYPE NUMERIC(24,2) USING "sellerContribution"::numeric::numeric(24,2),
  ALTER COLUMN "sellerDeliveryReimbursement" TYPE NUMERIC(24,2) USING "sellerDeliveryReimbursement"::numeric::numeric(24,2);

ALTER TABLE "PromotionEligibilityAudit"
  ALTER COLUMN "cartTotal" TYPE NUMERIC(24,2) USING "cartTotal"::numeric::numeric(24,2);

ALTER TABLE "ShippingPromotion"
  ALTER COLUMN "minimumOrderAmount" TYPE NUMERIC(24,2) USING "minimumOrderAmount"::numeric::numeric(24,2),
  ALTER COLUMN "maximumDiscountAmount" TYPE NUMERIC(24,2) USING "maximumDiscountAmount"::numeric::numeric(24,2),
  ALTER COLUMN "percentageDiscount" TYPE NUMERIC(12,8) USING "percentageDiscount"::numeric::numeric(12,8),
  ALTER COLUMN "fixedDiscount" TYPE NUMERIC(24,2) USING "fixedDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "platformSubsidyRate" TYPE NUMERIC(12,8) USING "platformSubsidyRate"::numeric::numeric(12,8),
  ALTER COLUMN "sellerContributionRate" TYPE NUMERIC(12,8) USING "sellerContributionRate"::numeric::numeric(12,8),
  ALTER COLUMN "platformSubsidyLimit" TYPE NUMERIC(24,2) USING "platformSubsidyLimit"::numeric::numeric(24,2),
  ALTER COLUMN "sellerContributionLimit" TYPE NUMERIC(24,2) USING "sellerContributionLimit"::numeric::numeric(24,2),
  ALTER COLUMN "campaignBudget" TYPE NUMERIC(24,2) USING "campaignBudget"::numeric::numeric(24,2),
  ALTER COLUMN "consumedBudget" TYPE NUMERIC(24,2) USING "consumedBudget"::numeric::numeric(24,2),
  ALTER COLUMN "remainingBudget" TYPE NUMERIC(24,2) USING "remainingBudget"::numeric::numeric(24,2);

ALTER TABLE "ShippingPromotionBudgetTransaction"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount"::numeric::numeric(24,2),
  ALTER COLUMN "balanceBefore" TYPE NUMERIC(24,2) USING "balanceBefore"::numeric::numeric(24,2),
  ALTER COLUMN "balanceAfter" TYPE NUMERIC(24,2) USING "balanceAfter"::numeric::numeric(24,2);

ALTER TABLE "FlashSaleProduct"
  ALTER COLUMN "discountPrice" TYPE NUMERIC(24,2) USING "discountPrice"::numeric::numeric(24,2),
  ALTER COLUMN "discountPercent" TYPE NUMERIC(12,8) USING "discountPercent"::numeric::numeric(12,8);

ALTER TABLE "FlashSaleCampaign"
  ALTER COLUMN "minimumOrderAmount" TYPE NUMERIC(24,2) USING "minimumOrderAmount"::numeric::numeric(24,2);

ALTER TABLE "FlashSaleItem"
  ALTER COLUMN "originalPrice" TYPE NUMERIC(24,2) USING "originalPrice"::numeric::numeric(24,2),
  ALTER COLUMN "flashSalePrice" TYPE NUMERIC(24,2) USING "flashSalePrice"::numeric::numeric(24,2),
  ALTER COLUMN "discountValue" TYPE NUMERIC(24,8) USING "discountValue"::numeric::numeric(24,8),
  ALTER COLUMN "maximumDiscount" TYPE NUMERIC(24,2) USING "maximumDiscount"::numeric::numeric(24,2),
  ALTER COLUMN "sellerProposedPrice" TYPE NUMERIC(24,2) USING "sellerProposedPrice"::numeric::numeric(24,2);

ALTER TABLE "FlashSaleSellerSubmission"
  ALTER COLUMN "proposedPrice" TYPE NUMERIC(24,2) USING "proposedPrice"::numeric::numeric(24,2);

ALTER TABLE "FlashSaleReservation"
  ALTER COLUMN "unitPrice" TYPE NUMERIC(24,2) USING "unitPrice"::numeric::numeric(24,2),
  ALTER COLUMN "totalAmount" TYPE NUMERIC(24,2) USING "totalAmount"::numeric::numeric(24,2);

ALTER TABLE "WishlistItem"
  ALTER COLUMN "addedPrice" TYPE NUMERIC(24,2) USING "addedPrice"::numeric::numeric(24,2),
  ALTER COLUMN "currentPrice" TYPE NUMERIC(24,2) USING "currentPrice"::numeric::numeric(24,2),
  ALTER COLUMN "lastNotifiedPrice" TYPE NUMERIC(24,2) USING "lastNotifiedPrice"::numeric::numeric(24,2);

ALTER TABLE "WishlistAlert"
  ALTER COLUMN "oldPrice" TYPE NUMERIC(24,2) USING "oldPrice"::numeric::numeric(24,2),
  ALTER COLUMN "newPrice" TYPE NUMERIC(24,2) USING "newPrice"::numeric::numeric(24,2);

ALTER TABLE "WalletDeposit"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount"::numeric::numeric(24,2),
  ALTER COLUMN "approvedAmount" TYPE NUMERIC(24,2) USING "approvedAmount"::numeric::numeric(24,2),
  ALTER COLUMN "outstandingBefore" TYPE NUMERIC(24,2) USING "outstandingBefore"::numeric::numeric(24,2),
  ALTER COLUMN "outstandingAfter" TYPE NUMERIC(24,2) USING "outstandingAfter"::numeric::numeric(24,2);

ALTER TABLE "SellerRiskProfile"
  ALTER COLUMN "reservePercentage" TYPE NUMERIC(12,8) USING "reservePercentage"::numeric::numeric(12,8),
  ALTER COLUMN "maxReservePercentage" TYPE NUMERIC(12,8) USING "maxReservePercentage"::numeric::numeric(12,8),
  ALTER COLUMN "maxExposureLimit" TYPE NUMERIC(24,2) USING "maxExposureLimit"::numeric::numeric(24,2),
  ALTER COLUMN "totalReservedBalance" TYPE NUMERIC(24,2) USING "totalReservedBalance"::numeric::numeric(24,2),
  ALTER COLUMN "totalUnsecuredExposure" TYPE NUMERIC(24,2) USING "totalUnsecuredExposure"::numeric::numeric(24,2),
  ALTER COLUMN "totalDebtRecovered" TYPE NUMERIC(24,2) USING "totalDebtRecovered"::numeric::numeric(24,2);

ALTER TABLE "SellerReserveAllocation"
  ALTER COLUMN "reservePercentage" TYPE NUMERIC(12,8) USING "reservePercentage"::numeric::numeric(12,8);

ALTER TABLE "ReconciliationRun"
  ALTER COLUMN "totalExposure" TYPE NUMERIC(24,2) USING "totalExposure"::numeric::numeric(24,2),
  ALTER COLUMN "totalReserves" TYPE NUMERIC(24,2) USING "totalReserves"::numeric::numeric(24,2),
  ALTER COLUMN "totalDebt" TYPE NUMERIC(24,2) USING "totalDebt"::numeric::numeric(24,2);

ALTER TABLE "ReconciliationException"
  ALTER COLUMN "expectedAmount" TYPE NUMERIC(24,2) USING "expectedAmount"::numeric::numeric(24,2),
  ALTER COLUMN "actualAmount" TYPE NUMERIC(24,2) USING "actualAmount"::numeric::numeric(24,2),
  ALTER COLUMN "discrepancy" TYPE NUMERIC(24,2) USING "discrepancy"::numeric::numeric(24,2);

ALTER TABLE "Commission"
  ALTER COLUMN "rate" TYPE NUMERIC(12,8) USING "rate"::numeric::numeric(12,8),
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount"::numeric::numeric(24,2);

ALTER TABLE "Refund"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount"::numeric::numeric(24,2);

ALTER TABLE "Dispute"
  ALTER COLUMN "refundAmount" TYPE NUMERIC(24,2) USING "refundAmount"::numeric::numeric(24,2);

ALTER TABLE "Campaign"
  ALTER COLUMN "budget" TYPE NUMERIC(24,2) USING "budget"::numeric::numeric(24,2);

ALTER TABLE "CampaignAttribution"
  ALTER COLUMN "revenue" TYPE NUMERIC(24,2) USING "revenue"::numeric::numeric(24,2);

ALTER TABLE "CampaignProduct"
  ALTER COLUMN "originalPrice" TYPE NUMERIC(24,2) USING "originalPrice"::numeric::numeric(24,2),
  ALTER COLUMN "campaignPrice" TYPE NUMERIC(24,2) USING "campaignPrice"::numeric::numeric(24,2),
  ALTER COLUMN "discountPercent" TYPE NUMERIC(12,8) USING "discountPercent"::numeric::numeric(12,8);

ALTER TABLE "SellerPromotionPackage"
  ALTER COLUMN "price" TYPE NUMERIC(24,2) USING "price"::numeric::numeric(24,2);

ALTER TABLE "SellerPromotion"
  ALTER COLUMN "totalBudget" TYPE NUMERIC(24,2) USING "totalBudget"::numeric::numeric(24,2),
  ALTER COLUMN "spentAmount" TYPE NUMERIC(24,2) USING "spentAmount"::numeric::numeric(24,2),
  ALTER COLUMN "remainingBudget" TYPE NUMERIC(24,2) USING "remainingBudget"::numeric::numeric(24,2),
  ALTER COLUMN "revenue" TYPE NUMERIC(24,2) USING "revenue"::numeric::numeric(24,2);

ALTER TABLE "SellerPromotionPayment"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount"::numeric::numeric(24,2);

ALTER TABLE "PromotionDailyStats"
  ALTER COLUMN "revenue" TYPE NUMERIC(24,2) USING "revenue"::numeric::numeric(24,2),
  ALTER COLUMN "spend" TYPE NUMERIC(24,2) USING "spend"::numeric::numeric(24,2);

ALTER TABLE "RefundPolicyConfig"
  ALTER COLUMN "dualApprovalThresholdYER" TYPE NUMERIC(24,2) USING "dualApprovalThresholdYER"::numeric::numeric(24,2);

ALTER TABLE "SellerRefundDecision"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount"::numeric::numeric(24,2);

ALTER TABLE "RefundAdjustment"
  ALTER COLUMN "originalRequestedAmount" TYPE NUMERIC(24,2) USING "originalRequestedAmount"::numeric::numeric(24,2),
  ALTER COLUMN "approvedAmount" TYPE NUMERIC(24,2) USING "approvedAmount"::numeric::numeric(24,2),
  ALTER COLUMN "difference" TYPE NUMERIC(24,2) USING "difference"::numeric::numeric(24,2);

ALTER TABLE "CustomerWalletWithdrawal"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount"::numeric::numeric(24,2);

ALTER TABLE "ManualWalletTransferRequest"
  ALTER COLUMN "amount" TYPE NUMERIC(24,2) USING "amount"::numeric::numeric(24,2);

ALTER TABLE "UserRecommendationProfile"
  ALTER COLUMN "preferredPriceMin" TYPE NUMERIC(24,2) USING "preferredPriceMin"::numeric::numeric(24,2),
  ALTER COLUMN "preferredPriceMax" TYPE NUMERIC(24,2) USING "preferredPriceMax"::numeric::numeric(24,2);

ALTER TABLE "ProductFeature"
  ALTER COLUMN "price" TYPE NUMERIC(24,2) USING "price"::numeric::numeric(24,2),
  ALTER COLUMN "discount" TYPE NUMERIC(24,8) USING "discount"::numeric::numeric(24,8);

ALTER TABLE "RecommendationMetric"
  ALTER COLUMN "revenue" TYPE NUMERIC(24,2) USING "revenue"::numeric::numeric(24,2);

ALTER TABLE "CoinReservation"
  ALTER COLUMN "discountAmount" TYPE NUMERIC(24,2) USING "discountAmount"::numeric::numeric(24,2),
  ALTER COLUMN "conversionRate" TYPE NUMERIC(12,8) USING "conversionRate"::numeric::numeric(12,8);

ALTER TABLE "RewardRuleConfig"
  ALTER COLUMN "purchaseRewardRate" TYPE NUMERIC(12,8) USING "purchaseRewardRate"::numeric::numeric(12,8),
  ALTER COLUMN "minPurchaseForReward" TYPE NUMERIC(24,2) USING "minPurchaseForReward"::numeric::numeric(24,2),
  ALTER COLUMN "referralMinOrderAmount" TYPE NUMERIC(24,2) USING "referralMinOrderAmount"::numeric::numeric(24,2),
  ALTER COLUMN "redemptionRatio" TYPE NUMERIC(12,8) USING "redemptionRatio"::numeric::numeric(12,8),
  ALTER COLUMN "maxOrderPercentage" TYPE NUMERIC(12,8) USING "maxOrderPercentage"::numeric::numeric(12,8),
  ALTER COLUMN "minOrderAmount" TYPE NUMERIC(24,2) USING "minOrderAmount"::numeric::numeric(24,2);

ALTER TABLE "ReferralRecord"
  ALTER COLUMN "firstOrderAmount" TYPE NUMERIC(24,2) USING "firstOrderAmount"::numeric::numeric(24,2);

ALTER TABLE "CoinCampaign"
  ALTER COLUMN "minOrderAmount" TYPE NUMERIC(24,2) USING "minOrderAmount"::numeric::numeric(24,2),
  ALTER COLUMN "allocatedBudget" TYPE NUMERIC(24,2) USING "allocatedBudget"::numeric::numeric(24,2),
  ALTER COLUMN "spentBudget" TYPE NUMERIC(24,2) USING "spentBudget"::numeric::numeric(24,2);

ALTER TABLE "SellerRewardBudget"
  ALTER COLUMN "allocatedBudget" TYPE NUMERIC(24,2) USING "allocatedBudget"::numeric::numeric(24,2),
  ALTER COLUMN "spentBudget" TYPE NUMERIC(24,2) USING "spentBudget"::numeric::numeric(24,2),
  ALTER COLUMN "remainingBudget" TYPE NUMERIC(24,2) USING "remainingBudget"::numeric::numeric(24,2);

ALTER TABLE "TaxRule"
  ALTER COLUMN "rate" TYPE NUMERIC(24,8) USING "rate"::numeric::numeric(24,8);

ALTER TABLE "OrderTaxSnapshot"
  ALTER COLUMN "taxRate" TYPE NUMERIC(12,8) USING "taxRate"::numeric::numeric(12,8),
  ALTER COLUMN "taxableAmount" TYPE NUMERIC(24,2) USING "taxableAmount"::numeric::numeric(24,2),
  ALTER COLUMN "taxAmount" TYPE NUMERIC(24,2) USING "taxAmount"::numeric::numeric(24,2),
  ALTER COLUMN "discountAmount" TYPE NUMERIC(24,2) USING "discountAmount"::numeric::numeric(24,2),
  ALTER COLUMN "shippingTax" TYPE NUMERIC(24,2) USING "shippingTax"::numeric::numeric(24,2),
  ALTER COLUMN "feeTax" TYPE NUMERIC(24,2) USING "feeTax"::numeric::numeric(24,2);

ALTER TABLE "RefundTaxRecord"
  ALTER COLUMN "originalTax" TYPE NUMERIC(24,2) USING "originalTax"::numeric::numeric(24,2),
  ALTER COLUMN "refundedTax" TYPE NUMERIC(24,2) USING "refundedTax"::numeric::numeric(24,2),
  ALTER COLUMN "remainingTax" TYPE NUMERIC(24,2) USING "remainingTax"::numeric::numeric(24,2);

ALTER TABLE "TaxConfiguration"
  ALTER COLUMN "defaultRate" TYPE NUMERIC(12,8) USING "defaultRate"::numeric::numeric(12,8);

ALTER TABLE "Settlement"
  ALTER COLUMN "discounts" TYPE NUMERIC(24,2) USING "discounts"::numeric::numeric(24,2),
  ALTER COLUMN "refunds" TYPE NUMERIC(24,2) USING "refunds"::numeric::numeric(24,2),
  ALTER COLUMN "taxAdjustments" TYPE NUMERIC(24,2) USING "taxAdjustments"::numeric::numeric(24,2),
  ALTER COLUMN "feeAmount" TYPE NUMERIC(24,2) USING "feeAmount"::numeric::numeric(24,2),
  ALTER COLUMN "authorizedAdjustments" TYPE NUMERIC(24,2) USING "authorizedAdjustments"::numeric::numeric(24,2),
  ALTER COLUMN "deliveryReimbursementTotal" TYPE NUMERIC(24,2) USING "deliveryReimbursementTotal"::numeric::numeric(24,2),
  ALTER COLUMN "sellerShippingContributionTotal" TYPE NUMERIC(24,2) USING "sellerShippingContributionTotal"::numeric::numeric(24,2);

ALTER TABLE "SettlementItem"
  ALTER COLUMN "discount" TYPE NUMERIC(24,2) USING "discount"::numeric::numeric(24,2),
  ALTER COLUMN "refund" TYPE NUMERIC(24,2) USING "refund"::numeric::numeric(24,2),
  ALTER COLUMN "tax" TYPE NUMERIC(24,2) USING "tax"::numeric::numeric(24,2),
  ALTER COLUMN "otherFees" TYPE NUMERIC(24,2) USING "otherFees"::numeric::numeric(24,2),
  ALTER COLUMN "originalDeliveryFee" TYPE NUMERIC(24,2) USING "originalDeliveryFee"::numeric::numeric(24,2),
  ALTER COLUMN "deliveryReimbursement" TYPE NUMERIC(24,2) USING "deliveryReimbursement"::numeric::numeric(24,2),
  ALTER COLUMN "sellerShippingContribution" TYPE NUMERIC(24,2) USING "sellerShippingContribution"::numeric::numeric(24,2);

ALTER TABLE "StatementLine"
  ALTER COLUMN "discountAmount" TYPE NUMERIC(24,2) USING "discountAmount"::numeric::numeric(24,2),
  ALTER COLUMN "taxAmount" TYPE NUMERIC(24,2) USING "taxAmount"::numeric::numeric(24,2),
  ALTER COLUMN "commissionAmount" TYPE NUMERIC(24,2) USING "commissionAmount"::numeric::numeric(24,2),
  ALTER COLUMN "adjustmentAmount" TYPE NUMERIC(24,2) USING "adjustmentAmount"::numeric::numeric(24,2),
  ALTER COLUMN "feeAmount" TYPE NUMERIC(24,2) USING "feeAmount"::numeric::numeric(24,2);

ALTER TABLE "AnalyticsDailyMetric"
  ALTER COLUMN "grossSales" TYPE NUMERIC(24,2) USING "grossSales"::numeric::numeric(24,2),
  ALTER COLUMN "netSales" TYPE NUMERIC(24,2) USING "netSales"::numeric::numeric(24,2),
  ALTER COLUMN "aov" TYPE NUMERIC(24,2) USING "aov"::numeric::numeric(24,2),
  ALTER COLUMN "commissionAmount" TYPE NUMERIC(24,2) USING "commissionAmount"::numeric::numeric(24,2),
  ALTER COLUMN "taxAmount" TYPE NUMERIC(24,2) USING "taxAmount"::numeric::numeric(24,2),
  ALTER COLUMN "deliveryFeeAmount" TYPE NUMERIC(24,2) USING "deliveryFeeAmount"::numeric::numeric(24,2),
  ALTER COLUMN "discountAmount" TYPE NUMERIC(24,2) USING "discountAmount"::numeric::numeric(24,2);

ALTER TABLE "AnalyticsProductMetric"
  ALTER COLUMN "revenue" TYPE NUMERIC(24,2) USING "revenue"::numeric::numeric(24,2);

ALTER TABLE "CustomerMembership"
  ALTER COLUMN "lifetimeSpend" TYPE NUMERIC(24,2) USING "lifetimeSpend"::numeric::numeric(24,2),
  ALTER COLUMN "periodSpend" TYPE NUMERIC(24,2) USING "periodSpend"::numeric::numeric(24,2);

ALTER TABLE "customer_cod_qualifying_orders"
  ALTER COLUMN "orderTotal" TYPE NUMERIC(24,2) USING "orderTotal"::numeric::numeric(24,2);

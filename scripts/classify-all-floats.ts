import * as fs from 'fs';
import * as path from 'path';

export type FieldBucket =
  | 'MONETARY_24_2'
  | 'RATE_12_8'
  | 'MIXED_OR_PER_UNIT_24_8'
  | 'PRESERVED_FLOAT';

const SCHEMA_PATH = path.resolve(__dirname, '../prisma/schema.prisma');
const STAGE1_SQL_PATH = path.resolve(
  __dirname,
  '../prisma/migrations/20261201120000_monetary_precision_expand_stage/migration.sql'
);

// Explicit classification rules inspected across all 432 Float fields in schema.prisma
const PRESERVED_NON_FINANCIAL_MODELS_OR_FIELDS = new Set([
  'Store.rating',
  'Store.latitude',
  'Store.longitude',
  'City.latitude',
  'City.longitude',
  'District.latitude',
  'District.longitude',
  'Address.latitude',
  'Address.longitude',
  'DeliveryZone.radiusKm',
  'DeliveryZone.centerLat',
  'DeliveryZone.centerLng',
  'DeliveryZoneBoundary.latitude',
  'DeliveryZoneBoundary.longitude',
  'DeliveryZonePricing.minDistanceKm',
  'DeliveryZonePricing.maxDistanceKm',
  'DeliveryQuoteSnapshot.distanceKm',
  'DeliveryQuoteSnapshot.durationMinutes',
  'DeliveryQuoteSnapshot.actualWeightKg',
  'DeliveryQuoteSnapshot.volumetricWeightKg',
  'DeliveryQuoteSnapshot.chargeableWeightKg',
  'DeliveryQuoteSnapshot.packageLengthCm',
  'DeliveryQuoteSnapshot.packageWidthCm',
  'DeliveryQuoteSnapshot.packageHeightCm',
  'DeliveryQuoteSnapshot.roadDistanceKm',
  'DeliverySettings.maxDeliveryRadiusKm',
  'DeliveryScheduleRule.minAdvanceHours',
  'InterGovernorateRoute.roadDistanceKm',
  'InterGovernorateRoute.includedWeightKg',
  'InterGovernorateRoute.volumetricDivisor',
  'InterGovernorateRoute.oversizedMaxDimensionCm',
  'InterGovernorateRoute.oversizedMaxWeightKg',
  'InterGovernorateHub.latitude',
  'InterGovernorateHub.longitude',
  'HeavyVehicleClass.maxWeightKg',
  'HeavyVehicleClass.maxVolumeCbm',
  'HeavyVehicleClass.maxLengthCm',
  'HeavyVehicleClass.maxWidthCm',
  'HeavyVehicleClass.maxHeightCm',
  'HeavyDeliveryQuote.totalWeightKg',
  'HeavyDeliveryQuote.totalVolumeCbm',
  'Product.rating',
  'Product.weight',
  'Product.lengthCm',
  'Product.widthCm',
  'Product.heightCm',
  'Product.packageLengthCm',
  'Product.packageWidthCm',
  'Product.packageHeightCm',
  'Product.packageWeightKg',
  'SellerOrder.distanceKm',
  'SellerOrder.durationMinutes',
  'OrderDeliveryAddress.latitude',
  'OrderDeliveryAddress.longitude',
  'ReviewMedia.durationSeconds',
  'ProductRatingSummary.averageRating',
  'SellerRiskProfile.riskScore',
  'StoreEnhancement.responseRate',
  'PromotionDailyStats.ctr',
  'PromotionDailyStats.conversionRate',
  'PromotionDailyStats.roas',
  'UserRecommendationProfile.engagementFrequency',
  'ProductFeature.rating',
  'ProductFeature.bayesianRating',
  'ProductFeature.popularityScore',
  'ProductFeature.trendingScore',
  'ProductFeature.freshnessScore',
  'ProductFeature.qualityScore',
  'ProductSimilarity.similarityScore',
  'ProductSimilarity.categoryScore',
  'ProductSimilarity.brandScore',
  'ProductSimilarity.priceScore',
  'ProductSimilarity.textScore',
  'ProductAssociation.score',
  'ProductAssociation.confidence',
  'ProductAssociation.lift',
  'RecommendationExperiment.trafficSplit',
  'RecommendationMetric.ctr',
  'RecommendationMetric.conversionRate',
  'RecommendationMetric.coverage',
  'RecommendationMetric.coldStartPercentage',
  'RecommendationMetric.fallbackPercentage',
  'AnalyticsProductMetric.conversionRate',
  'AnalyticsProductMetric.refundRate',
  'AnalyticsAlert.threshold',
  'AnalyticsAlert.observedValue',
  'AnalyticsAlert.comparisonValue',
  'AnalyticsInsight.confidenceScore',
  'SellerPerformance.score',
  'SellerPerformance.customerSatisfactionScore',
  'SellerPerformance.responseTimeScore',
  'SellerPerformance.orderCompletionScore',
  'SellerPerformance.onTimeFulfillmentScore',
  'SellerPerformance.issueRateScore',
  'SellerPerformance.ratingAverage',
  'SellerPerformance.responseRate',
  'SellerPerformance.medianResponseMinutes',
  'SellerPerformance.orderCompletionRate',
  'SellerPerformance.onTimeFulfillmentRate',
  'SellerPerformance.sellerCancellationRate',
  'SellerPerformance.issueRate',
  'SellerPerformanceSnapshot.score',
  'SellerPerformanceSnapshot.customerSatisfactionScore',
  'SellerPerformanceSnapshot.responseTimeScore',
  'SellerPerformanceSnapshot.orderCompletionScore',
  'SellerPerformanceSnapshot.onTimeFulfillmentScore',
  'SellerPerformanceSnapshot.issueRateScore',
  'SellerPerformanceSnapshot.ratingAverage',
  'SellerPerformanceSnapshot.responseRate',
  'SellerPerformanceSnapshot.medianResponseMinutes',
  'SellerPerformanceSnapshot.orderCompletionRate',
  'SellerPerformanceSnapshot.onTimeFulfillmentRate',
  'SellerPerformanceSnapshot.sellerCancellationRate',
  'SellerPerformanceSnapshot.issueRate',
  'CoinCampaign.multiplier',
  'WishlistAlert.threshold',
]);

const RATE_12_8_FIELDS = new Set([
  'Seller.commissionRate',
  'Category.commissionRate',
  'Product.commissionRate',
  'Order.coinConversionRate',
  'FirstOrderFreeShippingConfig.sharedPlatformPercentage',
  'ShippingPromotion.percentageDiscount',
  'ShippingPromotion.platformSubsidyRate',
  'ShippingPromotion.sellerContributionRate',
  'FlashSaleProduct.discountPercent',
  'SellerRiskProfile.reservePercentage',
  'SellerRiskProfile.maxReservePercentage',
  'SellerReserveAllocation.reservePercentage',
  'Commission.rate',
  'CampaignProduct.discountPercent',
  'CoinReservation.conversionRate',
  'RewardRuleConfig.purchaseRewardRate',
  'RewardRuleConfig.redemptionRatio',
  'RewardRuleConfig.maxOrderPercentage',
  'OrderTaxSnapshot.taxRate',
  'TaxConfiguration.defaultRate',
]);

const MIXED_OR_PER_UNIT_24_8_FIELDS = new Set([
  'DeliveryZonePricing.extraFeePerKm',
  'DeliveryRule.pricePerKm',
  'DeliveryRule.pricePerKg',
  'InterGovernorateRoute.ratePerKm',
  'InterGovernorateRoute.extraWeightRatePerKg',
  'InterGovernorateRoute.providerPerKmCost',
  'InterGovernorateRoute.providerPerKgCost',
  'HeavyVehicleClass.ratePerKm',
  'OrderItem.discountValue',
  'Coupon.discountValue',
  'Voucher.discountValue',
  'FlashSaleItem.discountValue',
  'ProductFeature.discount',
  'TaxRule.rate',
]);

const stage1Sql = fs.readFileSync(STAGE1_SQL_PATH, 'utf8');
const shadowCols = new Map<string, string>();
let currentTable = '';
for (const line of stage1Sql.split(/\r?\n/)) {
  const tblMatch = /ALTER TABLE\s+"([^"]+)"/.exec(line);
  if (tblMatch) currentTable = tblMatch[1];
  const colMatch = /ADD COLUMN IF NOT EXISTS\s+"([^"]+)_exact"\s+(NUMERIC\([^)]+\))/.exec(line);
  if (colMatch && currentTable) {
    shadowCols.set(`${currentTable}.${colMatch[1]}`, colMatch[2]);
  }
}

const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
let model = '';
let tableMap = '';
const rows: Array<{
  model: string;
  tableName: string;
  field: string;
  key: string;
  nullable: boolean;
  defaultAttr: string | null;
  bucket: FieldBucket;
  prismaType: string;
  dbType: string;
  shadowColumn: string | null;
}> = [];

for (const line of schema.split(/\r?\n/)) {
  const m = /^model\s+(\w+)\s+\{/.exec(line);
  if (m) {
    model = m[1];
    tableMap = m[1];
    continue;
  }
  if (line.trim() === '}') {
    model = '';
    tableMap = '';
    continue;
  }
  if (!model) continue;
  const mapMatch = /^\s+@@map\("([^"]+)"\)/.exec(line);
  if (mapMatch) {
    tableMap = mapMatch[1];
    continue;
  }
  const fMatch = /^\s+(\w+)\s+(Float\??)(.*)$/.exec(line);
  if (fMatch) {
    const field = fMatch[1];
    const nullable = fMatch[2].endsWith('?');
    const rest = fMatch[3] || '';
    const key = `${model}.${field}`;
    const defMatch = /@default\(([^)]+)\)/.exec(rest);
    const defaultAttr = defMatch ? defMatch[1] : null;

    let bucket: FieldBucket = 'MONETARY_24_2';
    let dbType = 'NUMERIC(24,2)';
    let prismaType = nullable ? 'Decimal?' : 'Decimal';

    if (PRESERVED_NON_FINANCIAL_MODELS_OR_FIELDS.has(key)) {
      bucket = 'PRESERVED_FLOAT';
      dbType = 'DOUBLE PRECISION';
      prismaType = nullable ? 'Float?' : 'Float';
    } else if (RATE_12_8_FIELDS.has(key)) {
      bucket = 'RATE_12_8';
      dbType = 'NUMERIC(12,8)';
    } else if (MIXED_OR_PER_UNIT_24_8_FIELDS.has(key)) {
      bucket = 'MIXED_OR_PER_UNIT_24_8';
      dbType = 'NUMERIC(24,8)';
    }

    const tableKey = `${tableMap}.${field}`;
    const shadow = shadowCols.has(tableKey)
      ? `${tableMap}.${field}_exact`
      : shadowCols.has(key)
        ? `${model}.${field}_exact`
        : null;

    rows.push({
      model,
      tableName: tableMap,
      field,
      key,
      nullable,
      defaultAttr,
      bucket,
      prismaType,
      dbType,
      shadowColumn: shadow,
    });
  }
}

console.log(
  JSON.stringify(
    {
      totalFloatFields: rows.length,
      MONETARY_24_2: rows.filter((r) => r.bucket === 'MONETARY_24_2').length,
      RATE_12_8: rows.filter((r) => r.bucket === 'RATE_12_8').length,
      MIXED_OR_PER_UNIT_24_8: rows.filter((r) => r.bucket === 'MIXED_OR_PER_UNIT_24_8').length,
      PRESERVED_FLOAT: rows.filter((r) => r.bucket === 'PRESERVED_FLOAT').length,
      stage1ShadowCount: rows.filter((r) => r.shadowColumn !== null).length,
      stage2RemainderDecimalCount: rows.filter(
        (r) => r.bucket !== 'PRESERVED_FLOAT' && r.shadowColumn === null
      ).length,
    },
    null,
    2
  )
);
for (const b of ['MONETARY_24_2', 'RATE_12_8', 'MIXED_OR_PER_UNIT_24_8', 'PRESERVED_FLOAT'] as const) {
  console.log(`\n=== ${b} (${rows.filter((r) => r.bucket === b).length}) ===`);
  console.log(rows.filter((r) => r.bucket === b).map((r) => r.key).join(', '));
}

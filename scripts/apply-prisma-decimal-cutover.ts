import * as fs from 'fs';
import * as path from 'path';

type FieldBucket =
  | 'MONETARY_24_2'
  | 'RATE_12_8'
  | 'MIXED_OR_PER_UNIT_24_8'
  | 'PRESERVED_FLOAT';

const SCHEMA_PATH = path.resolve(__dirname, '../prisma/schema.prisma');
const STAGE1_SQL_PATH = path.resolve(
  __dirname,
  '../prisma/migrations/20261201120000_monetary_precision_expand_stage/migration.sql'
);
const STAGE2B_DIR = path.resolve(
  __dirname,
  '../prisma/migrations/20261201150000_monetary_precision_remainder_cutover'
);
const INVENTORY_DOC_PATH = path.resolve(
  __dirname,
  '../../docs/security/STAGE2_MONETARY_FIELD_INVENTORY.md'
);

const PRESERVED_NON_FINANCIAL = new Set([
  'Store.rating', 'Store.latitude', 'Store.longitude',
  'City.latitude', 'City.longitude',
  'District.latitude', 'District.longitude',
  'Address.latitude', 'Address.longitude',
  'DeliveryZone.radiusKm', 'DeliveryZone.centerLat', 'DeliveryZone.centerLng',
  'DeliveryZoneBoundary.latitude', 'DeliveryZoneBoundary.longitude',
  'DeliveryZonePricing.minDistanceKm', 'DeliveryZonePricing.maxDistanceKm',
  'DeliveryQuoteSnapshot.distanceKm', 'DeliveryQuoteSnapshot.durationMinutes',
  'DeliveryQuoteSnapshot.actualWeightKg', 'DeliveryQuoteSnapshot.volumetricWeightKg',
  'DeliveryQuoteSnapshot.chargeableWeightKg', 'DeliveryQuoteSnapshot.packageLengthCm',
  'DeliveryQuoteSnapshot.packageWidthCm', 'DeliveryQuoteSnapshot.packageHeightCm',
  'DeliveryQuoteSnapshot.roadDistanceKm',
  'DeliverySettings.maxDeliveryRadiusKm',
  'DeliveryScheduleRule.minAdvanceHours',
  'InterGovernorateRoute.roadDistanceKm', 'InterGovernorateRoute.includedWeightKg',
  'InterGovernorateRoute.volumetricDivisor', 'InterGovernorateRoute.oversizedMaxDimensionCm',
  'InterGovernorateRoute.oversizedMaxWeightKg',
  'InterGovernorateHub.latitude', 'InterGovernorateHub.longitude',
  'HeavyVehicleClass.maxWeightKg', 'HeavyVehicleClass.maxVolumeCbm',
  'HeavyVehicleClass.maxLengthCm', 'HeavyVehicleClass.maxWidthCm', 'HeavyVehicleClass.maxHeightCm',
  'HeavyDeliveryQuote.totalWeightKg', 'HeavyDeliveryQuote.totalVolumeCbm',
  'Product.rating', 'Product.weight', 'Product.lengthCm', 'Product.widthCm', 'Product.heightCm',
  'Product.packageLengthCm', 'Product.packageWidthCm', 'Product.packageHeightCm', 'Product.packageWeightKg',
  'SellerOrder.distanceKm', 'SellerOrder.durationMinutes',
  'OrderDeliveryAddress.latitude', 'OrderDeliveryAddress.longitude',
  'WishlistAlert.threshold', 'ReviewMedia.durationSeconds', 'ProductRatingSummary.averageRating',
  'SellerRiskProfile.riskScore', 'StoreEnhancement.responseRate',
  'PromotionDailyStats.ctr', 'PromotionDailyStats.conversionRate', 'PromotionDailyStats.roas',
  'UserRecommendationProfile.engagementFrequency',
  'ProductFeature.rating', 'ProductFeature.bayesianRating', 'ProductFeature.popularityScore',
  'ProductFeature.trendingScore', 'ProductFeature.freshnessScore', 'ProductFeature.qualityScore',
  'ProductSimilarity.similarityScore', 'ProductSimilarity.categoryScore',
  'ProductSimilarity.brandScore', 'ProductSimilarity.priceScore', 'ProductSimilarity.textScore',
  'ProductAssociation.score', 'ProductAssociation.confidence', 'ProductAssociation.lift',
  'RecommendationExperiment.trafficSplit',
  'RecommendationMetric.ctr', 'RecommendationMetric.conversionRate', 'RecommendationMetric.coverage',
  'RecommendationMetric.coldStartPercentage', 'RecommendationMetric.fallbackPercentage',
  'CoinCampaign.multiplier',
  'AnalyticsProductMetric.conversionRate', 'AnalyticsProductMetric.refundRate',
  'AnalyticsAlert.threshold', 'AnalyticsAlert.observedValue', 'AnalyticsAlert.comparisonValue',
  'AnalyticsInsight.confidenceScore',
  'SellerPerformance.score', 'SellerPerformance.customerSatisfactionScore',
  'SellerPerformance.responseTimeScore', 'SellerPerformance.orderCompletionScore',
  'SellerPerformance.onTimeFulfillmentScore', 'SellerPerformance.issueRateScore',
  'SellerPerformance.ratingAverage', 'SellerPerformance.responseRate',
  'SellerPerformance.medianResponseMinutes', 'SellerPerformance.orderCompletionRate',
  'SellerPerformance.onTimeFulfillmentRate', 'SellerPerformance.sellerCancellationRate',
  'SellerPerformance.issueRate',
  'SellerPerformanceSnapshot.score', 'SellerPerformanceSnapshot.customerSatisfactionScore',
  'SellerPerformanceSnapshot.responseTimeScore', 'SellerPerformanceSnapshot.orderCompletionScore',
  'SellerPerformanceSnapshot.onTimeFulfillmentScore', 'SellerPerformanceSnapshot.issueRateScore',
  'SellerPerformanceSnapshot.ratingAverage', 'SellerPerformanceSnapshot.responseRate',
  'SellerPerformanceSnapshot.medianResponseMinutes', 'SellerPerformanceSnapshot.orderCompletionRate',
  'SellerPerformanceSnapshot.onTimeFulfillmentRate', 'SellerPerformanceSnapshot.sellerCancellationRate',
  'SellerPerformanceSnapshot.issueRate',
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

const schemaLines = fs.readFileSync(SCHEMA_PATH, 'utf8').split(/\r?\n/);
const tableMapByModel = new Map<string, string>();
{
  let m = '';
  for (const l of schemaLines) {
    const mm = /^model\s+(\w+)\s+\{/.exec(l);
    if (mm) {
      m = mm[1];
      tableMapByModel.set(m, m);
    } else if (l.trim() === '}') {
      m = '';
    } else if (m) {
      const mp = /^\s+@@map\("([^"]+)"\)/.exec(l);
      if (mp) tableMapByModel.set(m, mp[1]);
    }
  }
}

interface FieldRecord {
  model: string;
  tableName: string;
  field: string;
  key: string;
  nullable: boolean;
  bucket: FieldBucket;
  prismaType: string;
  dbType: string;
  shadowCol: string | null;
}

const records: FieldRecord[] = [];
const updatedLines: string[] = [];
let activeModel = '';

for (let i = 0; i < schemaLines.length; i++) {
  const line = schemaLines[i];
  const mm = /^model\s+(\w+)\s+\{/.exec(line);
  if (mm) {
    activeModel = mm[1];
    updatedLines.push(line);
    continue;
  }
  if (line.trim() === '}') {
    activeModel = '';
    updatedLines.push(line);
    continue;
  }
  if (!activeModel) {
    updatedLines.push(line);
    continue;
  }

  const fMatch = /^(\s+)(\w+)(\s+)(Float\??)(.*)$/.exec(line);
  if (!fMatch) {
    updatedLines.push(line);
    continue;
  }

  const [, indent, field, gap, rawType, tail] = fMatch;
  const nullable = rawType.endsWith('?');
  const key = `${activeModel}.${field}`;
  const tableName = tableMapByModel.get(activeModel) || activeModel;

  let bucket: FieldBucket = 'MONETARY_24_2';
  let dbType = 'NUMERIC(24,2)';
  let dbAttr = '@db.Decimal(24, 2)';
  if (PRESERVED_NON_FINANCIAL.has(key)) {
    bucket = 'PRESERVED_FLOAT';
    dbType = 'DOUBLE PRECISION';
    dbAttr = '';
  } else if (RATE_12_8_FIELDS.has(key)) {
    bucket = 'RATE_12_8';
    dbType = 'NUMERIC(12,8)';
    dbAttr = '@db.Decimal(12, 8)';
  } else if (MIXED_OR_PER_UNIT_24_8_FIELDS.has(key)) {
    bucket = 'MIXED_OR_PER_UNIT_24_8';
    dbType = 'NUMERIC(24,8)';
    dbAttr = '@db.Decimal(24, 8)';
  }

  const shadowCol =
    shadowCols.get(`${tableName}.${field}`) ? `${field}_exact` : null;

  records.push({
    model: activeModel,
    tableName,
    field,
    key,
    nullable,
    bucket,
    prismaType: bucket === 'PRESERVED_FLOAT' ? rawType : nullable ? 'Decimal?' : 'Decimal',
    dbType,
    shadowCol,
  });

  if (bucket === 'PRESERVED_FLOAT') {
    updatedLines.push(line);
  } else {
    const newType = nullable ? 'Decimal?' : 'Decimal';
    // Split comment vs attributes in tail cleanly
    const commentIdx = tail.indexOf('//');
    const attrPart = (commentIdx >= 0 ? tail.slice(0, commentIdx) : tail).trimEnd();
    const commentPart = commentIdx >= 0 ? ' ' + tail.slice(commentIdx).trim() : '';
    const cleanedAttr = attrPart.replace(/@db\.\w+\([^)]*\)/g, '').trim();
    const joinedAttrs = [cleanedAttr, dbAttr].filter(Boolean).join(' ');
    updatedLines.push(`${indent}${field}${gap}${newType}  ${joinedAttrs}${commentPart}`);
  }
}

// This generator rewrites the Prisma schema and both Stage 2B SQL files.
// Refuse to run after the source Float candidates have already been converted;
// otherwise a rerun against the Decimal schema would overwrite the migration
// and inventory with an empty remainder.
if (!records.some((r) => r.bucket !== 'PRESERVED_FLOAT')) {
  throw new Error(
    'Refusing to rewrite Stage 2B artifacts: no unconverted monetary/rate Float fields remain in schema.prisma.'
  );
}

// 1. Write updated schema.prisma
fs.writeFileSync(SCHEMA_PATH, updatedLines.join('\n'), 'utf8');

// 2. Write complete 432-field inventory markdown
const docLines: string[] = [
  '# SOUQNAA — Complete Stage 2 Monetary Precision Field Inventory',
  '',
  `Generated from \`backend/prisma/schema.prisma\` across **${records.length}** originally \`Float\` fields:`,
  `- **Monetary (\`Decimal @db.Decimal(24, 2)\` / \`NUMERIC(24,2)\`)**: ${records.filter((r) => r.bucket === 'MONETARY_24_2').length}`,
  `- **Rates & Ratios (\`Decimal @db.Decimal(12, 8)\` / \`NUMERIC(12,8)\`)**: ${records.filter((r) => r.bucket === 'RATE_12_8').length}`,
  `- **Per-Unit Rates & Polymorphic Discount/Tax Values (\`Decimal @db.Decimal(24, 8)\` / \`NUMERIC(24,8)\`)**: ${records.filter((r) => r.bucket === 'MIXED_OR_PER_UNIT_24_8').length}`,
  `- **Preserved Non-Financial Measurements, Coordinates, Ratings & Scores (\`Float\` / \`DOUBLE PRECISION\`)**: ${records.filter((r) => r.bucket === 'PRESERVED_FLOAT').length}`,
  `- **Stage 1 Shadow-Mapped Columns (\`20261201120000\` + \`20261201140000\`)**: ${records.filter((r) => r.shadowCol !== null).length}`,
  `- **Stage 2 Remainder Monetary/Rate Cutover Columns (\`20261201150000\`)**: ${records.filter((r) => r.bucket !== 'PRESERVED_FLOAT' && r.shadowCol === null).length}`,
  '',
  '| Model.Field | Table | Classification | Target Prisma Type | Target PostgreSQL Type | Stage 1 Shadow | Migration File |',
  '|---|---|---|---|---|---|---|',
];

for (const r of records) {
  const mig =
    r.bucket === 'PRESERVED_FLOAT'
      ? 'Preserved (`Float`)'
      : r.shadowCol
        ? '`20261201120000` -> `20261201140000`'
        : '`20261201150000`';
  docLines.push(
    `| \`${r.key}\` | \`${r.tableName}\` | ${r.bucket} | \`${r.prismaType}\` | \`${r.dbType}\` | ${r.shadowCol ? `\`${r.shadowCol}\`` : '—'} | ${mig} |`
  );
}
fs.writeFileSync(INVENTORY_DOC_PATH, docLines.join('\n') + '\n', 'utf8');

// 3. Write Stage 2B Remainder Migration & Rollback SQL for the 250 non-shadow monetary/rate fields
fs.mkdirSync(STAGE2B_DIR, { recursive: true });
const remainder = records.filter((r) => r.bucket !== 'PRESERVED_FLOAT' && r.shadowCol === null);
const byTable = new Map<string, FieldRecord[]>();
for (const r of remainder) {
  const arr = byTable.get(r.tableName) || [];
  arr.push(r);
  byTable.set(r.tableName, arr);
}

const migSql: string[] = [
  '-- =============================================================================',
  '-- SOUQNAA — Stage 2 Remainder Monetary & Rate Precision Cutover',
  `-- Converts all ${remainder.length} remaining confirmed monetary (NUMERIC(24,2)),`,
  '-- financial rate (NUMERIC(12,8)), and per-unit/mixed (NUMERIC(24,8)) columns',
  '-- so EVERY Decimal field in schema.prisma matches PostgreSQL 1:1.',
  '-- Preserves all 116 non-financial Float measurement/coordinate/rating/score fields.',
  '-- =============================================================================',
  '',
  '-- 1. Pre-Cutover Validation Gate: refuse non-finite values, overflow, or >2dp YER monetary fractions',
  'DO $$',
  'DECLARE',
  '  v_bad BIGINT := 0;',
  'BEGIN',
  '  SELECT',
];

const checkExprs: string[] = [];
for (const r of remainder) {
  if (r.bucket === 'MONETARY_24_2') {
    checkExprs.push(
      `    (SELECT COUNT(*) FROM "${r.tableName}" WHERE "${r.field}" IS NOT NULL AND ("${r.field}" = 'NaN'::float8 OR "${r.field}" = 'Infinity'::float8 OR "${r.field}" = '-Infinity'::float8 OR ABS("${r.field}") >= 1e22 OR "${r.field}"::numeric <> ROUND("${r.field}"::numeric, 2)))`
    );
  } else if (r.bucket === 'RATE_12_8') {
    checkExprs.push(
      `    (SELECT COUNT(*) FROM "${r.tableName}" WHERE "${r.field}" IS NOT NULL AND ("${r.field}" = 'NaN'::float8 OR "${r.field}" = 'Infinity'::float8 OR "${r.field}" = '-Infinity'::float8 OR ABS("${r.field}") >= 1e4 OR "${r.field}"::numeric <> ROUND("${r.field}"::numeric, 8)))`
    );
  } else {
    checkExprs.push(
      `    (SELECT COUNT(*) FROM "${r.tableName}" WHERE "${r.field}" IS NOT NULL AND ("${r.field}" = 'NaN'::float8 OR "${r.field}" = 'Infinity'::float8 OR "${r.field}" = '-Infinity'::float8 OR ABS("${r.field}") >= 1e16 OR "${r.field}"::numeric <> ROUND("${r.field}"::numeric, 8)))`
    );
  }
}

migSql.push(checkExprs.join('\n    +\n'));
migSql.push('  INTO v_bad;');
migSql.push('  IF v_bad > 0 THEN');
migSql.push(
  "    RAISE EXCEPTION 'STAGE2_REMAINDER_PREAUDIT_FAILED: detected % invalid, overflowing, or >2dp rows; refusing silent rounding', v_bad;"
);
migSql.push('  END IF;');
migSql.push('END $$;');
migSql.push('');
migSql.push('-- 2. Convert remaining confirmed monetary and rate columns to exact NUMERIC');

const rbSql: string[] = [
  '-- =============================================================================',
  '-- SOUQNAA — Stage 2 Remainder Cutover Rollback SQL',
  '-- Reverts Stage 2 remainder NUMERIC columns only when every current NUMERIC value round-trips exactly.',
  '-- =============================================================================',
  '',
];

rbSql.push(
  'DO $$',
  'DECLARE',
  '  v_col RECORD;',
  '  v_loss BIGINT;',
  'BEGIN',
  '  FOR v_col IN',
  '    SELECT table_schema, table_name, column_name',
  '    FROM information_schema.columns',
  '    WHERE table_schema = current_schema() AND data_type = \'numeric\'',
  '  LOOP',
  '    EXECUTE format(',
  "      'SELECT COUNT(*) FROM %I.%I WHERE %I IS NOT NULL AND ((%I::double precision)::numeric) IS DISTINCT FROM %I',",
  '      v_col.table_schema, v_col.table_name, v_col.column_name, v_col.column_name, v_col.column_name',
  '    ) INTO v_loss;',
  '    IF v_loss > 0 THEN',
  "      RAISE EXCEPTION 'STAGE2_REMAINDER_ROLLBACK_PRECISION_LOSS: %.% has % values that cannot round-trip through DOUBLE PRECISION', v_col.table_name, v_col.column_name, v_loss;",
  '    END IF;',
  '  END LOOP;',
  'END $$;',
  ''
);

for (const [table, cols] of byTable.entries()) {
  const alterLines = cols.map(
    (c) => `  ALTER COLUMN "${c.field}" TYPE ${c.dbType} USING "${c.field}"::numeric::${c.dbType.toLowerCase()}`
  );
  migSql.push(`ALTER TABLE "${table}"\n${alterLines.join(',\n')};\n`);

  const rbLines = cols.map(
    (c) => `  ALTER COLUMN "${c.field}" TYPE DOUBLE PRECISION USING "${c.field}"::double precision`
  );
  rbSql.push(`ALTER TABLE IF EXISTS "${table}"\n${rbLines.join(',\n')};\n`);
}

fs.writeFileSync(path.join(STAGE2B_DIR, 'migration.sql'), migSql.join('\n'), 'utf8');
fs.writeFileSync(path.join(STAGE2B_DIR, 'rollback.sql'), rbSql.join('\n'), 'utf8');

console.log(
  `Converted schema.prisma (${records.filter((r) => r.bucket !== 'PRESERVED_FLOAT').length} Decimal fields), wrote ${INVENTORY_DOC_PATH}, and generated Stage 2B SQL (${remainder.length} columns across ${byTable.size} tables).`
);

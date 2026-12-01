import * as fs from 'fs';
import * as path from 'path';

type Classification = 'MONETARY_24_2' | 'RATE_OR_PERCENT_12_8' | 'NON_FINANCIAL_MEASUREMENT_OR_SCORE';

const SCHEMA_PATH = path.resolve(__dirname, '../prisma/schema.prisma');
const STAGE1_SQL_PATH = path.resolve(
  __dirname,
  '../prisma/migrations/20261201120000_monetary_precision_expand_stage/migration.sql'
);

const RATE_FIELDS = new Set([
  'commissionRate',
  'rate',
  'taxRate',
  'defaultRate',
  'reservePercentage',
  'maxReservePercentage',
  'sharedPlatformPercentage',
  'platformSubsidyRate',
  'sellerContributionRate',
  'coinConversionRate',
  'conversionRate',
  'redemptionRatio',
  'purchaseRewardRate',
  'maxOrderPercentage',
  'discountPercent',
  'ctr',
  'conversionRate',
  'roas',
  'refundRate',
  'responseRate',
  'orderCompletionRate',
  'onTimeFulfillmentRate',
  'sellerCancellationRate',
  'issueRate',
  'trafficSplit',
  'ratePerKm',
  'extraWeightRatePerKg',
  'interGovernorateHireRate',
]);

const NON_FINANCIAL_FIELDS = new Set([
  'rating',
  'averageRating',
  'bayesianRating',
  'latitude',
  'longitude',
  'centerLat',
  'centerLng',
  'radiusKm',
  'minDistanceKm',
  'maxDistanceKm',
  'distanceKm',
  'roadDistanceKm',
  'durationMinutes',
  'durationSeconds',
  'weight',
  'actualWeightKg',
  'volumetricWeightKg',
  'chargeableWeightKg',
  'packageWeightKg',
  'maxWeightKg',
  'totalWeightKg',
  'includedWeightKg',
  'oversizedMaxWeightKg',
  'lengthCm',
  'widthCm',
  'heightCm',
  'packageLengthCm',
  'packageWidthCm',
  'packageHeightCm',
  'maxLengthCm',
  'maxWidthCm',
  'maxHeightCm',
  'oversizedMaxDimensionCm',
  'maxVolumeCbm',
  'totalVolumeCbm',
  'volumetricDivisor',
  'maxDeliveryRadiusKm',
  'minAdvanceHours',
  'riskScore',
  'confidenceScore',
  'popularityScore',
  'trendingScore',
  'freshnessScore',
  'qualityScore',
  'similarityScore',
  'categoryScore',
  'brandScore',
  'priceScore',
  'textScore',
  'score',
  'confidence',
  'lift',
  'engagementFrequency',
  'coverage',
  'coldStartPercentage',
  'fallbackPercentage',
  'customerSatisfactionScore',
  'responseTimeScore',
  'orderCompletionScore',
  'onTimeFulfillmentScore',
  'issueRateScore',
  'medianResponseMinutes',
  'multiplier',
]);

const stage1Sql = fs.readFileSync(STAGE1_SQL_PATH, 'utf8');
const shadowCols = new Set<string>();
const alterRegex = /ALTER TABLE\s+"([^"]+)"[\s\S]*?ADD COLUMN IF NOT EXISTS\s+"([^"]+_exact)"/g;
// Collect every ADD COLUMN IF NOT EXISTS under its table
let currentTable = '';
for (const line of stage1Sql.split(/\r?\n/)) {
  const tblMatch = /ALTER TABLE\s+"([^"]+)"/.exec(line);
  if (tblMatch) currentTable = tblMatch[1];
  const colMatch = /ADD COLUMN IF NOT EXISTS\s+"([^"]+)_exact"\s+(NUMERIC\([^)]+\))/.exec(line);
  if (colMatch && currentTable) {
    shadowCols.add(`${currentTable}.${colMatch[1]}`);
  }
}

const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
let model = '';
let tableMap = '';
const fields: Array<{
  model: string;
  tableName: string;
  field: string;
  nullable: boolean;
  classification: Classification;
  stage1ShadowColumn: string | null;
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
  const fMatch = /^\s+(\w+)\s+(Float\??)/.exec(line);
  if (fMatch) {
    const field = fMatch[1];
    const nullable = fMatch[2].endsWith('?');
    let classification: Classification = 'MONETARY_24_2';
    if (NON_FINANCIAL_FIELDS.has(field)) {
      classification = 'NON_FINANCIAL_MEASUREMENT_OR_SCORE';
    } else if (RATE_FIELDS.has(field) && !field.endsWith('Fee') && !field.endsWith('Amount')) {
      classification = 'RATE_OR_PERCENT_12_8';
    }
    const tableKey = `${tableMap}.${field}`;
    const modelKey = `${model}.${field}`;
    const shadow = shadowCols.has(tableKey)
      ? `${tableMap}.${field}_exact`
      : shadowCols.has(modelKey)
        ? `${model}.${field}_exact`
        : null;
    fields.push({
      model,
      tableName: tableMap,
      field,
      nullable,
      classification,
      stage1ShadowColumn: shadow,
    });
  }
}

const summary = {
  totalFloatFields: fields.length,
  monetary24_2: fields.filter((f) => f.classification === 'MONETARY_24_2').length,
  rate12_8: fields.filter((f) => f.classification === 'RATE_OR_PERCENT_12_8').length,
  nonFinancialPreserved: fields.filter((f) => f.classification === 'NON_FINANCIAL_MEASUREMENT_OR_SCORE').length,
  mappedToStage1Shadow: fields.filter((f) => f.stage1ShadowColumn !== null).length,
  remainingMonetaryWithoutStage1Shadow: fields.filter(
    (f) => f.classification === 'MONETARY_24_2' && f.stage1ShadowColumn === null
  ).length,
  remainingRatesWithoutStage1Shadow: fields.filter(
    (f) => f.classification === 'RATE_OR_PERCENT_12_8' && f.stage1ShadowColumn === null
  ).length,
  stage1MappedFields: fields.filter((f) => f.stage1ShadowColumn !== null),
};

console.log(JSON.stringify(summary, null, 2));

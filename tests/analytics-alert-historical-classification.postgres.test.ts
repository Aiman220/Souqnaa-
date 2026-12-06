import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { assertIsolatedPostgresTarget } from './test-postgres-target';
import { prisma } from '../src/database/prisma';

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`PASS: ${message}`);
}

async function run(): Promise<void> {
  await assertIsolatedPostgresTarget(prisma);
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];

  try {
    await prisma.$executeRaw`
      INSERT INTO "AnalyticsAlert"
        ("id", "alertType", "metric", "threshold", "observedValue", "comparisonValue",
         "severity", "titleAr", "titleEn", "messageAr", "messageEn", "updatedAt")
      VALUES
        (${ids[0]}, 'SALES_DROP', 'grossSales', -40, 2000.10, 15000.99,
         'MEDIUM', 'اختبار', 'Test', 'اختبار', 'Test', NOW()),
        (${ids[1]}, 'CANCELLATION_SPIKE', 'cancellationRate', 25, 40.0, 10.0,
         'HIGH', 'اختبار', 'Test', 'اختبار', 'Test', NOW()),
        (${ids[2]}, 'SALES_DROP', 'grossSales', -40, 123.456, 10.0,
         'MEDIUM', 'اختبار', 'Test', 'اختبار', 'Test', NOW()),
        (${ids[3]}, 'ANOMALY_DETECTED', 'unknownMetric', 150, 0.30000000000000004, 0.1,
         'LOW', 'اختبار', 'Test', 'اختبار', 'Test', NOW()),
        (${ids[4]}, 'REFUND_SPIKE', 'refundRate', 15, 'Infinity'::float8, 5.0,
         'HIGH', 'اختبار', 'Test', 'اختبار', 'Test', NOW())
    `;

    const changed = await prisma.$queryRaw<Array<{ classified: bigint }>>`
      SELECT classify_legacy_analytics_alert_semantics() AS classified
    `;
    check(Number(changed[0].classified) === 4, 'only verified alertType/metric pairs were classified');
    const repeated = await prisma.$queryRaw<Array<{ classified: bigint }>>`
      SELECT classify_legacy_analytics_alert_semantics() AS classified
    `;
    check(Number(repeated[0].classified) === 0, 'historical classification is idempotent');

    const rows = await prisma.$queryRaw<Array<{
      id: string;
      observed_value: number;
      comparison_value: number | null;
      value_semantics: string;
      observed_yer_exact: string | null;
      comparison_yer_exact: string | null;
      observed_percentage_exact: string | null;
    }>>`
      SELECT "id", "observedValue" AS observed_value,
             "comparisonValue" AS comparison_value,
             "valueSemantics"::text AS value_semantics,
             "observedYERExact"::text AS observed_yer_exact,
             "comparisonYERExact"::text AS comparison_yer_exact,
             "observedPercentageExact"::text AS observed_percentage_exact
        FROM "AnalyticsAlert"
       WHERE "id" IN (${Prisma.join(ids)})
    `;
    const byId = new Map(rows.map((row) => [row.id, row]));
    check(byId.get(ids[0])?.value_semantics === 'YER', 'grossSales SALES_DROP classified as YER');
    check(byId.get(ids[0])?.observed_yer_exact === '2000.10', 'YER exact amount preserves two-decimal value');
    check(byId.get(ids[0])?.comparison_yer_exact === '15000.99', 'YER comparison value preserves two decimals');
    check(byId.get(ids[1])?.value_semantics === 'PERCENTAGE', 'cancellationRate classified as percentage');
    check(byId.get(ids[1])?.observed_percentage_exact === '40.00000000', 'percentage exact value is stored at declared scale');
    check(byId.get(ids[2])?.value_semantics === 'YER', 'known YER semantics retained even when exact conversion is unsafe');
    check(byId.get(ids[2])?.observed_yer_exact === null, 'excess-precision historical amount is not rounded into an exact field');
    check(byId.get(ids[2])?.observed_value === 123.456, 'original historical Float remains unchanged');
    check(byId.get(ids[3])?.value_semantics === 'UNKNOWN', 'unrecognized metric remains explicitly unknown');
    check(byId.get(ids[3])?.observed_yer_exact === null, 'ambiguous history receives no monetary interpretation');
    check(byId.get(ids[4])?.value_semantics === 'PERCENTAGE', 'verified percentage semantics survive a non-finite legacy value');
    check(byId.get(ids[4])?.observed_percentage_exact === null, 'non-finite historical value does not enter exact storage');
  } finally {
    await prisma.$executeRaw`DELETE FROM "AnalyticsAlert" WHERE "id" IN (${Prisma.join(ids)})`;
    await prisma.$disconnect();
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});

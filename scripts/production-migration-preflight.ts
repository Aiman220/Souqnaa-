import { PrismaClient } from '@prisma/client';

/**
 * Read-only Production / Staging Migration Preflight Verifier.
 * Strictly read-only (SELECT queries only). Reads SOUQNA_PREFLIGHT_DATABASE_URL or
 * DATABASE_URL and never falls back silently without printing target host/database.
 */
async function main() {
  const url = process.env.SOUQNA_PREFLIGHT_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) {
    throw new Error('SOUQNA_PREFLIGHT_DATABASE_URL or DATABASE_URL must be set');
  }
  const parsed = new URL(url);
  if (parsed.hostname.includes('render.com') && process.env.ALLOW_READONLY_PROD_PREFLIGHT !== '1') {
    throw new Error('Refusing Render host preflight without explicit ALLOW_READONLY_PROD_PREFLIGHT=1');
  }

  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    console.log(`Preflight Target: ${parsed.hostname}:${parsed.port || '5432'}/${parsed.pathname.replace('/', '')}`);

    const migTable: any[] = await prisma.$queryRawUnsafe(
      `SELECT to_regclass('public."_prisma_migrations"') IS NOT NULL AS exists`
    );
    const hasPrismaMigrations = Boolean(migTable[0]?.exists);
    let migrations: any[] = [];
    if (hasPrismaMigrations) {
      migrations = await prisma.$queryRawUnsafe(
        `SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY started_at DESC`
      );
    }

    const columns: any[] = await prisma.$queryRawUnsafe(`
      SELECT table_name, column_name, data_type, numeric_precision, numeric_scale
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('Order','SellerOrder','OrderItem','Payment','RefundRequest','WalletAccount','WalletLedgerEntry','SellerBalance','SellerOutstanding','Settlement','SettlementItem')
        AND (column_name IN ('subtotal','total','sellerPayout','amount','requestedAmount','approvedAmount','availableBalance','pendingBalance','netSettlementAmount','payableSettlementAmount') OR column_name LIKE '%_exact')
      ORDER BY table_name, column_name
    `);

    const triggers: any[] = await prisma.$queryRawUnsafe(`
      SELECT event_object_table AS table_name, trigger_name, event_manipulation, action_timing
      FROM information_schema.triggers
      WHERE trigger_schema = 'public'
        AND event_object_table IN ('Order','WalletAccount','WalletLedgerEntry','SellerBalance','RefundRequest','Settlement')
      ORDER BY event_object_table, trigger_name
    `);

    const currencies: any[] = await prisma.$queryRawUnsafe(`
      SELECT 'Order' AS entity, currency, COUNT(*)::int AS count FROM "Order" GROUP BY currency
      UNION ALL SELECT 'Payment', currency, COUNT(*)::int FROM "Payment" GROUP BY currency
      UNION ALL SELECT 'WalletAccount', currency, COUNT(*)::int FROM "WalletAccount" GROUP BY currency
      UNION ALL SELECT 'Settlement', currency, COUNT(*)::int FROM "Settlement" GROUP BY currency
    `);

    const anomalies: any[] = await prisma.$queryRawUnsafe(`
      SELECT
        (SELECT COUNT(*)::int FROM "Order" WHERE "total"::float8 = 'NaN'::float8 OR ABS("total"::numeric) >= 1e22 OR "total"::numeric <> ROUND("total"::numeric, 2)) AS order_total_bad,
        (SELECT COUNT(*)::int FROM "Payment" WHERE "amount"::float8 = 'NaN'::float8 OR ABS("amount"::numeric) >= 1e22 OR "amount"::numeric <> ROUND("amount"::numeric, 2)) AS payment_amount_bad,
        (SELECT COUNT(*)::int FROM "WalletAccount" WHERE "availableBalance"::float8 = 'NaN'::float8 OR ABS("availableBalance"::numeric) >= 1e22 OR "availableBalance"::numeric <> ROUND("availableBalance"::numeric, 2)) AS wallet_balance_bad,
        (SELECT COUNT(*)::int FROM "SellerBalance" WHERE "availableBalance"::float8 = 'NaN'::float8 OR ABS("availableBalance"::numeric) >= 1e22 OR "availableBalance"::numeric <> ROUND("availableBalance"::numeric, 2)) AS seller_balance_bad,
        (SELECT COUNT(*)::int FROM "RefundRequest" WHERE "requestedAmount"::float8 = 'NaN'::float8 OR ABS("requestedAmount"::numeric) >= 1e22 OR "requestedAmount"::numeric <> ROUND("requestedAmount"::numeric, 2)) AS refund_amount_bad,
        (SELECT COUNT(*)::int FROM "Settlement" WHERE "netSettlementAmount"::float8 = 'NaN'::float8 OR ABS("netSettlementAmount"::numeric) >= 1e22 OR "netSettlementAmount"::numeric <> ROUND("netSettlementAmount"::numeric, 2)) AS settlement_amount_bad
    `);

    const walletMismatches: any[] = await prisma.$queryRawUnsafe(`
      SELECT wa.id, wa."userId", wa."availableBalance"::text AS available_balance,
        COALESCE(SUM(CASE WHEN wle.direction = 'CREDIT' THEN wle.amount::numeric WHEN wle.direction = 'DEBIT' THEN -wle.amount::numeric ELSE 0 END), 0)::text AS ledger_net
      FROM "WalletAccount" wa
      LEFT JOIN "WalletLedgerEntry" wle ON wle."walletAccountId" = wa.id AND wle.status = 'COMPLETED'
      GROUP BY wa.id, wa."userId", wa."availableBalance"
      HAVING wa."availableBalance"::numeric < -0.01
          OR ABS(wa."availableBalance"::numeric - COALESCE(SUM(CASE WHEN wle.direction = 'CREDIT' THEN wle.amount::numeric WHEN wle.direction = 'DEBIT' THEN -wle.amount::numeric ELSE 0 END), 0)) > 0.01
    `);

    const dupSettlementItems: any[] = await prisma.$queryRawUnsafe(`
      SELECT "sellerOrderId", COUNT(*)::int AS count
      FROM "SettlementItem"
      WHERE "sellerOrderId" IS NOT NULL
      GROUP BY "sellerOrderId"
      HAVING COUNT(*) > 1
    `);

    const shadowColumnsCount = columns.filter((c) => String(c.column_name).endsWith('_exact')).length;
    console.log(
      JSON.stringify(
        {
          hasPrismaMigrations,
          migrationsCount: migrations.length,
          columnsInspected: columns.length,
          stage1ShadowColumnsPresent: shadowColumnsCount,
          triggersFound: triggers.length,
          currencies,
          anomalies: anomalies[0],
          walletLedgerMismatchCount: walletMismatches.length,
          duplicateSettlementItemCount: dupSettlementItems.length,
        },
        null,
        2
      )
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

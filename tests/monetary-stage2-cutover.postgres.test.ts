import { assertIsolatedPostgresTarget } from './test-postgres-target';
import * as fs from 'fs';
import * as path from 'path';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/database/prisma';
import { MoneyUtil } from '../src/utils/money.util';
import { serializeFinancialPayload } from '../src/utils/exact-money-response.util';

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inDollarBlock = false;
  let inSingleQuote = false;
  for (const line of sql.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!inDollarBlock && !inSingleQuote && (trimmed.startsWith('--') || trimmed.length === 0)) {
      continue;
    }
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const next = line[i + 1];
      if (!inDollarBlock && ch === "'" && !inSingleQuote) {
        inSingleQuote = true;
        current += ch;
      } else if (inSingleQuote && ch === "'") {
        if (next === "'") {
          current += "''";
          i++;
        } else {
          inSingleQuote = false;
          current += ch;
        }
      } else if (!inSingleQuote && ch === '$' && next === '$') {
        inDollarBlock = !inDollarBlock;
        current += '$$';
        i++;
      } else if (!inDollarBlock && !inSingleQuote && ch === ';') {
        const stmt = current.trim();
        if (stmt.length > 0) statements.push(stmt);
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.length > 0) current += '\n';
  }
  const tail = current.trim();
  if (tail.length > 0) statements.push(tail);
  return statements;
}

async function execSql(sql: string) {
  for (const stmt of splitSqlStatements(sql)) {
    await prisma.$executeRawUnsafe(stmt);
  }
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
  console.log(`  PASS: ${msg}`);
}

async function main() {
  await assertIsolatedPostgresTarget(prisma);

  const stage1Sql = fs.readFileSync(
    path.resolve(__dirname, '../prisma/migrations/20261201120000_monetary_precision_expand_stage/migration.sql'),
    'utf8'
  );
  const stage1Rollback = fs.readFileSync(
    path.resolve(__dirname, '../prisma/migrations/20261201120000_monetary_precision_expand_stage/rollback.sql'),
    'utf8'
  );
  const stage2Sql = fs.readFileSync(
    path.resolve(__dirname, '../prisma/migrations/20261201140000_monetary_precision_cutover_stage2/migration.sql'),
    'utf8'
  );
  const stage2Rollback = fs.readFileSync(
    path.resolve(__dirname, '../prisma/migrations/20261201140000_monetary_precision_cutover_stage2/rollback.sql'),
    'utf8'
  );

  // Clean slate first
  await execSql(stage2Rollback);
  await execSql(stage1Rollback);

  // Clean tables and insert sample exact financial row
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE "WalletLedgerEntry", "WalletAccount", "Order", "User" CASCADE;`
  );
  await prisma.$executeRawUnsafe(`
    INSERT INTO "User" (id, email, "passwordHash", "firstName", "lastName", "updatedAt")
    VALUES ('u-st2', 'st2@test.local', 'hash', 'Stage', 'Two', NOW());
  `);
  await prisma.$executeRawUnsafe(`
    INSERT INTO "Order" (id, "orderNumber", "userId", subtotal, "deliveryFee", "discountAmount", "taxAmount", total, "updatedAt")
    VALUES ('ord-st2', 'ORD-ST2', 'u-st2', 12500.25, 1500.50, 500.25, 0.00, 13500.50, NOW());
  `);
  await prisma.$executeRawUnsafe(`
    INSERT INTO "WalletAccount" (id, "userId", "availableBalance", "pendingBalance", "updatedAt")
    VALUES ('wa-st2', 'u-st2', 50000.75, 1000.25, NOW());
  `);

  // Step 1: Apply Stage 1 expand + backfill
  await execSql(stage1Sql);
  console.log('Applied Stage 1 expand migration cleanly.');

  // Step 2: Apply Stage 2 primary column cutover
  await execSql(stage2Sql);
  console.log('Applied Stage 2 cutover migration cleanly.');

  // Verify PostgreSQL primary columns are now NUMERIC(24,2) / NUMERIC(12,8)
  const colTypes: any[] = await prisma.$queryRawUnsafe(`
    SELECT table_name, column_name, data_type, numeric_precision, numeric_scale
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (
        (table_name = 'Order' AND column_name = 'total')
        OR (table_name = 'WalletAccount' AND column_name = 'availableBalance')
        OR (table_name = 'Seller' AND column_name = 'commissionRate')
      )
    ORDER BY table_name, column_name
  `);
  assert(colTypes.length === 3, 'Stage 2 inspected 3 primary columns');
  for (const col of colTypes) {
    assert(col.data_type === 'numeric', `${col.table_name}.${col.column_name} is numeric in PostgreSQL`);
  }
  const orderTotalCol = colTypes.find((c) => c.table_name === 'Order' && c.column_name === 'total');
  const rateCol = colTypes.find((c) => c.table_name === 'Seller' && c.column_name === 'commissionRate');
  assert(
    Number(orderTotalCol.numeric_precision) === 24 && Number(orderTotalCol.numeric_scale) === 2,
    'Order.total is NUMERIC(24,2)'
  );
  assert(
    Number(rateCol.numeric_precision) === 12 && Number(rateCol.numeric_scale) === 8,
    'Seller.commissionRate is NUMERIC(12,8)'
  );

  // Verify exact PostgreSQL arithmetic without binary float drift (0.10 + 0.20 = 0.30, large > 2^53 YER integer)
  await prisma.$executeRawUnsafe(`
    UPDATE "WalletAccount" SET "availableBalance" = "availableBalance" + 0.10 + 0.20 WHERE id = 'wa-st2';
  `);
  const afterAdd: any[] = await prisma.$queryRawUnsafe(`
    SELECT "availableBalance"::text AS bal, "availableBalance_exact"::text AS bal_exact
    FROM "WalletAccount" WHERE id = 'wa-st2'
  `);
  assert(afterAdd[0].bal === '50001.05', `Exact PG NUMERIC addition stored 50001.05 (got ${afterAdd[0].bal})`);
  assert(afterAdd[0].bal_exact === '50001.05', `Dual-write trigger synced shadow column to 50001.05`);

  // Verify large 18-digit YER value beyond IEEE-754 MAX_SAFE_INTEGER precision preserves 2dp exactly
  await prisma.$executeRawUnsafe(`
    UPDATE "Order" SET total = 9007199254740993.25::numeric(24,2) WHERE id = 'ord-st2';
  `);
  const bigOrder: any[] = await prisma.$queryRawUnsafe(`
    SELECT total::text AS total_txt, "total_exact"::text AS exact_txt FROM "Order" WHERE id = 'ord-st2'
  `);
  assert(
    bigOrder[0].total_txt === '9007199254740993.25',
    `NUMERIC(24,2) preserves 18-digit YER without float rounding (${bigOrder[0].total_txt})`
  );

  let unsafeRollbackRejected = false;
  try {
    await execSql(stage2Rollback);
  } catch (error: any) {
    unsafeRollbackRejected = String(error?.message || '').includes('MONEY_ROLLBACK_PRECISION_LOSS');
  }
  assert(
    unsafeRollbackRejected,
    'Stage 2 rollback rejects a NUMERIC value that would lose precision when cast to DOUBLE PRECISION'
  );
  const precisionAfterRejectedRollback: any[] = await prisma.$queryRawUnsafe(`
    SELECT data_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Order' AND column_name = 'total'
  `);
  assert(
    precisionAfterRejectedRollback[0].data_type === 'numeric',
    'Rejected precision-losing rollback leaves the primary column NUMERIC'
  );

  // Verify Stage 2 MoneyUtil (Node Prisma.Decimal) + backward/forward API serialization
  assert(MoneyUtil.add('0.10', '0.20') === 0.3, 'MoneyUtil.add avoids binary float drift');
  assert(MoneyUtil.subtract('1000.00', '0.01') === 999.99, 'MoneyUtil.subtract exact');

  const samplePayload = {
    orderTotal: new Prisma.Decimal('12500.50'),
    commissionRate: new Prisma.Decimal('0.10'),
    nested: { amount: new Prisma.Decimal('0.30') },
  };
  const legacySerialized: any = serializeFinancialPayload(samplePayload, { preferExactStrings: false });
  assert(legacySerialized.orderTotal === 12500.5, 'Legacy serialization preserves JSON number');
  assert(legacySerialized.orderTotal_exact === '12500.50', 'Legacy serialization attaches _exact string');
  assert(legacySerialized.nested.amount_exact === '0.30', 'Nested objects attach _exact strings');

  const strictSerialized: any = serializeFinancialPayload(samplePayload, { preferExactStrings: true });
  assert(strictSerialized.orderTotal === '12500.50', 'Exact string mode serializes primary field as decimal string');
  assert(strictSerialized.commissionRate === '0.1', 'Rate string preserves clean rate representation');

  // Step 3: Verify clean Rollback of Stage 2 + Stage 1 leaves clean DOUBLE PRECISION schema intact
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE "WalletLedgerEntry", "WalletAccount", "Order", "User" CASCADE;`);
  await execSql(stage2Rollback);
  await execSql(stage1Rollback);

  const rolledBack: any[] = await prisma.$queryRawUnsafe(`
    SELECT data_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Order' AND column_name = 'total'
  `);
  assert(rolledBack[0].data_type === 'double precision', 'Stage 2 rollback cleanly restores DOUBLE PRECISION');

  console.log('\nALL STAGE 2 CUTOVER & ROLLBACK VERIFICATIONS PASSED.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

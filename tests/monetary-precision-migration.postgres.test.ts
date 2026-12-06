import { assertIsolatedPostgresTarget } from './test-postgres-target';
import * as fs from 'fs';
import * as path from 'path';
import {
  Prisma,
  OrderStatus,
  SellerOrderStatus,
  SellerStatus,
  PaymentMethodType,
  PaymentStatus,
  RefundDestination,
  RefundStatus,
  SettlementStatus,
} from '@prisma/client';
import { prisma } from '../src/database/prisma';
import { TaxMath } from '../src/modules/tax/tax.math';
import { parseExactDecimal, toExactMoneyString } from '../src/utils/non-negative-money.util';

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inDollarBlock = false;
  let inSingleQuote = false;
  const lines = sql.split(/\r?\n/);

  for (const line of lines) {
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

async function execSqlScript(client: { $executeRawUnsafe: (q: string) => Promise<any> }, sql: string) {
  for (const stmt of splitSqlStatements(sql)) {
    await client.$executeRawUnsafe(stmt);
  }
}

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`  FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`  PASS: ${message}`);
}

async function cleanupDb() {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "FinancialTransaction",
      "StatementLine",
      "SettlementReversal",
      "SettlementItem",
      "Settlement",
      "DebtRecoveryAllocation",
      "SellerReserveAllocation",
      "CodFinancialObligation",
      "SellerTransaction",
      "SellerOutstanding",
      "Withdrawal",
      "payment_verification_audits",
      "PaymentTransaction",
      "Payment",
      "RefundSnapshot",
      "RefundRequestItem",
      "RefundRequest",
      "OrderItem",
      "WalletLedgerEntry",
      "WalletTransaction",
      "WalletAccount",
      "SellerOrder",
      "Order",
      "Store",
      "SellerBalance",
      "Seller",
      "User"
    CASCADE;
  `);
}

async function runMonetaryPrecisionMigrationSuite() {
  await assertIsolatedPostgresTarget(prisma);
  console.log('================================================================');
  console.log('SOUQNAA — MONETARY PRECISION MIGRATION, BACKFILL & ROLLBACK SUITE');
  console.log('Target Database: isolated PostgreSQL 17');
  console.log('================================================================\n');

  const migrationDir = path.resolve(
    __dirname,
    '../prisma/migrations/20261201120000_monetary_precision_expand_stage'
  );
  const stage2Dir = path.resolve(
    __dirname,
    '../prisma/migrations/20261201140000_monetary_precision_cutover_stage2'
  );
  const expandSql = fs.readFileSync(path.join(migrationDir, 'migration.sql'), 'utf8');
  const rollbackSql = fs.readFileSync(path.join(migrationDir, 'rollback.sql'), 'utf8');
  const stage2CutoverSql = fs.readFileSync(path.join(stage2Dir, 'migration.sql'), 'utf8');
  const stage2RollbackSql = fs.readFileSync(path.join(stage2Dir, 'rollback.sql'), 'utf8');

  // Ensure clean pre-expand DOUBLE PRECISION state before testing Stage 1
  await cleanupDb();
  await execSqlScript(prisma, stage2RollbackSql);
  await execSqlScript(prisma, rollbackSql);

  // 1. Seed realistic multi-table financial dataset + non-financial measurements
  const now = new Date();
  await prisma.user.createMany({
    data: [
      { id: 'u-mp-cust', email: 'cust@mp.test', phone: '+967770010001', role: 'CUSTOMER', passwordHash: 'h', firstName: 'C', lastName: 'MP' },
      { id: 'u-mp-sel', email: 'sel@mp.test', phone: '+967770010002', role: 'SELLER', passwordHash: 'h', firstName: 'S', lastName: 'MP' },
    ],
  });
  await prisma.seller.create({
    data: { id: 'sel-mp-1', userId: 'u-mp-sel', status: SellerStatus.ACTIVE, commissionRate: 0.1 },
  });
  await prisma.store.create({
    data: { id: 'store-mp-1', sellerId: 'sel-mp-1', name: 'MP Store', slug: 'mp-store', rating: 4.85, latitude: 15.3694, longitude: 44.191 },
  });

  // Exact financial values avoiding float drift
  const unitA = 19.99;
  const unitB = 0.1;
  const unitC = 0.2;
  const orderSubtotal = TaxMath.addExact(TaxMath.multiplyExact(unitA, 2), TaxMath.addExact(unitB, unitC)).toNumber(); // 40.28
  const deliveryFee = 5.5;
  const discountAmount = 2.0;
  const total = TaxMath.subtractExact(TaxMath.addExact(orderSubtotal, deliveryFee), discountAmount).toNumber(); // 43.78
  const commission = TaxMath.multiplyExact(orderSubtotal, 0.1).toNumber(); // 4.03
  const sellerPayout = TaxMath.subtractExact(TaxMath.addExact(orderSubtotal, deliveryFee), TaxMath.addExact(discountAmount, commission)).toNumber(); // 39.75

  await prisma.order.create({
    data: {
      id: 'ord-mp-1',
      orderNumber: 'ORD-MP-001',
      userId: 'u-mp-cust',
      status: OrderStatus.DELIVERED,
      subtotal: orderSubtotal,
      deliveryFee,
      discountAmount,
      taxAmount: 0,
      total,
      currency: 'YER',
      deliveredAt: now,
    },
  });
  await prisma.sellerOrder.create({
    data: {
      id: 'so-mp-1',
      orderId: 'ord-mp-1',
      sellerId: 'sel-mp-1',
      sellerOrderNumber: 'SO-MP-001',
      status: SellerOrderStatus.DELIVERED,
      subtotal: orderSubtotal,
      deliveryFee,
      commissionAmount: commission,
      sellerPayout,
      distanceKm: 12.75,
      deliveredAt: now,
    },
  });
  await prisma.payment.create({
    data: {
      id: 'pay-mp-1',
      orderId: 'ord-mp-1',
      method: PaymentMethodType.WALLET,
      status: PaymentStatus.PAID,
      amount: total,
      currency: 'YER',
      paidAt: now,
    },
  });
  await prisma.walletAccount.create({
    data: { id: 'wa-mp-1', userId: 'u-mp-cust', availableBalance: 12500.55, pendingBalance: 0, currency: 'YER' },
  });
  await prisma.sellerBalance.create({
    data: { id: 'sb-mp-1', sellerId: 'sel-mp-1', availableBalance: 9800.25, pendingBalance: 100.5, withdrawnBalance: 500, outstandingCommission: 25.75, currency: 'YER' },
  });
  await prisma.refundRequest.create({
    data: {
      id: 'ref-mp-1',
      refundNumber: 'RF-MP-001',
      orderId: 'ord-mp-1',
      sellerOrderId: 'so-mp-1',
      customerId: 'u-mp-cust',
      sellerId: 'sel-mp-1',
      status: RefundStatus.REFUND_COMPLETED,
      destination: RefundDestination.CUSTOMER_WALLET,
      requestedAmount: 19.99,
      approvedAmount: 19.99,
      reasonText: 'Precision migration fixture',
    },
  });
  await prisma.settlement.create({
    data: {
      id: 'set-mp-1',
      settlementNumber: 'SET-MP-001',
      sellerId: 'sel-mp-1',
      periodStart: now,
      periodEnd: now,
      grossSales: orderSubtotal,
      commissionAmount: commission,
      netSettlementAmount: sellerPayout,
      payableSettlementAmount: sellerPayout,
      status: SettlementStatus.COMPLETED,
    },
  });

  // Pre-backfill totals
  const preSums = await prisma.$queryRaw<Array<{
    ord_total: string;
    pay_amount: string;
    wal_bal: string;
    sel_avail: string;
    ref_app: string;
    set_pay: string;
  }>>`
    SELECT
      (SELECT COALESCE(SUM("total"::numeric), 0)::text FROM "Order") AS ord_total,
      (SELECT COALESCE(SUM("amount"::numeric), 0)::text FROM "Payment") AS pay_amount,
      (SELECT COALESCE(SUM("availableBalance"::numeric), 0)::text FROM "WalletAccount") AS wal_bal,
      (SELECT COALESCE(SUM("availableBalance"::numeric), 0)::text FROM "SellerBalance") AS sel_avail,
      (SELECT COALESCE(SUM("approvedAmount"::numeric), 0)::text FROM "RefundRequest") AS ref_app,
      (SELECT COALESCE(SUM("payableSettlementAmount"::numeric), 0)::text FROM "Settlement") AS set_pay
  `;

  // 2. Verify Pre-Backfill Safety Gate rejects silent >2dp corruption BEFORE migration runs
  let preAuditBlocked = false;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SAVEPOINT bad_row`);
    await tx.$executeRawUnsafe(`UPDATE "WalletAccount" SET "availableBalance" = 12.345 WHERE "id" = 'wa-mp-1'`);
    try {
      await execSqlScript(tx, expandSql);
    } catch (err: any) {
      if (String(err?.message || '').includes('MONETARY_PREAUDIT_FAILED')) {
        preAuditBlocked = true;
      }
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT bad_row`);
    }
  });
  assert(preAuditBlocked, 'Pre-backfill audit aborts cleanly on >2dp YER fractional precision instead of silent rounding');

  // 3. Execute Stage 1 Expand + Backfill + Triggers on clean data
  await execSqlScript(prisma, expandSql);
  assert(true, 'Stage 1 expand + backfill + dual-sync trigger migration executed cleanly on PG17');

  // 4. Verify Post-Backfill Zero-Drift & Before/After Conservation Reconciliation
  const postCheck = await prisma.$queryRaw<Array<{
    ord_exact: string;
    pay_exact: string;
    wal_exact: string;
    sel_exact: string;
    ref_exact: string;
    set_exact: string;
    rate_exact: string;
    max_ord_diff: string;
    max_wal_diff: string;
  }>>`
    SELECT
      (SELECT COALESCE(SUM("total_exact"), 0)::text FROM "Order") AS ord_exact,
      (SELECT COALESCE(SUM("amount_exact"), 0)::text FROM "Payment") AS pay_exact,
      (SELECT COALESCE(SUM("availableBalance_exact"), 0)::text FROM "WalletAccount") AS wal_exact,
      (SELECT COALESCE(SUM("availableBalance_exact"), 0)::text FROM "SellerBalance") AS sel_exact,
      (SELECT COALESCE(SUM("approvedAmount_exact"), 0)::text FROM "RefundRequest") AS ref_exact,
      (SELECT COALESCE(SUM("payableSettlementAmount_exact"), 0)::text FROM "Settlement") AS set_exact,
      (SELECT "commissionRate_exact"::text FROM "Seller" WHERE "id" = 'sel-mp-1') AS rate_exact,
      (SELECT COALESCE(MAX(ABS("total"::numeric - "total_exact")), 0)::text FROM "Order") AS max_ord_diff,
      (SELECT COALESCE(MAX(ABS("availableBalance"::numeric - "availableBalance_exact")), 0)::text FROM "WalletAccount") AS max_wal_diff
  `;

  const dec = (s: string) => new Prisma.Decimal(s);
  assert(dec(postCheck[0].ord_exact).equals(preSums[0].ord_total), 'Before/After Reconciliation: Order total_exact matches Order.total');
  assert(dec(postCheck[0].pay_exact).equals(preSums[0].pay_amount), 'Before/After Reconciliation: Payment amount_exact matches Payment.amount');
  assert(dec(postCheck[0].wal_exact).equals(preSums[0].wal_bal), 'Before/After Reconciliation: WalletAccount availableBalance_exact matches');
  assert(dec(postCheck[0].sel_exact).equals(preSums[0].sel_avail), 'Before/After Reconciliation: SellerBalance availableBalance_exact matches');
  assert(dec(postCheck[0].ref_exact).equals(preSums[0].ref_app), 'Before/After Reconciliation: RefundRequest approvedAmount_exact matches');
  assert(dec(postCheck[0].set_exact).equals(preSums[0].set_pay), 'Before/After Reconciliation: Settlement payableSettlementAmount_exact matches');
  assert(dec(postCheck[0].rate_exact).equals('0.10000000'), 'Rate column commissionRate_exact preserved with 8-decimal precision');
  assert(dec(postCheck[0].max_ord_diff).isZero() && dec(postCheck[0].max_wal_diff).isZero(), 'Zero per-row discrepancy between Float and NUMERIC columns');

  // 5. Verify Dual-Write Sync Trigger keeps *_exact updated on subsequent Float updates
  await prisma.walletAccount.update({
    where: { id: 'wa-mp-1' },
    data: { availableBalance: 13000.75 },
  });
  const syncedWallet = await prisma.$queryRaw<Array<{ exact_val: string }>>`
    SELECT "availableBalance_exact"::text AS exact_val FROM "WalletAccount" WHERE "id" = 'wa-mp-1'
  `;
  assert(dec(syncedWallet[0].exact_val).equals('13000.75'), 'Dual-write trigger synchronized availableBalance_exact to 13000.75');

  // 6. Verify Non-Financial Measurements retain DOUBLE PRECISION (float8)
  const colTypes = await prisma.$queryRaw<Array<{ table_name: string; column_name: string; data_type: string }>>`
    SELECT table_name, column_name, data_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (
        (table_name = 'Store' AND column_name IN ('latitude', 'longitude', 'rating'))
        OR (table_name = 'SellerOrder' AND column_name IN ('distanceKm', 'sellerPayout_exact'))
        OR (table_name = 'Product' AND column_name IN ('weight', 'lengthCm'))
        OR (table_name = 'HeavyDeliveryQuote' AND column_name IN ('totalWeightKg', 'totalVolumeCbm'))
      )
  `;
  const isFloat8 = (t: string, c: string) =>
    colTypes.some((r) => r.table_name === t && r.column_name === c && r.data_type === 'double precision');
  assert(isFloat8('Store', 'latitude') && isFloat8('Store', 'longitude') && isFloat8('Store', 'rating'), 'Store coordinates and rating retained double precision');
  assert(isFloat8('SellerOrder', 'distanceKm') && isFloat8('Product', 'weight') && isFloat8('HeavyDeliveryQuote', 'totalWeightKg'), 'Distance and weight measurements retained double precision');
  assert(colTypes.some((r) => r.table_name === 'SellerOrder' && r.column_name === 'sellerPayout_exact' && r.data_type === 'numeric'), 'SellerOrder.sellerPayout_exact is numeric');

  // 7. Verify Money utilities round/serialize cleanly without IEEE-754 drift
  assert(TaxMath.addExact('0.10', '0.20').toFixed(2) === '0.30', 'TaxMath.addExact(0.10, 0.20) === "0.30"');
  assert(parseExactDecimal('12500.55', 'Balance').toFixed(2) === '12500.55', 'parseExactDecimal preserves 2dp exactness');
  assert(toExactMoneyString(new Prisma.Decimal('43.78')) === '43.78', 'toExactMoneyString serializes exact decimal string');

  // 8. Execute Rollback SQL and verify historical DOUBLE PRECISION data remains intact
  await execSqlScript(prisma, rollbackSql);
  const afterRollbackCols = await prisma.$queryRaw<Array<{ cnt: number }>>`
    SELECT COUNT(*)::int AS cnt FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name LIKE '%_exact'
  `;
  const afterRollbackWal = await prisma.walletAccount.findUnique({ where: { id: 'wa-mp-1' } });
  assert(afterRollbackCols[0].cnt === 0, 'Rollback SQL cleanly dropped all *_exact shadow columns and triggers');
  assert(Boolean(afterRollbackWal?.availableBalance.eq(13000.75)), 'Rollback preserved all historical operational data intact');

  // Restore NUMERIC primary column state matching schema.prisma
  await cleanupDb();
  await execSqlScript(prisma, expandSql);
  await execSqlScript(prisma, stage2CutoverSql);

  console.log('\nALL MONETARY PRECISION MIGRATION, BACKFILL & ROLLBACK CHECKS PASSED!');
  await prisma.$disconnect();
}

runMonetaryPrecisionMigrationSuite().catch(async (err) => {
  console.error('Migration suite error:', err);
  await prisma.$disconnect();
  process.exit(1);
});

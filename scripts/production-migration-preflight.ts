import fs from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';

export interface InventoryFieldSpec {
  modelField: string;
  tableName: string;
  columnName: string;
  classification: 'MONETARY_24_2' | 'RATE_12_8' | 'MIXED_OR_PER_UNIT_24_8' | 'PRESERVED_FLOAT';
  targetPrismaType: string;
  targetPgType: string;
  targetPrecision: number | null;
  targetScale: number | null;
  shadowColumn: string | null;
  migrationStage: string;
}

export function loadFieldInventory(): InventoryFieldSpec[] {
  const candidates = [
    path.resolve(__dirname, '../../docs/security/STAGE2_MONETARY_FIELD_INVENTORY.md'),
    path.resolve(process.cwd(), 'docs/security/STAGE2_MONETARY_FIELD_INVENTORY.md'),
    path.resolve(process.cwd(), '../docs/security/STAGE2_MONETARY_FIELD_INVENTORY.md'),
  ];
  const invPath = candidates.find((p) => fs.existsSync(p));
  if (!invPath) {
    throw new Error('Could not locate docs/security/STAGE2_MONETARY_FIELD_INVENTORY.md');
  }
  const lines = fs.readFileSync(invPath, 'utf8').split(/\r?\n/);
  const specs: InventoryFieldSpec[] = [];
  for (const line of lines) {
    if (!line.startsWith('| `')) continue;
    const cols = line.split('|').slice(1, -1).map((c) => c.trim().replace(/^`|`$/g, ''));
    if (cols.length < 7) continue;
    const [modelField, tableName, classificationRaw, targetPrismaType, targetPgType, shadowRaw, migrationStage] = cols;
    const dotIdx = modelField.indexOf('.');
    const columnName = dotIdx >= 0 ? modelField.slice(dotIdx + 1) : modelField;
    let targetPrecision: number | null = null;
    let targetScale: number | null = null;
    const m = /^NUMERIC\((\d+),(\d+)\)$/i.exec(targetPgType);
    if (m) {
      targetPrecision = Number(m[1]);
      targetScale = Number(m[2]);
    }
    specs.push({
      modelField,
      tableName,
      columnName,
      classification: classificationRaw as InventoryFieldSpec['classification'],
      targetPrismaType,
      targetPgType,
      targetPrecision,
      targetScale,
      shadowColumn: shadowRaw && shadowRaw !== '—' ? shadowRaw : null,
      migrationStage,
    });
  }
  if (specs.length !== 432) {
    throw new Error(`Expected 432 field inventory specs, parsed ${specs.length}`);
  }
  return specs;
}

function qIdent(id: string): string {
  return `"${id.replace(/"/g, '""')}"`;
}

export async function runFullPreflightAudit(url: string) {
  const parsed = new URL(url);
  if (parsed.hostname.includes('render.com') && process.env.ALLOW_READONLY_PROD_PREFLIGHT !== '1') {
    throw new Error('Refusing Render host preflight without explicit ALLOW_READONLY_PROD_PREFLIGHT=1');
  }

  const inventory = loadFieldInventory();
  const decimalSpecs = inventory.filter((f) => f.classification !== 'PRESERVED_FLOAT');
  const floatSpecs = inventory.filter((f) => f.classification === 'PRESERVED_FLOAT');
  const shadowSpecs = decimalSpecs.filter((f) => f.shadowColumn !== null);
  const remainderSpecs = decimalSpecs.filter((f) => f.shadowColumn === null);

  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    console.log(`Preflight Target: ${parsed.hostname}:${parsed.port || '5432'}/${parsed.pathname.replace('/', '')}`);

    const migTable: any[] = await prisma.$queryRawUnsafe(
      `SELECT to_regclass('public."_prisma_migrations"') IS NOT NULL AS exists`
    );
    const hasPrismaMigrations = Boolean(migTable[0]?.exists);
    let migrations: Array<{
      migration_name: string;
      finished_at: Date | null;
      rolled_back_at: Date | null;
      applied_steps_count: number;
    }> = [];
    if (hasPrismaMigrations) {
      migrations = await prisma.$queryRawUnsafe(
        `SELECT migration_name, finished_at, rolled_back_at, applied_steps_count::int AS applied_steps_count FROM "_prisma_migrations" ORDER BY started_at ASC`
      );
    }

    const pgColsRaw: Array<{
      table_name: string;
      column_name: string;
      data_type: string;
      numeric_precision: number | null;
      numeric_scale: number | null;
      is_nullable: string;
    }> = await prisma.$queryRawUnsafe(`
      SELECT table_name, column_name, data_type, numeric_precision::int AS numeric_precision, numeric_scale::int AS numeric_scale, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public'
    `);
    const colMap = new Map(pgColsRaw.map((c) => [`${c.table_name}.${c.column_name}`, c]));

    const decimalResults = decimalSpecs.map((spec) => {
      const col = colMap.get(`${spec.tableName}.${spec.columnName}`);
      const shadowCol = spec.shadowColumn ? colMap.get(`${spec.tableName}.${spec.shadowColumn}`) : undefined;
      const isTargetNumeric = Boolean(
        col &&
          col.data_type === 'numeric' &&
          col.numeric_precision === spec.targetPrecision &&
          col.numeric_scale === spec.targetScale
      );
      const isPreCutoverFloat = Boolean(col && col.data_type === 'double precision');
      const shadowPresent = spec.shadowColumn
        ? Boolean(
            shadowCol &&
              shadowCol.data_type === 'numeric' &&
              shadowCol.numeric_precision === spec.targetPrecision &&
              shadowCol.numeric_scale === spec.targetScale
          )
        : null;
      return {
        ...spec,
        actualDataType: col?.data_type ?? 'MISSING',
        actualPrecision: col?.numeric_precision ?? null,
        actualScale: col?.numeric_scale ?? null,
        isTargetNumeric,
        isPreCutoverFloat,
        shadowActualType: shadowCol ? `${shadowCol.data_type}(${shadowCol.numeric_precision},${shadowCol.numeric_scale})` : spec.shadowColumn ? 'MISSING' : null,
        shadowMatchesTarget: shadowPresent,
      };
    });

    const floatResults = floatSpecs.map((spec) => {
      const col = colMap.get(`${spec.tableName}.${spec.columnName}`);
      return {
        ...spec,
        actualDataType: col?.data_type ?? 'MISSING',
        isPreservedDoublePrecision: Boolean(col && col.data_type === 'double precision'),
      };
    });

    const triggers: Array<{
      table_name: string;
      trigger_name: string;
      event_manipulation: string;
      action_timing: string;
    }> = await prisma.$queryRawUnsafe(`
      SELECT event_object_table AS table_name, trigger_name, event_manipulation, action_timing
      FROM information_schema.triggers
      WHERE trigger_schema = 'public'
      ORDER BY event_object_table, trigger_name
    `);

    // Check Stage 1 shadow parity across ALL 67 shadow-mapped columns where shadow column exists
    const shadowDriftFindings: Array<{ tableName: string; columnName: string; shadowColumn: string; driftRows: number }> = [];
    for (const r of decimalResults) {
      if (!r.shadowColumn || r.shadowActualType === 'MISSING' || r.actualDataType === 'MISSING') continue;
      const t = qIdent(r.tableName);
      const c = qIdent(r.columnName);
      const s = qIdent(r.shadowColumn);
      const p = r.targetPrecision!;
      const sc = r.targetScale!;
      const rows: Array<{ bad: number }> = await prisma.$queryRawUnsafe(`
        SELECT COUNT(*)::int AS bad
        FROM ${t}
        WHERE (${c} IS NULL AND ${s} IS NOT NULL)
           OR (${c} IS NOT NULL AND (${s} IS NULL OR ${c}::numeric::numeric(${p},${sc}) IS DISTINCT FROM ${s}))
      `);
      if ((rows[0]?.bad ?? 0) > 0) {
        shadowDriftFindings.push({
          tableName: r.tableName,
          columnName: r.columnName,
          shadowColumn: r.shadowColumn,
          driftRows: rows[0].bad,
        });
      }
    }

    // Check data anomalies across ALL 316 Decimal candidate columns (NaN/Inf, overflow, and >2dp fractional YER for MONETARY_24_2)
    const anomalyFindings: Array<{
      tableName: string;
      columnName: string;
      classification: string;
      badRows: number;
      fractionalOver2dpRows: number;
      nonFiniteOrOverflowRows: number;
      sampleValues: string[];
    }> = [];
    for (const spec of decimalSpecs) {
      const col = colMap.get(`${spec.tableName}.${spec.columnName}`);
      if (!col) continue;
      const t = qIdent(spec.tableName);
      const c = qIdent(spec.columnName);
      const maxAbs =
        spec.targetPrecision === 12 ? '1e4' : spec.targetScale === 8 ? '1e16' : '1e22';
      const nonFiniteExpr =
        col.data_type === 'double precision'
          ? `(${c} = 'NaN'::float8 OR ${c} = 'Infinity'::float8 OR ${c} = '-Infinity'::float8 OR ABS(${c}) >= ${maxAbs})`
          : `(ABS(${c}::numeric) >= ${maxAbs})`;
      const fracExpr =
        spec.classification === 'MONETARY_24_2'
          ? `(${c}::numeric <> ROUND(${c}::numeric, 2))`
          : spec.targetScale === 8
          ? `(${c}::numeric <> ROUND(${c}::numeric, 8))`
          : `FALSE`;

      const res: Array<{ non_finite_or_overflow: number; over_2dp: number; total_bad: number }> =
        await prisma.$queryRawUnsafe(`
          SELECT
            COUNT(*) FILTER (WHERE ${c} IS NOT NULL AND ${nonFiniteExpr})::int AS non_finite_or_overflow,
            COUNT(*) FILTER (WHERE ${c} IS NOT NULL AND ${fracExpr})::int AS over_2dp,
            COUNT(*) FILTER (WHERE ${c} IS NOT NULL AND (${nonFiniteExpr} OR ${fracExpr}))::int AS total_bad
          FROM ${t}
        `);
      const row = res[0];
      if ((row?.total_bad ?? 0) > 0) {
        const samples: Array<{ val: string }> = await prisma.$queryRawUnsafe(`
          SELECT ${c}::text AS val
          FROM ${t}
          WHERE ${c} IS NOT NULL AND (${nonFiniteExpr} OR ${fracExpr})
          LIMIT 5
        `);
        anomalyFindings.push({
          tableName: spec.tableName,
          columnName: spec.columnName,
          classification: spec.classification,
          badRows: row.total_bad,
          fractionalOver2dpRows: row.over_2dp,
          nonFiniteOrOverflowRows: row.non_finite_or_overflow,
          sampleValues: samples.map((s) => s.val),
        });
      }
    }

    const currencies: any[] = await prisma.$queryRawUnsafe(`
      SELECT 'Order' AS entity, currency, COUNT(*)::int AS count FROM "Order" GROUP BY currency
      UNION ALL SELECT 'Payment', currency, COUNT(*)::int FROM "Payment" GROUP BY currency
      UNION ALL SELECT 'WalletAccount', currency, COUNT(*)::int FROM "WalletAccount" GROUP BY currency
      UNION ALL SELECT 'Settlement', currency, COUNT(*)::int FROM "Settlement" GROUP BY currency
      UNION ALL SELECT 'SellerBalance', currency, COUNT(*)::int FROM "SellerBalance" GROUP BY currency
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

    const negativeSellerBalances: any[] = await prisma.$queryRawUnsafe(`
      SELECT id, "sellerId", "availableBalance"::text AS available_balance, "pendingBalance"::text AS pending_balance, "withdrawnBalance"::text AS withdrawn_balance, "outstandingCommission"::text AS outstanding_commission
      FROM "SellerBalance"
      WHERE "availableBalance"::numeric < 0 OR "pendingBalance"::numeric < 0 OR "withdrawnBalance"::numeric < 0 OR "outstandingCommission"::numeric < 0
    `);

    const dupSettlementItems: any[] = await prisma.$queryRawUnsafe(`
      SELECT "sellerOrderId", COUNT(*)::int AS count
      FROM "SettlementItem"
      WHERE "sellerOrderId" IS NOT NULL
      GROUP BY "sellerOrderId"
      HAVING COUNT(*) > 1
    `);

    const missingDecimalCols = decimalResults.filter((r) => r.actualDataType === 'MISSING');
    const missingFloatCols = floatResults.filter((r) => r.actualDataType === 'MISSING');
    const decimalMatchedTargetCount = decimalResults.filter((r) => r.isTargetNumeric).length;
    const decimalPreCutoverFloatCount = decimalResults.filter((r) => r.isPreCutoverFloat).length;
    const floatPreservedCount = floatResults.filter((r) => r.isPreservedDoublePrecision).length;
    const shadowsPresentCount = decimalResults.filter((r) => r.shadowMatchesTarget === true).length;

    const summary = {
      inventoryCounts: {
        totalFields: inventory.length,
        decimalTotal: decimalSpecs.length,
        monetary_24_2: decimalSpecs.filter((f) => f.classification === 'MONETARY_24_2').length,
        rate_12_8: decimalSpecs.filter((f) => f.classification === 'RATE_12_8').length,
        mixedOrPerUnit_24_8: decimalSpecs.filter((f) => f.classification === 'MIXED_OR_PER_UNIT_24_8').length,
        preservedFloat: floatSpecs.length,
        shadowMapped_stage2A: shadowSpecs.length,
        remainder_stage2B: remainderSpecs.length,
      },
      databaseSchemaInspection: {
        columnsInspected: decimalResults.length + floatResults.length,
        decimalFieldsMatchedTargetNumeric: decimalMatchedTargetCount,
        decimalFieldsStillDoublePrecision: decimalPreCutoverFloatCount,
        decimalFieldsMissing: missingDecimalCols.length,
        shadowMappedConverted: decimalResults.filter((r) => r.shadowColumn !== null && r.isTargetNumeric).length,
        shadowMappedStillFloat: decimalResults.filter((r) => r.shadowColumn !== null && r.isPreCutoverFloat).length,
        remainderConverted: decimalResults.filter((r) => r.shadowColumn === null && r.isTargetNumeric).length,
        remainderStillFloat: decimalResults.filter((r) => r.shadowColumn === null && r.isPreCutoverFloat).length,
        preservedFloatMatchedDoublePrecision: floatPreservedCount,
        preservedFloatMissing: missingFloatCols.length,
        stage1ShadowColumnsPresentAndTyped: shadowsPresentCount,
        stage1ShadowParityDriftColumns: shadowDriftFindings.length,
        triggersTotal: triggers.length,
        stage1DualWriteTriggersFound: triggers
          .filter((t) =>
            ['trg_sync_order_monetary_exact', 'trg_sync_wallet_account_exact', 'trg_sync_seller_balance_exact'].includes(
              t.trigger_name
            )
          )
          .map((t) => `${t.table_name}.${t.trigger_name}`),
      },
      migrations: {
        hasPrismaMigrations,
        appliedCount: migrations.filter((m) => m.finished_at && !m.rolled_back_at).length,
        rows: migrations.map((m) => ({
          migration_name: m.migration_name,
          finished_at: m.finished_at ? new Date(m.finished_at).toISOString() : null,
          rolled_back_at: m.rolled_back_at ? new Date(m.rolled_back_at).toISOString() : null,
          applied_steps_count: m.applied_steps_count,
        })),
      },
      currencies,
      anomalies: {
        columnsWithAnomalies: anomalyFindings.length,
        findings: anomalyFindings,
      },
      shadowDriftFindings,
      walletLedgerMismatchCount: walletMismatches.length,
      walletMismatches,
      negativeSellerBalanceCount: negativeSellerBalances.length,
      duplicateSettlementItemCount: dupSettlementItems.length,
      missingDecimalColumns: missingDecimalCols.map((c) => `${c.tableName}.${c.columnName}`),
      missingFloatColumns: missingFloatCols.map((c) => `${c.tableName}.${c.columnName}`),
      decimalResults,
      floatResults,
    };

    return summary;
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  const url = process.env.SOUQNA_PREFLIGHT_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) {
    throw new Error('SOUQNA_PREFLIGHT_DATABASE_URL or DATABASE_URL must be set');
  }
  const writeReportArg = process.argv.find((a) => a.startsWith('--write-report='));
  const strictCutover = process.argv.includes('--require-stage2-complete');
  const report = await runFullPreflightAudit(url);

  const printable = { ...report, decimalResults: undefined, floatResults: undefined };
  console.log(JSON.stringify(printable, null, 2));

  if (writeReportArg) {
    const outPath = writeReportArg.slice('--write-report='.length);
    const lines: string[] = [
      '# SOUQNAA — Complete 432-Field PostgreSQL Schema Audit',
      '',
      `- Monetary target \`NUMERIC(24,2)\`: **${report.inventoryCounts.monetary_24_2}**`,
      `- Rate/ratio target \`NUMERIC(12,8)\`: **${report.inventoryCounts.rate_12_8}**`,
      `- Per-unit/mixed target \`NUMERIC(24,8)\`: **${report.inventoryCounts.mixedOrPerUnit_24_8}**`,
      `- Preserved \`Float\` (\`DOUBLE PRECISION\`): **${report.inventoryCounts.preservedFloat}**`,
      `- Total inspected: **${report.databaseSchemaInspection.columnsInspected} / 432**`,
      `- Decimal fields matching exact target \`NUMERIC\`: **${report.databaseSchemaInspection.decimalFieldsMatchedTargetNumeric} / ${report.inventoryCounts.decimalTotal}**`,
      `- Preserved \`Float\` fields matching \`DOUBLE PRECISION\`: **${report.databaseSchemaInspection.preservedFloatMatchedDoublePrecision} / ${report.inventoryCounts.preservedFloat}**`,
      `- Stage 1 \`*_exact\` shadow columns present & typed: **${report.databaseSchemaInspection.stage1ShadowColumnsPresentAndTyped} / ${report.inventoryCounts.shadowMapped_stage2A}**`,
      '',
      '## 316 Decimal Fields',
      '',
      '| Field | Classification | Expected PG | Actual PG | Shadow | Match |',
      '|---|---|---|---|---|---|',
      ...report.decimalResults.map(
        (r) =>
          `| \`${r.tableName}.${r.columnName}\` | ${r.classification} | \`${r.targetPgType}\` | \`${r.actualDataType}${r.actualPrecision != null ? `(${r.actualPrecision},${r.actualScale})` : ''}\` | ${r.shadowColumn ? `\`${r.shadowColumn}\` (${r.shadowActualType})` : '—'} | ${r.isTargetNumeric ? 'YES' : 'NO'} |`
      ),
      '',
      '## 116 Preserved Float Fields',
      '',
      '| Field | Actual PG Type | Match |',
      '|---|---|---|',
      ...report.floatResults.map(
        (r) => `| \`${r.tableName}.${r.columnName}\` | \`${r.actualDataType}\` | ${r.isPreservedDoublePrecision ? 'YES' : 'NO'} |`
      ),
    ];
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, lines.join('\n') + '\n', 'utf8');
    console.log(`Wrote 432-field audit report to ${outPath}`);
  }

  if (
    report.missingDecimalColumns.length > 0 ||
    report.missingFloatColumns.length > 0 ||
    report.shadowDriftFindings.length > 0 ||
    report.anomalies.columnsWithAnomalies > 0 ||
    report.walletLedgerMismatchCount > 0 ||
    report.negativeSellerBalanceCount > 0 ||
    report.duplicateSettlementItemCount > 0 ||
    (strictCutover &&
      (report.databaseSchemaInspection.decimalFieldsMatchedTargetNumeric !== report.inventoryCounts.decimalTotal ||
        report.databaseSchemaInspection.preservedFloatMatchedDoublePrecision !== report.inventoryCounts.preservedFloat))
  ) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

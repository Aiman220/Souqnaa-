import { FinancialTransactionType } from '@prisma/client';
import { FinancialAdjustmentService } from '../src/modules/financial-adjustments/financial-adjustment.service';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++;
    console.log(`  ✓ PASS: ${message}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${message}`);
  }
}

function createLedgerTx() {
  const rows = new Map<string, any>();
  return {
    rows,
    financialTransaction: {
      findUnique: async ({ where }: any) => rows.get(where.idempotencyKey) || null,
      create: async ({ data }: any) => {
        if (rows.has(data.idempotencyKey)) throw new Error('Duplicate idempotency key');
        const row = { id: `ft-${rows.size + 1}`, ...data, createdAt: new Date() };
        rows.set(data.idempotencyKey, row);
        return row;
      },
    },
  };
}

async function run() {
  console.log('\nSOUQNAA — Central Financial Adjustment Ledger Tests');
  const tx = createLedgerTx();
  const base = {
    kind: 'PARTIAL_REFUND_COMPLETED' as const,
    idempotencyKey: 'refund-completion:refund-partial-1',
    orderId: 'order-1',
    refundRequestId: 'refund-partial-1',
    sellerId: 'seller-1',
    amount: '37.25',
    currency: 'YER',
    referenceId: 'wallet-ledger-1',
    description: 'Completed partial refund',
    metadata: { component: 'customerRefund' },
  };

  const first = await FinancialAdjustmentService.record(tx, base);
  const retry = await FinancialAdjustmentService.record(tx, base);
  assert(first.id === retry.id && tx.rows.size === 1, 'Retries write one immutable ledger entry');
  assert(first.type === FinancialTransactionType.PARTIAL_REFUND_COMPLETED, 'Partial refund uses its typed ledger event');
  assert(first.amount.toFixed(2) === '37.25', 'Refund amount keeps exact two decimal places');
  assert(first.referenceId === 'wallet-ledger-1', 'Ledger links to the completed wallet movement');

  let mismatchRejected = false;
  try {
    await FinancialAdjustmentService.record(tx, { ...base, amount: '37.26' });
  } catch (error) {
    mismatchRejected = String(error).includes('idempotency payload mismatch');
  }
  assert(mismatchRejected && tx.rows.size === 1, 'Idempotency rejects a changed amount without adding a row');

  const full = await FinancialAdjustmentService.record(tx, {
    ...base,
    kind: 'FULL_REFUND_COMPLETED',
    idempotencyKey: 'refund-completion:refund-full-1',
    refundRequestId: 'refund-full-1',
    amount: '1200.00',
    referenceId: 'wallet-ledger-2',
  });
  assert(full.type === FinancialTransactionType.FULL_REFUND_COMPLETED, 'Full refund uses its typed ledger event');
  assert(tx.rows.size === 2, 'Independent refunds receive independent ledger entries');

  console.log(`\nRESULT: ${passed} passed | ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});

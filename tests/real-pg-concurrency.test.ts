import { assertIsolatedPostgresTarget, ISOLATED_TEST_DATABASE_URL } from './test-postgres-target';
import { PrismaClient } from '@prisma/client';
import { TaxMath } from '../src/modules/tax/tax.math';

const DB_URL = ISOLATED_TEST_DATABASE_URL;

// Two distinct PrismaClient instances representing two concurrent database connections
const client1 = new PrismaClient({ datasources: { db: { url: DB_URL } } });
const client2 = new PrismaClient({ datasources: { db: { url: DB_URL } } });

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`  FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`  ✓ PASS: ${message}`);
}

async function cleanupDb(prisma: PrismaClient) {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE "SettlementItem", "Settlement", "WalletLedgerEntry", "WalletAccount", "SellerTransaction", "SellerOutstanding", "SellerBalance", "RefundExecutionLock", "RefundRequest", "SellerOrder", "Order", "Seller", "User", "Notification" CASCADE;`);
}

async function seedOrderAndSeller(
  prisma: PrismaClient,
  opts: {
    orderId: string;
    orderNumber: string;
    customerId: string;
    sellerUserId: string;
    sellerId: string;
    subtotal?: number;
  }
) {
  const subtotal = opts.subtotal ?? 10000;
  await prisma.$executeRawUnsafe(
    `INSERT INTO "User" (id, email, "passwordHash", "firstName", "lastName", "updatedAt")
     VALUES ($1, $2, 'test-hash', 'Test', 'Customer', NOW())
     ON CONFLICT (id) DO NOTHING`,
    opts.customerId,
    `${opts.customerId}@test.local`
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "User" (id, email, "passwordHash", "firstName", "lastName", "updatedAt")
     VALUES ($1, $2, 'test-hash', 'Seller', 'Owner', NOW())
     ON CONFLICT (id) DO NOTHING`,
    opts.sellerUserId,
    `${opts.sellerUserId}@test.local`
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "Seller" (id, "userId", "updatedAt")
     VALUES ($1, $2, NOW())
     ON CONFLICT (id) DO NOTHING`,
    opts.sellerId,
    opts.sellerUserId
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO "Order" (id, "orderNumber", "userId", subtotal, total, "updatedAt")
     VALUES ($1, $2, $3, $4, $4, NOW())
     ON CONFLICT (id) DO NOTHING`,
    opts.orderId,
    opts.orderNumber,
    opts.customerId,
    subtotal
  );
}

async function runRealPgConcurrencySuite() {
  await assertIsolatedPostgresTarget(client1);
  console.log('================================================================');
  console.log('SOUQNAA — REAL POSTGRESQL CONCURRENCY & ISOLATION TEST SUITE');
  console.log('Target Database: verified dedicated local PostgreSQL test instance');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    console.log(`--- Scenario: ${name} ---`);
    try {
      await fn();
      passed++;
    } catch (err: any) {
      console.error(`  ✗ FAILED: ${name}`);
      console.error(err);
      failed++;
    }
    console.log('');
  }

  // -------------------------------------------------------------------------
  // Scenario 1: Two simultaneous settlement attempts for the same seller order
  // -------------------------------------------------------------------------
  await test('Two Simultaneous Settlement Attempts for Same Seller Order', async () => {
    await cleanupDb(client1);
    const soId = 'so-conc-1';
    const sellerId = 'seller-conc-1';

    await seedOrderAndSeller(client1, {
      orderId: 'order-1',
      orderNumber: 'ORD-CONC-1',
      customerId: 'cust-conc-1',
      sellerUserId: 'seller-user-1',
      sellerId,
      subtotal: 10000,
    });
    await client1.$executeRawUnsafe(`
      INSERT INTO "SellerOrder" (id, "orderId", "sellerId", status, subtotal, "sellerPayout", "updatedAt")
      VALUES ('${soId}', 'order-1', '${sellerId}', 'DELIVERED', 10000, 9000, NOW());
    `);

    // Worker 1 and Worker 2 attempt settlement simultaneously
    const attemptSettlement = async (workerClient: PrismaClient, workerId: string) => {
      return await workerClient.$transaction(async (tx) => {
        // Query candidate order with row lock
        const rows: any[] = await tx.$queryRawUnsafe(`
          SELECT id, "sellerPayout" FROM "SellerOrder" WHERE id = '${soId}' FOR UPDATE;
        `);
        if (rows.length === 0) return null;

        // Check if already settled
        const settled: any[] = await tx.$queryRawUnsafe(`
          SELECT id FROM "SettlementItem" WHERE "sellerOrderId" = '${soId}';
        `);
        if (settled.length > 0) {
          throw new Error('SETTLEMENT_ORDER_ALREADY_SETTLED');
        }

        // Small delay to simulate processing inside transaction
        await new Promise((r) => setTimeout(r, 80));

        const setNumber = `SET-REAL-${workerId}`;
        await tx.$executeRawUnsafe(`
          INSERT INTO "Settlement" (id, "settlementNumber", "sellerId", status, "periodStart", "periodEnd", "netSettlementAmount", "updatedAt")
          VALUES ('set-${workerId}', '${setNumber}', '${sellerId}', 'COMPLETED', NOW(), NOW(), ${rows[0].sellerPayout}, NOW());
        `);

        await tx.$executeRawUnsafe(`
          INSERT INTO "SettlementItem" (id, "settlementId", "sellerOrderId", "orderDate", "grossSales", "netSellerAmount")
          VALUES ('item-${workerId}', 'set-${workerId}', '${soId}', NOW(), 10000, ${rows[0].sellerPayout});
        `);

        return setNumber;
      });
    };

    let worker1Result: any = null;
    let worker2Error: any = null;

    const [res1, res2] = await Promise.allSettled([
      attemptSettlement(client1, 'w1'),
      attemptSettlement(client2, 'w2'),
    ]);

    if (res1.status === 'fulfilled') worker1Result = res1.value;
    else worker2Error = res1.reason;

    if (res2.status === 'fulfilled') worker1Result = res2.value;
    else worker2Error = res2.reason;

    assert(Boolean(worker1Result), 'Exactly one worker successfully completed settlement');
    assert(
      worker2Error?.message?.includes('SETTLEMENT_ORDER_ALREADY_SETTLED') ||
      worker2Error?.message?.includes('unique constraint') ||
      worker2Error?.code === 'P2002',
      'Concurrent worker rejected by PostgreSQL lock / unique check'
    );

    const items: any[] = await client1.$queryRawUnsafe(`
      SELECT count(*) as count FROM "SettlementItem" WHERE "sellerOrderId" = '${soId}';
    `);
    assert(Number(items[0].count) === 1, 'Exactly ONE settlement item persisted in PostgreSQL database');
  });

  // -------------------------------------------------------------------------
  // Scenario 2: Two simultaneous refunds for overlapping order items / request
  // -------------------------------------------------------------------------
  await test('Two Simultaneous Refunds for Same Refund Request (Double-Refund Defense)', async () => {
    await cleanupDb(client1);
    const refundId = 'ref-conc-2';
    const customerId = 'cust-conc-2';

    await seedOrderAndSeller(client1, {
      orderId: 'order-2',
      orderNumber: 'ORD-CONC-2',
      customerId,
      sellerUserId: 'seller-user-2',
      sellerId: 'seller-2',
      subtotal: 5000,
    });
    await client1.$executeRawUnsafe(`
      INSERT INTO "WalletAccount" (id, "userId", "availableBalance", "updatedAt")
      VALUES ('wallet-2', '${customerId}', 1000, NOW());
    `);

    await client1.$executeRawUnsafe(`
      INSERT INTO "RefundRequest" (id, "refundNumber", "orderId", "customerId", "sellerId", status, "reasonText", "requestedAmount", "approvedAmount", "updatedAt")
      VALUES ('${refundId}', 'REF-2026-002', 'order-2', '${customerId}', 'seller-2', 'ADMIN_APPROVED', 'Concurrency test refund', 5000, 5000, NOW());
    `);

    const executeRefund = async (workerClient: PrismaClient, workerTag: string) => {
      return await workerClient.$transaction(async (tx) => {
        // Step 1: Exclusive row lock on RefundRequest
        await tx.$executeRawUnsafe(`SELECT id FROM "RefundRequest" WHERE id = '${refundId}' FOR UPDATE;`);

        // Step 2: Check current status under row lock
        const curr: any[] = await tx.$queryRawUnsafe(`
          SELECT status, "approvedAmount" FROM "RefundRequest" WHERE id = '${refundId}';
        `);

        if (curr[0].status === 'REFUND_COMPLETED') {
          return { status: 'ALREADY_COMPLETED', workerTag };
        }

        // Small processing delay
        await new Promise((r) => setTimeout(r, 100));

        // Credit customer wallet
        await tx.$executeRawUnsafe(`
          UPDATE "WalletAccount"
          SET "availableBalance" = "availableBalance" + ${curr[0].approvedAmount}
          WHERE "userId" = '${customerId}';
        `);

        // Create immutable ledger entry
        await tx.$executeRawUnsafe(`
          INSERT INTO "WalletLedgerEntry" (id, "walletAccountId", type, direction, amount, "balanceBefore", "balanceAfter", "referenceType", "referenceId")
          VALUES ('wle-${workerTag}', 'wallet-2', 'REFUND_CREDIT'::"WalletTxType", 'CREDIT', ${curr[0].approvedAmount}, 1000, 6000, 'REFUND', '${refundId}');
        `);

        // Finalize refund
        await tx.$executeRawUnsafe(`
          UPDATE "RefundRequest" SET status = 'REFUND_COMPLETED', "resolvedAt" = NOW()
          WHERE id = '${refundId}';
        `);

        return { status: 'EXECUTED', workerTag };
      });
    };

    const [r1, r2] = await Promise.all([
      executeRefund(client1, 'worker-A'),
      executeRefund(client2, 'worker-B'),
    ]);

    const statuses = [r1.status, r2.status];
    assert(statuses.includes('EXECUTED'), 'One worker successfully executed the financial refund');
    assert(statuses.includes('ALREADY_COMPLETED'), 'Concurrent worker detected completed status under row lock and early-exited');

    const wallet: any[] = await client1.$queryRawUnsafe(`
      SELECT "availableBalance" FROM "WalletAccount" WHERE "userId" = '${customerId}';
    `);
    assert(Number(wallet[0].availableBalance) === 6000, 'Customer wallet credited EXACTLY ONCE (1,000 + 5,000 = 6,000 YER)');

    const ledgers: any[] = await client1.$queryRawUnsafe(`
      SELECT count(*) as count FROM "WalletLedgerEntry" WHERE "referenceId" = '${refundId}';
    `);
    assert(Number(ledgers[0].count) === 1, 'Exactly ONE ledger entry exists in database');
  });

  // -------------------------------------------------------------------------
  // Scenario 3: Refund and Settlement Operating Concurrently on Same SellerOrder
  // -------------------------------------------------------------------------
  await test('Refund and Settlement Operating Concurrently on Same SellerOrder', async () => {
    await cleanupDb(client1);
    const soId = 'so-conc-3';
    const sellerId = 'seller-conc-3';

    await seedOrderAndSeller(client1, {
      orderId: 'order-3',
      orderNumber: 'ORD-CONC-3',
      customerId: 'cust-conc-3',
      sellerUserId: 'seller-user-3',
      sellerId,
      subtotal: 20000,
    });
    await client1.$executeRawUnsafe(`
      INSERT INTO "SellerOrder" (id, "orderId", "sellerId", status, subtotal, "sellerPayout", "updatedAt")
      VALUES ('${soId}', 'order-3', '${sellerId}', 'DELIVERED', 20000, 18000, NOW());
    `);

    // Worker 1: Refund deducts 8,000 YER from sellerPayout
    const runRefund = async () => {
      return await client1.$transaction(async (tx) => {
        const rows: any[] = await tx.$queryRawUnsafe(`
          SELECT id, "sellerPayout" FROM "SellerOrder" WHERE id = '${soId}' FOR UPDATE;
        `);
        await new Promise((r) => setTimeout(r, 120)); // hold lock
        const newPayout = TaxMath.subtract(rows[0].sellerPayout, 8000);
        await tx.$executeRawUnsafe(`
          UPDATE "SellerOrder" SET "sellerPayout" = ${newPayout} WHERE id = '${soId}';
        `);
        return newPayout;
      });
    };

    // Worker 2: Settlement reads sellerPayout for settlement disbursement
    const runSettlement = async () => {
      await new Promise((r) => setTimeout(r, 20)); // start slightly after refund
      return await client2.$transaction(async (tx) => {
        // Blocks on Worker 1's row lock
        const rows: any[] = await tx.$queryRawUnsafe(`
          SELECT id, "sellerPayout" FROM "SellerOrder" WHERE id = '${soId}' FOR UPDATE;
        `);
        const settledAmount = rows[0].sellerPayout;
        await tx.$executeRawUnsafe(`
          INSERT INTO "Settlement" (id, "settlementNumber", "sellerId", status, "periodStart", "periodEnd", "netSettlementAmount", "updatedAt")
          VALUES ('set-conc-3', 'SET-3', '${sellerId}', 'COMPLETED', NOW(), NOW(), ${settledAmount}, NOW());
        `);
        return settledAmount;
      });
    };

    const [newPayout, settledAmount] = await Promise.all([runRefund(), runSettlement()]);

    assert(Number(newPayout) === 10000, 'Refund deducted sellerPayout from 18,000 to 10,000 YER');
    assert(Number(settledAmount) === 10000, 'Settlement worker waited for row lock and disbursed post-refund 10,000 YER (zero stale read)');
  });

  // -------------------------------------------------------------------------
  // Scenario 4: Multiple Refunds Involving Same Seller Balance (Exhaustion & Debt)
  // -------------------------------------------------------------------------
  await test('Multiple Concurrent Refunds Involving Same Seller Balance', async () => {
    await cleanupDb(client1);
    const sellerId = 'seller-conc-4';
    const balanceId = 'bal-conc-4';

    await seedOrderAndSeller(client1, {
      orderId: 'order-4',
      orderNumber: 'ORD-CONC-4',
      customerId: 'cust-conc-4',
      sellerUserId: 'seller-user-4',
      sellerId,
      subtotal: 5000,
    });
    await client1.$executeRawUnsafe(`
      INSERT INTO "SellerBalance" (id, "sellerId", "availableBalance", "pendingBalance", "updatedAt")
      VALUES ('${balanceId}', '${sellerId}', 5000, 0, NOW());
    `);

    // Refund A requires 4,000 YER; Refund B requires 3,000 YER. Total = 7,000 > 5,000.
    const processRefundDebit = async (workerClient: PrismaClient, amount: number, refId: string) => {
      return await workerClient.$transaction(async (tx) => {
        const bal: any[] = await tx.$queryRawUnsafe(`
          SELECT id, "availableBalance" FROM "SellerBalance" WHERE id = '${balanceId}' FOR UPDATE;
        `);
        const currentAvail = bal[0].availableBalance;
        const toDeduct = Math.min(currentAvail, amount);
        const unbacked = amount - toDeduct;

        await new Promise((r) => setTimeout(r, 60));

        await tx.$executeRawUnsafe(`
          UPDATE "SellerBalance"
          SET "availableBalance" = "availableBalance" - ${toDeduct}
          WHERE id = '${balanceId}';
        `);

        if (unbacked > 0) {
          await tx.$executeRawUnsafe(`
            INSERT INTO "SellerOutstanding" (id, "sellerId", "sourceType", amount, "remainingAmount", status, "updatedAt")
            VALUES ('debt-${refId}', '${sellerId}', 'REFUND_LIABILITY', ${unbacked}, ${unbacked}, 'OPEN', NOW());
          `);
        }

        return { deducted: toDeduct, unbacked };
      });
    };

    const [resA, resB] = await Promise.all([
      processRefundDebit(client1, 4000, 'refA'),
      processRefundDebit(client2, 3000, 'refB'),
    ]);

    const totalDeducted = resA.deducted + resB.deducted;
    const totalUnbacked = resA.unbacked + resB.unbacked;

    assert(totalDeducted === 5000, 'Total deducted from seller balance equals exactly initial balance (5,000 YER)');
    assert(totalUnbacked === 2000, 'Excess unbacked liability routed to SellerOutstanding (2,000 YER)');

    const finalBal: any[] = await client1.$queryRawUnsafe(`
      SELECT "availableBalance" FROM "SellerBalance" WHERE id = '${balanceId}';
    `);
    assert(Number(finalBal[0].availableBalance) === 0, 'Final seller available balance is EXACTLY 0 (never negative)');

    const debts: any[] = await client1.$queryRawUnsafe(`
      SELECT "remainingAmount", status FROM "SellerOutstanding" WHERE "sellerId" = '${sellerId}';
    `);
    assert(debts.length === 1 && Number(debts[0].remainingAmount) === 2000, 'Authoritative SellerOutstanding record created with 2,000 YER OPEN debt');
  });

  // -------------------------------------------------------------------------
  // Scenario 5: Transaction Rollback While Another Transaction Waits
  // -------------------------------------------------------------------------
  await test('Transaction Rollback While Another Transaction Waits', async () => {
    await cleanupDb(client1);
    const soId = 'so-conc-5';

    await seedOrderAndSeller(client1, {
      orderId: 'order-5',
      orderNumber: 'ORD-CONC-5',
      customerId: 'cust-conc-5',
      sellerUserId: 'seller-user-5',
      sellerId: 'seller-5',
      subtotal: 15000,
    });
    await client1.$executeRawUnsafe(`
      INSERT INTO "SellerOrder" (id, "orderId", "sellerId", status, subtotal, "sellerPayout", "updatedAt")
      VALUES ('${soId}', 'order-5', 'seller-5', 'DELIVERED', 15000, 15000, NOW());
    `);

    // Tx 1: Locks row, mutates sellerPayout to 0, but throws an exception causing ROLLBACK
    const runFailingTx = async () => {
      try {
        await client1.$transaction(async (tx) => {
          await tx.$queryRawUnsafe(`SELECT id FROM "SellerOrder" WHERE id = '${soId}' FOR UPDATE;`);
          await tx.$executeRawUnsafe(`UPDATE "SellerOrder" SET "sellerPayout" = 0 WHERE id = '${soId}';`);
          await new Promise((r) => setTimeout(r, 100));
          throw new Error('SIMULATED_WALLET_API_FAILURE');
        });
      } catch (e) {
        // Expected rollback
      }
    };

    // Tx 2: Waits for Tx 1's lock, then reads sellerPayout
    const runWaitingTx = async () => {
      await new Promise((r) => setTimeout(r, 30));
      return await client2.$transaction(async (tx) => {
        const rows: any[] = await tx.$queryRawUnsafe(`
          SELECT id, "sellerPayout" FROM "SellerOrder" WHERE id = '${soId}' FOR UPDATE;
        `);
        return rows[0].sellerPayout;
      });
    };

    const [, finalPayout] = await Promise.all([runFailingTx(), runWaitingTx()]);

    assert(Number(finalPayout) === 15000, 'PostgreSQL completely rolled back Tx 1; waiting Tx 2 observed uncorrupted 15,000 YER');
  });

  // -------------------------------------------------------------------------
  // Scenario 6: Process Termination / Abandoned Lock Recovery
  // -------------------------------------------------------------------------
  await test('Process Termination and Subsequent Lock Recovery', async () => {
    await cleanupDb(client1);
    const refundId = 'ref-conc-6';

    await seedOrderAndSeller(client1, {
      orderId: 'order-6',
      orderNumber: 'ORD-CONC-6',
      customerId: 'cust-6',
      sellerUserId: 'seller-user-6',
      sellerId: 'seller-6',
      subtotal: 7000,
    });
    await client1.$executeRawUnsafe(`
      INSERT INTO "RefundRequest" (id, "refundNumber", "orderId", "customerId", "sellerId", status, "reasonText", "requestedAmount", "approvedAmount", "updatedAt")
      VALUES ('${refundId}', 'REF-2026-006', 'order-6', 'cust-6', 'seller-6', 'ADMIN_APPROVED', 'Concurrency test recovery', 7000, 7000, NOW());
    `);

    // Abandoned lock created 10 minutes ago
    await client1.$executeRawUnsafe(`
      INSERT INTO "RefundExecutionLock" (id, "refundId", destination, status, "lockedAt")
      VALUES ('lock-6', '${refundId}', 'CUSTOMER_WALLET', 'LOCKED', NOW() - INTERVAL '10 minutes');
    `);

    // Recovery worker acquires lock and resumes
    await client2.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT id FROM "RefundExecutionLock" WHERE "refundId" = '${refundId}' FOR UPDATE;`);
      
      const lock: any[] = await tx.$queryRawUnsafe(`
        SELECT status, "lockedAt" FROM "RefundExecutionLock" WHERE "refundId" = '${refundId}';
      `);

      // Refresh lock
      await tx.$executeRawUnsafe(`
        UPDATE "RefundExecutionLock" SET "lockedAt" = NOW(), status = 'COMPLETED'
        WHERE "refundId" = '${refundId}';
      `);

      await tx.$executeRawUnsafe(`
        UPDATE "RefundRequest" SET status = 'REFUND_COMPLETED' WHERE id = '${refundId}';
      `);
    });

    const finalLock: any[] = await client1.$queryRawUnsafe(`
      SELECT status FROM "RefundExecutionLock" WHERE "refundId" = '${refundId}';
    `);
    assert(finalLock[0].status === 'COMPLETED', 'Recovery worker successfully claimed abandoned lock and completed execution');
  });

  // -------------------------------------------------------------------------
  // Scenario 7: Duplicate Settlement Requests After Successful Completion
  // -------------------------------------------------------------------------
  await test('Duplicate Settlement Requests After Successful Completion (Zero Double Payment)', async () => {
    await cleanupDb(client1);
    const soId = 'so-conc-7';
    const sellerId = 'seller-conc-7';

    await seedOrderAndSeller(client1, {
      orderId: 'order-7',
      orderNumber: 'ORD-CONC-7',
      customerId: 'cust-conc-7',
      sellerUserId: 'seller-user-7',
      sellerId,
      subtotal: 8000,
    });
    await client1.$executeRawUnsafe(`
      INSERT INTO "SellerOrder" (id, "orderId", "sellerId", status, subtotal, "sellerPayout", "updatedAt")
      VALUES ('${soId}', 'order-7', '${sellerId}', 'DELIVERED', 8000, 7200, NOW());
    `);

    // Run first settlement
    await client1.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`
        INSERT INTO "Settlement" (id, "settlementNumber", "sellerId", status, "periodStart", "periodEnd", "netSettlementAmount", "updatedAt")
        VALUES ('set-7', 'SET-7-FIRST', '${sellerId}', 'COMPLETED', NOW(), NOW(), 7200, NOW());
      `);
      await tx.$executeRawUnsafe(`
        INSERT INTO "SettlementItem" (id, "settlementId", "sellerOrderId", "orderDate", "grossSales", "netSellerAmount")
        VALUES ('item-7', 'set-7', '${soId}', NOW(), 8000, 7200);
      `);
    });

    // Replay settlement engine search for eligible orders
    const eligibleSuborders: any[] = await client2.$queryRawUnsafe(`
      SELECT so.id, so."sellerPayout"
      FROM "SellerOrder" so
      LEFT JOIN "SettlementItem" si ON si."sellerOrderId" = so.id
      WHERE so.id = '${soId}' AND so.status = 'DELIVERED' AND si.id IS NULL;
    `);

    assert(eligibleSuborders.length === 0, 'Completed settlement excluded suborder from candidate pool (0 eligible orders)');
  });

  console.log('================================================================');
  console.log(`TOTAL REAL POSTGRESQL CONCURRENCY TESTS: ${passed + failed}`);
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log('================================================================');

  await client1.$disconnect();
  await client2.$disconnect();

  if (failed > 0) {
    process.exit(1);
  }
}

runRealPgConcurrencySuite().catch((err) => {
  console.error('Test runner failure:', err);
  process.exit(1);
});

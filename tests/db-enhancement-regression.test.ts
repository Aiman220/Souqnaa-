import assert from 'assert';
import fs from 'fs';
import path from 'path';

// Ensure test mode so Redis uses isolated in-memory fallback without throwing
process.env.NODE_ENV = 'test';

import { getNormalizedDatabaseUrl } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { backendTelemetry } from '../src/services/telemetry/backend-telemetry.service';
import { SellerFinancialRiskService } from '../src/modules/commission/seller-financial-risk.service';
import { idempotencyMiddleware } from '../src/middleware/idempotency.middleware';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ PASS: ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗ FAIL: ${name} -> ${err?.message || err}`);
    failed++;
  }
}

async function run() {
  console.log('============================================================');
  console.log('🛡️  SOUQNAA — DATABASE ENHANCEMENT & SCALABILITY REGRESSION');
  console.log('============================================================\n');

  console.log('[1] Pool URL normalization & timeout configuration...');
  await test('Appends connection_limit, pool_timeout, and connect_timeout when absent', () => {
    const out = getNormalizedDatabaseUrl('postgresql://u:p@localhost:5432/db?schema=public', 'primary');
    assert.ok(out.includes('connection_limit=15'), out);
    assert.ok(out.includes('pool_timeout=20'), out);
    assert.ok(out.includes('connect_timeout=15'), out);
  });

  await test('Preserves explicit connection_limit and pool_timeout from DATABASE_URL', () => {
    const raw = 'postgresql://u:p@localhost:5432/db?sslmode=require&connection_limit=5&pool_timeout=60';
    const out = getNormalizedDatabaseUrl(raw, 'primary');
    assert.ok(out.includes('connection_limit=5'), out);
    assert.ok(!out.includes('connection_limit=15'), out);
    assert.ok(out.includes('pool_timeout=60'), out);
    assert.ok(out.includes('connect_timeout=15'), out);
  });

  await test('Uses smaller read replica default pool limit', () => {
    const out = getNormalizedDatabaseUrl('postgresql://u:p@localhost:5432/db', 'replica');
    assert.ok(out.includes('connection_limit=10'), out);
  });

  console.log('\n[2] Redis safety, bounds, regex escaping, and financial key guard...');
  await test('Refuses to cache authoritative financial state keys', async () => {
    let threw = false;
    try {
      await redis.set('wallet:user123', '{"balance":5000}', 60);
    } catch {
      threw = true;
    }
    assert.strictEqual(threw, true);

    let threwGet = false;
    try {
      await redis.get('balance:seller1');
    } catch {
      threwGet = true;
    }
    assert.strictEqual(threwGet, true);
  });

  await test('delPattern escapes regex metacharacters accurately', async () => {
    await redis.set('item.price:100', 'a', 60);
    await redis.set('itemXprice:100', 'b', 60);
    await redis.delPattern('item.price:*');
    assert.strictEqual(await redis.get('item.price:100'), null);
    assert.strictEqual(await redis.get('itemXprice:100'), 'b');
    await redis.del('itemXprice:100');
  });

  await test('ping() accurately reports ok=false when Redis offline in fallback mode', async () => {
    const p = await redis.ping();
    if (!p.connected) {
      assert.strictEqual(p.ok, false);
      assert.strictEqual(p.mode, 'memory_fallback');
      assert.strictEqual(p.fallbackActive, true);
    } else {
      assert.strictEqual(p.ok, true);
    }
  });

  await test('getCacheMetrics tracks hits, misses, and bounded memory entry cap', async () => {
    const key = redis.buildKey('test', 'metrics', String(Date.now()));
    await redis.set(key, 'ok', 10);
    assert.strictEqual(await redis.get(key), 'ok');
    await redis.del(key);
    assert.strictEqual(await redis.get(key), null);
    const m = redis.getCacheMetrics();
    assert.ok(m.hits >= 1);
    assert.ok(m.misses >= 1);
    assert.strictEqual(m.maxMemoryCacheEntries, 5000);
  });

  await test('acquireIdempotency -> releaseIdempotency permits clean retry on failure', async () => {
    const key = `test-idem-${Date.now()}`;
    const first = await redis.acquireIdempotency(key, 60);
    assert.strictEqual(first.isFirstAttempt, true);
    const second = await redis.acquireIdempotency(key, 60);
    assert.strictEqual(second.isFirstAttempt, false);
    assert.strictEqual(second.status, 'PENDING');
    await redis.releaseIdempotency(key);
    const retry = await redis.acquireIdempotency(key, 60);
    assert.strictEqual(retry.isFirstAttempt, true);
    await redis.releaseIdempotency(key);
  });

  await test('idempotencyMiddleware releases pending key on HTTP 400 response', async () => {
    const key = `mw-idem-${Date.now()}`;
    const req: any = {
      method: 'POST',
      baseUrl: '/api/v1/payments',
      path: '/confirm',
      headers: { 'x-idempotency-key': key },
      user: { userId: 'u-1' },
      body: {},
    };
    const handlers: Record<string, Function> = {};
    const res: any = {
      statusCode: 400,
      writableEnded: false,
      setHeader: () => {},
      status: function (code: number) { this.statusCode = code; return this; },
      on: (ev: string, fn: Function) => { handlers[ev] = fn; },
      json: (body: any) => body,
    };
    let nextCalled = false;
    await idempotencyMiddleware(req, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true);
    res.json({ success: false, message: 'bad input' });
    await new Promise((r) => setTimeout(r, 20));
    // Re-acquiring with the same key must succeed as a new attempt
    let retried = false;
    const res2: any = {
      statusCode: 200,
      writableEnded: false,
      setHeader: () => {},
      status: function (code: number) { this.statusCode = code; return this; },
      on: () => {},
      json: (body: any) => body,
    };
    await idempotencyMiddleware(req, res2, () => { retried = true; });
    assert.strictEqual(retried, true);
    res2.statusCode = 400;
    res2.json({ cleanup: true });
    await new Promise((r) => setTimeout(r, 20));
  });

  console.log('\n[3] Telemetry slow-query ring buffer & DB error tracking...');
  await test('Records sanitized slow query samples and caps buffer at 50', () => {
    backendTelemetry.reset();
    for (let i = 0; i < 65; i++) {
      backendTelemetry.recordDbQuery(300 + i, true, {
        durationMs: 300 + i,
        query: `SELECT ${i}`,
        target: 'primary:postgres',
        timestamp: new Date().toISOString(),
      });
    }
    backendTelemetry.recordDbError();
    const snap = backendTelemetry.getSnapshot();
    assert.strictEqual(snap.database.slowQueries, 65);
    assert.strictEqual(snap.database.failedQueries, 1);
    assert.strictEqual(snap.database.recentSlowQueries.length, 50);
    assert.strictEqual(snap.database.recentSlowQueries[0].query, 'SELECT 15');
  });

  console.log('\n[4] Risk service finite validation helper...');
  await test('parseFinitePositive rejects NaN, negative, and empty strings', () => {
    const fn = (SellerFinancialRiskService as any).parseFinitePositive;
    assert.strictEqual(fn('1234.5', 99), 1234.5);
    assert.strictEqual(fn('not-a-number', 99), 99);
    assert.strictEqual(fn('-5', 99), 99);
    assert.strictEqual(fn('Infinity', 99), 99);
    assert.strictEqual(fn('', 99), 99);
    assert.strictEqual(fn(undefined, 99), 99);
  });

  console.log('\n[5] Additive migration safety checks...');
  await test('20261216170000 migration has zero DROP TABLE / TRUNCATE / DELETE statements and has rollback.sql', () => {
    const migDir = path.resolve(__dirname, '../prisma/migrations/20261216170000_db_scalability_fk_indexes_and_ledger_guards');
    const up = fs.readFileSync(path.join(migDir, 'migration.sql'), 'utf8');
    const down = fs.readFileSync(path.join(migDir, 'rollback.sql'), 'utf8');
    assert.ok(!/\bDROP\s+TABLE\b/i.test(up));
    assert.ok(!/\bTRUNCATE\b/i.test(up));
    assert.ok(!/\bDELETE\s+FROM\b/i.test(up));
    assert.ok(!/\bUPDATE\s+"/i.test(up));
    assert.ok(up.includes('WalletLedgerEntry_immutable'));
    assert.ok(up.includes('CoinTransaction_immutable'));
    assert.ok(up.includes('NOT VALID'));
    assert.ok(up.includes('VALIDATE CONSTRAINT'));
    assert.ok(down.length > 500);
    assert.ok(down.includes('DROP CONSTRAINT IF EXISTS "WalletAccount_availableBalance_non_negative"'));
  });

  console.log('\n============================================================');
  console.log(`TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log('============================================================');
  await redis.disconnect().catch(() => {});
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(async (err) => {
  console.error(err);
  await redis.disconnect().catch(() => {});
  process.exit(1);
});

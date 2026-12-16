/**
 * SOUQNAA — Phase 3: Redis Optimization Verification Suite (OFFLINE / ISOLATED)
 */

import './isolated-test-env';
import assert from 'assert';
import { redis } from '../src/database/redis';
import { MembershipCacheService } from '../src/modules/membership/membership-cache.service';
import { bannerCacheService } from '../src/modules/promotions/services/banner-cache.service';
import { config } from '../src/config';

async function run() {
  console.log('================================================================');
  console.log('SOUQNAA Phase 3 — Redis Optimization Regression Suite');
  console.log('================================================================\n');

  const commands: string[] = [];
  const store = new Map<string, string>();
  const fakeClient: any = {
    get: async (k: string) => {
      commands.push(`GET ${k}`);
      return store.get(k) ?? null;
    },
    ttl: async (k: string) => {
      commands.push(`TTL ${k}`);
      return 60;
    },
    setex: async (k: string, _ttl: number, v: string) => {
      commands.push(`SETEX ${k}`);
      store.set(k, v);
      return 'OK';
    },
    set: async (k: string, v: string) => {
      commands.push(`SET ${k}`);
      store.set(k, v);
      return 'OK';
    },
    del: async (...keys: string[]) => {
      commands.push(`DEL ${keys.join(',')}`);
      let c = 0;
      for (const k of keys) {
        if (store.delete(k)) c++;
      }
      return c;
    },
    incr: async (k: string) => {
      commands.push(`INCR ${k}`);
      const next = (parseInt(store.get(k) || '0', 10) || 0) + 1;
      store.set(k, String(next));
      return next;
    },
    scanStream: () => {
      throw new Error('SCAN must NOT be called during O(1) versioned invalidation');
    },
  };

  const originalRetryStrategy = (redis as any).client?.options?.retryStrategy;
  assert.strictEqual(typeof originalRetryStrategy, 'function', 'retryStrategy must be configured');
  assert(originalRetryStrategy(10) > 0 && originalRetryStrategy(10) <= 30_000, 'retryStrategy must stay bounded');
  assert(originalRetryStrategy(100) === 30_000, 'retryStrategy must never return null after transient outage');
  console.log('  ✓ retryStrategy uses bounded exponential backoff (recovers after transient outages)');

  (redis as any).client = fakeClient;
  (redis as any).isConnected = true;
  (redis as any).memoryCache.clear();

  const prefix = config.redis.keyPrefix.endsWith(':')
    ? config.redis.keyPrefix
    : `${config.redis.keyPrefix}:`;

  // 1. Key prefix consistency (never double-prefixes)
  assert.strictEqual(redis.prefixedKey('home:feed'), `${prefix}home:feed`);
  assert.strictEqual(redis.prefixedKey(`${prefix}home:feed`), `${prefix}home:feed`);
  console.log('  ✓ prefixedKey() applies prefix consistently with zero double-prefixing');

  // 2. Single GET without redundant TTL
  store.set(`${prefix}sample:key`, 'hello-world');
  commands.length = 0;
  const val1 = await redis.get('sample:key');
  assert.strictEqual(val1, 'hello-world');
  assert.deepStrictEqual(commands, [`GET ${prefix}sample:key`], 'get() must issue ONLY 1 GET and 0 TTL commands');
  const val2 = await redis.get('sample:key'); // served from L1
  assert.strictEqual(val2, 'hello-world');
  assert.strictEqual(commands.length, 1, 'Second read must hit L1 with 0 Redis commands');
  console.log('  ✓ get() issues single GET (no redundant TTL) and populates bounded L1');

  // 3. delMany() deletes all keys in 1 command & clears L1
  await redis.set('m:1', 'a', 60);
  await redis.set('m:2', 'b', 60);
  commands.length = 0;
  await redis.delMany('m:1', 'm:2');
  assert.deepStrictEqual(commands, [`DEL ${prefix}m:1,${prefix}m:2`]);
  assert.strictEqual(store.has(`${prefix}m:1`), false);
  assert.strictEqual(store.has(`${prefix}m:2`), false);
  console.log('  ✓ delMany() deletes multiple keys in 1 Redis DEL command and clears L1');

  // 4. O(1) versioned invalidation (membership + banners)
  commands.length = 0;
  await MembershipCacheService.setCustomerSummary('u1', { tier: 'VIP' });
  const vBefore = await redis.getCacheVersion('membership:customer');
  commands.length = 0;
  await MembershipCacheService.invalidateAll();
  assert(commands.some((c) => c.startsWith('INCR ')), 'invalidateAll must bump cache version in O(1)');
  assert(commands.every((c) => !c.startsWith('SCAN')), 'invalidateAll must never invoke SCAN');
  const vAfter = await redis.getCacheVersion('membership:customer');
  assert.notStrictEqual(vAfter, vBefore);
  assert.strictEqual(await MembershipCacheService.getCustomerSummary('u1'), null);
  console.log('  ✓ MembershipCacheService uses O(1) versioned invalidation (fixes del(...keys) bug)');

  commands.length = 0;
  await bannerCacheService.invalidateAllBanners();
  assert(commands.length <= 4, `invalidateAllBanners must use O(1) commands (got ${commands.length}: ${commands.join(' | ')})`);
  console.log(`  ✓ BannerCacheService.invalidateAllBanners() reduced from ~740 cmds to ${commands.length} cmds`);

  // Clean up timer/handles
  const clientRef = (redis as any).client;
  (redis as any).isConnected = false;
  (redis as any).client = null;
  if (clientRef && typeof clientRef.disconnect === 'function') clientRef.disconnect();
  console.log('\n✅ ALL PHASE 3 REDIS OPTIMIZATION CHECKS PASSED (0 failures)');
  process.exit(0);
}

run().catch((err) => {
  console.error('\n❌ PHASE 3 SUITE FAILED:', err);
  process.exit(1);
});

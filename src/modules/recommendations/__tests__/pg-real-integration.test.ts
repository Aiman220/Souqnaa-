/**
 * SOUQNAA — REAL PostgreSQL 17 Integration Test Suite
 *
 * Refuses to run against any non-loopback host (never touches Render / staging / production).
 * Requires TEST_PG_DATABASE_URL pointing at a disposable local PostgreSQL instance.
 *
 * Exercises REAL PostgreSQL:
 *  - pg_advisory_xact_lock serialization across concurrent connections
 *  - Exact ACID transaction rollback via PostgreSQL BEFORE INSERT triggers
 *  - Cursor-paginated exact eventId dedupe across >10 overlapping prefix rows
 *  - Multi-instance (multiple PrismaClient pools) & restart simulation
 *  - Redis disabled & enabled modes
 *  - Events without eventId
 *  - Partial cart merge failure + rollback + retry
 *  - Partial wishlist merge failure + rollback + retry
 *  - Concurrent same-user merge idempotency
 *  - Concurrent cross-account claim (1 winner, 1 HTTP 409 loser)
 *  - Previously merged session reassignment rejection (409)
 *  - Browsing-only guest merge creates ZERO empty Cart/Wishlist rows
 */

import assert from 'assert';
import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';

const rawUrl = process.env.TEST_PG_DATABASE_URL || '';
if (!rawUrl) {
  console.error('REFUSED: TEST_PG_DATABASE_URL is not set.');
  process.exit(1);
}
const parsedUrl = new URL(rawUrl);
if (parsedUrl.hostname !== '127.0.0.1' && parsedUrl.hostname !== 'localhost') {
  console.error(`REFUSED: Non-loopback host "${parsedUrl.hostname}" is forbidden for integration tests.`);
  process.exit(1);
}

// Point app's singleton prisma at the disposable local test DB BEFORE importing services
process.env.DATABASE_URL = rawUrl;
process.env.DIRECT_URL = rawUrl;
process.env.REDIS_URL = '';

import { prisma } from '../../../database/prisma';
import { redis, redisService } from '../../../database/redis';
import { EventCollectorService, eventCollectorService } from '../services/event-collector.service';
import { GuestService } from '../../guest/guest.service';
import { RecommendationEventType } from '../types/recommendation.types';

let total = 0;
let passed = 0;

async function test(name: string, fn: () => Promise<void>) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  ✓ REAL-PG PASS: ${name}`);
  } catch (err: any) {
    console.error(`  ✗ REAL-PG FAIL: ${name} -> ${err?.stack || err?.message || err}`);
    process.exitCode = 1;
  }
}

async function seedFixtures(db: PrismaClient) {
  // Ensure clean state in disposable local test DB
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fail_second_cart_item ON "CartItem"`);
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS fail_second_wishlist_item ON "WishlistItem"`);
  await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS raise_fail_second_cart_item()`);
  await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS raise_fail_second_wishlist_item()`);

  const userA = await db.user.create({
    data: {
      email: `test-a-${crypto.randomUUID()}@local.test`,
      passwordHash: 'hash',
      firstName: 'Test',
      lastName: 'User A',
      role: 'CUSTOMER',
      isActive: true,
    },
  });
  const userB = await db.user.create({
    data: {
      email: `test-b-${crypto.randomUUID()}@local.test`,
      passwordHash: 'hash',
      firstName: 'Test',
      lastName: 'User B',
      role: 'CUSTOMER',
      isActive: true,
    },
  });
  const sellerUser = await db.user.create({
    data: {
      email: `test-s-${crypto.randomUUID()}@local.test`,
      passwordHash: 'hash',
      firstName: 'Test',
      lastName: 'Seller',
      role: 'SELLER',
      isActive: true,
    },
  });
  const seller = await db.seller.create({
    data: {
      userId: sellerUser.id,
      businessType: 'RETAIL',
    },
  });
  const store = await db.store.create({
    data: {
      sellerId: seller.id,
      name: 'Local Test Store',
      slug: `local-store-${crypto.randomUUID().slice(0, 8)}`,
      isActive: true,
      isVerified: true,
    },
  });
  const category = await db.category.create({
    data: {
      nameEn: 'Test Cat',
      nameAr: 'تصنيف',
      slug: `local-cat-${crypto.randomUUID().slice(0, 8)}`,
    },
  });
  const prod1 = await db.product.create({
    data: {
      storeId: store.id,
      categoryId: category.id,
      nameEn: 'Test Prod 1',
      nameAr: 'منتج 1',
      slug: `p1-${crypto.randomUUID().slice(0, 8)}`,
      price: 100,
      isActive: true,
    },
  });
  const prod2 = await db.product.create({
    data: {
      storeId: store.id,
      categoryId: category.id,
      nameEn: 'Test Prod 2',
      nameAr: 'منتج 2',
      slug: `p2-${crypto.randomUUID().slice(0, 8)}`,
      price: 200,
      isActive: true,
    },
  });
  await db.inventory.createMany({
    data: [
      { productId: prod1.id, quantity: 20, reserved: 0 },
      { productId: prod2.id, quantity: 20, reserved: 0 },
    ],
  });
  return { userA, userB, seller, store, category, prod1, prod2 };
}

async function run() {
  console.log('==================================================================');
  console.log('SOUQNAA REAL POSTGRESQL 17 INTEGRATION TEST SUITE');
  console.log(`Target: ${parsedUrl.hostname}:${parsedUrl.port}${parsedUrl.pathname}`);
  console.log('==================================================================\n');

  const verRows: any[] = await prisma.$queryRaw`SELECT version() AS v`;
  console.log(`Connected: ${verRows[0].v}\n`);

  const fx = await seedFixtures(prisma);
  const { userA, userB, prod1, prod2 } = fx;

  // Use optional mock Redis to verify both Redis-disabled and Redis-enabled modes
  const fakeRedisStore = new Map<string, string>();
  const origGet = redisService.get;
  const origSet = redisService.set;
  const origIncr = redisService.incr;
  const origExpire = redisService.expire;
  const origBump = redisService.bumpCacheVersion;
  const origDelMany = redisService.delMany;
  let redisEnabled = false;

  (redisService as any).get = async (k: string) => (redisEnabled ? fakeRedisStore.get(k) ?? null : null);
  (redisService as any).set = async (k: string, v: string) => {
    if (redisEnabled) fakeRedisStore.set(k, v);
  };
  (redisService as any).incr = async () => 1;
  (redisService as any).expire = async () => {};
  (redisService as any).bumpCacheVersion = async () => {};
  (redisService as any).delMany = async () => {};

  try {
    // ── 1. 20 concurrent identical eventId calls (Redis disabled) ──
    await test('1. 20 concurrent identical eventId calls persist EXACTLY 1 row in real PostgreSQL (Redis disabled)', async () => {
      redisEnabled = false;
      const evtId = `order_completed:real-so-1:${prod1.id}`;
      const res = await Promise.all(
        Array.from({ length: 20 }, () =>
          eventCollectorService.ingestBatch([
            {
              userId: userA.id,
              sessionId: `user_${userA.id}`,
              eventType: RecommendationEventType.ORDER_COMPLETED,
              productId: prod1.id,
              orderId: 'real-ord-1',
              metadata: { eventId: evtId, source: 'state_machine_delivery' },
            },
          ])
        )
      );
      const accepted = res.reduce((s, r) => s + r.accepted, 0);
      assert.strictEqual(accepted, 1, `Expected 1 accepted, got ${accepted}`);
      const rows = await prisma.recommendationEvent.findMany({
        where: { orderId: 'real-ord-1', productId: prod1.id },
      });
      assert.strictEqual(rows.length, 1, `Expected 1 row in PG, got ${rows.length}`);
    });

    // ── 2. Multiple backend instances & restart simulation + Redis enabled/disabled ──
    await test('2. Multiple instances & restart deduplicate via PG with Redis BOTH disabled and enabled', async () => {
      const evtId = `purchase:real-multi:${prod1.id}`;
      const instA = new EventCollectorService();
      const instB = new EventCollectorService();

      redisEnabled = false;
      const a1 = await instA.ingestBatch([
        {
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.PURCHASE,
          productId: prod1.id,
          orderId: 'real-ord-multi',
          metadata: { eventId: evtId },
        },
      ]);
      // Restart: clear Redis, fresh instance
      fakeRedisStore.clear();
      const b1 = await instB.ingestBatch([
        {
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.PURCHASE,
          productId: prod1.id,
          orderId: 'real-ord-multi',
          metadata: { eventId: evtId },
        },
      ]);
      // Redis enabled mode
      redisEnabled = true;
      const b2 = await instB.ingestBatch([
        {
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.PURCHASE,
          productId: prod1.id,
          orderId: 'real-ord-multi',
          metadata: { eventId: evtId },
        },
      ]);
      assert.strictEqual(a1.accepted, 1);
      assert.strictEqual(b1.accepted, 0);
      assert.strictEqual(b2.accepted, 0);

      // Verify independent PrismaClient sees exact 1 row
      const reader = new PrismaClient({ datasources: { db: { url: rawUrl } } });
      try {
        const count = await reader.recommendationEvent.count({
          where: { orderId: 'real-ord-multi' },
        });
        assert.strictEqual(count, 1);
      } finally {
        await reader.$disconnect();
      }
      redisEnabled = false;
    });

    // ── 3. DB failure followed by retry (real PG trigger raises exception) ──
    await test('3. Real PostgreSQL write failure rolls back and retry succeeds cleanly', async () => {
      const failEvtId = `purchase:real-fail-retry:${prod1.id}`;
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION fail_once_rec_evt() RETURNS trigger AS $$
        BEGIN
          IF NEW."orderId" = 'real-ord-fail-once' THEN
            RAISE EXCEPTION 'Simulated PG write failure';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER trg_fail_once_rec_evt
        BEFORE INSERT ON "RecommendationEvent"
        FOR EACH ROW EXECUTE FUNCTION fail_once_rec_evt();
      `);

      const r1 = await eventCollectorService.ingestBatch([
        {
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.PURCHASE,
          productId: prod1.id,
          orderId: 'real-ord-fail-once',
          metadata: { eventId: failEvtId },
        },
      ]);
      assert.strictEqual(r1.accepted, 0);
      assert.strictEqual(
        await prisma.recommendationEvent.count({ where: { orderId: 'real-ord-fail-once' } }),
        0
      );

      await prisma.$executeRawUnsafe(`DROP TRIGGER trg_fail_once_rec_evt ON "RecommendationEvent"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION fail_once_rec_evt()`);

      const r2 = await eventCollectorService.ingestBatch([
        {
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.PURCHASE,
          productId: prod1.id,
          orderId: 'real-ord-fail-once',
          metadata: { eventId: failEvtId },
        },
      ]);
      assert.strictEqual(r2.accepted, 1);
      assert.strictEqual(
        await prisma.recommendationEvent.count({ where: { orderId: 'real-ord-fail-once' } }),
        1
      );
    });

    // ── 4. Overlapping prefixes & >10 existing rows containing overlapping eventId text ──
    await test('4. Overlapping prefixes & 25 existing overlapping rows still block exact duplicate evt_1 in real PG', async () => {
      const ordId = 'real-ord-overlap';
      // Insert exact evt_1 first
      const first = await eventCollectorService.ingestBatch([
        {
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.PURCHASE,
          productId: prod1.id,
          orderId: ordId,
          metadata: { eventId: 'evt_1' },
        },
      ]);
      assert.strictEqual(first.accepted, 1);

      // Insert 25 overlapping rows whose metadata contains "evt_1" (`evt_10`..`evt_124`)
      await prisma.recommendationEvent.createMany({
        data: Array.from({ length: 25 }, (_, i) => ({
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.PURCHASE,
          productId: prod1.id,
          orderId: ordId,
          metadata: JSON.stringify({ eventId: `evt_1${i}` }),
        })),
      });

      // Duplicate evt_1 must be REJECTED even with 25 overlapping rows
      const dup = await eventCollectorService.ingestBatch([
        {
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.PURCHASE,
          productId: prod1.id,
          orderId: ordId,
          metadata: { eventId: 'evt_1' },
        },
      ]);
      assert.strictEqual(dup.accepted, 0, 'Duplicate evt_1 must be rejected past 25 overlapping rows');

      // Distinct evt_199 must be ACCEPTED
      const distinct = await eventCollectorService.ingestBatch([
        {
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.PURCHASE,
          productId: prod1.id,
          orderId: ordId,
          metadata: { eventId: 'evt_199' },
        },
      ]);
      assert.strictEqual(distinct.accepted, 1);

      const finalCount = await prisma.recommendationEvent.count({ where: { orderId: ordId } });
      assert.strictEqual(finalCount, 27); // 1 + 25 + 1
    });

    // ── 5. Events without eventId persist cleanly ──
    await test('5. Events without eventId persist every time', async () => {
      const ordId = 'real-ord-no-id';
      const r1 = await eventCollectorService.ingestBatch([
        {
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.ADD_TO_CART,
          productId: prod1.id,
          orderId: ordId,
        },
      ]);
      const r2 = await eventCollectorService.ingestBatch([
        {
          userId: userA.id,
          sessionId: `user_${userA.id}`,
          eventType: RecommendationEventType.ADD_TO_CART,
          productId: prod1.id,
          orderId: ordId,
        },
      ]);
      assert.strictEqual(r1.accepted, 1);
      assert.strictEqual(r2.accepted, 1);
      assert.strictEqual(
        await prisma.recommendationEvent.count({ where: { orderId: ordId } }),
        2
      );
    });

    // ── 6. Real PG failure halfway through cart merge + rollback + retry ──
    await test('6. Failure halfway through cart merge rolls back ALL writes & markers in real PG; retry succeeds cleanly', async () => {
      const guestSid = crypto.randomUUID();
      await prisma.recommendationEvent.create({
        data: {
          sessionId: guestSid,
          userId: null,
          eventType: RecommendationEventType.PRODUCT_VIEW,
          productId: prod1.id,
        },
      });

      // Trigger throws on prod2 CartItem insert (after prod1 CartItem & Cart were already inserted!)
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION raise_fail_second_cart_item() RETURNS trigger AS $$
        BEGIN
          IF NEW."productId" = '${prod2.id}' THEN
            RAISE EXCEPTION 'Simulated PG failure halfway through cart merge';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER fail_second_cart_item
        BEFORE INSERT ON "CartItem"
        FOR EACH ROW EXECUTE FUNCTION raise_fail_second_cart_item();
      `);

      await assert.rejects(() =>
        GuestService.mergeSession(userA.id, {
          guestSessionId: guestSid,
          cartItems: [
            { productId: prod1.id, quantity: 1 },
            { productId: prod2.id, quantity: 2 },
          ],
          wishlistItems: [{ productId: prod1.id, addedPrice: 100 }],
        })
      );

      // Verify FULL PostgreSQL rollback
      assert.strictEqual(await prisma.cart.count({ where: { userId: userA.id } }), 0, 'Cart must roll back');
      assert.strictEqual(await prisma.cartItem.count(), 0, 'Partial CartItem must roll back');
      assert.strictEqual(
        await prisma.analyticsEvent.count({ where: { sessionId: guestSid } }),
        0,
        'No GUEST_SESSION_MERGED or GUEST_REC_SESSION_MERGED marker may commit'
      );
      const evtAfterFail = await prisma.recommendationEvent.findFirst({ where: { sessionId: guestSid } });
      assert.strictEqual(evtAfterFail?.userId, null, 'Rec event must remain anonymous after rollback');

      // Remove fault trigger and retry as legitimate owner
      await prisma.$executeRawUnsafe(`DROP TRIGGER fail_second_cart_item ON "CartItem"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION raise_fail_second_cart_item()`);

      const retryRes = await GuestService.mergeSession(userA.id, {
        guestSessionId: guestSid,
        cartItems: [
          { productId: prod1.id, quantity: 1 },
          { productId: prod2.id, quantity: 2 },
        ],
        wishlistItems: [{ productId: prod1.id, addedPrice: 100 }],
      });
      assert.strictEqual(retryRes.success, true);
      assert.strictEqual(retryRes.mergedCartItemCount, 2);
      assert.strictEqual(retryRes.mergedWishlistItemCount, 1);
      assert.strictEqual(await prisma.cartItem.count(), 2);
      assert.strictEqual(await prisma.wishlistItem.count(), 1);
      const evtAfterRetry = await prisma.recommendationEvent.findFirst({ where: { sessionId: guestSid } });
      assert.strictEqual(evtAfterRetry?.userId, userA.id);
      assert.strictEqual(
        await prisma.analyticsEvent.count({
          where: { eventType: 'GUEST_SESSION_MERGED', sessionId: guestSid },
        }),
        1
      );
    });

    // ── 7. Real PG failure halfway through wishlist merge + rollback + retry ──
    await test('7. Failure halfway through wishlist merge rolls back cart, wishlist, rec events & markers in real PG; retry succeeds', async () => {
      const guestSid = crypto.randomUUID();
      await prisma.recommendationEvent.create({
        data: {
          sessionId: guestSid,
          userId: null,
          eventType: RecommendationEventType.PRODUCT_CLICK,
          productId: prod2.id,
        },
      });
      const cartCountBefore = await prisma.cartItem.count();
      const wishCountBefore = await prisma.wishlistItem.count();

      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION raise_fail_second_wishlist_item() RETURNS trigger AS $$
        BEGIN
          IF NEW."productId" = '${prod2.id}' THEN
            RAISE EXCEPTION 'Simulated PG failure halfway through wishlist merge';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER fail_second_wishlist_item
        BEFORE INSERT ON "WishlistItem"
        FOR EACH ROW EXECUTE FUNCTION raise_fail_second_wishlist_item();
      `);

      await assert.rejects(() =>
        GuestService.mergeSession(userB.id, {
          guestSessionId: guestSid,
          cartItems: [{ productId: prod1.id, quantity: 3 }],
          wishlistItems: [
            { productId: prod1.id, addedPrice: 100 },
            { productId: prod2.id, addedPrice: 200 },
          ],
        })
      );

      assert.strictEqual(await prisma.cartItem.count(), cartCountBefore, 'CartItem must roll back');
      assert.strictEqual(await prisma.wishlistItem.count(), wishCountBefore, 'WishlistItem must roll back');
      assert.strictEqual(await prisma.cart.count({ where: { userId: userB.id } }), 0);
      assert.strictEqual(await prisma.wishlist.count({ where: { userId: userB.id } }), 0);
      assert.strictEqual(
        await prisma.analyticsEvent.count({ where: { sessionId: guestSid } }),
        0
      );

      await prisma.$executeRawUnsafe(`DROP TRIGGER fail_second_wishlist_item ON "WishlistItem"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION raise_fail_second_wishlist_item()`);

      const ok = await GuestService.mergeSession(userB.id, {
        guestSessionId: guestSid,
        cartItems: [{ productId: prod1.id, quantity: 3 }],
        wishlistItems: [
          { productId: prod1.id, addedPrice: 100 },
          { productId: prod2.id, addedPrice: 200 },
        ],
      });
      assert.strictEqual(ok.mergedCartItemCount, 1);
      assert.strictEqual(ok.mergedWishlistItemCount, 2);
      assert.strictEqual(await prisma.cartItem.count(), cartCountBefore + 1);
      assert.strictEqual(await prisma.wishlistItem.count(), wishCountBefore + 2);
    });

    // ── 8. Real PG concurrent same-user merge & cross-account claim race ──
    await test('8. Concurrent same-user merges do not duplicate; concurrent cross-account claims allow 1 winner & 409 loser', async () => {
      // Same-user 10x concurrent merge
      const sameSid = crypto.randomUUID();
      await prisma.recommendationEvent.create({
        data: { sessionId: sameSid, userId: null, eventType: RecommendationEventType.PRODUCT_VIEW, productId: prod1.id },
      });
      const cartItemsBefore = await prisma.cartItem.findMany({ where: { cart: { userId: userA.id } } });
      const p1QtyBefore = cartItemsBefore.find((i) => i.productId === prod1.id)?.quantity || 0;

      const sameRes = await Promise.all(
        Array.from({ length: 10 }, () =>
          GuestService.mergeSession(userA.id, {
            guestSessionId: sameSid,
            cartItems: [{ productId: prod1.id, quantity: 2 }],
            wishlistItems: [{ productId: prod2.id, addedPrice: 200 }],
          })
        )
      );
      const totalMergedCount = sameRes.reduce((s, r) => s + r.mergedCartItemCount, 0);
      assert.strictEqual(totalMergedCount, 1, 'Only ONE concurrent merge may apply cart items');
      const p1After = await prisma.cartItem.findFirst({ where: { cart: { userId: userA.id }, productId: prod1.id } });
      assert.strictEqual(p1After?.quantity, p1QtyBefore + 2, 'Quantity must increment EXACTLY once');

      // Reassignment rejected (409)
      await assert.rejects(
        () => GuestService.mergeSession(userB.id, { guestSessionId: sameSid, cartItems: [], wishlistItems: [] }),
        (err: any) => err?.statusCode === 409
      );

      // Simultaneous cross-account claim race
      const raceSid = crypto.randomUUID();
      await prisma.recommendationEvent.create({
        data: { sessionId: raceSid, userId: null, eventType: RecommendationEventType.PRODUCT_VIEW, productId: prod1.id },
      });
      const race = await Promise.allSettled([
        GuestService.mergeSession(userA.id, { guestSessionId: raceSid, cartItems: [], wishlistItems: [] }),
        GuestService.mergeSession(userB.id, { guestSessionId: raceSid, cartItems: [], wishlistItems: [] }),
      ]);
      const wins = race.filter((r) => r.status === 'fulfilled');
      const losses = race.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      assert.strictEqual(wins.length, 1, 'Exactly 1 winner in cross-account race');
      assert.strictEqual(losses.length, 1, 'Exactly 1 loser in cross-account race');
      assert.strictEqual(losses[0].reason?.statusCode, 409);
    });

    // ── 9. Real PG browsing-only guest merge creates ZERO empty Cart/Wishlist rows ──
    await test('9. Browsing-only guest merge creates ZERO empty Cart/Wishlist rows in real PG', async () => {
      const freshUser = await prisma.user.create({
        data: {
          email: `test-browse-${crypto.randomUUID()}@local.test`,
          passwordHash: 'hash',
          firstName: 'Browse',
          lastName: 'Only',
          role: 'CUSTOMER',
          isActive: true,
        },
      });
      const sid = crypto.randomUUID();
      await prisma.recommendationEvent.create({
        data: { sessionId: sid, userId: null, eventType: RecommendationEventType.PRODUCT_VIEW, productId: prod1.id },
      });
      const res = await GuestService.mergeSession(freshUser.id, {
        guestSessionId: sid,
        cartItems: [],
        wishlistItems: [],
      });
      assert.strictEqual(res.success, true);
      assert.strictEqual(await prisma.cart.count({ where: { userId: freshUser.id } }), 0);
      assert.strictEqual(await prisma.wishlist.count({ where: { userId: freshUser.id } }), 0);
      const evt = await prisma.recommendationEvent.findFirst({ where: { sessionId: sid } });
      assert.strictEqual(evt?.userId, freshUser.id);
    });
  } finally {
    (redisService as any).get = origGet;
    (redisService as any).set = origSet;
    (redisService as any).incr = origIncr;
    (redisService as any).expire = origExpire;
    (redisService as any).bumpCacheVersion = origBump;
    (redisService as any).delMany = origDelMany;
  }

  console.log(`\nSUMMARY: ${passed}/${total} REAL POSTGRESQL 17 INTEGRATION TESTS PASSED`);
}

run()
  .catch((err) => {
    console.error('Fatal integration test error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await redis.disconnect().catch(() => {});
    await prisma.$disconnect().catch(() => {});
  });

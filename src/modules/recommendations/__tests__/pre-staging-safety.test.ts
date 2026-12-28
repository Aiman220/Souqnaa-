/**
 * SOUQNAA — Pre-Staging Recommendation Safety & Concurrency Test Suite
 *
 * Uses strictly isolated in-memory PostgreSQL transaction/lock simulator
 * (MOCKED UNIT TESTS — see pg-real-integration.test.ts for real PostgreSQL 17.6 tests).
 *
 * Covers:
 * 1. Single authoritative ORDER_COMPLETED producer (no double-count in order.routes.ts)
 * 2. 20 concurrent ingestBatch calls with identical eventId -> exactly 1 row
 * 3. DB insertion failure followed by retry -> retry succeeds (no poisoned key)
 * 4. Restart & multi-instance simulation (empty Redis/L1) -> PG blocks duplicate
 * 5. Prefix collision guard (`evt_1` vs `evt_10`), >10 overlapping rows & events without eventId
 * 6. Guest session validation: rejects reserved, user_*, and malformed IDs
 * 7. Browsing-only guest merge creates zero empty Cart/Wishlist records
 * 8. Repeated merge, concurrent merge, restart replay, and cross-user hijack (409)
 * 9. Partial cart merge failure & partial wishlist merge failure roll back cleanly and allow retry
 * 10. Concurrent cross-account claim allows exactly 1 winner and rejects loser with 409
 * 11. Legacy AdminRecommendationController.getAnalytics: honest null vs populated metrics
 */

import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { prisma } from '../../../database/prisma';
import { redis, redisService } from '../../../database/redis';
import {
  EventCollectorService,
  eventCollectorService,
  hashLockKey,
  isValidMergeableGuestSessionId,
} from '../services/event-collector.service';
import { GuestService } from '../../guest/guest.service';
import { adminRecommendationController } from '../controllers/admin-recommendation.controller';
import { RecommendationEventType } from '../types/recommendation.types';

let total = 0;
let passed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  ✓ PASS: ${name}`);
  } catch (err: any) {
    console.error(`  ✗ FAIL: ${name} -> ${err?.stack || err?.message || err}`);
    process.exitCode = 1;
  }
}

/**
 * In-memory PostgreSQL advisory-lock + transaction simulator.
 * Serializes transactions sharing the same 64-bit lock key (just like pg_advisory_xact_lock).
 */
class MockPgStore {
  recEvents: Array<any> = [];
  analyticsEvents: Array<any> = [];
  products: Array<any> = [];
  carts: Array<any> = [];
  cartItems: Array<any> = [];
  wishlists: Array<any> = [];
  wishlistItems: Array<any> = [];
  failNextRecCreate = false;
  failOnCartItemCreateNumber: number | null = null;
  failOnWishlistItemCreateNumber: number | null = null;
  private cartItemCreateCounter = 0;
  private wishlistItemCreateCounter = 0;
  private lockChains = new Map<string, Promise<void>>();
  private txMutex: Promise<void> = Promise.resolve();

  private snapshot() {
    return {
      recEvents: this.recEvents.map((r) => ({ ...r })),
      analyticsEvents: this.analyticsEvents.map((a) => ({ ...a })),
      carts: this.carts.map((c) => ({ ...c })),
      cartItems: this.cartItems.map((ci) => ({ ...ci })),
      wishlists: this.wishlists.map((w) => ({ ...w })),
      wishlistItems: this.wishlistItems.map((wi) => ({ ...wi })),
    };
  }

  private restore(snap: ReturnType<MockPgStore['snapshot']>) {
    this.recEvents = snap.recEvents;
    this.analyticsEvents = snap.analyticsEvents;
    this.carts = snap.carts;
    this.cartItems = snap.cartItems;
    this.wishlists = snap.wishlists;
    this.wishlistItems = snap.wishlistItems;
  }

  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const acquiredLocks: Array<() => void> = [];
    // Serialize advisory lock acquisition + snapshot cleanly (emulates PG ACID rollback on tx throw)
    let snap: ReturnType<MockPgStore['snapshot']> | null = null;
    let releaseMutex!: () => void;
    const prevMutex = this.txMutex;
    this.txMutex = prevMutex.then(
      () => new Promise<void>((resolve) => (releaseMutex = resolve))
    );
    await prevMutex;
    snap = this.snapshot();

    const tx: any = {
      $executeRaw: async (_strings: TemplateStringsArray, lockKey: bigint) => {
        const keyStr = String(lockKey);
        const prev = this.lockChains.get(keyStr) || Promise.resolve();
        let rel!: () => void;
        const next = new Promise<void>((resolve) => {
          rel = resolve;
        });
        this.lockChains.set(keyStr, prev.then(() => next));
        await prev;
        acquiredLocks.push(rel);
        return 1;
      },
      product: {
        findMany: async (args: any) => {
          const ids: string[] = args?.where?.id?.in || [];
          return this.products.filter((p) => ids.includes(p.id));
        },
      },
      cart: {
        findUnique: async (args: any) =>
          this.carts.find((c) => c.userId === args?.where?.userId) || null,
        create: async (args: any) => {
          const row = { id: crypto.randomUUID(), ...args.data };
          this.carts.push(row);
          return row;
        },
      },
      cartItem: {
        findFirst: async (args: any) => {
          const w = args?.where || {};
          return (
            this.cartItems.find(
              (ci) =>
                ci.cartId === w.cartId &&
                ci.productId === w.productId &&
                (ci.variantId ?? null) === (w.variantId ?? null)
            ) || null
          );
        },
        update: async (args: any) => {
          const item = this.cartItems.find((ci) => ci.id === args.where.id);
          if (item) Object.assign(item, args.data);
          return item;
        },
        create: async (args: any) => {
          this.cartItemCreateCounter++;
          if (
            this.failOnCartItemCreateNumber !== null &&
            this.cartItemCreateCounter === this.failOnCartItemCreateNumber
          ) {
            this.failOnCartItemCreateNumber = null;
            throw new Error('Simulated mid-cart-merge failure');
          }
          const row = { id: crypto.randomUUID(), ...args.data };
          this.cartItems.push(row);
          return row;
        },
      },
      wishlist: {
        findUnique: async (args: any) =>
          this.wishlists.find((w) => w.userId === args?.where?.userId) || null,
        create: async (args: any) => {
          const row = { id: crypto.randomUUID(), ...args.data };
          this.wishlists.push(row);
          return row;
        },
      },
      wishlistItem: {
        findFirst: async (args: any) => {
          const w = args?.where || {};
          return (
            this.wishlistItems.find(
              (wi) =>
                wi.wishlistId === w.wishlistId &&
                wi.productId === w.productId &&
                (wi.variantId ?? null) === (w.variantId ?? null)
            ) || null
          );
        },
        create: async (args: any) => {
          this.wishlistItemCreateCounter++;
          if (
            this.failOnWishlistItemCreateNumber !== null &&
            this.wishlistItemCreateCounter === this.failOnWishlistItemCreateNumber
          ) {
            this.failOnWishlistItemCreateNumber = null;
            throw new Error('Simulated mid-wishlist-merge failure');
          }
          const row = { id: crypto.randomUUID(), ...args.data };
          this.wishlistItems.push(row);
          return row;
        },
      },
      recommendationEvent: {
        findMany: async (args: any) => {
          const where = args?.where || {};
          let rows = this.recEvents
            .filter((row) => {
              if (where.eventType && row.eventType !== where.eventType) return false;
              if (where.orderId && row.orderId !== where.orderId) return false;
              if (where.productId && row.productId !== where.productId) return false;
              if (where.metadata?.contains && !String(row.metadata || '').includes(where.metadata.contains)) {
                return false;
              }
              return true;
            })
            .sort((a, b) => String(a.id).localeCompare(String(b.id)));
          if (args?.cursor?.id) {
            const idx = rows.findIndex((r) => r.id === args.cursor.id);
            rows = idx >= 0 ? rows.slice(idx + (args.skip || 0)) : [];
          }
          if (typeof args?.take === 'number') {
            rows = rows.slice(0, args.take);
          }
          return rows;
        },
        create: async (args: any) => {
          await new Promise((r) => setTimeout(r, 1));
          if (this.failNextRecCreate) {
            this.failNextRecCreate = false;
            throw new Error('Simulated transient PG write failure');
          }
          const row = { id: crypto.randomUUID(), ...args.data };
          this.recEvents.push(row);
          return row;
        },
        updateMany: async (args: any) => {
          let count = 0;
          for (const row of this.recEvents) {
            if (row.sessionId === args.where.sessionId && row.userId === args.where.userId) {
              row.userId = args.data.userId;
              count++;
            }
          }
          return { count };
        },
      },
      analyticsEvent: {
        findFirst: async (args: any) => {
          return (
            this.analyticsEvents.find(
              (a) =>
                a.eventType === args.where.eventType &&
                a.sessionId === args.where.sessionId
            ) || null
          );
        },
        create: async (args: any) => {
          await new Promise((r) => setTimeout(r, 1));
          const row = { id: crypto.randomUUID(), ...args.data };
          this.analyticsEvents.push(row);
          return row;
        },
      },
    };
    try {
      return await fn(tx);
    } catch (err) {
      if (snap) this.restore(snap);
      throw err;
    } finally {
      for (const rel of acquiredLocks.reverse()) rel();
      releaseMutex();
    }
  }
}

function makeMockRes() {
  let statusCode = 200;
  let body: any = null;
  const res: any = {
    status(c: number) {
      statusCode = c;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    },
    getStatus: () => statusCode,
    getBody: () => body,
  };
  return res;
}

async function run() {
  console.log('==================================================================');
  console.log('SOUQNAA PRE-STAGING SAFETY & CONCURRENCY AUDIT — TEST SUITE');
  console.log('==================================================================\n');

  // ── 1. Single authoritative ORDER_COMPLETED producer check ──
  await test('1. order.routes.ts removes duplicate ORDER_COMPLETED while preserving PURCHASE; state-machine emits per sellerOrderId', () => {
    const orderRoutesPath = path.resolve(__dirname, '../../orders/order.routes.ts');
    const stateMachinePath = path.resolve(__dirname, '../../orders/order.state-machine.ts');
    const orderRoutesSrc = fs.readFileSync(orderRoutesPath, 'utf8');
    const stateMachineSrc = fs.readFileSync(stateMachinePath, 'utf8');

    assert.ok(orderRoutesSrc.includes('RecommendationEventType.PURCHASE'), 'PURCHASE tracking must be preserved');
    assert.ok(orderRoutesSrc.includes('purchase:${newOrder.id}:${it.productId}'), 'PURCHASE must have deterministic eventId');
    assert.strictEqual(
      orderRoutesSrc.includes('RecommendationEventType.ORDER_COMPLETED'),
      false,
      'order.routes.ts must NOT emit duplicate ORDER_COMPLETED events'
    );
    assert.ok(
      stateMachineSrc.includes('RecommendationEventType.ORDER_COMPLETED'),
      'order.state-machine.ts must be the single authoritative ORDER_COMPLETED producer'
    );
    assert.ok(
      stateMachineSrc.includes('order_completed:${sellerOrder.id}:${pid}'),
      'ORDER_COMPLETED eventId must be keyed per (sellerOrder.id, productId)'
    );
  });

  // ── 2. Advisory lock hashing determinism ──
  await test('2. hashLockKey produces deterministic signed 64-bit bigint keys across namespaces', () => {
    const k1 = hashLockKey('rec_evt_id', 'order_completed:so1:p1');
    const k2 = hashLockKey('rec_evt_id', 'order_completed:so1:p1');
    const k3 = hashLockKey('rec_evt_id', 'order_completed:so2:p1');
    const k4 = hashLockKey('guest_rec_merge', 'order_completed:so1:p1');
    assert.strictEqual(typeof k1, 'bigint');
    assert.strictEqual(k1, k2);
    assert.notStrictEqual(k1, k3);
    assert.notStrictEqual(k1, k4);
  });

  // ── 3–6. Durable atomic PostgreSQL event deduplication tests ──
  const store = new MockPgStore();
  const origTx = prisma.$transaction;
  const origProdUnique = prisma.product.findUnique;
  const origRecCreate = prisma.recommendationEvent.create;
  const origRedisSet = redisService.set;
  const origRedisGet = redisService.get;
  const origRedisIncr = redisService.incr;
  const origRedisExpire = redisService.expire;
  const origBump = redisService.bumpCacheVersion;
  const origDelMany = redisService.delMany;

  let redisCalls = 0;
  try {
    (prisma as any).$transaction = (fn: any) => store.runTransaction(fn);
    (prisma.product as any).findUnique = async () => ({
      categoryId: 'cat-1',
      store: { sellerId: 'seller-1' },
    });
    (prisma.recommendationEvent as any).create = async (args: any) => {
      const row = { id: crypto.randomUUID(), ...args.data };
      store.recEvents.push(row);
      return row;
    };
    // Simulate Redis disabled / empty across restarts
    (redisService as any).get = async () => null;
    (redisService as any).set = async () => {
      redisCalls++;
    };
    (redisService as any).incr = async () => 1;
    (redisService as any).expire = async () => {};
    (redisService as any).bumpCacheVersion = async () => {};
    (redisService as any).delMany = async () => {};

    await test('3. 20 concurrent requests with identical eventId persist EXACTLY 1 event', async () => {
      store.recEvents.length = 0;
      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          eventCollectorService.ingestBatch([
            {
              userId: 'buyer-1',
              sessionId: 'user_buyer-1',
              eventType: RecommendationEventType.ORDER_COMPLETED,
              productId: 'prod-1',
              orderId: 'ord-1',
              metadata: { eventId: 'order_completed:so-1:prod-1', source: 'state_machine_delivery' },
            },
          ])
        )
      );
      const totalAccepted = results.reduce((s, r) => s + r.accepted, 0);
      assert.strictEqual(totalAccepted, 1, `Expected 1 accepted, got ${totalAccepted}`);
      assert.strictEqual(store.recEvents.length, 1, `Expected 1 DB row, got ${store.recEvents.length}`);
    });

    await test('4. Multiple seller orders & products produce 1 event per (sellerOrderId, productId); repeat delivery deduplicates', async () => {
      store.recEvents.length = 0;
      const pairs = [
        { so: 'so-A', pid: 'p1' },
        { so: 'so-A', pid: 'p2' },
        { so: 'so-B', pid: 'p1' },
      ];
      // Deliver twice (initial + repeat)
      for (let round = 0; round < 2; round++) {
        for (const pair of pairs) {
          await eventCollectorService.ingestBatch([
            {
              userId: 'buyer-2',
              sessionId: 'user_buyer-2',
              eventType: RecommendationEventType.ORDER_COMPLETED,
              productId: pair.pid,
              orderId: 'ord-multi',
              metadata: { eventId: `order_completed:${pair.so}:${pair.pid}`, sellerOrderId: pair.so },
            },
          ]);
        }
      }
      assert.strictEqual(store.recEvents.length, 3);
    });

    await test('5. Transient DB failure does NOT poison eventId — retry succeeds cleanly', async () => {
      store.recEvents.length = 0;
      store.failNextRecCreate = true;
      const attempt1 = await eventCollectorService.ingestBatch([
        {
          userId: 'buyer-3',
          sessionId: 'user_buyer-3',
          eventType: RecommendationEventType.PURCHASE,
          productId: 'prod-retry',
          orderId: 'ord-retry',
          metadata: { eventId: 'purchase:ord-retry:prod-retry' },
        },
      ]);
      assert.strictEqual(attempt1.accepted, 0);
      assert.strictEqual(store.recEvents.length, 0);

      // Retry after DB recovery (Redis still empty / disabled)
      const attempt2 = await eventCollectorService.ingestBatch([
        {
          userId: 'buyer-3',
          sessionId: 'user_buyer-3',
          eventType: RecommendationEventType.PURCHASE,
          productId: 'prod-retry',
          orderId: 'ord-retry',
          metadata: { eventId: 'purchase:ord-retry:prod-retry' },
        },
      ]);
      assert.strictEqual(attempt2.accepted, 1);
      assert.strictEqual(store.recEvents.length, 1);
    });

    await test('6. Multi-instance & restart simulation deduplicates via PG; prefix IDs (evt_1 vs evt_10) & >10 overlapping rows handled; events without eventId persist', async () => {
      store.recEvents.length = 0;
      const instanceA = new EventCollectorService();
      const instanceB = new EventCollectorService();

      const rA = await instanceA.ingestBatch([
        {
          userId: 'u1',
          sessionId: 'user_u1',
          eventType: RecommendationEventType.PURCHASE,
          productId: 'p1',
          orderId: 'o1',
          metadata: { eventId: 'evt_1' },
        },
      ]);
      // Seed 15 overlapping rows (`evt_10`..`evt_114`) so any finite take:10 bug would miss `evt_1`
      for (let i = 0; i < 15; i++) {
        store.recEvents.push({
          id: `0000-overlap-${String(i).padStart(2, '0')}`,
          eventType: RecommendationEventType.PURCHASE,
          orderId: 'o1',
          productId: 'p1',
          userId: 'u1',
          sessionId: 'user_u1',
          metadata: JSON.stringify({ eventId: `evt_1${i}` }),
        });
      }
      const rB_dup = await instanceB.ingestBatch([
        {
          userId: 'u1',
          sessionId: 'user_u1',
          eventType: RecommendationEventType.PURCHASE,
          productId: 'p1',
          orderId: 'o1',
          metadata: { eventId: 'evt_1' },
        },
      ]);
      const rB_prefix = await instanceB.ingestBatch([
        {
          userId: 'u1',
          sessionId: 'user_u1',
          eventType: RecommendationEventType.PURCHASE,
          productId: 'p1',
          orderId: 'o1',
          metadata: { eventId: 'evt_199' },
        },
      ]);
      const rNoId1 = await instanceA.ingestBatch([
        {
          userId: 'u1',
          sessionId: 'user_u1',
          eventType: RecommendationEventType.ADD_TO_CART,
          productId: 'p1',
        },
      ]);
      const rNoId2 = await instanceB.ingestBatch([
        {
          userId: 'u1',
          sessionId: 'user_u1',
          eventType: RecommendationEventType.ADD_TO_CART,
          productId: 'p1',
        },
      ]);
      assert.strictEqual(rA.accepted, 1);
      assert.strictEqual(rB_dup.accepted, 0, 'Duplicate evt_1 must still be blocked past 15 overlapping rows');
      assert.strictEqual(rB_prefix.accepted, 1);
      assert.strictEqual(rNoId1.accepted, 1);
      assert.strictEqual(rNoId2.accepted, 1);
      assert.strictEqual(store.recEvents.length, 19);
      assert.ok(redisCalls >= 0);
    });

    // ── 7. Guest session ID validation ──
    await test('7. Rejects reserved, user_*, and malformed guest session IDs; accepts valid UUID v4', () => {
      const bad = [
        '',
        '   ',
        'guest',
        'anonymous_session',
        'customer_session',
        'anonymous_search',
        'authenticated_session',
        'unknown_session',
        'user_12345678-1234-4123-8123-123456789abc',
        'not-a-uuid',
        'abc',
        null,
        undefined,
        12345,
      ];
      for (const b of bad) {
        assert.strictEqual(GuestService.isValidGuestSessionId(b), false, `Must reject: ${String(b)}`);
        assert.strictEqual(isValidMergeableGuestSessionId(b), false, `Collector must reject: ${String(b)}`);
      }
      const valid = crypto.randomUUID();
      assert.strictEqual(GuestService.isValidGuestSessionId(valid), true);
      assert.strictEqual(isValidMergeableGuestSessionId(valid), true);
    });

    // ── 8. Browsing-only guest merge, replay, concurrency & cross-user hijack ──
    const origCartFind = prisma.cart.findUnique;
    const origCartCreate = prisma.cart.create;
    const origWishFind = prisma.wishlist.findUnique;
    const origWishCreate = prisma.wishlist.create;
    try {
      (prisma.cart as any).findUnique = async () => null;
      (prisma.cart as any).create = async (args: any) => {
        store.carts.push(args.data);
        return { id: 'c1', ...args.data };
      };
      (prisma.wishlist as any).findUnique = async () => null;
      (prisma.wishlist as any).create = async (args: any) => {
        store.wishlists.push(args.data);
        return { id: 'w1', ...args.data };
      };

      await test('8. Browsing-only guest merge creates ZERO empty Cart/Wishlist rows, merges events once, blocks cross-user hijack & concurrent replays', async () => {
        store.recEvents.length = 0;
        store.analyticsEvents.length = 0;
        store.carts.length = 0;
        store.wishlists.length = 0;

        const guestSid = crypto.randomUUID();
        // Seed 2 anonymous events + 1 already-owned event belonging to victim
        store.recEvents.push(
          { id: 'e1', sessionId: guestSid, userId: null, eventType: 'PRODUCT_VIEW', productId: 'p1' },
          { id: 'e2', sessionId: guestSid, userId: null, eventType: 'PRODUCT_CLICK', productId: 'p2' },
          { id: 'e3', sessionId: guestSid, userId: 'victim-id', eventType: 'PRODUCT_VIEW', productId: 'p3' }
        );

        // 10 concurrent merge calls for User A
        const concurrent = await Promise.all(
          Array.from({ length: 10 }, () =>
            GuestService.mergeSession('user-A', {
              guestSessionId: guestSid,
              cartItems: [],
              wishlistItems: [],
            })
          )
        );
        assert.strictEqual(concurrent.every((c) => c.success === true), true);
        assert.strictEqual(store.carts.length, 0, 'Must NOT create empty Cart row');
        assert.strictEqual(store.wishlists.length, 0, 'Must NOT create empty Wishlist row');
        assert.strictEqual(store.recEvents[0].userId, 'user-A');
        assert.strictEqual(store.recEvents[1].userId, 'user-A');
        assert.strictEqual(store.recEvents[2].userId, 'victim-id', 'Must NEVER overwrite another user event');
        assert.strictEqual(
          store.analyticsEvents.filter((a) => a.eventType === 'GUEST_SESSION_MERGED').length,
          1,
          'Exactly 1 durable merge marker'
        );

        // Cross-user hijack attempt (User B tries same guestSid)
        let conflictErr: any = null;
        try {
          await GuestService.mergeSession('user-B', {
            guestSessionId: guestSid,
            cartItems: [],
            wishlistItems: [],
          });
        } catch (e) {
          conflictErr = e;
        }
        assert.strictEqual(conflictErr?.statusCode, 409, 'Cross-user guest merge must return 409');

        // Reserved ID rejected at service layer
        let badErr: any = null;
        try {
          await GuestService.mergeSession('user-A', {
            guestSessionId: 'anonymous_session',
            cartItems: [],
            wishlistItems: [],
          });
        } catch (e) {
          badErr = e;
        }
        assert.strictEqual(badErr?.statusCode, 400, 'Reserved guestSessionId must return 400');
      });

      await test('8b. Partial cart-merge & wishlist-merge failures roll back cleanly and allow full retry without duplicates', async () => {
        store.recEvents.length = 0;
        store.analyticsEvents.length = 0;
        store.carts.length = 0;
        store.cartItems.length = 0;
        store.wishlists.length = 0;
        store.wishlistItems.length = 0;
        store.products = [
          { id: 'p1', nameAr: 'P1', nameEn: 'P1', price: 100, variants: [], inventory: { quantity: 10, reserved: 0 } },
          { id: 'p2', nameAr: 'P2', nameEn: 'P2', price: 200, variants: [], inventory: { quantity: 10, reserved: 0 } },
        ];
        const guestSid = crypto.randomUUID();
        store.recEvents.push({ id: 're-1', sessionId: guestSid, userId: null, eventType: 'PRODUCT_VIEW', productId: 'p1' });

        // Failure halfway through cart merge (on 2nd cart item)
        (store as any).cartItemCreateCounter = 0;
        store.failOnCartItemCreateNumber = 2;
        await assert.rejects(
          () =>
            GuestService.mergeSession('user-R', {
              guestSessionId: guestSid,
              cartItems: [
                { productId: 'p1', quantity: 1 },
                { productId: 'p2', quantity: 2 },
              ],
              wishlistItems: [{ productId: 'p1', addedPrice: 100 }],
            }),
          /mid-cart-merge failure/
        );
        assert.strictEqual(store.carts.length, 0, 'Cart creation must roll back');
        assert.strictEqual(store.cartItems.length, 0, 'Partial cart items must roll back');
        assert.strictEqual(store.analyticsEvents.length, 0, 'Completion marker must NOT commit on failure');
        assert.strictEqual(store.recEvents[0].userId, null, 'Rec events must NOT be attached on rollback');

        // Failure halfway through wishlist merge (on 2nd wishlist item)
        (store as any).wishlistItemCreateCounter = 0;
        store.failOnWishlistItemCreateNumber = 2;
        await assert.rejects(
          () =>
            GuestService.mergeSession('user-R', {
              guestSessionId: guestSid,
              cartItems: [
                { productId: 'p1', quantity: 1 },
                { productId: 'p2', quantity: 2 },
              ],
              wishlistItems: [
                { productId: 'p1', addedPrice: 100 },
                { productId: 'p2', addedPrice: 200 },
              ],
            }),
          /mid-wishlist-merge failure/
        );
        assert.strictEqual(store.carts.length, 0, 'Cart must roll back when wishlist fails');
        assert.strictEqual(store.wishlists.length, 0, 'Wishlist must roll back');
        assert.strictEqual(store.wishlistItems.length, 0, 'Partial wishlist items must roll back');
        assert.strictEqual(store.analyticsEvents.length, 0, 'No marker committed after wishlist failure');

        // Legitimate owner retries -> succeeds cleanly, no duplicates
        const ok = await GuestService.mergeSession('user-R', {
          guestSessionId: guestSid,
          cartItems: [
            { productId: 'p1', quantity: 1 },
            { productId: 'p2', quantity: 2 },
          ],
          wishlistItems: [
            { productId: 'p1', addedPrice: 100 },
            { productId: 'p2', addedPrice: 200 },
          ],
        });
        assert.strictEqual(ok.success, true);
        assert.strictEqual(ok.mergedCartItemCount, 2);
        assert.strictEqual(ok.mergedWishlistItemCount, 2);
        assert.strictEqual(store.cartItems.length, 2);
        assert.strictEqual(store.wishlistItems.length, 2);
        assert.strictEqual(store.recEvents[0].userId, 'user-R');
        assert.strictEqual(
          store.analyticsEvents.filter((a) => a.eventType === 'GUEST_SESSION_MERGED').length,
          1
        );

        // Concurrent replay after retry must not duplicate anything
        const replay = await GuestService.mergeSession('user-R', {
          guestSessionId: guestSid,
          cartItems: [{ productId: 'p1', quantity: 1 }],
          wishlistItems: [{ productId: 'p1', addedPrice: 100 }],
        });
        assert.strictEqual(replay.mergedCartItemCount, 0);
        assert.strictEqual(store.cartItems.length, 2);
        assert.strictEqual(store.wishlistItems.length, 2);
      });

      await test('8c. Concurrent cross-account claim allows exactly 1 winner and rejects loser with 409', async () => {
        store.recEvents.length = 0;
        store.analyticsEvents.length = 0;
        store.carts.length = 0;
        store.cartItems.length = 0;
        store.wishlists.length = 0;
        store.wishlistItems.length = 0;

        const guestSid = crypto.randomUUID();
        store.recEvents.push({ id: 'race-1', sessionId: guestSid, userId: null, eventType: 'PRODUCT_VIEW', productId: 'p1' });

        const outcomes = await Promise.allSettled([
          GuestService.mergeSession('user-X', { guestSessionId: guestSid, cartItems: [], wishlistItems: [] }),
          GuestService.mergeSession('user-Y', { guestSessionId: guestSid, cartItems: [], wishlistItems: [] }),
        ]);
        const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
        const rejected = outcomes.filter((o) => o.status === 'rejected') as PromiseRejectedResult[];
        assert.strictEqual(fulfilled.length, 1, 'Exactly one user must claim the session');
        assert.strictEqual(rejected.length, 1, 'Second concurrent claimant must fail');
        assert.strictEqual(rejected[0].reason?.statusCode, 409);
      });
    } finally {
      (prisma.cart as any).findUnique = origCartFind;
      (prisma.cart as any).create = origCartCreate;
      (prisma.wishlist as any).findUnique = origWishFind;
      (prisma.wishlist as any).create = origWishCreate;
    }
  } finally {
    (prisma as any).$transaction = origTx;
    (prisma.product as any).findUnique = origProdUnique;
    (prisma.recommendationEvent as any).create = origRecCreate;
    (redisService as any).set = origRedisSet;
    (redisService as any).get = origRedisGet;
    (redisService as any).incr = origRedisIncr;
    (redisService as any).expire = origRedisExpire;
    (redisService as any).bumpCacheVersion = origBump;
    (redisService as any).delMany = origDelMany;
  }

  // ── 9. Legacy AdminRecommendationController.getAnalytics honesty ──
  await test('9. Admin getAnalytics returns null (never fabricated 100%/0%) when RecommendationMetric is empty, and exact values when populated', async () => {
    const origEvCount = prisma.recommendationEvent.count;
    const origAnCount = prisma.analyticsEvent.count;
    const origModelFind = prisma.recommendationModel.findMany;
    const origMetricFind = prisma.recommendationMetric.findMany;
    const origGroupBy = prisma.recommendationEvent.groupBy;
    const origProfCount = prisma.userRecommendationProfile.count;
    try {
      (prisma.recommendationEvent as any).count = async () => 10;
      (prisma.analyticsEvent as any).count = async () => 0;
      (prisma.recommendationModel as any).findMany = async () => [];
      (prisma.recommendationEvent as any).groupBy = async () => [];
      (prisma.userRecommendationProfile as any).count = async () => 2;

      // Case A: NO RecommendationMetric records
      (prisma.recommendationMetric as any).findMany = async () => [];
      const resA = makeMockRes();
      await adminRecommendationController.getAnalytics({} as any, resA);
      const dataA = resA.getBody().data;
      assert.strictEqual(dataA.coverage, null);
      assert.strictEqual(dataA.coldStartPercentage, null);
      assert.strictEqual(dataA.fallbackPercentage, null);
      assert.strictEqual(dataA.ctr, null);
      assert.strictEqual(dataA.conversionRate, null);
      assert.strictEqual(dataA.metricsAvailability.hasDailyMetrics, false);
      assert.strictEqual(dataA.metricsAvailability.coverage, 'unavailable');

      // Case B: Valid populated RecommendationMetric record
      (prisma.recommendationMetric as any).findMany = async () => [
        {
          date: new Date('2026-12-27T00:00:00Z'),
          ctr: 4.5,
          conversionRate: 2.1,
          coverage: 83.3,
          coldStartPercentage: 25.0,
          fallbackPercentage: 40.0,
        },
      ];
      const resB = makeMockRes();
      await adminRecommendationController.getAnalytics({} as any, resB);
      const dataB = resB.getBody().data;
      assert.strictEqual(dataB.coverage, 83.3);
      assert.strictEqual(dataB.coldStartPercentage, 25.0);
      assert.strictEqual(dataB.fallbackPercentage, 40.0);
      assert.strictEqual(dataB.ctr, 4.5);
      assert.strictEqual(dataB.conversionRate, 2.1);
      assert.strictEqual(dataB.metricsAvailability.hasDailyMetrics, true);
      assert.strictEqual(dataB.metricsAvailability.coverage, 'measured');
    } finally {
      (prisma.recommendationEvent as any).count = origEvCount;
      (prisma.analyticsEvent as any).count = origAnCount;
      (prisma.recommendationModel as any).findMany = origModelFind;
      (prisma.recommendationMetric as any).findMany = origMetricFind;
      (prisma.recommendationEvent as any).groupBy = origGroupBy;
      (prisma.userRecommendationProfile as any).count = origProfCount;
    }
  });

  console.log(`\nSUMMARY: ${passed}/${total} PRE-STAGING SAFETY TESTS PASSED`);
}

run()
  .catch((err) => {
    console.error('Fatal test error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await redis.disconnect().catch(() => {});
    await prisma.$disconnect().catch(() => {});
  });

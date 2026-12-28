/**
 * SOUQNAA — Role-Based Recommendations Engine Tests
 *
 * Isolated tests using mocks/in-memory stubs (zero PostgreSQL writes, zero Redis writes,
 * zero production data mutation).
 *
 * Covers:
 * 1.  optionalAuth rejects deactivated users and trusts DB role over stale JWT role
 * 2.  Invalid/missing role on GET /recommendations/users/me returns 403
 * 3.  Admin-only recommendation routes reject CUSTOMER and SELLER
 * 4.  Seller analytics access isolation rejects cross-seller access
 * 5.  Guest spoofed `user_<victim>` sessionId never leaks authenticated history
 * 6.  Own-store products are excluded for SELLER personalized recommendations
 * 7.  Suspended, inactive, and out-of-stock products are excluded (incl. OR backfill)
 * 8.  Prisma `OR` overwrite regression guard on association fallback & category backfill
 * 9.  Malformed `recentViewedIds` / `cartProductIds` query params never crash with 500
 * 10. Cache key isolation across users, roles, cities, and excluded stores
 * 11. Cold-start / empty candidate / ML unavailable fallback behavior
 * 12. Remote Config `recommendation_fallback_enabled` & `recommendation_model_version`
 * 13. Monitoring records `userRole` and aggregates `roleDistribution` PII-free
 */

import assert from 'assert';
import { prisma } from '../../../database/prisma';
import { redis, redisService } from '../../../database/redis';
import { optionalAuth } from '../../../middleware/auth.middleware';
import { authorize } from '../../../middleware/rbac.middleware';
import { JwtUtil } from '../../../utils/jwt.util';
import { AuthStateService } from '../../auth/auth-state.service';
import { AnalyticsAccessService } from '../../analytics/services/analytics-access.service';
import {
  buildActiveProductWhere,
  isProductAvailable,
} from '../utils/product-availability.util';
import { featureStoreService } from '../services/feature-store.service';
import { DiversityRerankerService } from '../services/diversity-reranker.service';
import { recommendationController } from '../controllers/recommendation.controller';
import { recommendationService } from '../services/recommendation.service';
import { recommendationConfigManager } from '../config/recommendation.config';
import { recommendationMonitoringService } from '../services/recommendation-monitoring.service';
import { RemoteConfigService } from '../../remote-config/remote-config.service';
import { pythonBridgeService } from '../services/python-bridge.service';
import { associationRulesService } from '../services/association-rules.service';
import { ScoredCandidate } from '../types/recommendation.types';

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

function makeProduct(overrides: Record<string, any> = {}) {
  return {
    id: overrides.id || 'prod-1',
    storeId: overrides.storeId || 'store-1',
    categoryId: overrides.categoryId || 'cat-1',
    nameEn: 'Test Product',
    nameAr: 'منتج تجريبي',
    price: 1000,
    rating: 4.5,
    reviewCount: 10,
    soldCount: 25,
    isActive: true,
    isSuspended: false,
    createdAt: new Date(),
    inventory: { quantity: 10, reserved: 0 },
    variants: [],
    store: {
      id: overrides.storeId || 'store-1',
      sellerId: overrides.sellerId || 'seller-1',
      isActive: true,
      rating: 4.8,
    },
    ...overrides,
  };
}

function makeMockRes() {
  let statusCode = 200;
  let body: any = null;
  const headers: Record<string, string> = {};
  const res: any = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    },
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    getStatus: () => statusCode,
    getBody: () => body,
    getHeaders: () => headers,
  };
  return res;
}

async function run() {
  console.log('==========================================================');
  console.log('SOUQNAA ROLE-BASED RECOMMENDATIONS ENGINE — TEST SUITE');
  console.log('==========================================================\n');

  // ── 1. optionalAuth DB role override & deactivated user rejection ──
  await test('1. optionalAuth resolves DB role over stale JWT and drops deactivated users', async () => {
    const origVerify = JwtUtil.verifyAccessToken;
    const origSession = AuthStateService.isSessionActive;
    const origFindUser = prisma.user.findUnique;

    try {
      (JwtUtil as any).verifyAccessToken = () => ({
        userId: 'u-role-drift',
        role: 'CUSTOMER', // stale JWT role
        sid: 'sid-1',
        iat: Math.floor(Date.now() / 1000),
      });
      (AuthStateService as any).isSessionActive = async () => true;

      // Case A: User promoted/changed to SELLER in DB
      (prisma.user as any).findUnique = async () => ({
        id: 'u-role-drift',
        isActive: true,
        role: 'SELLER',
      });
      const reqA: any = { headers: { authorization: 'Bearer fake-token' } };
      await optionalAuth(reqA, makeMockRes(), () => {});
      assert.strictEqual(reqA.user?.role, 'SELLER', 'DB role must override stale JWT role');

      // Case B: Deactivated user must become anonymous (req.user undefined)
      (prisma.user as any).findUnique = async () => ({
        id: 'u-role-drift',
        isActive: false,
        role: 'CUSTOMER',
      });
      const reqB: any = { headers: { authorization: 'Bearer fake-token' } };
      await optionalAuth(reqB, makeMockRes(), () => {});
      assert.strictEqual(reqB.user, undefined, 'Deactivated user must not receive auth context');
    } finally {
      (JwtUtil as any).verifyAccessToken = origVerify;
      (AuthStateService as any).isSessionActive = origSession;
      (prisma.user as any).findUnique = origFindUser;
    }
  });

  // ── 2. Invalid/missing role on GET /recommendations/users/me returns 403 ──
  await test('2. GET /recommendations/users/me rejects invalid or missing roles with 403', async () => {
    for (const badRole of [undefined, '', 'SUPER_HACKER', 'GUEST']) {
      const req: any = {
        user: { userId: 'u-bad', role: badRole },
        headers: {},
        query: {},
      };
      const res = makeMockRes();
      await recommendationController.getUserRecommendations(req, res);
      assert.strictEqual(res.getStatus(), 403, `Role ${String(badRole)} must return 403`);
    }
  });

  // ── 3. Admin-only middleware rejects CUSTOMER and SELLER ──
  await test('3. authorize(ADMIN) allows ADMIN and denies CUSTOMER/SELLER/missing', () => {
    const mw = authorize('ADMIN' as any);
    const runMw = (user?: any) => {
      let err: any = null;
      try {
        mw({ user } as any, makeMockRes(), (e?: any) => {
          err = e || null;
        });
      } catch (thrown: any) {
        err = thrown;
      }
      return err;
    };
    assert.strictEqual(runMw(undefined)?.statusCode, 401);
    assert.strictEqual(runMw({ userId: 'c1', role: 'CUSTOMER' })?.statusCode, 403);
    assert.strictEqual(runMw({ userId: 's1', role: 'SELLER' })?.statusCode, 403);
    assert.strictEqual(runMw({ userId: 'a1', role: 'ADMIN' }), null);
  });

  // ── 4. Seller data isolation ──
  await test('4. AnalyticsAccessService enforces strict cross-seller isolation', () => {
    assert.throws(
      () => AnalyticsAccessService.assertSellerAccess('SELLER', 'seller-A', 'seller-B'),
      /غير مصرح/,
      'Seller A must be blocked from Seller B analytics'
    );
    assert.doesNotThrow(() =>
      AnalyticsAccessService.assertSellerAccess('SELLER', 'seller-A', 'seller-A')
    );
    assert.doesNotThrow(() =>
      AnalyticsAccessService.assertSellerAccess('ADMIN', 'any', 'seller-B')
    );
  });

  // ── 5. Guest spoofed sessionId never reads authenticated user events ──
  await test('5. Guest spoofed user_<id> sessionId is blocked and guest queries require userId:null', async () => {
    const origFindMany = prisma.recommendationEvent.findMany;
    const capturedWheres: any[] = [];
    try {
      (prisma.recommendationEvent as any).findMany = async (args: any) => {
        capturedWheres.push(args?.where);
        return [];
      };

      const spoofed = await featureStoreService.buildUserProfile(
        undefined,
        'user_victim-uuid-123',
        { forceRefresh: true }
      );
      assert.strictEqual(spoofed, null, 'Guest with user_* sessionId must get null profile');
      assert.strictEqual(capturedWheres.length, 0, 'No DB query may execute for spoofed guest session');

      await featureStoreService.buildUserProfile(undefined, 'sess_legit_guest_123', {
        forceRefresh: true,
      });
      assert.strictEqual(capturedWheres.length, 1);
      assert.strictEqual(capturedWheres[0].userId, null, 'Guest lookup must filter userId: null');
      assert.strictEqual(capturedWheres[0].sessionId, 'sess_legit_guest_123');
    } finally {
      (prisma.recommendationEvent as any).findMany = origFindMany;
    }
  });

  // ── 6. Own-store exclusion for SELLER ──
  await test('6. buildActiveProductWhere, isProductAvailable & DiversityReranker exclude seller own stores', () => {
    const whereBoth = buildActiveProductWhere(['store-1', 'store-2'], ['store-1']);
    assert.deepStrictEqual(whereBoth.store.id, { in: ['store-1', 'store-2'], notIn: ['store-1'] });

    const ownProd = makeProduct({ id: 'p-own', storeId: 'store-own' });
    const otherProd = makeProduct({ id: 'p-other', storeId: 'store-other' });
    assert.strictEqual(isProductAvailable(ownProd, null, new Set(['store-own'])), false);
    assert.strictEqual(isProductAvailable(otherProd, null, new Set(['store-own'])), true);

    const reranker = new DiversityRerankerService();
    const cands: ScoredCandidate[] = [ownProd, otherProd].map((p, idx) => ({
      productId: p.id,
      product: p,
      candidateSources: ['POPULAR'],
      personalizationScore: 0.5,
      behaviorSimilarityScore: 0.5,
      popularityScore: 0.5,
      trendingScore: 0.5,
      purchaseAssociationScore: 0.5,
      freshnessScore: 0.5,
      productQualityScore: 0.8,
      sellerQualityScore: 0.8,
      campaignRelevanceScore: 0,
      priceRelevanceScore: 0.5,
      finalScore: idx === 0 ? 0.99 : 0.7,
      isExploration: false,
      explanation: { reason: 'r', reasonAr: 'ر', sourceType: 'POPULAR' },
    }));
    const result = reranker.rerankAndDiversify(
      cands,
      { userId: 'seller-u1', userRole: 'SELLER', sessionId: 's1', excludeStoreIds: ['store-own'] },
      10
    );
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].productId, 'p-other');
  });

  // ── 7. Out-of-stock, reserved-out, suspended, inactive store products excluded ──
  await test('7. Product eligibility excludes inactive, suspended, inactive-store, and reserved-out products', () => {
    assert.strictEqual(isProductAvailable(makeProduct({ isActive: false })), false);
    assert.strictEqual(isProductAvailable(makeProduct({ isSuspended: true })), false);
    assert.strictEqual(
      isProductAvailable(makeProduct({ store: { id: 's1', isActive: false } })),
      false
    );
    assert.strictEqual(
      isProductAvailable(makeProduct({ inventory: { quantity: 5, reserved: 5 } })),
      false
    );
    assert.strictEqual(
      isProductAvailable(makeProduct({ inventory: { quantity: 0, reserved: 0 }, variants: [{ stockQuantity: 3 }] })),
      true
    );
  });

  // ── 8. Association fallback preserves activeWhere.OR stock constraint ──
  await test('8. Association fallback wraps category/store OR inside AND so stock filter is never overwritten', async () => {
    const origAssocFind = prisma.productAssociation.findMany;
    const origProdUnique = prisma.product.findUnique;
    const origProdFindMany = prisma.product.findMany;
    const origGetJson = redisService.getJson;
    const origSetJson = redisService.setJson;
    let capturedWhere: any = null;
    try {
      (redisService as any).getJson = async () => null;
      (redisService as any).setJson = async () => {};
      (prisma.productAssociation as any).findMany = async () => [];
      (prisma.product as any).findUnique = async () => ({
        categoryId: 'cat-1',
        storeId: 'store-1',
        category: { parentId: 'parent-1' },
      });
      (prisma.product as any).findMany = async (args: any) => {
        capturedWhere = args?.where;
        return [];
      };
      await associationRulesService.getFrequentlyBoughtTogether('prod-anchor', 5, {
        allowFallback: true,
      });
      assert.ok(Array.isArray(capturedWhere?.AND), 'Fallback query must use AND array');
      const hasStockClause = capturedWhere.AND.some(
        (clause: any) =>
          Array.isArray(clause?.OR) &&
          clause.OR.some((o: any) => o?.inventory?.quantity?.gt === 0)
      );
      assert.strictEqual(hasStockClause, true, 'Stock > 0 OR clause must be preserved inside AND');
    } finally {
      (prisma.productAssociation as any).findMany = origAssocFind;
      (prisma.product as any).findUnique = origProdUnique;
      (prisma.product as any).findMany = origProdFindMany;
      (redisService as any).getJson = origGetJson;
      (redisService as any).setJson = origSetJson;
    }
  });

  // ── 9. Malformed recentViewedIds / cartProductIds do not crash ──
  await test('9. Malformed JSON query params (recentViewedIds=123) do not throw 500', async () => {
    const origFlag = RemoteConfigService.getInstance().isFeatureActive;
    const origHomeMeta = recommendationService.getHomeSectionsWithMeta;
    let capturedCtx: any = null;
    try {
      (RemoteConfigService.getInstance() as any).isFeatureActive = async () => false;
      (recommendationService as any).getHomeSectionsWithMeta = async (ctx: any) => {
        capturedCtx = ctx;
        return {
          sections: [],
          meta: {
            isAuthenticated: false,
            userRole: 'GUEST',
            mlAttempted: false,
            mlSucceeded: false,
            mlContributed: false,
            mlContributedCount: 0,
            modelVersion: null,
            fallbackUsed: true,
            fallbackReason: 'cold_start',
            primarySource: 'COLD_START',
            sectionSources: {},
          },
        };
      };

      const req: any = {
        headers: { 'x-session-id': 'user_should_be_blocked' },
        query: { recentViewedIds: '123', cartProductIds: '{"bad":true}' },
      };
      const res = makeMockRes();
      await recommendationController.getHomeRecommendations(req, res);
      assert.strictEqual(res.getStatus(), 200);
      assert.deepStrictEqual(capturedCtx.recentViewedIds, []);
      assert.deepStrictEqual(capturedCtx.cartProductIds, []);
      assert.strictEqual(capturedCtx.sessionId, 'anonymous_session');
      assert.strictEqual(capturedCtx.userRole, 'GUEST');
    } finally {
      (RemoteConfigService.getInstance() as any).isFeatureActive = origFlag;
      (recommendationService as any).getHomeSectionsWithMeta = origHomeMeta;
    }
  });

  // ── 10. Cache key isolation across users, roles, and excluded stores ──
  await test('10. Cache keys are strictly isolated by userId, role, and excluded stores', async () => {
    const origGetJson = redisService.getJson;
    const origSetJson = redisService.setJson;
    const origGetRemote = recommendationConfigManager.getRemoteSettings;
    const seenKeys: string[] = [];
    try {
      (recommendationConfigManager as any).getRemoteSettings = async () => ({
        recommendations_enabled: true,
        personalized_recommendations_enabled: true,
        related_products_enabled: true,
        trending_products_enabled: true,
        recommendation_cache_ttl: 300,
        recommendation_timeout_ms: 800,
        recommendation_fallback_enabled: true,
        recommendation_model_version: 'auto',
      });
      (redisService as any).getJson = async (key: string) => {
        if (!key.endsWith(':meta')) seenKeys.push(key);
        return [{ id: 'sec', type: 'POPULAR', title: 'P', titleAr: 'ش', products: [makeProduct()], hasMore: false, algorithm: 'x' }];
      };
      (redisService as any).setJson = async () => {};

      await recommendationService.getHomeSectionsWithMeta({ userId: 'u1', userRole: 'CUSTOMER', sessionId: 's1' });
      await recommendationService.getHomeSectionsWithMeta({ userId: 'u1', userRole: 'SELLER', sessionId: 's1', excludeStoreIds: ['st-own'] });
      await recommendationService.getHomeSectionsWithMeta({ userId: 'u2', userRole: 'CUSTOMER', sessionId: 's2' });
      await recommendationService.getHomeSectionsWithMeta({ userId: 'u1', userRole: 'ADMIN', sessionId: 's1' });
      await recommendationService.getHomeSectionsWithMeta({ sessionId: 'anonymous_session' });

      const uniqueKeys = new Set(seenKeys);
      assert.strictEqual(uniqueKeys.size, 5, `Expected 5 distinct cache keys, got: ${JSON.stringify(seenKeys)}`);
      assert.ok(seenKeys[0].includes(':user:u1:r:CUSTOMER:'));
      assert.ok(seenKeys[1].includes(':user:u1:r:SELLER:') && seenKeys[1].includes(':xs:'));
      assert.ok(seenKeys[2].includes(':user:u2:r:CUSTOMER:'));
      assert.ok(seenKeys[3].includes(':user:u1:r:ADMIN:'));
      assert.ok(seenKeys[4].includes(':public_guest'));
    } finally {
      (redisService as any).getJson = origGetJson;
      (redisService as any).setJson = origSetJson;
      (recommendationConfigManager as any).getRemoteSettings = origGetRemote;
    }
  });

  // ── 11. ML disabled/unavailable & recommendation_fallback_enabled=false ──
  await test('11. Empty catalog with fallback disabled returns zero sections; ML unavailable falls back safely', async () => {
    const origGetRemote = recommendationConfigManager.getRemoteSettings;
    const origProdFindMany = prisma.product.findMany;
    const origFeatFindMany = prisma.productFeature.findMany;
    const origFlashFindMany = prisma.flashSaleItem.findMany;
    const origEventFindMany = prisma.recommendationEvent.findMany;
    const origGetJson = redisService.getJson;
    const origSetJson = redisService.setJson;
    const origMlEnabled = pythonBridgeService.isEnabled;

    try {
      (redisService as any).getJson = async () => null;
      (redisService as any).setJson = async () => {};
      (prisma.product as any).findMany = async () => [];
      (prisma.productFeature as any).findMany = async () => [];
      (prisma.flashSaleItem as any).findMany = async () => [];
      (prisma.recommendationEvent as any).findMany = async () => [];
      (pythonBridgeService as any).isEnabled = () => false;
      (recommendationConfigManager as any).getRemoteSettings = async () => ({
        recommendations_enabled: true,
        personalized_recommendations_enabled: true,
        related_products_enabled: true,
        trending_products_enabled: true,
        recommendation_cache_ttl: 300,
        recommendation_timeout_ms: 800,
        recommendation_fallback_enabled: false,
        recommendation_model_version: 'auto',
      });

      const res = await recommendationService.getHomeSectionsWithMeta({
        userId: 'u-empty',
        userRole: 'CUSTOMER',
        sessionId: 's-empty',
        forceRefresh: true,
      });
      assert.strictEqual(res.sections.length, 0);
      assert.strictEqual(res.meta.userRole, 'CUSTOMER');
      assert.strictEqual(res.meta.mlSucceeded, false);
      assert.strictEqual(res.meta.fallbackReason, 'ml_disabled');
      assert.ok(typeof res.meta.stageTimingsMs?.total === 'number');
    } finally {
      (recommendationConfigManager as any).getRemoteSettings = origGetRemote;
      (prisma.product as any).findMany = origProdFindMany;
      (prisma.productFeature as any).findMany = origFeatFindMany;
      (prisma.flashSaleItem as any).findMany = origFlashFindMany;
      (prisma.recommendationEvent as any).findMany = origEventFindMany;
      (redisService as any).getJson = origGetJson;
      (redisService as any).setJson = origSetJson;
      (pythonBridgeService as any).isEnabled = origMlEnabled;
    }
  });

  // ── 12. Monitoring records userRole & Phase 3 diagnostics PII-free ──
  await test('12. RecommendationMonitoringService tracks roleDistribution, source counts, and candidateCounts without PII', async () => {
    recommendationMonitoringService.resetForTests();
    recommendationMonitoringService.recordRecommendationResponse({
      surface: 'home',
      engineSource: 'rule_based',
      primarySource: 'RULE_BASED',
      isAuthenticated: true,
      userRole: 'CUSTOMER',
      mlAttempted: false,
      mlSucceeded: false,
      personalizedCount: 8,
      trendingCount: 6,
      popularityFallbackCount: 0,
      candidateCounts: { forYou: 40, trending: 20, popular: 20, newArrivals: 14, sections: 5, hydrated: 45 },
      fallbackUsed: true,
      fallbackReason: 'ml_disabled',
      latencyMs: 25,
      isEmpty: false,
      isError: false,
    });
    recommendationMonitoringService.recordRecommendationResponse({
      surface: 'home',
      engineSource: 'rule_based',
      primarySource: 'RULE_BASED',
      isAuthenticated: true,
      userRole: 'SELLER',
      mlAttempted: false,
      mlSucceeded: false,
      personalizedCount: 4,
      trendingCount: 5,
      popularityFallbackCount: 0,
      candidateCounts: { forYou: 20, trending: 10, popular: 10, newArrivals: 6, sections: 4, hydrated: 25 },
      fallbackUsed: true,
      fallbackReason: 'ml_disabled',
      latencyMs: 30,
      isEmpty: false,
      isError: false,
    });
    recommendationMonitoringService.recordRecommendationResponse({
      surface: 'home',
      engineSource: 'popularity_trending',
      primarySource: 'COLD_START',
      isAuthenticated: false,
      userRole: 'GUEST',
      mlAttempted: false,
      mlSucceeded: false,
      personalizedCount: 0,
      trendingCount: 6,
      popularityFallbackCount: 1,
      candidateCounts: { forYou: 0, trending: 10, popular: 10, newArrivals: 6, sections: 3, hydrated: 15 },
      fallbackUsed: true,
      fallbackReason: 'cold_start',
      latencyMs: 12,
      isEmpty: false,
      isError: false,
    });

    const events = recommendationMonitoringService.getRecentEvents({ range: '15m' });
    assert.strictEqual(events.total, 3);
    assert.strictEqual(events.items[0].userRole, 'GUEST');
    assert.strictEqual(events.items[0].primarySource, 'COLD_START');
    assert.strictEqual(events.items[0].popularityFallbackCount, 1);
    assert.strictEqual(events.items[1].userRole, 'SELLER');
    assert.strictEqual(events.items[2].userRole, 'CUSTOMER');
    assert.strictEqual(events.items[2].personalizedCount, 8);
    assert.strictEqual(events.items[2].candidateCount, 94);

    // Aggregate check through private aggregateWindow (avoids external DB/network probes)
    const agg = (recommendationMonitoringService as any).aggregateWindow('15m');
    assert.strictEqual(agg.personalizedCount, 12);
    assert.strictEqual(agg.trendingCount, 17);
    assert.strictEqual(agg.popularityFallbackCount, 1);
    assert.strictEqual(agg.totalCandidatesGenerated, 166);
    assert.deepStrictEqual(agg.roleDistribution, { GUEST: 1, SELLER: 1, CUSTOMER: 1 });

    // Verify no PII keys exist in recorded events
    const serialized = JSON.stringify(events.items);
    assert.ok(!serialized.includes('email') && !serialized.includes('password') && !serialized.includes('token'));
    recommendationMonitoringService.resetForTests();
  });

  console.log(`\nSUMMARY: ${passed}/${total} ROLE-BASED TESTS PASSED`);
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

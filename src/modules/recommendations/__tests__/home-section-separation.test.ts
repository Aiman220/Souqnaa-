/**
 * SOUQNAA — Home Recommendation Sections Separation Regression Tests
 *
 * Verifies FOR_YOU, TRENDING, and POPULAR operate independently:
 * 1. Independent normalized ranking profiles & safe weight clamping
 * 2. TRENDING prioritizes recent momentum over historical soldCount
 * 3. POPULAR prioritizes sustained sales & Bayesian rating confidence
 * 4. FOR_YOU prioritizes personalization signals over popularity
 * 5. Missing or zero trendingScore is excluded from TRENDING (never fabricated)
 * 6. Zero duplicate IDs across FOR_YOU, TRENDING, and POPULAR
 * 7. Fewer than 4 unseen items strictly preserves cross-section dedup
 * 8. Insufficient catalog returns fewer items without forcing duplicates
 * 9. Fresh/newly-arrived items are NOT unconditionally injected into TRENDING/POPULAR
 * 10. Inactive products, inactive stores, and fully reserved inventory are excluded
 * 11. Empty candidate pools return []
 * 12. Positional rawScore from non-behavioral channels does not leak into behaviorSimilarityScore
 */

import {
  RankingWeightVector,
  normalizeRankingWeights,
  recommendationConfigManager,
} from '../config/recommendation.config';
import {
  RecommendationRankerV2,
  normalizeTrendingScore,
} from '../services/ranking-engine.service';
import { computeEventTrendingMomentum } from '../services/candidate-generator.service';
import { DiversityRerankerService } from '../services/diversity-reranker.service';
import { CandidateProduct, RecommendationContext } from '../types/recommendation.types';
import { redis } from '../../../database/redis';
import { prisma } from '../../../database/prisma';

let totalTests = 0;
let passedTests = 0;

function assert(condition: boolean, testName: string) {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✓ PASS: ${testName}`);
  } else {
    console.error(`  ✗ FAIL: ${testName}`);
    process.exitCode = 1;
  }
}

function makeProduct(overrides: Record<string, any> & { id: string }) {
  const { id, ...rest } = overrides;
  return {
    id,
    nameEn: `Product ${id}`,
    nameAr: `منتج ${id}`,
    categoryId: `cat_${id}`,
    storeId: `store_${id}`,
    price: 10000,
    rating: 4.5,
    reviewCount: 20,
    soldCount: 10,
    isFeatured: false,
    isActive: true,
    isSuspended: false,
    createdAt: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000), // 60 days old (not fresh)
    store: { id: `store_${id}`, sellerId: `seller_${id}`, rating: 4.5, isActive: true },
    inventory: { quantity: 20, reserved: 0 },
    variants: [],
    productFeature: {
      trendingScore: 0,
      popularityScore: 0,
      freshnessScore: 0.1,
    },
    ...rest,
  };
}

async function runTests() {
  console.log('==============================================================');
  console.log('HOME SECTION SEPARATION (FOR_YOU / TRENDING / POPULAR) TESTS');
  console.log('==============================================================\n');

  const ranker = new RecommendationRankerV2();
  const diversity = new DiversityRerankerService();
  const config = recommendationConfigManager.getConfig();

  // ── 1. Independent & Normalized Weights ──
  console.log('--- 1. Ranking Profile Weights & Validation ---');
  const wForYou = normalizeRankingWeights(config.sectionRankingWeights.FOR_YOU);
  const wTrending = normalizeRankingWeights(config.sectionRankingWeights.TRENDING);
  const wPopular = normalizeRankingWeights(config.sectionRankingWeights.POPULAR);

  const sum = (w: RankingWeightVector) =>
    Object.values(w).reduce((a, b) => a + b, 0);
  assert(Math.abs(sum(wForYou) - 1) < 1e-6, 'FOR_YOU weights normalize to 1.0');
  assert(Math.abs(sum(wTrending) - 1) < 1e-6, 'TRENDING weights normalize to 1.0');
  assert(Math.abs(sum(wPopular) - 1) < 1e-6, 'POPULAR weights normalize to 1.0');
  assert(wForYou.personalization > wForYou.popularity * 10, 'FOR_YOU strongly favors personalization over popularity');
  assert(wTrending.trending >= 0.75 && wTrending.popularity === 0 && wTrending.freshness === 0, 'TRENDING isolates momentum with zero popularity/freshness pollution');
  assert(wPopular.popularity >= 0.55 && wPopular.trending === 0 && wPopular.freshness === 0, 'POPULAR isolates historical popularity with zero trending/freshness pollution');

  const clamped = normalizeRankingWeights(
    { ...wForYou, personalization: -5, popularity: Number.NaN, trending: 2 },
    wPopular
  );
  assert(clamped.personalization === 0 && clamped.popularity === 0 && Math.abs(sum(clamped) - 1) < 1e-6, 'normalizeRankingWeights clamps negative and NaN weights safely');

  assert(config.sectionExplorationRatios.TRENDING === 0, 'TRENDING explorationRatio is 0');
  assert(config.sectionExplorationRatios.POPULAR === 0, 'POPULAR explorationRatio is 0');
  assert(config.sectionExplorationRatios.FOR_YOU > 0 && config.sectionExplorationRatios.FOR_YOU <= 0.2, 'FOR_YOU uses controlled exploration ratio');

  // ── 2. TRENDING responds to momentum, excludes missing/zero trendingScore ──
  console.log('\n--- 2. TRENDING Momentum & Missing/Zero Handling ---');
  const hotMomentum = makeProduct({
    id: 'hot_trend',
    soldCount: 3,
    reviewCount: 2,
    rating: 4.3,
    productFeature: { trendingScore: 4.8, popularityScore: 0, freshnessScore: 0.2 },
  });
  const oldBestSeller = makeProduct({
    id: 'old_bestseller',
    soldCount: 5000,
    reviewCount: 800,
    rating: 4.9,
    productFeature: { trendingScore: 0, popularityScore: 5000, freshnessScore: 0.05 },
  });
  const missingFeature = makeProduct({
    id: 'no_feature',
    soldCount: 200,
    productFeature: null,
  });
  const eventMomentumOnly = makeProduct({
    id: 'event_trend',
    soldCount: 5,
    productFeature: null,
  });

  const prefetched = new Map<string, any>([
    [hotMomentum.id, hotMomentum],
    [oldBestSeller.id, oldBestSeller],
    [missingFeature.id, missingFeature],
    [eventMomentumOnly.id, eventMomentumOnly],
  ]);

  const baseCtx: RecommendationContext = {
    sessionId: 'sess_test',
    userProfile: null,
  };

  const trendCandidates: CandidateProduct[] = [
    { productId: oldBestSeller.id, source: 'TRENDING', rawScore: 1.0 },
    { productId: missingFeature.id, source: 'TRENDING', rawScore: 0.99 },
    {
      productId: hotMomentum.id,
      source: 'TRENDING',
      rawScore: 0.3,
      sourceMetadata: { trendingScore: 4.8 },
    },
    {
      productId: eventMomentumOnly.id,
      source: 'TRENDING',
      rawScore: 0.2,
      sourceMetadata: { recentMomentumScore: 10 },
    },
  ];

  const rankedTrend = await ranker.rankCandidates(trendCandidates, baseCtx, prefetched, {
    profile: 'TRENDING',
  });
  assert(
    rankedTrend.map((c) => c.productId).join(',') === 'hot_trend,event_trend',
    'TRENDING ranks momentum leaders first and excludes zero/missing trendingScore'
  );
  assert(
    rankedTrend.every((c) => c.behaviorSimilarityScore === 0),
    'TRENDING ignores positional non-behavioral rawScore'
  );

  // ── 3. POPULAR prioritizes sustained sales & Bayesian rating confidence ──
  console.log('\n--- 3. POPULAR Sustained Sales & Bayesian Confidence ---');
  const trustedWinner = makeProduct({
    id: 'trusted_pop',
    soldCount: 1000,
    reviewCount: 400,
    rating: 4.8,
    productFeature: { trendingScore: 0, popularityScore: 2400, freshnessScore: 0.05 },
  });
  const lowSampleFiveStar = makeProduct({
    id: 'lucky_five_star',
    soldCount: 10,
    reviewCount: 2,
    rating: 5.0,
    productFeature: { trendingScore: 4.9, popularityScore: 22, freshnessScore: 0.95 },
  });
  prefetched.set(trustedWinner.id, trustedWinner);
  prefetched.set(lowSampleFiveStar.id, lowSampleFiveStar);

  const popCandidates: CandidateProduct[] = [
    { productId: lowSampleFiveStar.id, source: 'POPULAR', rawScore: 1.0 },
    { productId: trustedWinner.id, source: 'POPULAR', rawScore: 0.1 },
  ];
  const rankedPop = await ranker.rankCandidates(popCandidates, baseCtx, prefetched, {
    profile: 'POPULAR',
  });
  assert(rankedPop[0].productId === 'trusted_pop', 'POPULAR ranks sustained seller ahead of low-review trending/fresh item');
  assert(
    rankedPop.every((c) => c.behaviorSimilarityScore === 0),
    'POPULAR ignores positional non-behavioral rawScore'
  );

  // ── 4. FOR_YOU uses personalization signals over popularity ──
  console.log('\n--- 4. FOR_YOU Personalization Signals ---');
  const personalMatch = makeProduct({
    id: 'pers_match',
    categoryId: 'cat_fav',
    soldCount: 4,
    reviewCount: 1,
    rating: 4.4,
    store: { id: 'store_fav', sellerId: 'seller_fav', rating: 4.6, isActive: true },
    productFeature: { trendingScore: 0, popularityScore: 9, freshnessScore: 0.3 },
  });
  prefetched.set(personalMatch.id, personalMatch);

  const personalCtx: RecommendationContext = {
    userId: 'user_1',
    sessionId: 'sess_pers',
    userProfile: {
      favoriteCategories: JSON.stringify([{ categoryId: 'cat_fav', score: 15 }]),
      favoriteSellers: JSON.stringify([{ sellerId: 'seller_fav', score: 12 }]),
      recentProductIds: '[]',
    },
  };
  const rankedForYou = await ranker.rankCandidates(
    [
      { productId: oldBestSeller.id, source: 'POPULAR', rawScore: 0.9 },
      { productId: personalMatch.id, source: 'LIGHTFM', rawScore: 0.85 },
    ],
    personalCtx,
    prefetched,
    { profile: 'FOR_YOU' }
  );
  assert(rankedForYou[0].productId === 'pers_match', 'FOR_YOU ranks personalized ML/affinity match ahead of massive historical bestseller');

  // ── 5. Cross-section dedup with < 4 unseen & zero fresh injection ──
  console.log('\n--- 5. Strict Cross-Section Dedup & No Unconditional Fresh Injection ---');
  const freshNoTrend = makeProduct({
    id: 'fresh_zero_trend',
    soldCount: 0,
    reviewCount: 0,
    rating: 0,
    createdAt: new Date(),
    productFeature: { trendingScore: 0, popularityScore: 0, freshnessScore: 0.99 },
  });
  const pop2 = makeProduct({ id: 'pop_2', soldCount: 800, reviewCount: 200, rating: 4.7 });
  const pop3 = makeProduct({ id: 'pop_3', soldCount: 600, reviewCount: 150, rating: 4.6 });
  prefetched.set(freshNoTrend.id, freshNoTrend);
  prefetched.set(pop2.id, pop2);
  prefetched.set(pop3.id, pop3);

  const seenHomeIds = new Set<string>(['hot_trend']); // simulate FOR_YOU already showed hot_trend
  const dedupTrend = diversity.rerankAndDiversify(rankedTrend, baseCtx, 10, seenHomeIds, {
    explorationRatio: config.sectionExplorationRatios.TRENDING,
  });
  assert(
    dedupTrend.map((c) => c.productId).join(',') === 'event_trend',
    'TRENDING keeps only unseen items even when fewer than 4 remain (never duplicates seenHomeIds)'
  );
  dedupTrend.forEach((c) => seenHomeIds.add(c.productId));

  const rankedPopStrict = await ranker.rankCandidates(
    [
      { productId: hotMomentum.id, source: 'POPULAR', rawScore: 0.9 },
      { productId: trustedWinner.id, source: 'POPULAR', rawScore: 0.8 },
      { productId: pop2.id, source: 'POPULAR', rawScore: 0.7 },
      { productId: pop3.id, source: 'POPULAR', rawScore: 0.6 },
      { productId: freshNoTrend.id, source: 'NEW_ARRIVALS', rawScore: 0.99 },
    ],
    baseCtx,
    prefetched,
    { profile: 'POPULAR' }
  );
  const dedupPop = diversity.rerankAndDiversify(rankedPopStrict, baseCtx, 3, seenHomeIds, {
    explorationRatio: config.sectionExplorationRatios.POPULAR,
  });
  assert(
    dedupPop.map((c) => c.productId).join(',') === 'trusted_pop,pop_2,pop_3',
    'POPULAR excludes seenHomeIds and does NOT inject newly arrived product when explorationRatio === 0'
  );

  // ── 6. Availability, reserved stock & empty candidate pool ──
  console.log('\n--- 6. Availability Filtering & Empty Pools ---');
  const inactiveP = makeProduct({ id: 'inact', isActive: false, soldCount: 9999 });
  const inactiveStoreP = makeProduct({ id: 'inact_store', soldCount: 9999, store: { id: 's_off', isActive: false } });
  const reservedP = makeProduct({ id: 'reserved', soldCount: 9999, inventory: { quantity: 10, reserved: 10 } });
  prefetched.set(inactiveP.id, inactiveP);
  prefetched.set(inactiveStoreP.id, inactiveStoreP);
  prefetched.set(reservedP.id, reservedP);

  const availFiltered = await ranker.rankCandidates(
    [
      { productId: inactiveP.id, source: 'POPULAR', rawScore: 1 },
      { productId: inactiveStoreP.id, source: 'POPULAR', rawScore: 1 },
      { productId: reservedP.id, source: 'POPULAR', rawScore: 1 },
    ],
    baseCtx,
    prefetched,
    { profile: 'POPULAR' }
  );
  assert(availFiltered.length === 0, 'Excludes inactive products, inactive stores, and fully reserved inventory');

  const emptyRanked = await ranker.rankCandidates([], baseCtx, prefetched, { profile: 'TRENDING' });
  assert(emptyRanked.length === 0, 'Empty candidate pool returns [] safely');

  // ── 7. Trending event dampening, removals, guest safety & future timestamps ──
  console.log('\n--- 7. Trending Event Quality & Dampening ---');
  const nowMs = Date.now();
  const hAgo = (h: number) => new Date(nowMs - h * 60 * 60 * 1000);
  const w = config.eventWeights;

  // Repeated user views (50 views by same user === 1 view; decay anchored to first view prevents refresh-gaming)
  const spamUserEvents = Array.from({ length: 50 }, () => ({
    productId: 'prod_spam_user',
    userId: 'user_bot',
    sessionId: 'sess_bot',
    eventType: 'PRODUCT_VIEW',
    timestamp: hAgo(1),
  }));
  const singleUserEvent = [
    {
      productId: 'prod_single_user',
      userId: 'user_real',
      sessionId: 'sess_real',
      eventType: 'PRODUCT_VIEW',
      timestamp: hAgo(1),
    },
  ];
  const twoDistinctUsers = [
    { productId: 'prod_two_users', userId: 'u1', eventType: 'PRODUCT_VIEW', timestamp: hAgo(1) },
    { productId: 'prod_two_users', userId: 'u2', eventType: 'PRODUCT_VIEW', timestamp: hAgo(1) },
  ];
  const viewRes = computeEventTrendingMomentum(
    [...spamUserEvents, ...singleUserEvent, ...twoDistinctUsers],
    nowMs,
    w
  );
  const scoreOf = (pid: string) =>
    viewRes.find((r) => r.productId === pid)?.recentMomentumScore ?? 0;
  assert(
    Math.abs(scoreOf('prod_spam_user') - scoreOf('prod_single_user')) < 1e-4,
    '50 repeated views by same user equal 1 view (bot/refresh dampening)'
  );
  assert(
    scoreOf('prod_two_users') > scoreOf('prod_spam_user'),
    '2 distinct users beat 50 repeated views from 1 user'
  );

  // Repeated guest-session views (50 views by same sessionId === 1 view)
  const spamGuestEvents = Array.from({ length: 50 }, () => ({
    productId: 'prod_spam_guest',
    userId: null,
    sessionId: 'guest_sess_abc',
    eventType: 'PRODUCT_VIEW',
    timestamp: hAgo(1),
  }));
  const singleGuestEvent = [
    {
      productId: 'prod_single_guest',
      userId: null,
      sessionId: 'guest_sess_xyz',
      eventType: 'PRODUCT_VIEW',
      timestamp: hAgo(1),
    },
  ];
  const guestRes = computeEventTrendingMomentum(
    [...spamGuestEvents, ...singleGuestEvent],
    nowMs,
    w
  );
  const gScore = (pid: string) =>
    guestRes.find((r) => r.productId === pid)?.recentMomentumScore ?? 0;
  assert(
    Math.abs(gScore('prod_spam_guest') - gScore('prod_single_guest')) < 1e-4,
    '50 repeated views by same guest sessionId equal 1 view'
  );

  // Missing user/session IDs & generic placeholder sessionId are dampened conservatively
  const unattributedRes = computeEventTrendingMomentum(
    [
      { productId: 'prod_unattr', userId: null, sessionId: 'anonymous_session', eventType: 'PRODUCT_VIEW', timestamp: hAgo(1) },
      { productId: 'prod_real_actor', userId: 'u_real', eventType: 'PRODUCT_VIEW', timestamp: hAgo(1) },
      { productId: 'prod_unattr_rem', userId: 'u_cart', eventType: 'ADD_TO_CART', timestamp: hAgo(2) },
      { productId: 'prod_unattr_rem', userId: null, sessionId: null, eventType: 'REMOVE_FROM_CART', timestamp: hAgo(1) },
    ],
    nowMs,
    w
  );
  const uScore = (pid: string) =>
    unattributedRes.find((r) => r.productId === pid)?.recentMomentumScore ?? 0;
  assert(
    uScore('prod_unattr') > 0 && uScore('prod_unattr') < uScore('prod_real_actor'),
    'Missing/generic actor IDs are conservatively dampened below verified actors'
  );
  assert(
    uScore('prod_unattr_rem') > 0,
    'Unattributed REMOVE_FROM_CART does not erase a real user ADD_TO_CART'
  );

  // Positive & negative cart/wishlist netting
  const toggleRes = computeEventTrendingMomentum(
    [
      // Added then removed -> net 0
      { productId: 'prod_cancelled', userId: 'u1', eventType: 'ADD_TO_CART', timestamp: hAgo(3) },
      { productId: 'prod_cancelled', userId: 'u1', eventType: 'REMOVE_FROM_CART', timestamp: hAgo(2) },
      // Wishlist added then removed -> net 0
      { productId: 'prod_wish_cancelled', userId: 'u1', eventType: 'ADD_TO_WISHLIST', timestamp: hAgo(3) },
      { productId: 'prod_wish_cancelled', userId: 'u1', eventType: 'REMOVE_FROM_WISHLIST', timestamp: hAgo(2) },
      // Add -> remove -> add -> net 1 (same as single add)
      { productId: 'prod_toggled_on', userId: 'u1', eventType: 'ADD_TO_CART', timestamp: hAgo(4) },
      { productId: 'prod_toggled_on', userId: 'u1', eventType: 'REMOVE_FROM_CART', timestamp: hAgo(3) },
      { productId: 'prod_toggled_on', userId: 'u1', eventType: 'ADD_TO_CART', timestamp: hAgo(1) },
      { productId: 'prod_single_add', userId: 'u2', eventType: 'ADD_TO_CART', timestamp: hAgo(1) },
    ],
    nowMs,
    w
  );
  const tScore = (pid: string) =>
    toggleRes.find((r) => r.productId === pid)?.recentMomentumScore ?? 0;
  assert(tScore('prod_cancelled') === 0, 'ADD_TO_CART + REMOVE_FROM_CART nets to 0');
  assert(tScore('prod_wish_cancelled') === 0, 'ADD_TO_WISHLIST + REMOVE_FROM_WISHLIST nets to 0');
  assert(
    Math.abs(tScore('prod_toggled_on') - tScore('prod_single_add')) < 1e-4,
    'Rapid add/remove/add nets to 1 add (cannot inflate momentum)'
  );

  // Future timestamps ignored
  const futureRes = computeEventTrendingMomentum(
    [
      { productId: 'prod_future', userId: 'u1', eventType: 'PURCHASE', timestamp: new Date(nowMs + 3600_000) },
    ],
    nowMs,
    w
  );
  assert(futureRes.length === 0, 'Future-dated events are strictly ignored');

  // ── 8. Trending normalization: smooth monotonic without premature saturation ──
  console.log('\n--- 8. Trending Normalization (Low / Medium / High / Extreme) ---');
  const normZero = normalizeTrendingScore(0, 0);
  const normLow = normalizeTrendingScore(1, 0);
  const normMed = normalizeTrendingScore(5, 0);
  const normHigh = normalizeTrendingScore(25, 0);
  const normExtreme = normalizeTrendingScore(500, 0);
  const normUltra = normalizeTrendingScore(5000, 0);
  assert(normZero === 0 && normalizeTrendingScore(Number.NaN, -5) === 0, 'Zero/negative/NaN momentum normalizes strictly to 0');
  assert(
    normZero < normLow &&
      normLow < normMed &&
      normMed < normHigh &&
      normHigh < normExtreme &&
      normExtreme < normUltra &&
      normUltra < 1.0,
    'Feature trending normalization strictly separates low < medium < high < extreme < ultra < 1.0'
  );

  const evLow = normalizeTrendingScore(0, 2);
  const evMed = normalizeTrendingScore(0, 20);
  const evHigh = normalizeTrendingScore(0, 150);
  const evExtreme = normalizeTrendingScore(0, 2000);
  assert(
    evLow < evMed && evMed < evHigh && evHigh < evExtreme && evExtreme < 1.0,
    'Event momentum normalization strictly separates low < medium < high < extreme < 1.0'
  );

  console.log('\n==============================================================');
  console.log(`HOME SECTION SEPARATION SUMMARY: ${passedTests}/${totalTests} PASSED`);
  console.log('==============================================================\n');
}

runTests()
  .catch((err) => {
    console.error('Test error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await redis.disconnect().catch(() => {});
    await prisma.$disconnect().catch(() => {});
  });

/**
 * SOUQNAA — Similar Products Home Recommendation Regression Tests
 *
 * Covers every failure mode identified for RecommendationType.SIMILAR_PRODUCTS:
 * - Exactly 2 available products
 * - Only 1 available product (section omitted)
 * - Multiple products in the same leaf category
 * - Sibling-category backfill (same parentId; leaf prioritized over sibling)
 * - Root category (parentId: null) does not pull unrelated categories
 * - Different brands & low text similarity in the same leaf category
 * - Fully reserved inventory (quantity - reserved <= 0) & inactive variants
 * - Inactive products, suspended products, and inactive stores
 * - Products already in the cart (excluded from both primary and backfill)
 * - Duplicate products within raw/backfill candidates
 * - Cross-section deduplication (seenHomeIds) never drops a 2+ list down to 1
 * - Anchor selection prefers genuinely richer anchors while preserving personalization
 */

import {
  MIN_SIMILAR_PRODUCTS,
  assembleSimilarProductsForAnchor,
  selectSimilarAnchorCandidates,
} from '../services/recommendation.service';
import { contentSimilarityService } from '../services/content-similarity.service';
import { getAvailableProductStock, isProductAvailable } from '../utils/product-availability.util';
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
    nameEn: `Item ${id}`,
    nameAr: `منتج ${id}`,
    descriptionEn: '',
    descriptionAr: '',
    price: 10000,
    categoryId: 'cat_earbuds',
    brandId: 'brand_a',
    storeId: 'store_1',
    isActive: true,
    isSuspended: false,
    category: { id: 'cat_earbuds', parentId: 'parent_audio' },
    store: { id: 'store_1', isActive: true },
    inventory: { quantity: 10, reserved: 0 },
    variants: [],
    ...rest,
  };
}

async function runTests() {
  console.log('==========================================================');
  console.log('SIMILAR PRODUCTS HOME RECOMMENDATION — REGRESSION TESTS');
  console.log('==========================================================\n');

  assert(MIN_SIMILAR_PRODUCTS === 2, 'MIN_SIMILAR_PRODUCTS constant is 2');

  // ── 1. Exactly 2 available products ──
  console.log('--- 1. Exact Minimum (2) vs Single (1) ---');
  const anchor = makeProduct({ id: 'p_anchor' });
  const p1 = makeProduct({ id: 'p_1' });
  const p2 = makeProduct({ id: 'p_2' });

  const twoResult = assembleSimilarProductsForAnchor({
    anchorId: anchor.id,
    anchorProd: anchor,
    similarForHomeRaw: [p1, p2],
    backfillCandidates: [],
    cartSet: new Set(),
    seenHomeIds: new Set(),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(
    twoResult.length === 2 && twoResult.map((p) => p.id).join(',') === 'p_1,p_2',
    'Exactly 2 available products are returned'
  );

  const oneResult = assembleSimilarProductsForAnchor({
    anchorId: anchor.id,
    anchorProd: anchor,
    similarForHomeRaw: [p1],
    backfillCandidates: [],
    cartSet: new Set(),
    seenHomeIds: new Set(),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(oneResult.length === 0, 'Only 1 available product omits the section (returns [])');

  // ── 2. Multiple products in same leaf category (capped at 10, unique) ──
  console.log('\n--- 2. Multiple Same-Leaf Products & Deduplication ---');
  const many = Array.from({ length: 14 }, (_, i) => makeProduct({ id: `leaf_${i}` }));
  const manyResult = assembleSimilarProductsForAnchor({
    anchorId: anchor.id,
    anchorProd: anchor,
    similarForHomeRaw: [...many, many[0], anchor],
    backfillCandidates: [many[1], many[2]],
    cartSet: new Set(),
    seenHomeIds: new Set(),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(manyResult.length === 10, 'Caps similar products section at 10 items');
  assert(new Set(manyResult.map((p) => p.id)).size === 10, 'Deduplicates duplicate products by ID');
  assert(!manyResult.some((p) => p.id === anchor.id), 'Excludes anchor product itself');

  // ── 3. Sibling-category backfill (same leaf first, sibling second, unrelated excluded) ──
  console.log('\n--- 3. Sibling-Category Backfill & Root Category Safety ---');
  const sibling1 = makeProduct({
    id: 'sib_1',
    categoryId: 'cat_headphones',
    category: { id: 'cat_headphones', parentId: 'parent_audio' },
  });
  const sibling2 = makeProduct({
    id: 'sib_2',
    categoryId: 'cat_speakers',
    category: { id: 'cat_speakers', parentId: 'parent_audio' },
  });
  const unrelated = makeProduct({
    id: 'unrel_1',
    categoryId: 'cat_shoes',
    category: { id: 'cat_shoes', parentId: 'parent_fashion' },
  });
  const leafBackfill = makeProduct({ id: 'leaf_bf' });

  const backfillResult = assembleSimilarProductsForAnchor({
    anchorId: anchor.id,
    anchorProd: anchor,
    similarForHomeRaw: [p1],
    backfillCandidates: [sibling1, unrelated, leafBackfill, sibling2],
    cartSet: new Set(),
    seenHomeIds: new Set(),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(backfillResult.length === 4, 'Backfills with same-leaf and sibling-category products');
  assert(backfillResult[1].id === 'leaf_bf', 'Prioritizes same-leaf backfill before sibling categories');
  assert(!backfillResult.some((p) => p.id === 'unrel_1'), 'Excludes unrelated cross-category products');

  const rootAnchor = makeProduct({
    id: 'root_anchor',
    categoryId: 'cat_root',
    category: { id: 'cat_root', parentId: null },
  });
  const otherRoot = makeProduct({
    id: 'other_root',
    categoryId: 'cat_other_root',
    category: { id: 'cat_other_root', parentId: null },
  });
  const rootLeaf = makeProduct({
    id: 'root_leaf',
    categoryId: 'cat_root',
    category: { id: 'cat_root', parentId: null },
  });
  const rootResult = assembleSimilarProductsForAnchor({
    anchorId: rootAnchor.id,
    anchorProd: rootAnchor,
    similarForHomeRaw: [rootLeaf],
    backfillCandidates: [otherRoot, unrelated],
    cartSet: new Set(),
    seenHomeIds: new Set(),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(
    rootResult.length === 0,
    'Root category (parentId: null) does not backfill unrelated categories and omits 1-item rail'
  );

  // ── 4. Different brands & low text similarity in same leaf category ──
  console.log('\n--- 4. Different Brands & Low Text Similarity ---');
  const diffBrandTarget = makeProduct({
    id: 'db_target',
    nameEn: 'Alpha Wireless Pods',
    nameAr: 'سماعة ألفا',
    brandId: 'brand_alpha',
  });
  const sameBrandMatch = makeProduct({
    id: 'db_same_brand',
    nameEn: 'Alpha Sport Headset',
    nameAr: 'سماعة ألفا رياضية',
    brandId: 'brand_alpha',
  });
  const diffBrandLowText1 = makeProduct({
    id: 'db_diff_1',
    nameEn: 'Zeta Compact Audio',
    nameAr: 'جهاز صوت زيتا',
    brandId: 'brand_zeta',
    price: 10500,
  });
  const diffBrandLowText2 = makeProduct({
    id: 'db_diff_2',
    nameEn: 'Omega Mini Earphones',
    nameAr: 'مكبر أوميغا صغير',
    brandId: 'brand_omega',
    price: 9500,
  });
  const crossCatSameBrand = makeProduct({
    id: 'db_cross_cat',
    nameEn: 'Alpha Wireless Charger',
    nameAr: 'شاحن ألفا',
    brandId: 'brand_alpha',
    categoryId: 'cat_chargers',
    category: { id: 'cat_chargers', parentId: 'parent_power' },
  });
  const rankedSim = contentSimilarityService.rankSameCategorySimilarProducts(
    diffBrandTarget,
    [diffBrandLowText1, crossCatSameBrand, sameBrandMatch, diffBrandLowText2],
    10
  );
  assert(rankedSim.length === 3, 'Includes same-leaf different-brand low-text items when strict matches < 6');
  assert(rankedSim[0].id === 'db_same_brand', 'Ranks strict brand/text match ahead of low-similarity fallback');
  assert(!rankedSim.some((p) => p.id === 'db_cross_cat'), 'Never includes cross-category products in getSimilarProducts');

  // ── 5. Reserved inventory, inactive products/stores, and inactive variants ──
  console.log('\n--- 5. Availability & Reserved Inventory ---');
  const fullyReserved = makeProduct({ id: 'p_reserved', inventory: { quantity: 5, reserved: 5 } });
  const partialAvailable = makeProduct({ id: 'p_partial', inventory: { quantity: 5, reserved: 3 } });
  const inactiveProd = makeProduct({ id: 'p_inactive', isActive: false });
  const suspendedProd = makeProduct({ id: 'p_suspended', isSuspended: true });
  const inactiveStoreProd = makeProduct({ id: 'p_inactive_store', store: { id: 's_off', isActive: false } });
  const inactiveVariantOnly = makeProduct({
    id: 'p_inactive_var',
    inventory: { quantity: 0, reserved: 0 },
    variants: [{ id: 'v1', isActive: false, stockQuantity: 10 }],
  });

  assert(getAvailableProductStock(fullyReserved) === 0, 'quantity === reserved gives 0 available stock');
  assert(getAvailableProductStock(partialAvailable) === 2, 'quantity - reserved gives exact net available stock');
  assert(!isProductAvailable(fullyReserved), 'Fully reserved product is unavailable');
  assert(isProductAvailable(partialAvailable), 'Partially reserved product is available');
  assert(!isProductAvailable(inactiveVariantOnly), 'Inactive variant does not count as available');

  const filteredAvail = assembleSimilarProductsForAnchor({
    anchorId: anchor.id,
    anchorProd: anchor,
    similarForHomeRaw: [
      fullyReserved,
      inactiveProd,
      suspendedProd,
      inactiveStoreProd,
      inactiveVariantOnly,
      partialAvailable,
      p1,
    ],
    backfillCandidates: [],
    cartSet: new Set(),
    seenHomeIds: new Set(),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(
    filteredAvail.map((p) => p.id).join(',') === 'p_partial,p_1',
    'Excludes fully reserved, inactive, suspended, inactive-store, and inactive-variant items'
  );

  // ── 6. Cart exclusion (including during backfill) ──
  console.log('\n--- 6. Cart Product Exclusion ---');
  const cartResult = assembleSimilarProductsForAnchor({
    anchorId: anchor.id,
    anchorProd: anchor,
    similarForHomeRaw: [p1, p2],
    backfillCandidates: [makeProduct({ id: 'p_cart_bf' }), makeProduct({ id: 'p_ok_bf' })],
    cartSet: new Set(['p_1', 'p_cart_bf']),
    seenHomeIds: new Set(),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(
    cartResult.map((p) => p.id).join(',') === 'p_2,p_ok_bf',
    'Excludes cart products from both primary matches and backfill'
  );

  // ── 7. Cross-section deduplication (seenHomeIds) ──
  console.log('\n--- 7. Cross-Section Deduplication ---');
  const p3 = makeProduct({ id: 'p_3' });
  const p4 = makeProduct({ id: 'p_4' });
  const dedupEnough = assembleSimilarProductsForAnchor({
    anchorId: anchor.id,
    anchorProd: anchor,
    similarForHomeRaw: [p1, p2, p3, p4],
    backfillCandidates: [],
    cartSet: new Set(),
    seenHomeIds: new Set(['p_1', 'p_2']),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(
    dedupEnough.map((p) => p.id).join(',') === 'p_3,p_4',
    'Uses unseen items when >= 2 unseen matching products exist'
  );

  const dedupTooFew = assembleSimilarProductsForAnchor({
    anchorId: anchor.id,
    anchorProd: anchor,
    similarForHomeRaw: [p1, p2, p3],
    backfillCandidates: [],
    cartSet: new Set(),
    seenHomeIds: new Set(['p_1', 'p_2']),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(
    dedupTooFew.map((p) => p.id).join(',') === 'p_1,p_2,p_3',
    'Falls back to full matchingSimilar rather than dropping to 1 item'
  );

  // ── 8. Anchor selection prefers rich categories & preserves personalization ──
  console.log('\n--- 8. Anchor Selection ---');
  const soloProd = makeProduct({
    id: 'solo_1',
    categoryId: 'cat_solo',
    category: { id: 'cat_solo', parentId: null },
  });
  const rich1 = makeProduct({ id: 'rich_1', categoryId: 'cat_rich', category: { id: 'cat_rich', parentId: null } });
  const rich2 = makeProduct({ id: 'rich_2', categoryId: 'cat_rich', category: { id: 'cat_rich', parentId: null } });
  const rich3 = makeProduct({ id: 'rich_3', categoryId: 'cat_rich', category: { id: 'cat_rich', parentId: null } });

  const anchorsNoHistory = selectSimilarAnchorCandidates({
    viewedProductIds: [],
    favoriteCategoryIds: [],
    hydratedProducts: [soloProd, rich1, rich2, rich3],
    diversifiedPopular: [
      { productId: 'solo_1', product: soloProd },
      { productId: 'rich_1', product: rich1 },
    ],
    diversifiedForYou: [],
    newArrivals: [soloProd, rich2],
    cartSet: new Set(),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(
    anchorsNoHistory[0] === 'rich_1',
    'Non-personalized anchor selection prefers category with >= 2 available peers over solo category'
  );
  assert(
    new Set(anchorsNoHistory).size === anchorsNoHistory.length,
    'Anchor candidate list contains zero duplicates'
  );

  const anchorsPersonalized = selectSimilarAnchorCandidates({
    viewedProductIds: ['v_first', 'v_second'],
    favoriteCategoryIds: ['cat_rich'],
    hydratedProducts: [soloProd, rich1, rich2, rich3],
    diversifiedPopular: [{ productId: 'rich_1', product: rich1 }],
    diversifiedForYou: [],
    newArrivals: [],
    cartSet: new Set(),
    storeIdSet: null,
    excludedStoreIdSet: null,
  });
  assert(
    anchorsPersonalized[0] === 'v_second',
    'Personalized 2nd viewed product remains highest priority anchor candidate'
  );

  console.log('\n==========================================================');
  console.log(`SIMILAR PRODUCTS TEST SUMMARY: ${passedTests}/${totalTests} PASSED`);
  console.log('==========================================================\n');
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

import crypto from 'crypto';
import { prisma } from '../../../database/prisma';
import { redisService } from '../../../database/redis';
import {
  MlCallMeta,
  RecommendationExecutionMeta,
  RecommendationSourceCode,
  RecommendationType,
  RecommendationSectionDto,
  RecommendationContext,
} from '../types/recommendation.types';
import { candidateGeneratorService } from './candidate-generator.service';
import { recommendationRankerV2 } from './ranking-engine.service';
import { diversityRerankerService } from './diversity-reranker.service';
import { contentSimilarityService } from './content-similarity.service';
import { associationRulesService } from './association-rules.service';
import { featureStoreService } from './feature-store.service';
import { recommendationConfigManager } from '../config/recommendation.config';
import { formatProductsWithCampaigns } from '../../../utils/product-formatter.util';
import {
  buildActiveProductWhere,
  isProductAvailable,
  RECOMMENDATION_PRODUCT_INCLUDE,
} from '../utils/product-availability.util';

export const MIN_SIMILAR_PRODUCTS = 2;
export const SIMILAR_BACKFILL_MIN = 4;
export const TARGET_SIMILAR_PRODUCTS = 10;

export function selectSimilarAnchorCandidates(params: {
  viewedProductIds: string[];
  refProductId?: string;
  favoriteCategoryIds: string[];
  hydratedProducts: any[];
  diversifiedPopular: Array<{ productId: string; product?: any }>;
  diversifiedForYou: Array<{ productId: string; product?: any }>;
  newArrivals: any[];
  cartSet: Set<string>;
  storeIdSet: Set<string> | null;
  excludedStoreIdSet: Set<string> | null;
  maxCandidates?: number;
}): string[] {
  const {
    viewedProductIds,
    refProductId,
    favoriteCategoryIds,
    hydratedProducts,
    diversifiedPopular,
    diversifiedForYou,
    newArrivals,
    cartSet,
    storeIdSet,
    excludedStoreIdSet,
    maxCandidates = 6,
  } = params;

  // Build in-memory category / sibling availability counts from already-hydrated products
  // so non-personalized anchor tiers prefer categories with >= 2 genuine alternatives.
  const catCounts = new Map<string, number>();
  const parentCounts = new Map<string, number>();
  const seenCounted = new Set<string>();
  for (const p of hydratedProducts) {
    if (!p?.id || seenCounted.has(p.id) || cartSet.has(p.id)) continue;
    if (!isProductAvailable(p, storeIdSet, excludedStoreIdSet)) continue;
    seenCounted.add(p.id);
    if (p.categoryId) {
      catCounts.set(p.categoryId, (catCounts.get(p.categoryId) || 0) + 1);
    }
    const parentId = p.category?.parentId;
    if (parentId) {
      parentCounts.set(parentId, (parentCounts.get(parentId) || 0) + 1);
    }
  }

  const estimatePeers = (prod: any): number => {
    if (!prod) return 0;
    const isSelfCounted = prod.id && seenCounted.has(prod.id) ? 1 : 0;
    const sameCat = prod.categoryId ? (catCounts.get(prod.categoryId) || 0) - isSelfCounted : 0;
    const parentId = prod.category?.parentId;
    const sameParent = parentId ? (parentCounts.get(parentId) || 0) - isSelfCounted : 0;
    return Math.max(sameCat, sameParent);
  };

  const ordered: string[] = [];
  const seenAnchors = new Set<string>();
  const pushUnique = (id?: string) => {
    if (!id || seenAnchors.has(id) || ordered.length >= maxCandidates) return;
    seenAnchors.add(id);
    ordered.push(id);
  };

  // Tier 1: Personalized 2nd viewed product (distinct from BECAUSE_YOU_VIEWED)
  pushUnique(viewedProductIds[1]);

  // Tier 2: Favorite category anchor (preferring items with known peers)
  if (favoriteCategoryIds.length > 0) {
    const favPool = hydratedProducts
      .filter(
        (p) =>
          p?.id &&
          p.id !== refProductId &&
          p.categoryId === favoriteCategoryIds[0] &&
          isProductAvailable(p, storeIdSet, excludedStoreIdSet)
      )
      .sort((a, b) => estimatePeers(b) - estimatePeers(a));
    if (favPool.length > 0) {
      pushUnique(favPool[0].id);
    }
  }

  // Tier 3: Non-personalized pool (prefer categories distinct from #1 new arrival,
  // and within each group prefer anchors with >= 2 estimated peers)
  const leadCatId = newArrivals[0]?.categoryId;
  const sortByPeerRichness = (items: Array<{ productId: string; product?: any }>) =>
    [...items].sort((a, b) => {
      const aDiff = a.product?.categoryId !== leadCatId ? 1 : 0;
      const bDiff = b.product?.categoryId !== leadCatId ? 1 : 0;
      const aRich = estimatePeers(a.product) >= MIN_SIMILAR_PRODUCTS ? 1 : 0;
      const bRich = estimatePeers(b.product) >= MIN_SIMILAR_PRODUCTS ? 1 : 0;
      if (bRich !== aRich) return bRich - aRich;
      if (bDiff !== aDiff) return bDiff - aDiff;
      return estimatePeers(b.product) - estimatePeers(a.product);
    });

  const nonPersonalizedCandidates = [
    ...sortByPeerRichness(
      diversifiedPopular.filter((c) => c.productId !== refProductId)
    ),
    ...sortByPeerRichness(
      diversifiedForYou.filter((c) => c.productId !== refProductId)
    ),
  ];
  for (const c of nonPersonalizedCandidates) {
    pushUnique(c.productId);
  }

  // Tier 4: Fallback to 1st viewed item and new arrivals
  pushUnique(viewedProductIds[0]);
  const sortedArrivals = [...newArrivals].sort((a, b) => estimatePeers(b) - estimatePeers(a));
  for (const p of sortedArrivals) {
    pushUnique(p?.id);
  }

  return ordered;
}

export function assembleSimilarProductsForAnchor(params: {
  anchorId: string;
  anchorProd: any;
  similarForHomeRaw: any[];
  backfillCandidates: any[];
  cartSet: Set<string>;
  seenHomeIds: Set<string>;
  storeIdSet: Set<string> | null;
  excludedStoreIdSet: Set<string> | null;
  minProducts?: number;
  targetProducts?: number;
}): any[] {
  const {
    anchorId,
    anchorProd,
    similarForHomeRaw,
    backfillCandidates,
    cartSet,
    seenHomeIds,
    storeIdSet,
    excludedStoreIdSet,
    minProducts = MIN_SIMILAR_PRODUCTS,
    targetProducts = TARGET_SIMILAR_PRODUCTS,
  } = params;

  if (!anchorId || !anchorProd) return [];

  const anchorParentId = anchorProd.category?.parentId;
  const seenIds = new Set<string>();
  const addUnique = (target: any[], items: any[]) => {
    for (const p of items) {
      if (!p?.id || p.id === anchorId || seenIds.has(p.id) || cartSet.has(p.id)) continue;
      if (!isProductAvailable(p, storeIdSet, excludedStoreIdSet)) continue;
      seenIds.add(p.id);
      target.push(p);
    }
  };

  const matchingSimilar: any[] = [];
  addUnique(
    matchingSimilar,
    similarForHomeRaw.filter(
      (p: any) =>
        p?.categoryId === anchorProd.categoryId ||
        (anchorParentId && p?.category?.parentId === anchorParentId) ||
        (p?.similarityScore ?? 0) >= 0.35
    )
  );

  // Prioritize same-leaf-category backfill first, then sibling-category backfill.
  if (matchingSimilar.length < targetProducts && backfillCandidates.length > 0) {
    const orderedBackfill = [...backfillCandidates]
      .filter(
        (p: any) =>
          p?.categoryId === anchorProd.categoryId ||
          (anchorParentId && p?.category?.parentId === anchorParentId)
      )
      .sort((a: any, b: any) => {
        const aSameLeaf = a.categoryId === anchorProd.categoryId ? 1 : 0;
        const bSameLeaf = b.categoryId === anchorProd.categoryId ? 1 : 0;
        return bSameLeaf - aSameLeaf;
      });
    addUnique(matchingSimilar, orderedBackfill);
  }

  // Preserve cross-section deduplication when enough unseen items exist;
  // otherwise keep matchingSimilar so the rail stays populated with valid items.
  const unseenSimilar = matchingSimilar.filter((p) => !seenHomeIds.has(p.id));
  const finalHomeSimilar = (
    unseenSimilar.length >= minProducts ? unseenSimilar : matchingSimilar
  ).slice(0, targetProducts);

  return finalHomeSimilar.length >= minProducts ? finalHomeSimilar : [];
}

export class RecommendationService {
  private inFlightProductRecs = new Map<
    string,
    Promise<{
      similar: any[];
      frequentlyBoughtTogether: any[];
      alsoViewed: any[];
    }>
  >();

  /**
   * Home Recommendation Sections Generator
   * Parallel retrieval, single batched DB hydration, single batched campaign formatting,
   * and strict cross-section deduplication + placement accuracy.
   */
  async getHomeSections(context: RecommendationContext): Promise<RecommendationSectionDto[]> {
    const res = await this.getHomeSectionsWithMeta(context);
    return res.sections;
  }

  async getHomeSectionsWithMeta(context: RecommendationContext): Promise<{
    sections: RecommendationSectionDto[];
    meta: RecommendationExecutionMeta;
  }> {
    const pipelineStartMs = Date.now();
    const stageTimingsMs: Record<string, number> = {};
    const isAuthenticated = Boolean(context.userId);
    const normalizedRole = isAuthenticated
      ? String(context.userRole || 'CUSTOMER').toUpperCase()
      : 'GUEST';
    const excludedStoreIdSet =
      context.excludeStoreIds && context.excludeStoreIds.length > 0
        ? new Set(context.excludeStoreIds)
        : null;
    const makeEmptyMeta = (fallbackReason: string | null = null): RecommendationExecutionMeta => ({
      isAuthenticated,
      userRole: normalizedRole,
      mlAttempted: false,
      mlSucceeded: false,
      mlContributed: false,
      mlContributedCount: 0,
      modelVersion: null,
      fallbackUsed: false,
      fallbackReason,
      primarySource: isAuthenticated ? 'RULE_BASED' : 'COLD_START',
      sectionSources: {},
      stageTimingsMs,
    });

    // Immediate empty guard when destination has zero serviceable stores
    if (context.serviceableStoreIds !== undefined && context.serviceableStoreIds.length === 0) {
      return { sections: [], meta: makeEmptyMeta('no_serviceable_stores') };
    }

    const flagsStart = Date.now();
    const remoteSettings = await recommendationConfigManager.getRemoteSettings({
      userId: context.userId,
      forceRefresh: context.forceRefresh,
    });
    stageTimingsMs.featureFlags = Date.now() - flagsStart;
    if (!remoteSettings.recommendations_enabled) {
      return { sections: [], meta: makeEmptyMeta('recommendations_disabled') };
    }
    const cacheTtlSeconds = remoteSettings.recommendation_cache_ttl;

    const storeIdSet = context.serviceableStoreIds ? new Set(context.serviceableStoreIds) : null;
    const isGenericGuest =
      !context.userId &&
      (!context.sessionId ||
        context.sessionId === 'guest' ||
        context.sessionId === 'anonymous_session' ||
        context.sessionId === 'customer_session' ||
        context.sessionId.startsWith('user_'));

    const recVer = await redisService.getCacheVersion('recommendations');
    let cacheKey: string;
    const citySuffix = context.cityId ? `:city:${context.cityId}` : '';
    const excludeSuffix =
      context.excludeStoreIds && context.excludeStoreIds.length > 0
        ? `:xs:${crypto
            .createHash('sha1')
            .update([...context.excludeStoreIds].sort().join(','))
            .digest('hex')
            .slice(0, 8)}`
        : '';
    if (context.userId) {
      const userVer = await redisService.getCacheVersion(`rec:u:${context.userId}`);
      cacheKey = `recommendations:home:v${recVer}:user:${context.userId}:r:${normalizedRole}:uv${userVer}${citySuffix}${excludeSuffix}`;
    } else if (!isGenericGuest) {
      const sessionVer = await redisService.getCacheVersion(`rec:s:${context.sessionId}`);
      cacheKey = `recommendations:home:v${recVer}:session:${context.sessionId}:sv${sessionVer}${citySuffix}`;
    } else {
      cacheKey = `recommendations:home:v${recVer}:public_guest${citySuffix}`;
    }

    const hasPrivateSignals = Boolean(
      (context.recentViewedIds && context.recentViewedIds.length > 0) ||
        (context.cartProductIds && context.cartProductIds.length > 0)
    );

    if (!context.forceRefresh && !hasPrivateSignals) {
      const cached = await redisService.getJson<RecommendationSectionDto[]>(cacheKey);
      if (cached && Array.isArray(cached) && cached.length > 0) {
        const cachedMeta = await redisService.getJson<RecommendationExecutionMeta>(`${cacheKey}:meta`);
        if (cachedMeta && typeof cachedMeta === 'object') {
          return { sections: cached, meta: cachedMeta };
        }
        const hasMlCached = cached.some((s) => typeof s.algorithm === 'string' && /lightfm|ml_hybrid/i.test(s.algorithm));
        const hasColdCached = cached.some((s) => s.algorithm === 'cold_start_curation' || s.algorithm === 'catalog_fallback');
        return {
          sections: cached,
          meta: {
            ...makeEmptyMeta(hasMlCached ? null : hasColdCached ? 'cold_start' : null),
            mlContributed: hasMlCached,
            primarySource: hasMlCached ? 'ML_HYBRID' : hasColdCached ? 'COLD_START' : 'RULE_BASED',
          },
        };
      }
    }

    // Helper to ensure unique products within a section
    const uniqueById = (items: any[]) => {
      const seen = new Set<string>();
      return items.filter((item) => {
        const id = item?.id || item?.productId;
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    };

    const activeWhere = buildActiveProductWhere(context.serviceableStoreIds, context.excludeStoreIds);

    // 1. Pre-fetch user profile ONCE per request
    const profileStart = Date.now();
    const userProfile = await featureStoreService.buildUserProfile(
      context.userId,
      context.sessionId,
      { forceRefresh: context.forceRefresh }
    );
    stageTimingsMs.userProfile = Date.now() - profileStart;
    const enrichedContext: RecommendationContext = {
      ...context,
      userRole: normalizedRole,
      userProfile,
    };

    // Determine genuine recently viewed product reference (no synthetic cold-start invention)
    let viewedProductIds: string[] = [];
    if (context.recentViewedIds && context.recentViewedIds.length > 0) {
      viewedProductIds.push(...context.recentViewedIds.filter(Boolean));
    }
    if (userProfile?.recentProductIds) {
      try {
        const ids = JSON.parse(userProfile.recentProductIds);
        if (Array.isArray(ids)) {
          viewedProductIds.push(...ids.filter((id: any) => typeof id === 'string' && id.length > 0));
        }
      } catch (_) {}
    }
    viewedProductIds = Array.from(new Set(viewedProductIds));
    const refProductId = viewedProductIds[0];

    // 2. Parallel fetch across primary Home discovery signals WITHOUT duplicate queries:
    //    - Reuse newArrivalsRaw as both Section 1 products and NEW_ARRIVALS candidates.
    //    - Share trending/popular promises between getHomeSections() and generateCandidates().
    const cartProductIds = context.cartProductIds?.slice(0, 3) || [];
    const newArrivalsPromise = prisma.product.findMany({
      where: activeWhere,
      include: {
        ...RECOMMENDATION_PRODUCT_INCLUDE,
        productFeature: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const newArrivalCandidatesPromise = newArrivalsPromise.then((items) =>
      items.map((p, idx) => ({
        productId: p.id,
        source: 'NEW_ARRIVALS' as const,
        rawScore: Math.max(0.3, 0.78 - idx * 0.01),
      }))
    );
    const trendingPromise = remoteSettings.trending_products_enabled
      ? candidateGeneratorService.getTrendingCandidates(60, {
          forceRefresh: context.forceRefresh,
          serviceableStoreIds: context.serviceableStoreIds,
          excludeStoreIds: context.excludeStoreIds,
          cityId: context.cityId,
        })
      : Promise.resolve([]);
    const popularPromise = candidateGeneratorService.getPopularCandidates(80, {
      forceRefresh: context.forceRefresh,
      serviceableStoreIds: context.serviceableStoreIds,
      excludeStoreIds: context.excludeStoreIds,
      cityId: context.cityId,
    });

    const mlMeta: MlCallMeta = {
      attempted: false,
      succeeded: false,
      modelVersion: null,
      candidateCount: 0,
      fallbackReason: null,
    };
    const candGenStart = Date.now();
    const [
      newArrivalsAll,
      forYouCandidates,
      allTrendingCands,
      allPopularCands,
      sourceViewedProduct,
      viewedSimilarRaw,
      cartFbtBatches,
    ] = await Promise.all([
      newArrivalsPromise,
      candidateGeneratorService.generateCandidates(enrichedContext, 120, {
        trendingCandidates: trendingPromise,
        popularCandidates: popularPromise,
        newArrivalCandidates: newArrivalCandidatesPromise,
        mlMetaOut: mlMeta,
      }),
      trendingPromise,
      popularPromise,
      refProductId
        ? newArrivalsPromise.then(
            (arr) =>
              arr.find((p) => p.id === refProductId) ||
              prisma.product.findUnique({
                where: { id: refProductId },
                select: {
                  id: true,
                  nameEn: true,
                  nameAr: true,
                  categoryId: true,
                  storeId: true,
                  category: { select: { parentId: true } },
                },
              })
          )
        : Promise.resolve(null),
      refProductId
        ? contentSimilarityService.getSimilarProducts(refProductId, 12).catch(() => [])
        : Promise.resolve([]),
      cartProductIds.length > 0
        ? Promise.all(
            cartProductIds.map((cpid) =>
              associationRulesService.getFrequentlyBoughtTogether(cpid, 5).catch(() => [])
            )
          )
        : Promise.resolve([]),
    ]);
    stageTimingsMs.candidateGeneration = Date.now() - candGenStart;

    const newArrivalsRaw = newArrivalsAll.slice(0, 14);
    const trendingCands = allTrendingCands.slice(0, 50);
    const popularCands = allPopularCands.slice(0, 50);

    // 3. Seed prefetchedMap from already-hydrated newArrivalsAll, and batch-hydrate ONLY missing candidate IDs
    const prefetchedMap = new Map<string, any>();
    for (const p of newArrivalsAll) {
      if (isProductAvailable(p, storeIdSet, excludedStoreIdSet)) {
        prefetchedMap.set(p.id, p);
      }
    }

    const allCandidateIds = Array.from(
      new Set([
        ...forYouCandidates.map((c) => c.productId),
        ...trendingCands.map((c) => c.productId),
        ...popularCands.map((c) => c.productId),
      ])
    );
    const missingCandidateIds = allCandidateIds.filter((id) => !prefetchedMap.has(id));

    const extraHydratedProducts =
      missingCandidateIds.length > 0
        ? await prisma.product.findMany({
            where: {
              ...activeWhere,
              id: { in: missingCandidateIds },
            },
            include: {
              ...RECOMMENDATION_PRODUCT_INCLUDE,
              productFeature: true,
            },
          })
        : [];

    for (const p of extraHydratedProducts) {
      if (isProductAvailable(p, storeIdSet, excludedStoreIdSet)) {
        prefetchedMap.set(p.id, p);
      }
    }
    const hydratedProducts = Array.from(prefetchedMap.values());

    // 4. Rank all candidate sets concurrently in CPU memory using INDEPENDENT section profiles
    const rankStart = Date.now();
    const recConfig = recommendationConfigManager.getConfig();
    const [rankedForYou, rankedTrending, rankedPopular] = await Promise.all([
      recommendationRankerV2.rankCandidates(forYouCandidates, enrichedContext, prefetchedMap, {
        profile: 'FOR_YOU',
      }),
      recommendationRankerV2.rankCandidates(trendingCands, enrichedContext, prefetchedMap, {
        profile: 'TRENDING',
      }),
      recommendationRankerV2.rankCandidates(popularCands, enrichedContext, prefetchedMap, {
        profile: 'POPULAR',
      }),
    ]);
    stageTimingsMs.ranking = Date.now() - rankStart;

    const sections: RecommendationSectionDto[] = [];
    const cartSet = new Set(context.cartProductIds || []);
    const seenHomeIds = new Set<string>(cartSet);

    const sectionSources: Record<string, RecommendationSourceCode> = {};
    let totalMlContributedCount = 0;

    // ── Section 1: NEW ARRIVALS (Always freshest active inventory first) ──────
    const newArrivals = uniqueById(
      newArrivalsRaw.filter((p) => !cartSet.has(p.id) && isProductAvailable(p, storeIdSet, excludedStoreIdSet))
    ).slice(0, 10);
    if (newArrivals.length > 0) {
      newArrivals.forEach((p) => seenHomeIds.add(p.id));
      sectionSources['rec_sec_new_arrivals'] = 'RULE_BASED';
      sections.push({
        id: 'rec_sec_new_arrivals',
        type: RecommendationType.NEW_ARRIVALS,
        title: 'New Arrivals',
        titleAr: 'وصل حديثاً',
        subtitle: 'Fresh arrivals from certified sellers',
        subtitleAr: 'أحدث التشكيلات والمنتجات المضافة حديثاً',
        products: newArrivals,
        items: newArrivals.map((p) => ({
          product: p,
          score: 1.0,
          explanation: {
            reason: 'Newly listed product',
            reasonAr: 'وصل حديثاً إلى سوقناا',
            sourceType: 'NEW_ARRIVALS',
          },
          algorithm: 'chronological_freshness',
        })),
        hasMore: true,
        algorithm: 'chronological_freshness',
      });
    }

    // ── Section 2: BECAUSE YOU VIEWED (Only when user genuinely viewed an item) ─
    if (refProductId && sourceViewedProduct) {
      let similarProducts = uniqueById(
        viewedSimilarRaw.filter(
          (p: any) =>
            p.id !== refProductId &&
            !cartSet.has(p.id) &&
            isProductAvailable(p, storeIdSet, excludedStoreIdSet) &&
            p.categoryId === sourceViewedProduct.categoryId
        )
      );

      // Keep this rail free from products already shown earlier on the home page.
      const dedupedSimilar = similarProducts.filter((p) => !seenHomeIds.has(p.id));
      const finalSimilarForViewed = dedupedSimilar.slice(0, 10);

      if (finalSimilarForViewed.length > 0) {
        finalSimilarForViewed.forEach((p) => seenHomeIds.add(p.id));
        const itemName = sourceViewedProduct.nameEn || 'Recent Product';
        const itemNameAr = sourceViewedProduct.nameAr || 'منتج شاهدته';

        sections.push({
          id: 'rec_sec_because_viewed',
          type: RecommendationType.BECAUSE_YOU_VIEWED,
          title: `Because You Viewed "${itemName}"`,
          titleAr: `لأنك شاهدت "${itemNameAr}"`,
          subtitle: 'Similar styles and matching items in this category',
          subtitleAr: 'خيارات بديلة ومطابقة في نفس الفئة',
          products: finalSimilarForViewed,
          items: finalSimilarForViewed.map((p) => ({
            product: p,
            score: p.similarityScore || 0.85,
            explanation: {
              reason: `Similar to ${itemName}`,
              reasonAr: `منتج مشابه لـ "${itemNameAr}"`,
              sourceType: 'CONTENT_SIMILARITY',
            },
            algorithm: 'content_cosine_similarity',
          })),
          hasMore: false,
          algorithm: 'content_cosine_similarity',
        });
      }
    }

    // ── Section 3: BASED ON CART (Only when user has items in cart) ───────────
    if (cartProductIds.length > 0 && cartFbtBatches.length > 0) {
      const mergedCartRecs = uniqueById(
        cartFbtBatches
          .flat()
          .filter((p: any) => !cartSet.has(p.id) && isProductAvailable(p, storeIdSet, excludedStoreIdSet))
      );
      const dedupedCartRecs = mergedCartRecs.filter((p) => !seenHomeIds.has(p.id));
      const finalCartRecs = dedupedCartRecs.slice(0, 10);

      if (finalCartRecs.length > 0) {
        finalCartRecs.forEach((p) => seenHomeIds.add(p.id));
        sections.push({
          id: 'rec_sec_based_on_cart',
          type: RecommendationType.BASED_ON_CART,
          title: 'Frequently Paired with Your Cart',
          titleAr: 'مكملات مميزة لسلة تسوقك',
          subtitle: 'Items customers often add with your selections',
          subtitleAr: 'منتجات يُفضل المتسوقون إضافتها مع محتويات سلتك',
          products: finalCartRecs,
          items: finalCartRecs.map((p) => ({
            product: p,
            score: p.fbtScore || 0.85,
            explanation: {
              reason: 'Pairs well with your cart',
              reasonAr: 'مكمل رائع لمحتويات سلتك',
              sourceType: 'CART_COMPLEMENTARY',
            },
            algorithm: 'cart_complementary_fbt',
          })),
          hasMore: false,
          algorithm: 'cart_complementary_fbt',
        });
      }
    }

    // ── Section 4: FOR YOU / PERSONALIZED OR TOP PICKS ────────────────────────
    let diversifiedForYou = diversityRerankerService.rerankAndDiversify(
      rankedForYou,
      enrichedContext,
      12,
      seenHomeIds,
      { explorationRatio: recConfig.sectionExplorationRatios.FOR_YOU }
    );
    const forYouMlCount = diversifiedForYou.filter(
      (c) => Array.isArray(c.candidateSources) && c.candidateSources.includes('LIGHTFM')
    ).length;
    totalMlContributedCount += forYouMlCount;
    const forYouMlContributed = isAuthenticated && mlMeta.succeeded && forYouMlCount > 0;
    const hasPersonalizedCandidates =
      diversifiedForYou.some((c) => c.personalizationScore > 0.05) || forYouMlContributed;
    const isPersonalized =
      Boolean(
        context.userId ||
          (context.recentViewedIds && context.recentViewedIds.length > 0) ||
          (userProfile?.totalInteractions ?? 0) > 0
      ) && hasPersonalizedCandidates;

    const forYouAlgorithm = forYouMlContributed
      ? 'ml_hybrid'
      : isPersonalized
        ? 'hybrid_ranker_v2'
        : 'cold_start_curation';

    if (diversifiedForYou.length > 0) {
      diversifiedForYou.forEach((c) => seenHomeIds.add(c.productId));
      sectionSources['rec_sec_for_you'] = forYouMlContributed
        ? 'ML_HYBRID'
        : isPersonalized
          ? 'RULE_BASED'
          : 'COLD_START';
      sections.push({
        id: 'rec_sec_for_you',
        type: RecommendationType.FOR_YOU,
        title: isPersonalized ? 'Recommended for You' : 'Top Picks for You',
        titleAr: isPersonalized ? 'موصى به لك' : 'مختارات مميزة لك',
        subtitle: isPersonalized
          ? 'Hand-picked based on your taste and activity'
          : 'Popular and highly rated selections in SOUQNAA',
        subtitleAr: isPersonalized
          ? 'مختارة خصيصاً بناءً على اهتماماتك وتصفحك'
          : 'تشكيلة متميزة من المنتجات الأكثر طلباً وإقبالاً',
        products: diversifiedForYou.map((c) => c.product),
        items: diversifiedForYou.map((c) => {
          const itemHasMl =
            isAuthenticated &&
            mlMeta.succeeded &&
            Array.isArray(c.candidateSources) &&
            c.candidateSources.includes('LIGHTFM');
          return {
            product: c.product,
            score: c.finalScore,
            explanation: isPersonalized
              ? c.explanation
              : {
                  reason: 'Top Pick in SOUQNAA',
                  reasonAr: 'من المنتجات الأكثر طلباً في سوقناا',
                  sourceType: 'POPULAR_SELECTION',
                },
            algorithm: itemHasMl ? 'lightfm_hybrid' : forYouAlgorithm,
          };
        }),
        hasMore: true,
        nextCursor: 'cursor_for_you_p2',
        algorithm: forYouAlgorithm,
      });
    }

    // ── Section 5: TRENDING NOW (Strict momentum ranking & strict cross-section dedup) ──
    const diversifiedTrending = remoteSettings.trending_products_enabled
      ? diversityRerankerService.rerankAndDiversify(
          rankedTrending,
          enrichedContext,
          10,
          seenHomeIds,
          { explorationRatio: recConfig.sectionExplorationRatios.TRENDING }
        )
      : [];
    if (diversifiedTrending.length > 0) {
      diversifiedTrending.forEach((c) => seenHomeIds.add(c.productId));
      sectionSources['rec_sec_trending'] = 'TRENDING';
      sections.push({
        id: 'rec_sec_trending',
        type: RecommendationType.TRENDING,
        title: 'Trending Now',
        titleAr: 'رائج الآن',
        subtitle: 'Fastest growing items in SOUQNAA',
        subtitleAr: 'المنتجات الأكثر طلباً وتفاعلاً هذا الأسبوع',
        products: diversifiedTrending.map((c) => c.product),
        items: diversifiedTrending.map((c) => ({
          product: c.product,
          score: c.finalScore,
          explanation: c.explanation || {
            reason: 'Trending now based on recent activity',
            reasonAr: 'رائج الآن بناءً على التفاعل الحديث',
            sourceType: 'TRENDING',
          },
          algorithm: 'trending_momentum_decay',
        })),
        hasMore: true,
        algorithm: 'trending_momentum_decay',
      });
    }

    // ── Section 6: POPULAR PRODUCTS (Historical sales & Bayesian rating; strict cross-section dedup) ──
    const diversifiedPopular = diversityRerankerService.rerankAndDiversify(
      rankedPopular,
      enrichedContext,
      10,
      seenHomeIds,
      { explorationRatio: recConfig.sectionExplorationRatios.POPULAR }
    );
    if (diversifiedPopular.length > 0) {
      diversifiedPopular.forEach((c) => seenHomeIds.add(c.productId));
      sectionSources['rec_sec_popular'] = 'POPULARITY';
      sections.push({
        id: 'rec_sec_popular',
        type: RecommendationType.POPULAR,
        title: 'Popular Products',
        titleAr: 'الأكثر مبيعاً وشهرة',
        subtitle: 'Top rated and most purchased items',
        subtitleAr: 'المنتجات الأعلى تقييماً والأكثر طلباً من المشترين',
        products: diversifiedPopular.map((c) => c.product),
        items: diversifiedPopular.map((c) => ({
          product: c.product,
          score: c.finalScore,
          explanation: c.explanation || {
            reason: 'Top seller & highly rated',
            reasonAr: 'من الأكثر مبيعاً والأعلى تقييماً',
            sourceType: 'POPULAR',
          },
          algorithm: 'bayesian_popularity',
        })),
        hasMore: true,
        algorithm: 'bayesian_popularity',
      });
    }

    // ── Section 7: SIMILAR PRODUCTS (Anchored strictly to a real item & its category) ──
    // Build an ordered list of candidate anchors that preserves personalization priority
    // while preferring anchors with enough genuinely available matching products.
    let favoriteCategoryIds: string[] = [];
    if (userProfile?.favoriteCategories) {
      try {
        const favCats: Array<{ categoryId: string; score: number }> = JSON.parse(
          userProfile.favoriteCategories
        );
        favoriteCategoryIds = favCats
          .map((c) => c?.categoryId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
      } catch (_) {}
    }
    const similarAnchorCandidates = remoteSettings.related_products_enabled
      ? selectSimilarAnchorCandidates({
          viewedProductIds,
          refProductId,
          favoriteCategoryIds,
          hydratedProducts,
          diversifiedPopular,
          diversifiedForYou,
          newArrivals,
          cartSet,
          storeIdSet,
          excludedStoreIdSet,
          maxCandidates: 6,
        })
      : [];

    // ── Section 8: FREQUENTLY BOUGHT TOGETHER (Anchored to cart, view, or popular item) ──
    const fbtAnchorId =
      context.cartProductIds?.[0] ||
      refProductId ||
      diversifiedPopular[0]?.productId ||
      diversifiedForYou[0]?.productId ||
      newArrivals[0]?.id;

    // Fetch FBT anchor & candidates in parallel
    const [fbtAnchorProd, fbtForHomeRaw] = await Promise.all([
      fbtAnchorId
        ? prefetchedMap.get(fbtAnchorId)
          ? Promise.resolve(prefetchedMap.get(fbtAnchorId))
          : prisma.product.findUnique({
              where: { id: fbtAnchorId },
              select: {
                id: true,
                nameEn: true,
                nameAr: true,
                categoryId: true,
                storeId: true,
                category: { select: { parentId: true } },
              },
            })
        : Promise.resolve(null),
      fbtAnchorId
        ? associationRulesService
            .getFrequentlyBoughtTogether(fbtAnchorId, 10, { allowFallback: true })
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    if (remoteSettings.related_products_enabled && similarAnchorCandidates.length > 0) {
      let chosenAnchorProd: any = null;
      let finalHomeSimilar: any[] = [];

      for (const candidateAnchorId of similarAnchorCandidates) {
        const anchorProd = prefetchedMap.get(candidateAnchorId)
          ? prefetchedMap.get(candidateAnchorId)
          : await prisma.product.findUnique({
              where: { id: candidateAnchorId },
              select: {
                id: true,
                nameEn: true,
                nameAr: true,
                categoryId: true,
                storeId: true,
                category: { select: { parentId: true } },
              },
            });
        if (!anchorProd) continue;

        const similarForHomeRaw =
          candidateAnchorId === refProductId
            ? viewedSimilarRaw
            : await contentSimilarityService
                .getSimilarProducts(candidateAnchorId, 12)
                .catch(() => []);

        const initialValidCount = similarForHomeRaw.filter(
          (p: any) =>
            p?.id &&
            p.id !== candidateAnchorId &&
            !cartSet.has(p.id) &&
            isProductAvailable(p, storeIdSet, excludedStoreIdSet) &&
            (p.categoryId === anchorProd.categoryId ||
              (anchorProd.category?.parentId &&
                p.category?.parentId === anchorProd.category.parentId) ||
              (p.similarityScore ?? 0) >= 0.35)
        ).length;

        // Fetch same/sibling-category backfill with generous headroom before
        // reserved-inventory filtering so fully reserved rows cannot starve the rail.
        let backfillCandidates: any[] = [];
        if (initialValidCount < SIMILAR_BACKFILL_MIN && anchorProd.categoryId) {
          const excludeIds = Array.from(
            new Set<string>([
              candidateAnchorId,
              ...Array.from(cartSet),
              ...similarForHomeRaw.map((p: any) => p?.id).filter(Boolean),
            ])
          );
          const needed = Math.max(TARGET_SIMILAR_PRODUCTS - initialValidCount, 4);
          backfillCandidates = await prisma.product.findMany({
            where: {
              AND: [
                activeWhere,
                { id: { notIn: excludeIds } },
                {
                  OR: [
                    { categoryId: anchorProd.categoryId },
                    ...(anchorProd.category?.parentId
                      ? [{ category: { parentId: anchorProd.category.parentId } }]
                      : []),
                  ],
                },
              ],
            },
            include: RECOMMENDATION_PRODUCT_INCLUDE,
            orderBy: [{ rating: 'desc' }, { soldCount: 'desc' }],
            take: Math.max(needed * 4, 32),
          });
        }

        const assembled = assembleSimilarProductsForAnchor({
          anchorId: candidateAnchorId,
          anchorProd,
          similarForHomeRaw,
          backfillCandidates,
          cartSet,
          seenHomeIds,
          storeIdSet,
          excludedStoreIdSet,
        });

        if (assembled.length >= MIN_SIMILAR_PRODUCTS) {
          chosenAnchorProd = anchorProd;
          finalHomeSimilar = assembled;
          break;
        }
      }

      if (chosenAnchorProd && finalHomeSimilar.length >= MIN_SIMILAR_PRODUCTS) {
        finalHomeSimilar.forEach((p) => seenHomeIds.add(p.id));
        sectionSources['rec_sec_similar_products'] = 'CONTENT_BASED';
        const anchorEn = chosenAnchorProd.nameEn || 'Featured Item';
        const anchorAr = chosenAnchorProd.nameAr || 'منتج مميز';
        sections.push({
          id: 'rec_sec_similar_products',
          type: RecommendationType.SIMILAR_PRODUCTS,
          title: 'Similar Products',
          titleAr: 'منتجات مشابهة قد تعجبك',
          subtitle: `Similar to "${anchorEn}"`,
          subtitleAr: `منتجات مشابهة ومطابقة لـ "${anchorAr}"`,
          products: finalHomeSimilar,
          items: finalHomeSimilar.map((p) => ({
            product: p,
            score: p.similarityScore || 0.8,
            explanation: {
              reason: `Similar to "${anchorEn}"`,
              reasonAr: `منتج مشابه لـ "${anchorAr}"`,
              sourceType: 'SIMILAR_STYLES',
            },
            algorithm: 'content_category_matching',
          })),
          hasMore: true,
          algorithm: 'content_category_matching',
        });
      }
    }

    if (fbtAnchorId && fbtAnchorProd) {
      const fbtFiltered = uniqueById(
        fbtForHomeRaw.filter(
          (p: any) =>
            p.id !== fbtAnchorId &&
            !cartSet.has(p.id) &&
            isProductAvailable(p, storeIdSet, excludedStoreIdSet)
        )
      );

      const unseenFbt = fbtFiltered.filter((p) => !seenHomeIds.has(p.id));
      const finalHomeFbt = (unseenFbt.length >= 2 ? unseenFbt : fbtFiltered).slice(0, 10);

      if (finalHomeFbt.length > 0) {
        const hasExactPairs = finalHomeFbt.some((p: any) => p.isExactAssociation === true);
        finalHomeFbt.forEach((p) => seenHomeIds.add(p.id));
        sectionSources['rec_sec_frequently_bought'] = hasExactPairs ? 'RULE_BASED' : 'CONTENT_BASED';
        const anchorEn = fbtAnchorProd.nameEn || 'Popular Item';
        const anchorAr = fbtAnchorProd.nameAr || 'منتج شائع';
        sections.push({
          id: 'rec_sec_frequently_bought',
          type: RecommendationType.FREQUENTLY_BOUGHT_TOGETHER,
          title: hasExactPairs ? 'Frequently Bought Together' : 'Pairs Well With',
          titleAr: hasExactPairs ? 'غالباً ما يتم شراؤها معاً' : 'منتجات متوافقة ومكملة',
          subtitle: hasExactPairs
            ? `Often paired with "${anchorEn}"`
            : `Complementary items paired with "${anchorEn}"`,
          subtitleAr: hasExactPairs
            ? `غالباً ما يتم شراؤها مع "${anchorAr}"`
            : `منتجات متوافقة ومكملة لـ "${anchorAr}"`,
          products: finalHomeFbt,
          items: finalHomeFbt.map((p) => ({
            product: p,
            score: p.fbtScore || 0.75,
            explanation: {
              reason: p.isExactAssociation
                ? `Frequently bought with "${anchorEn}"`
                : `Pairs well with "${anchorEn}"`,
              reasonAr: p.isExactAssociation
                ? `غالباً ما يُشترى مع "${anchorAr}"`
                : `مكمل مناسب لـ "${anchorAr}"`,
              sourceType: p.isExactAssociation
                ? 'FREQUENTLY_BOUGHT_TOGETHER'
                : 'COMPLEMENTARY_FALLBACK',
            },
            algorithm: hasExactPairs ? 'frequent_itemsets_apriori' : 'store_category_complementary',
          })),
          hasMore: true,
          algorithm: hasExactPairs ? 'frequent_itemsets_apriori' : 'store_category_complementary',
        });
      }
    }

    // Safety fallback ONLY when zero sections built, fallback is enabled, and active products exist
    if (sections.length === 0 && remoteSettings.recommendation_fallback_enabled) {
      const fallbackProducts = await prisma.product.findMany({
        where: activeWhere,
        include: RECOMMENDATION_PRODUCT_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        take: 12,
      });
      const validFallback = fallbackProducts.filter(
        (p) => !cartSet.has(p.id) && isProductAvailable(p, storeIdSet, excludedStoreIdSet)
      );
      if (validFallback.length > 0) {
        sections.push({
          id: 'rec_sec_fallback_popular',
          type: RecommendationType.POPULAR,
          title: 'Featured in SOUQNAA',
          titleAr: 'مميز في سوقناا',
          products: validFallback,
          hasMore: false,
          algorithm: 'catalog_fallback',
        });
      }
    }

    // 5. Batch format ALL unique products across ALL sections in ONE single pass
    const uniqueProductMap = new Map<string, any>();
    for (const sec of sections) {
      for (const p of sec.products) {
        if (p?.id && !uniqueProductMap.has(p.id)) {
          uniqueProductMap.set(p.id, p);
        }
      }
    }

    const formattedUnique = await formatProductsWithCampaigns(Array.from(uniqueProductMap.values()));
    const formattedLookup = new Map<string, any>(formattedUnique.map((p: any) => [p.id, p]));

    for (const sec of sections) {
      sec.products = sec.products.map((p: any) => formattedLookup.get(p.id) || p);
      if (Array.isArray(sec.items)) {
        sec.items = sec.items.map((item) => ({
          ...item,
          product: formattedLookup.get(item.product?.id) || item.product,
        }));
      }
    }

    const filteredSections = sections.filter((sec) => sec.products && sec.products.length > 0);
    const mlContributed = isAuthenticated && mlMeta.succeeded && totalMlContributedCount > 0;
    const primarySource: RecommendationSourceCode = mlContributed
      ? 'ML_HYBRID'
      : sectionSources['rec_sec_for_you'] === 'COLD_START' || !isAuthenticated
        ? 'COLD_START'
        : sectionSources['rec_sec_for_you'] === 'RULE_BASED'
          ? 'RULE_BASED'
          : sectionSources['rec_sec_popular']
            ? 'POPULARITY'
            : 'RULE_BASED';
    const fallbackUsed = !mlContributed;
    const fallbackReason = mlContributed
      ? null
      : mlMeta.fallbackReason ||
        (!isAuthenticated ? 'cold_start' : mlMeta.succeeded ? 'ml_candidates_filtered_or_ineligible' : 'rule_based_fallback');

    stageTimingsMs.total = Date.now() - pipelineStartMs;
    const meta: RecommendationExecutionMeta = {
      isAuthenticated,
      userRole: normalizedRole,
      mlAttempted: mlMeta.attempted,
      mlSucceeded: mlMeta.succeeded,
      mlContributed,
      mlContributedCount: totalMlContributedCount,
      modelVersion: mlMeta.modelVersion,
      fallbackUsed,
      fallbackReason,
      primarySource,
      sectionSources,
      stageTimingsMs,
      candidateCounts: {
        forYou: forYouCandidates.length,
        trending: trendingCands.length,
        popular: popularCands.length,
        newArrivals: newArrivalsAll.length,
        hydrated: hydratedProducts.length,
        sections: filteredSections.length,
      },
    };

    // Cache assembled sections using Remote Config TTL (invalidated immediately on product/user mutations)
    if (!hasPrivateSignals && cacheTtlSeconds > 0) {
      await Promise.allSettled([
        redisService.setJson(cacheKey, filteredSections, cacheTtlSeconds),
        redisService.setJson(`${cacheKey}:meta`, meta, cacheTtlSeconds),
      ]);
    }
    return { sections: filteredSections, meta };
  }

  /**
   * Product Details Recommendations
   * Strictly same-category for `similar`, and evidence-based for
   * `frequentlyBoughtTogether` (recorded co-purchases only).
   */
  async getProductRecommendations(
    productId: string,
    serviceableStoreIds?: string[],
    cityId?: string,
    forceRefresh = false,
    userId?: string
  ): Promise<{
    similar: any[];
    frequentlyBoughtTogether: any[];
    alsoViewed: any[];
  }> {
    const recVer = await redisService.getCacheVersion('recommendations');
    const storeFingerprint =
      serviceableStoreIds !== undefined
        ? cityId ||
          crypto
            .createHash('sha1')
            .update([...serviceableStoreIds].sort().join(','))
            .digest('hex')
            .slice(0, 8)
        : '';
    const cacheKey =
      serviceableStoreIds !== undefined
        ? `recommendations:product_page:v${recVer}:${productId}:city:${storeFingerprint}`
        : `recommendations:product_page:v${recVer}:${productId}`;

    if (!forceRefresh) {
      const cached = await redisService.getJson<any>(cacheKey);
      if (cached) return cached;

      if (this.inFlightProductRecs.has(cacheKey)) {
        return this.inFlightProductRecs.get(cacheKey)!;
      }
    }

    const task = (async () => {
      try {
        if (serviceableStoreIds !== undefined && serviceableStoreIds.length === 0) {
          return { similar: [], frequentlyBoughtTogether: [], alsoViewed: [] };
        }

        const remoteSettings = await recommendationConfigManager.getRemoteSettings({
          userId,
          forceRefresh,
        });
        if (!remoteSettings.recommendations_enabled || !remoteSettings.related_products_enabled) {
          return { similar: [], frequentlyBoughtTogether: [], alsoViewed: [] };
        }

        const storeIdSet = serviceableStoreIds ? new Set(serviceableStoreIds) : null;

        const [similarRaw, fbtRaw, target] = await Promise.all([
          contentSimilarityService.getSimilarProducts(productId, 12),
          associationRulesService.getFrequentlyBoughtTogether(productId, 6),
          prisma.product.findUnique({
            where: { id: productId },
            include: { category: true },
          }),
        ]);

        const similar = similarRaw.filter(
          (p: any) =>
            p.id !== productId &&
            p.categoryId === target?.categoryId &&
            isProductAvailable(p, storeIdSet)
        );

        // Content matching can be sparse for products with short or generic
        // names. Backfill from the same leaf category, ranked by the same
        // brand/price/text signals, so the detail page still has useful
        // alternatives without mixing in unrelated categories.
        if (target?.categoryId && similar.length < 10) {
          const excludedIds = [productId, ...similar.map((p: any) => p.id)];
          const categoryProducts = await prisma.product.findMany({
            where: {
              ...buildActiveProductWhere(serviceableStoreIds),
              categoryId: target.categoryId,
              id: { notIn: excludedIds },
            },
            include: RECOMMENDATION_PRODUCT_INCLUDE,
            orderBy: [
              { soldCount: 'desc' },
              { rating: 'desc' },
              { createdAt: 'desc' },
            ],
            take: 50,
          });

          const rankedCategoryProducts = categoryProducts
            .filter((product) => isProductAvailable(product, storeIdSet))
            .map((product) => ({
              ...product,
              similarityScore: contentSimilarityService
                .computeProductSimilarityScore(target, product).totalScore,
              explanation: {
                reason: 'Available in the same product category',
                reasonAr: 'متوفر ضمن نفس فئة المنتج',
                sourceType: 'CATEGORY_MATCH',
              },
            }))
            .sort((a, b) => b.similarityScore - a.similarityScore);

          similar.push(...rankedCategoryProducts.slice(0, 10 - similar.length));
        }

        const fbtCandidates = fbtRaw.filter(
          (p: any) =>
            p.id !== productId &&
            p.isExactAssociation === true &&
            isProductAvailable(p, storeIdSet)
        );

        // Do not fabricate an "also viewed" section from popular products.
        const finalSimilar = similar.slice(0, 10);
        const similarIdSet = new Set(finalSimilar.map((p: any) => p.id));

        // Keep real co-purchases out of the Similar rail when the product also
        // happens to share the target's category.
        const finalFbt = fbtCandidates
          .filter((p: any) => p.isExactAssociation === true && !similarIdSet.has(p.id))
          .slice(0, 6);

        // Batch resolve campaign badges ONCE across all unique products
        const uniqueProductMap = new Map<string, any>();
        for (const p of [...finalSimilar, ...finalFbt]) {
          if (p?.id && !uniqueProductMap.has(p.id)) {
            uniqueProductMap.set(p.id, p);
          }
        }
        const formattedUnique = await formatProductsWithCampaigns(
          Array.from(uniqueProductMap.values())
        );
        const lookup = new Map<string, any>(formattedUnique.map((p: any) => [p.id, p]));

        const payload = {
          similar: finalSimilar.map((p) => lookup.get(p.id) || p),
          frequentlyBoughtTogether: finalFbt.map((p) => lookup.get(p.id) || p),
          alsoViewed: [],
        };

        await redisService.setJson(cacheKey, payload, 1800); // 30 min cache
        return payload;
      } finally {
        this.inFlightProductRecs.delete(cacheKey);
      }
    })();

    if (!forceRefresh) {
      this.inFlightProductRecs.set(cacheKey, task);
    }
    return task;
  }

  /**
   * User Personalized Recommendations
   * Returns: personalized, wishlist, recentlyViewed, becauseYouBought
   */
  async getUserRecommendations(
    userId: string,
    context: RecommendationContext
  ): Promise<{
    personalized: any[];
    wishlist: any[];
    recentlyViewed: any[];
    becauseYouBought: any[];
  }> {
    const res = await this.getUserRecommendationsWithMeta(userId, context);
    return res.data;
  }

  async getUserRecommendationsWithMeta(
    userId: string,
    context: RecommendationContext
  ): Promise<{
    data: {
      personalized: any[];
      wishlist: any[];
      recentlyViewed: any[];
      becauseYouBought: any[];
    };
    meta: RecommendationExecutionMeta;
  }> {
    const pipelineStartMs = Date.now();
    const stageTimingsMs: Record<string, number> = {};
    const normalizedRole = String(context.userRole || 'CUSTOMER').toUpperCase();
    const storeIdSet = context.serviceableStoreIds ? new Set(context.serviceableStoreIds) : null;
    const excludedStoreIdSet =
      context.excludeStoreIds && context.excludeStoreIds.length > 0
        ? new Set(context.excludeStoreIds)
        : null;
    const emptyUserData = { personalized: [], wishlist: [], recentlyViewed: [], becauseYouBought: [] };
    if (storeIdSet && storeIdSet.size === 0) {
      return {
        data: emptyUserData,
        meta: {
          isAuthenticated: true,
          userRole: normalizedRole,
          mlAttempted: false,
          mlSucceeded: false,
          mlContributed: false,
          mlContributedCount: 0,
          modelVersion: null,
          fallbackUsed: false,
          fallbackReason: 'no_serviceable_stores',
          primarySource: 'RULE_BASED',
          sectionSources: {},
          stageTimingsMs,
        },
      };
    }

    const flagsStart = Date.now();
    const remoteSettings = await recommendationConfigManager.getRemoteSettings({
      userId,
      forceRefresh: context.forceRefresh,
    });
    stageTimingsMs.featureFlags = Date.now() - flagsStart;
    if (!remoteSettings.recommendations_enabled || !remoteSettings.personalized_recommendations_enabled) {
      return {
        data: emptyUserData,
        meta: {
          isAuthenticated: true,
          userRole: normalizedRole,
          mlAttempted: false,
          mlSucceeded: false,
          mlContributed: false,
          mlContributedCount: 0,
          modelVersion: null,
          fallbackUsed: false,
          fallbackReason: !remoteSettings.recommendations_enabled
            ? 'recommendations_disabled'
            : 'personalization_disabled',
          primarySource: 'RULE_BASED',
          sectionSources: {},
          stageTimingsMs,
        },
      };
    }

    const activeWhere = buildActiveProductWhere(context.serviceableStoreIds, context.excludeStoreIds);
    const mlMeta: MlCallMeta = {
      attempted: false,
      succeeded: false,
      modelVersion: null,
      candidateCount: 0,
      fallbackReason: null,
    };

    // Preload user profile ONCE so candidate generation & ranking share it without duplicate DB queries
    const profileStart = Date.now();
    const userProfile = await featureStoreService.buildUserProfile(userId, context.sessionId, {
      forceRefresh: context.forceRefresh,
    });
    stageTimingsMs.userProfile = Date.now() - profileStart;
    const enrichedContext: RecommendationContext = {
      ...context,
      userId,
      userRole: normalizedRole,
      userProfile,
    };

    const candStart = Date.now();
    const [candidates, wishlistItems, recentEvents, pastOrders] = await Promise.all([
      candidateGeneratorService.generateCandidates(enrichedContext, 60, { mlMetaOut: mlMeta }),
      prisma.wishlistItem.findMany({
        where: { wishlist: { userId } },
        select: { productId: true },
        take: 5,
      }),
      prisma.recommendationEvent.findMany({
        where: {
          userId,
          eventType: { in: ['PRODUCT_VIEW', 'PRODUCT_CLICK'] as any },
        },
        orderBy: { timestamp: 'desc' },
        take: 10,
        select: { productId: true },
      }),
      prisma.orderItem.findMany({
        where: { sellerOrder: { order: { userId } } },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { productId: true },
      }),
    ]);
    stageTimingsMs.candidateGeneration = Date.now() - candStart;

    const recentProductIds = Array.from(
      new Set(recentEvents.map((e) => e.productId).filter(Boolean))
    ) as string[];
    const purchasedIds = Array.from(new Set(pastOrders.map((o) => o.productId)));

    const rankStart = Date.now();
    const [ranked, wishlistSimBatches, recentlyViewedRaw, fbtBatches] = await Promise.all([
      recommendationRankerV2.rankCandidates(candidates, enrichedContext),
      Promise.all(
        wishlistItems.map((w) =>
          contentSimilarityService.getSimilarProducts(w.productId, 3).catch(() => [])
        )
      ),
      recentProductIds.length > 0
        ? prisma.product.findMany({
            where: {
              ...activeWhere,
              id: { in: recentProductIds },
            },
            include: RECOMMENDATION_PRODUCT_INCLUDE,
          })
        : Promise.resolve([]),
      Promise.all(
        purchasedIds.map((pid) =>
          associationRulesService.getFrequentlyBoughtTogether(pid, 3).catch(() => [])
        )
      ),
    ]);
    stageTimingsMs.ranking = Date.now() - rankStart;

    const diversifiedPersonalized = diversityRerankerService.rerankAndDiversify(ranked, enrichedContext, 15);
    const mlContributedCount = diversifiedPersonalized.filter(
      (c) => Array.isArray(c.candidateSources) && c.candidateSources.includes('LIGHTFM')
    ).length;
    const personalized = diversifiedPersonalized.map((c) => c.product);

    const seenWishlistIds = new Set<string>();
    const wishlistRecs = wishlistSimBatches
      .flat()
      .filter((p: any) => {
        if (!isProductAvailable(p, storeIdSet, excludedStoreIdSet) || seenWishlistIds.has(p.id)) return false;
        seenWishlistIds.add(p.id);
        return true;
      })
      .slice(0, 10);

    const recentlyViewedById = new Map(
      recentlyViewedRaw
        .filter((p) => isProductAvailable(p, storeIdSet, excludedStoreIdSet))
        .map((p) => [p.id, p])
    );
    const recentlyViewed = recentProductIds
      .map((pid) => recentlyViewedById.get(pid))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));

    const seenBoughtIds = new Set<string>(purchasedIds);
    const becauseYouBought = fbtBatches
      .flat()
      .filter((p: any) => {
        if (!isProductAvailable(p, storeIdSet, excludedStoreIdSet) || seenBoughtIds.has(p.id)) return false;
        seenBoughtIds.add(p.id);
        return true;
      })
      .slice(0, 10);

    // Single batched campaign badge pass across all 4 arrays
    const uniqueMap = new Map<string, any>();
    for (const p of [...personalized, ...wishlistRecs, ...recentlyViewed, ...becauseYouBought]) {
      if (p?.id && !uniqueMap.has(p.id)) uniqueMap.set(p.id, p);
    }
    const formatted = await formatProductsWithCampaigns(Array.from(uniqueMap.values()));
    const lookup = new Map<string, any>(formatted.map((p: any) => [p.id, p]));

    const mlContributed = mlMeta.succeeded && mlContributedCount > 0;
    stageTimingsMs.total = Date.now() - pipelineStartMs;
    return {
      data: {
        personalized: personalized.map((p) => lookup.get(p.id) || p),
        wishlist: wishlistRecs.map((p) => lookup.get(p.id) || p),
        recentlyViewed: recentlyViewed.map((p) => lookup.get(p.id) || p),
        becauseYouBought: becauseYouBought.map((p) => lookup.get(p.id) || p),
      },
      meta: {
        isAuthenticated: true,
        userRole: normalizedRole,
        mlAttempted: mlMeta.attempted,
        mlSucceeded: mlMeta.succeeded,
        mlContributed,
        mlContributedCount,
        modelVersion: mlMeta.modelVersion,
        fallbackUsed: !mlContributed,
        fallbackReason: mlContributed
          ? null
          : mlMeta.fallbackReason || (mlMeta.succeeded ? 'ml_candidates_filtered_or_ineligible' : 'rule_based_fallback'),
        primarySource: mlContributed ? 'ML_HYBRID' : 'RULE_BASED',
        sectionSources: {
          personalized: mlContributed ? 'ML_HYBRID' : 'RULE_BASED',
          wishlist: 'CONTENT_BASED',
          recentlyViewed: 'RULE_BASED',
          becauseYouBought: 'RULE_BASED',
        },
        stageTimingsMs,
        candidateCounts: {
          candidates: candidates.length,
          personalized: personalized.length,
          wishlist: wishlistRecs.length,
          recentlyViewed: recentlyViewed.length,
          becauseYouBought: becauseYouBought.length,
        },
      },
    };
  }

  /**
   * Invalidate product and global recommendation caches in O(1) without SCAN.
   */
  async invalidateProductCache(productId: string): Promise<void> {
    await Promise.allSettled([
      redisService.bumpCacheVersion('recommendations'),
      redisService.delMany(
        `recommendations:product_page:${productId}`,
        `recommendations:product_page:${productId}:v3`
      ),
    ]);
  }
}

export const recommendationService = new RecommendationService();

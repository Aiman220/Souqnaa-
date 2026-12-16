import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { ResponseUtil } from '../../utils/response.util';
import { AppError } from '../../middleware/error.middleware';
import { optionalAuth } from '../../middleware/auth.middleware';
import { storefrontLimiter } from '../../middleware/rate-limiter.middleware';
import { VoucherService } from '../vouchers/voucher.service';
import { SellerPerformanceService } from '../seller-performance/seller-performance.service';
import { StorefrontInvalidatorService } from '../../services/storefront-invalidator.service';
import { deliveryServiceabilityService } from '../../services/delivery/delivery-serviceability.service';
import { RemoteConfigService } from '../remote-config/remote-config.service';
import { storageService } from '../../services/storage/storage.service';

const router = Router();

const STOREFRONT_TTL = 60; // 1 minute Redis TTL

export async function invalidateStorefrontCache(slugOrId?: string): Promise<void> {
  try {
    if (slugOrId) {
      await redis.bumpCacheVersion(`storefront:${slugOrId}`);
    } else {
      await redis.bumpCacheVersion('storefront:all');
    }
  } catch (_) {}
}

// Helper: resolve store by id OR slug
async function resolveStore(idOrSlug: string) {
  return prisma.store.findFirst({
    where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }, { sellerId: idOrSlug }], isActive: true },
    select: {
      id: true,
      sellerId: true,
      name: true,
      slug: true,
      description: true,
      logo: true,
      cover: true,
      rating: true,
      reviewCount: true,
      isActive: true,
      isVerified: true,
      isOpen: true,
      openingTime: true,
      closingTime: true,
      acceptsExpress: true,
      acceptsScheduled: true,
      busyMode: true,
      closedReason: true,
      latitude: true,
      longitude: true,
      createdAt: true,
      seller: {
        select: {
          id: true,
          userId: true,
          status: true,
          businessType: true,
        },
      },
      enhancement: true,
      addresses: {
        include: { city: true, district: true },
        take: 1,
      },
    },
  });
}

// Helper: fetch categories & subcategories hierarchy for store products
async function getStoreCategoriesHierarchy(storeId: string) {
  const activeCategories = await prisma.category.findMany({
    where: { products: { some: { storeId, isActive: true, isSuspended: false } } },
    include: {
      _count: { select: { products: { where: { storeId, isActive: true, isSuspended: false } } } },
    },
    orderBy: { sortOrder: 'asc' },
  });

  const activeCatIds = new Set(activeCategories.map(c => c.id));
  const neededParentIds = Array.from(
    new Set(
      activeCategories
        .map(c => c.parentId)
        .filter((pid): pid is string => !!pid && !activeCatIds.has(pid))
    )
  );

  let parentCategories: any[] = [];
  if (neededParentIds.length > 0) {
    parentCategories = await prisma.category.findMany({
      where: { id: { in: neededParentIds }, isActive: true },
      include: {
        _count: { select: { products: { where: { storeId, isActive: true, isSuspended: false } } } },
      },
      orderBy: { sortOrder: 'asc' },
    });
  }

  const allCategories = [...activeCategories, ...parentCategories];
  const categoryMap = new Map<string, any>();
  for (const cat of allCategories) {
    categoryMap.set(cat.id, cat);
  }

  const rootCategories: any[] = [];
  const childrenByParent = new Map<string, any[]>();

  for (const cat of categoryMap.values()) {
    const mapped = {
      id: cat.id,
      name: cat.nameAr || cat.nameEn,
      nameAr: cat.nameAr,
      nameEn: cat.nameEn,
      slug: cat.slug,
      icon: cat.icon,
      image: cat.image,
      parentId: cat.parentId,
      sortOrder: cat.sortOrder,
      isActive: cat.isActive,
      productCount: (cat as any)._count?.products ?? 0,
      children: [] as any[],
    };

    if (cat.parentId) {
      if (!childrenByParent.has(cat.parentId)) {
        childrenByParent.set(cat.parentId, []);
      }
      childrenByParent.get(cat.parentId)!.push(mapped);
    } else {
      rootCategories.push(mapped);
    }
  }

  for (const root of rootCategories) {
    const children = childrenByParent.get(root.id) || [];
    children.sort((a, b) => a.sortOrder - b.sortOrder);
    root.children = children;
    const childrenProductCount = children.reduce((sum: number, ch: any) => sum + (ch.productCount || 0), 0);
    root.productCount = (root.productCount || 0) + childrenProductCount;
  }

  for (const [parentId, children] of childrenByParent.entries()) {
    if (!categoryMap.has(parentId)) {
      rootCategories.push(...children);
    }
  }

  rootCategories.sort((a, b) => a.sortOrder - b.sortOrder);
  return rootCategories;
}

// ── List active stores ────────────────────────────────────────────────────────

// GET /api/v1/stores
router.get('/', storefrontLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawPage = parseInt(String(req.query.page || '1'), 10);
    const page = !isNaN(rawPage) && rawPage >= 1 ? rawPage : 1;
    const rawLimit = parseInt(String(req.query.limit || '20'), 10);
    const limit = !isNaN(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 50) : 20;
    const skip = (page - 1) * limit;

    const where: any = { isActive: true };
    const isCityDiscoveryEnabled = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
      userId: (req as any).user?.userId,
    });
    if (isCityDiscoveryEnabled) {
      const destination = await deliveryServiceabilityService.resolveCustomerDestination(req);
      if (destination) {
        if (!destination.isSupported) {
          return ResponseUtil.paginated(res, [], 0, page, limit);
        }
        const serviceableStoreIds = await deliveryServiceabilityService.getServiceableStoreIds(destination);
        if (serviceableStoreIds.size === 0) {
          return ResponseUtil.paginated(res, [], 0, page, limit);
        }
        where.id = { in: Array.from(serviceableStoreIds) };
      }
    }

    const [total, stores] = await Promise.all([
      prisma.store.count({ where }),
      prisma.store.findMany({
        where,
        include: {
          _count: { select: { products: { where: { isActive: true, isSuspended: false } } } },
          enhancement: { select: { followerCount: true, logoMedium: true, logoSmall: true } },
        },
        orderBy: [{ isVerified: 'desc' }, { rating: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
    ]);
    const normalizedStores = stores.map((store) => ({
      ...store,
      logo: store.logo ? storageService.normalizeUrl(store.logo) : null,
      cover: store.cover ? storageService.normalizeUrl(store.cover) : null,
      productCount: store._count?.products ?? 0,
    }));
    ResponseUtil.paginated(res, normalizedStores, total, page, limit);
  } catch (error) {
    next(error);
  }
});

// ── Storefront endpoints (must come before /:id to avoid route conflict) ──────

/**
 * GET /api/v1/stores/:slug/storefront
 * Full storefront aggregation — the main seller page.
 * Cached in Redis for 60 seconds.
 */
router.get('/:slug/storefront', optionalAuth, storefrontLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slug = String(req.params.slug);
    const customerId = (req as any).user?.userId;
    const [globalVer, storeVer] = await Promise.all([
      redis.getCacheVersion('storefront:all'),
      redis.getCacheVersion(`storefront:${slug}`),
    ]);
    const cacheKey = customerId
      ? `storefront:v${globalVer}:${storeVer}:${slug}:${customerId}`
      : `storefront:v${globalVer}:${storeVer}:${slug}`;

    const cached = await redis.getJson<any>(cacheKey);
    if (cached && cached.performance !== undefined && cached.performance !== null) {
      res.setHeader('X-Cache', 'HIT');
      return ResponseUtil.success(res, cached);
    }

    const store = await resolveStore(slug);
    if (!store) throw new AppError('Store not found', 404);
    if (store.seller.status !== 'ACTIVE') throw new AppError('This store is not available.', 403);

    const storeId = store.id;
    const sellerId = store.sellerId;
    const sellerUserId = store.seller.userId;

    const [popularProducts, activeVouchers, flashSaleItems, ratingBreakdown, productCount, followerCounter, followRecord, storeCategories, performance] =
      await Promise.all([
        prisma.product.findMany({
          where: { storeId, isActive: true, isSuspended: false },
          include: {
            images: { where: { isPrimary: true }, take: 1 },
          },
          orderBy: [{ rating: 'desc' }, { soldCount: 'desc' }],
          take: 8,
        }),
        VoucherService.getStoreVouchers(sellerId, customerId),
        prisma.flashSaleItem.findMany({
          where: {
            product: { storeId },
            campaign: { status: 'ACTIVE', startAt: { lte: new Date() }, endAt: { gt: new Date() } },
          },
          include: {
            product: { include: { images: { where: { isPrimary: true }, take: 1 } } },
            campaign: { select: { id: true, name: true, endAt: true } },
          },
          take: 8,
        }),
        prisma.productReview.groupBy({
          by: ['rating'],
          where: { product: { storeId }, status: 'PUBLISHED', deletedAt: null },
          _count: { id: true },
        }),
        prisma.product.count({ where: { storeId, isActive: true, isSuspended: false } }),
        prisma.followCounter.findUnique({
          where: { userId_relationshipType: { userId: sellerUserId, relationshipType: 'CUSTOMER_TO_SELLER' } },
          select: { followerCount: true },
        }),
        customerId && sellerUserId
          ? prisma.socialFollow.findUnique({
              where: {
                followerUserId_followedUserId_relationshipType: {
                  followerUserId: customerId,
                  followedUserId: sellerUserId,
                  relationshipType: 'CUSTOMER_TO_SELLER',
                },
              },
              select: { id: true },
            })
          : Promise.resolve(null),
        getStoreCategoriesHierarchy(storeId),
        SellerPerformanceService.getPublicSellerPerformance(sellerId).catch(() => null),
      ]);

    const ratingMap: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let totalReviews = 0;
    for (const r of ratingBreakdown) {
      const cnt = (r._count as { id?: number })?.id ?? 0;
      ratingMap[r.rating] = cnt;
      totalReviews += cnt;
    }

    const storefront = {
      store: {
        id: store.id,
        sellerId: store.sellerId,
        name: store.name,
        slug: store.slug,
        description: store.description,
        logo: store.enhancement?.logoMedium ?? store.enhancement?.logoSmall ?? store.logo,
        logoOriginal: store.enhancement?.logoOriginal ?? store.logo,
        cover: store.cover,
        rating: store.rating,
        reviewCount: store.reviewCount,
        isActive: store.isActive,
        isVerified: store.isVerified,
        isOpen: store.isOpen,
        openingTime: store.openingTime,
        closingTime: store.closingTime,
        acceptsExpress: store.acceptsExpress,
        acceptsScheduled: store.acceptsScheduled,
        busyMode: store.busyMode,
        closedReason: store.closedReason,
        phone: null,
        email: null,
        latitude: store.latitude,
        longitude: store.longitude,
        joinedDate: store.enhancement?.joinedDate ?? store.createdAt,
        responseRate: store.enhancement?.responseRate ?? null,
        responseTimeMinutes: store.enhancement?.responseTimeMinutes ?? null,
        totalSoldCount: store.enhancement?.totalSoldCount ?? 0,
        address: store.addresses[0] ?? null,
        businessType: store.seller.businessType,
        performance,
      },
      banner: store.enhancement && (store.enhancement.bannerDesktop || store.enhancement.bannerMobile)
        ? {
            desktop: store.enhancement.bannerDesktop,
            tablet: store.enhancement.bannerTablet,
            mobile: store.enhancement.bannerMobile,
            titleAr: store.enhancement.bannerTitleAr,
            titleEn: store.enhancement.bannerTitleEn,
            subtitleAr: store.enhancement.bannerSubtitleAr,
            subtitleEn: store.enhancement.bannerSubtitleEn,
            ctaTextAr: store.enhancement.bannerCtaTextAr,
            ctaTextEn: store.enhancement.bannerCtaTextEn,
            ctaUrl: store.enhancement.bannerCtaUrl,
          }
        : null,
      social: {
        followerCount: followerCounter?.followerCount ?? store.enhancement?.followerCount ?? 0,
        followingCount: store.enhancement?.followingCount ?? 0,
        isFollowing: !!followRecord,
      },
      stats: {
        productCount,
        reviewCount: totalReviews,
        averageRating: store.rating,
        totalSoldCount: store.enhancement?.totalSoldCount ?? 0,
      },
      ratingBreakdown: ratingMap,
      popularProducts,
      categories: storeCategories,
      vouchers: activeVouchers,
      flashSaleItems,
      performance,
    };

    await redis.setJson(cacheKey, storefront, STOREFRONT_TTL);
    res.setHeader('X-Cache', 'MISS');
    ResponseUtil.success(res, storefront);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/stores/:slug/products
 * Products with filters, sort, and cursor pagination.
 */
router.get('/:slug/products', storefrontLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slug = String(req.params.slug);
    const store = await prisma.store.findFirst({
      where: { OR: [{ id: slug }, { slug }, { sellerId: slug }], isActive: true },
      select: { id: true },
    });
    if (!store) throw new AppError('Store not found', 404);

    const limit = Math.min(parseInt(String(req.query.limit ?? '24'), 10), 48);
    const cursor = req.query.cursor as string | undefined;
    const categoryId = (req.query.category ?? req.query.categoryId) as string | undefined;
    const subcategoryId = (req.query.subcategory ?? req.query.subcategoryId) as string | undefined;
    const searchQuery = String(req.query.search ?? req.query.q ?? '').trim();
    const minPrice = req.query.minPrice ? parseFloat(String(req.query.minPrice)) : undefined;
    const maxPrice = req.query.maxPrice ? parseFloat(String(req.query.maxPrice)) : undefined;
    const minRating = req.query.minRating ? parseFloat(String(req.query.minRating)) : undefined;
    const hasDiscount = req.query.hasDiscount === 'true';
    const inStock = req.query.inStock === 'true';
    const sort = (req.query.sort as string) ?? 'recommended';

    let categoryCondition: any = undefined;
    if (subcategoryId) {
      categoryCondition = subcategoryId;
    } else if (categoryId) {
      const targetCategory = await prisma.category.findUnique({
        where: { id: categoryId },
        select: { id: true, children: { select: { id: true } } },
      });
      if (targetCategory && targetCategory.children.length > 0) {
        const ids = [targetCategory.id, ...targetCategory.children.map(c => c.id)];
        categoryCondition = { in: ids };
      } else {
        categoryCondition = categoryId;
      }
    }

    const where: any = {
      storeId: store.id,
      isActive: true,
      ...(categoryCondition ? { categoryId: categoryCondition } : {}),
      ...(searchQuery
        ? {
            OR: [
              { nameAr: { contains: searchQuery, mode: 'insensitive' } },
              { nameEn: { contains: searchQuery, mode: 'insensitive' } },
              { descriptionAr: { contains: searchQuery, mode: 'insensitive' } },
              { descriptionEn: { contains: searchQuery, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(minPrice !== undefined || maxPrice !== undefined
        ? { price: { ...(minPrice !== undefined && { gte: minPrice }), ...(maxPrice !== undefined && { lte: maxPrice }) } }
        : {}),
      ...(minRating !== undefined && { rating: { gte: minRating } }),
      ...(hasDiscount && { compareAtPrice: { not: null } }),
      ...(inStock && { inventory: { quantity: { gt: 0 } } }),
    };

    const orderBy: any = (() => {
      switch (sort) {
        case 'popular':        return [{ rating: 'desc' }, { id: 'asc' }];
        case 'newest':         return [{ createdAt: 'desc' }, { id: 'asc' }];
        case 'bestSelling':    return [{ rating: 'desc' }, { id: 'asc' }];
        case 'highestRated':   return [{ rating: 'desc' }, { id: 'asc' }];
        case 'priceLow':       return [{ price: 'asc' }, { id: 'asc' }];
        case 'priceHigh':      return [{ price: 'desc' }, { id: 'asc' }];
        case 'largestDiscount':return [{ discountPrice: 'asc' }, { id: 'asc' }];
        default:               return [{ rating: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }];
      }
    })();

    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        orderBy,
        take: limit + 1,
        cursor: cursor ? { id: cursor } : undefined,
        include: {
          images: { where: { isPrimary: true }, take: 1 },
          category: { select: { id: true, nameAr: true, nameEn: true } },
        },
      }),
      prisma.product.count({ where }),
    ]);

    const hasNext = products.length > limit;
    const items = hasNext ? products.slice(0, limit) : products;

    ResponseUtil.success(res, {
      items,
      nextCursor: hasNext ? items[items.length - 1].id : null,
      hasMore: hasNext,
      total,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/stores/:slug/categories
 * Categories & subcategories of this store's products with product counts.
 */
router.get('/:slug/categories', storefrontLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slug = String(req.params.slug);
    const store = await prisma.store.findFirst({
      where: { OR: [{ id: slug }, { slug }, { sellerId: slug }], isActive: true },
      select: { id: true },
    });
    if (!store) throw new AppError('Store not found', 404);

    const categories = await getStoreCategoriesHierarchy(store.id);
    ResponseUtil.success(res, categories);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/stores/:slug/vouchers
 * Active vouchers for this store.
 */
router.get('/:slug/vouchers', optionalAuth, storefrontLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slug = String(req.params.slug);
    const store = await prisma.store.findFirst({
      where: { OR: [{ id: slug }, { slug }], isActive: true },
      select: { id: true, sellerId: true },
    });
    if (!store) throw new AppError('Store not found', 404);

    const customerId = (req as any).user?.userId;
    const vouchers = await VoucherService.getStoreVouchers(store.sellerId, customerId);

    ResponseUtil.success(res, vouchers);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/stores/:slug/flash-sales
 * Active flash sale items for this store.
 */
router.get('/:slug/flash-sales', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slug = String(req.params.slug);
    const store = await prisma.store.findFirst({
      where: { OR: [{ id: slug }, { slug }], isActive: true },
      select: { id: true },
    });
    if (!store) throw new AppError('Store not found', 404);

    const items = await prisma.flashSaleItem.findMany({
      where: {
        product: { storeId: store.id },
        campaign: {
          status: 'ACTIVE',
          startAt: { lte: new Date() },
          endAt: { gt: new Date() },
        },
        remainingStock: { gt: 0 },
      },
      include: {
        product: { include: { images: { where: { isPrimary: true }, take: 1 } } },
        campaign: { select: { id: true, name: true, endAt: true, startAt: true } },
      },
      orderBy: { campaign: { endAt: 'asc' } },
      take: 20,
    });

    ResponseUtil.success(res, items);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/stores/:slug/reviews
 * Paginated reviews + rating breakdown for this store.
 */
router.get('/:slug/reviews', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slug = String(req.params.slug);
    const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10));
    const limit = Math.min(parseInt(String(req.query.limit ?? '10'), 10), 30);
    const skip = (page - 1) * limit;
    const ratingFilter = req.query.rating ? parseInt(String(req.query.rating), 10) : undefined;

    const store = await prisma.store.findFirst({
      where: { OR: [{ id: slug }, { slug }], isActive: true },
      select: { id: true },
    });
    if (!store) throw new AppError('Store not found', 404);

    const reviewWhere: any = {
      product: { storeId: store.id },
      status: 'PUBLISHED',
      deletedAt: null,
      ...(ratingFilter ? { rating: ratingFilter } : {}),
    };

    const [reviews, total, ratingBreakdown] = await Promise.all([
      prisma.productReview.findMany({
        where: reviewWhere,
        include: {
          user: { select: { firstName: true, lastName: true, avatar: true } },
          product: { select: { id: true, nameAr: true, nameEn: true } },
          media: { select: { url: true }, take: 5 },
          sellerResponse: { select: { body: true, createdAt: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip,
      }),
      prisma.productReview.count({ where: reviewWhere }),
      prisma.productReview.groupBy({
        by: ['rating'],
        where: { product: { storeId: store.id }, status: 'PUBLISHED', deletedAt: null },
        _count: { id: true },
      }),
    ]);

    const ratingMap: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of ratingBreakdown) {
      ratingMap[r.rating] = (r._count as { id?: number })?.id ?? 0;
    }

    ResponseUtil.success(res, {
      reviews,
      ratingBreakdown: ratingMap,
      total,
      page,
      limit,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/stores/:slug/search
 * In-store product search.
 */
router.get('/:slug/search', storefrontLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slug = String(req.params.slug);
    const query = String(req.query.q ?? '').trim();

    if (!query) return ResponseUtil.success(res, { items: [], total: 0, query: '' });

    const store = await prisma.store.findFirst({
      where: { OR: [{ id: slug }, { slug }, { sellerId: slug }], isActive: true },
      select: { id: true },
    });
    if (!store) throw new AppError('Store not found', 404);

    const limit = Math.min(parseInt(String(req.query.limit ?? '20'), 10), 48);

    const searchFilter = {
      storeId: store.id,
      isActive: true,
      OR: [
        { nameAr: { contains: query, mode: 'insensitive' as const } },
        { nameEn: { contains: query, mode: 'insensitive' as const } },
        { descriptionAr: { contains: query, mode: 'insensitive' as const } },
        { descriptionEn: { contains: query, mode: 'insensitive' as const } },
      ],
    };

    const [items, total] = await Promise.all([
      prisma.product.findMany({
        where: searchFilter,
        include: {
          images: { where: { isPrimary: true }, take: 1 },
          category: { select: { id: true, nameAr: true, nameEn: true } },
        },
        orderBy: { rating: 'desc' },
        take: limit,
      }),
      prisma.product.count({
        where: searchFilter,
      }),
    ]);

    ResponseUtil.success(res, { items, total, query });
  } catch (error) {
    next(error);
  }
});

// ── Original /:id route (must come AFTER specific sub-routes) ─────────────────

// GET /api/v1/stores/:id
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const store = await prisma.store.findFirst({
      where: { OR: [{ id }, { slug: id }] },
      include: {
        seller: { select: { status: true, businessType: true } },
        products: {
          where: { isActive: true },
          include: { images: { where: { isPrimary: true } } },
          take: 24,
        },
        enhancement: true,
        _count: { select: { products: { where: { isActive: true } } } },
      },
    });

    if (!store) throw new AppError('Store not found', 404);
    ResponseUtil.success(res, store);
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/stores/:id/availability
router.patch('/:id/availability', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const {
      isOpen, openingTime, closingTime,
      acceptsExpress, acceptsScheduled, busyMode, closedReason,
    } = req.body;

    const store = await prisma.store.findFirst({ where: { OR: [{ id }, { slug: id }] } });
    if (!store) throw new AppError('Store not found', 404);

    const updateData: any = {};
    if (isOpen !== undefined)          updateData.isOpen = Boolean(isOpen);
    if (openingTime !== undefined)     updateData.openingTime = openingTime;
    if (closingTime !== undefined)     updateData.closingTime = closingTime;
    if (acceptsExpress !== undefined)  updateData.acceptsExpress = Boolean(acceptsExpress);
    if (acceptsScheduled !== undefined)updateData.acceptsScheduled = Boolean(acceptsScheduled);
    if (busyMode !== undefined)        updateData.busyMode = Boolean(busyMode);
    if (closedReason !== undefined)    updateData.closedReason = closedReason;

    const updated = await prisma.store.update({ where: { id: store.id }, data: updateData });

    // Invalidate storefront cache
    await Promise.all([
      redis.del(`storefront:${store.slug}`),
      redis.del(`storefront:${store.id}`),
    ]);
    StorefrontInvalidatorService.invalidateStore(store.id, store.slug);

    ResponseUtil.success(res, updated, 'تم تحديث حالة وساعات عمل المتجر بنجاح');
  } catch (error) {
    next(error);
  }
});

export const storeRoutes = router;

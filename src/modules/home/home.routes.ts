import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { ResponseUtil } from '../../utils/response.util';
import { formatProductForClient, formatProductsWithCampaigns } from '../../utils/product-formatter.util';
import { storageService } from '../../services/storage/storage.service';
import { deliveryServiceabilityService } from '../../services/delivery/delivery-serviceability.service';
import { RemoteConfigService } from '../remote-config/remote-config.service';
import { TaxMath } from '../tax/tax.math';

const router = Router();
const HOME_CACHE_KEY = 'cache:home:feed';
const HOME_CACHE_TTL_SECONDS = 60;

export async function invalidateHomeFeedCache(): Promise<void> {
  try {
    await redis.bumpCacheVersion('home:feed');
  } catch (_) {}
}

// GET /api/v1/home — Combined payload for the customer home screen
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isCityDiscoveryActive = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
      userId: (req as any).user?.userId,
    });
    const destination = isCityDiscoveryActive ? await deliveryServiceabilityService.resolveCustomerDestination(req) : null;
    const homeVer = await redis.getCacheVersion('home:feed');
    const activeCacheKey = (isCityDiscoveryActive && destination)
      ? `${HOME_CACHE_KEY}:v${homeVer}:${destination.canonicalCityId || destination.cityId}`
      : `${HOME_CACHE_KEY}:v${homeVer}:default`;

    const bypassCache = req.query.nocache === 'true' || req.query.forceRefresh === 'true';
    if (!bypassCache) {
      const cached = await redis.getJson<any>(activeCacheKey);
      if (cached) {
        return ResponseUtil.success(res, cached);
      }
    }

    let storeFilter: any = { isActive: true };
    if (isCityDiscoveryActive && destination) {
      if (!destination.isSupported) {
        storeFilter = { id: '__none__' };
      } else {
        const serviceableIds = await deliveryServiceabilityService.getServiceableStoreIds(destination);
        storeFilter = { isActive: true, id: { in: Array.from(serviceableIds) } };
      }
    }

    const [banners, categories, flashSales, rawFeaturedProducts, rawBestSellers, featuredStores, promotions] =
      await Promise.all([
        prisma.banner.findMany({
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
          take: 5,
        }),
        prisma.category.findMany({
          where: { parentId: null, isActive: true },
          orderBy: { sortOrder: 'asc' },
          take: 10,
        }),
        prisma.flashSaleCampaign.findMany({
          where: {
            status: 'ACTIVE',
            startAt: { lte: new Date() },
            endAt: { gt: new Date() },
            items: {
              some: {
                status: 'ACTIVE',
                product: {
                  isActive: true,
                  isSuspended: false,
                  store: storeFilter,
                },
              },
            },
          },
          orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
          take: 6,
          include: {
            items: {
              where: {
                status: 'ACTIVE',
                product: {
                  isActive: true,
                  isSuspended: false,
                  store: storeFilter,
                },
              },
              take: 12,
              include: {
                product: {
                  include: {
                    images: { orderBy: { sortOrder: 'asc' } },
                    store: { select: { id: true, sellerId: true, name: true, logo: true, slug: true, isActive: true } },
                    inventory: { select: { quantity: true, reserved: true } },
                    variants: true,
                  },
                },
                variant: true,
              },
            },
          },
        }),
        prisma.product.findMany({
          where: {
            isActive: true,
            isSuspended: false,
            store: storeFilter,
          },
          orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
          take: 16,
          include: {
            store: { select: { id: true, sellerId: true, name: true, slug: true, logo: true, isVerified: true, isActive: true } },
            images: { orderBy: { sortOrder: 'asc' } },
            inventory: { select: { quantity: true, reserved: true } },
            variants: true,
          },
        }),
        prisma.product.findMany({
          where: {
            isActive: true,
            isSuspended: false,
            store: storeFilter,
          },
          orderBy: [{ soldCount: 'desc' }, { createdAt: 'desc' }],
          take: 12,
          include: {
            store: { select: { id: true, sellerId: true, name: true, slug: true, logo: true, isVerified: true, isActive: true } },
            images: { orderBy: { sortOrder: 'asc' } },
            inventory: { select: { quantity: true, reserved: true } },
            variants: true,
          },
        }),
        prisma.store.findMany({
          where: { ...storeFilter },
          orderBy: [{ isVerified: 'desc' }, { rating: 'desc' }, { createdAt: 'desc' }],
          take: 10,
          select: {
            id: true,
            sellerId: true,
            name: true,
            slug: true,
            logo: true,
            cover: true,
            rating: true,
            isActive: true,
            isVerified: true,
            _count: { select: { products: { where: { isActive: true, isSuspended: false } } } },
          },
        }),
        prisma.promotion.findMany({
          where: { isActive: true, endDate: { gt: new Date() } },
          take: 4,
        }),
      ]);

    const isStoreAllowed = (storeId?: string | null) => {
      if (!storeFilter.id) return true;
      if (!storeId) return false;
      if (storeFilter.id === '__none__') return false;
      if (storeFilter.id.in && Array.isArray(storeFilter.id.in)) {
        return storeFilter.id.in.includes(storeId);
      }
      return storeFilter.id === storeId;
    };

    const formattedFlashSales = flashSales
      .map((campaign) => {
        const eligibleItems = campaign.items.filter(
          (item) => item.product != null && isStoreAllowed(item.product.storeId)
        );
        const mappedProducts = eligibleItems.map((item) => {
          const p = item.product;
          const finalPrice =
            item.flashSalePrice && TaxMath.toDecimal(item.flashSalePrice).gt(0)
              ? item.flashSalePrice
              : item.originalPrice ?? p.price;

          const baseFormatted = formatProductForClient(p);

          return {
            ...baseFormatted,
            price: item.originalPrice ?? p.price,
            flashSalePrice: finalPrice,
            compareAtPrice: item.originalPrice ?? p.price,
            isFlashSale: true,
            allocatedStock: item.allocatedStock,
            soldStock: item.soldStock,
            remainingStock: item.remainingStock,
            perCustomerLimit: item.perCustomerLimit,
          };
        });

        return {
          ...campaign,
          startsAt: campaign.startAt,
          endsAt: campaign.endAt,
          items: eligibleItems,
          products: mappedProducts,
        };
      })
      .filter((campaign) => campaign.products.length > 0);

    const locale = req.headers['accept-language']?.includes('en') ? 'en' : 'ar';
    const [featuredProducts, bestSellers] = await Promise.all([
      formatProductsWithCampaigns(
        rawFeaturedProducts.filter((p) => isStoreAllowed(p.storeId || (p.store as any)?.id)),
        locale
      ),
      formatProductsWithCampaigns(
        rawBestSellers.filter((p) => isStoreAllowed(p.storeId || (p.store as any)?.id)),
        locale
      ),
    ]);

    const normalizedBanners = banners.map((b) => ({
      ...b,
      imageUrl: storageService.normalizeUrl(b.imageUrl),
    }));

    const normalizedStores = featuredStores
      .filter((s) => isStoreAllowed(s.id))
      .map((s) => ({
        ...s,
        logo: s.logo ? storageService.normalizeUrl(s.logo) : null,
        cover: s.cover ? storageService.normalizeUrl(s.cover) : null,
      }));

    const payload = {
      banners: normalizedBanners,
      categories,
      flashSales: formattedFlashSales,
      featuredProducts,
      bestSellers,
      featuredStores: normalizedStores,
      promotions,
    };

    // Cache the assembled payload asynchronously under the city-partitioned key
    redis.setJson(activeCacheKey, payload, HOME_CACHE_TTL_SECONDS).catch(() => {});

    ResponseUtil.success(res, payload);
  } catch (error) {
    next(error);
  }
});

export const homeRoutes = router;

import { storageService } from '../services/storage/storage.service';

/**
 * Utility to format Prisma Product entities into customer/client-ready DTOs.
 * Bridges Prisma schema (which uses nameAr/nameEn, inventory.quantity, and ProductImage relation)
 * with the Flutter ProductModel (which expects name, currency, stock, and string[] images).
 */
export function formatProductForClient(product: any, campaignPresentation?: any): any {
  if (!product) return null;

  // Flatten images to string array of normalized URLs
  let images: string[] = [];
  if (Array.isArray(product.images)) {
    images = product.images
      .map((img: any) => {
        const raw = typeof img === 'string' ? img : (img?.url || img?.path || '');
        return storageService.normalizeUrl(raw);
      })
      .filter((url: string) => url.length > 0);
  } else if (product.imageUrl) {
    images = [storageService.normalizeUrl(product.imageUrl)];
  }

  // Format variants
  let variants: any[] = [];
  if (Array.isArray(product.variants) && product.variants.length > 0) {
    variants = product.variants.map((v: any) => ({
      ...v,
      id: String(v.id || ''),
      productId: String(v.productId || product.id || ''),
      sku: v.sku || '',
      price: Number(v.price) || Number(product.price) || 0,
      compareAtPrice: v.compareAtPrice != null ? Number(v.compareAtPrice) : null,
      stock: typeof v.stock === 'number' ? v.stock : (typeof v.stockQuantity === 'number' ? v.stockQuantity : 0),
      nameAr: v.nameAr || v.name || v.sku,
      nameEn: v.nameEn || v.name || v.sku,
      image: v.image || v.imageUrl || null,
      attributes: typeof v.attributes === 'object' && v.attributes !== null ? v.attributes : {},
      isActive: v.isActive !== undefined ? Boolean(v.isActive) : true,
    }));
  }

  // Calculate real stock from inventory or variants
  let stock = typeof product.stock === 'number' ? product.stock : null;
  const totalStock = product.inventory && typeof product.inventory.quantity === 'number'
    ? product.inventory.quantity
    : (variants.length > 0 ? variants.reduce((acc: number, v: any) => acc + (v.stock || 0), 0) : 0);
  const reservedStock = product.inventory && typeof product.inventory.reserved === 'number'
    ? Math.max(0, product.inventory.reserved)
    : 0;

  if (stock === null) {
    if (product.inventory && typeof product.inventory.quantity === 'number') {
      stock = Math.max(0, product.inventory.quantity - (product.inventory.reserved || 0));
    } else if (variants.length > 0) {
      stock = variants.reduce((acc: number, v: any) => acc + (v.stock || 0), 0);
    } else {
      stock = 0;
    }
  }

  // Determine sellerId
  const sellerId = product.sellerId || product.store?.sellerId || product.storeId || 'seller-system';

  // Primary name for mobile display
  const name = product.name || product.nameAr || product.nameEn || product.slug || 'منتج';

  // Determine store
  let store = product.store;
  if (store && typeof store === 'object') {
    const productCount = typeof store.productCount === 'number'
      ? store.productCount
      : (typeof store._count?.products === 'number' ? store._count.products : 0);

    store = {
      ...store,
      id: store.id || product.storeId || '',
      sellerId: store.sellerId || product.storeId || store.id || sellerId,
      name: store.name || store.nameAr || 'متجر سوقناا',
      slug: store.slug || store.id || 'souqnaa-store',
      logo: store.logo || store.avatar ? storageService.normalizeUrl(store.logo || store.avatar) : null,
      banner: store.banner || store.cover ? storageService.normalizeUrl(store.banner || store.cover) : null,
      rating: typeof store.rating === 'number' ? store.rating : 0,
      reviewCount: typeof store.reviewCount === 'number' ? store.reviewCount : 0,
      productCount,
      isActive: store.isActive !== undefined ? Boolean(store.isActive) : true,
      isVerified: store.isVerified !== undefined ? Boolean(store.isVerified) : false,
      performance: store.performance ?? null,
      createdAt: store.createdAt ? new Date(store.createdAt).toISOString() : new Date().toISOString(),
    };
  }

  // Compute real rating & reviewCount
  let rating = 0;
  let reviewCount = 0;
  if (product.ratingSummary && typeof product.ratingSummary.averageRating === 'number') {
    rating = product.ratingSummary.averageRating;
    reviewCount = (product.ratingSummary.ratingCount > 0
      ? product.ratingSummary.ratingCount
      : product.ratingSummary.reviewCount) || (product.ratingSummary as any).totalReviews || 0;
  } else if (Array.isArray(product.productReviews) && product.productReviews.length > 0) {
    reviewCount = product.productReviews.length;
    const sum = product.productReviews.reduce((acc: number, r: any) => acc + (Number(r.rating) || 0), 0);
    rating = Math.round((sum / reviewCount) * 10) / 10;
  } else if (typeof product.rating === 'number') {
    rating = product.rating;
    reviewCount = typeof product.reviewCount === 'number' ? product.reviewCount : 0;
  }

  // Safety fallbacks if rating/reviewCount are still 0 but exists in product record or reviews array
  if (reviewCount === 0) {
    if (typeof product.reviewCount === 'number' && product.reviewCount > 0) {
      reviewCount = product.reviewCount;
    } else if (Array.isArray(product.productReviews) && product.productReviews.length > 0) {
      reviewCount = product.productReviews.length;
    }
  }
  if (rating === 0) {
    if (typeof product.rating === 'number' && product.rating > 0) {
      rating = product.rating;
    } else if (Array.isArray(product.productReviews) && product.productReviews.length > 0) {
      const sum = product.productReviews.reduce((acc: number, r: any) => acc + (Number(r.rating) || 0), 0);
      rating = Math.round((sum / product.productReviews.length) * 10) / 10;
    }
  }

  const rawSold = product.soldCount ?? product.sold_count ?? product.unitsSold ?? product.totalSold;
  const soldCount = typeof rawSold === 'number'
    ? rawSold
    : (typeof rawSold === 'string' ? parseInt(rawSold, 10) || 0 : 0);

  const isDigital = product.fulfillmentType === 'DIGITAL';
  const presentation = isDigital
    ? null
    : (campaignPresentation !== undefined
      ? campaignPresentation
      : (product.campaignPresentation ?? null));

  return {
    ...product,
    name,
    nameAr: product.nameAr || name,
    nameEn: product.nameEn || name,
    currency: (product.currency === 'SAR' || product.currency === '﷼' || !product.currency) ? 'ر.ي' : product.currency,
    stock,
    totalStock,
    reservedStock,
    availableStock: stock,
    rating,
    reviewCount,
    soldCount,
    sold_count: soldCount, // Canonical backward-compatible alias
    variants,
    sellerId,
    images,
    store,
    fulfillmentType: product.fulfillmentType || 'PHYSICAL',
    isDigital,
    digitalDeliveryType: product.digitalDeliveryType || null,
    digitalInstructions: product.digitalInstructions || null,
    campaignPresentation: presentation,
    campaign: presentation, // Backward-compatible alias matching Section 10 & 57
    sellingUnit: product.sellingUnit || 'PIECE',
    unitDimensionsJson: product.unitDimensionsJson || null,
    attributes: Array.isArray(product.attributes)
      ? product.attributes.map((a: any) => ({
          id: a.id || undefined,
          productId: a.productId || product.id,
          keyAr: a.keyAr || '',
          keyEn: a.keyEn || a.keyAr || '',
          valueAr: a.valueAr || '',
          valueEn: a.valueEn || a.valueAr || '',
        }))
      : [],
  };
}

export function formatProductsForClient(products: any[], campaignPresentationMap?: Map<string, any>): any[] {
  if (!Array.isArray(products)) return [];
  return products.map((p) => {
    const presentation = campaignPresentationMap ? campaignPresentationMap.get(p.id) : undefined;
    return formatProductForClient(p, presentation);
  }).filter(Boolean);
}

let _cachedCampaignBadgeService: any = null;
async function getCampaignBadgeService(): Promise<any> {
  if (!_cachedCampaignBadgeService) {
    const mod = await import('../modules/promotions/services/campaign-badge.service');
    _cachedCampaignBadgeService = mod.campaignBadgeService;
  }
  return _cachedCampaignBadgeService;
}

let _cachedCampaignPricingService: any = null;
async function getCampaignPricingService(): Promise<any> {
  if (!_cachedCampaignPricingService) {
    const mod = await import('../modules/promotions/services/campaign-pricing.service');
    _cachedCampaignPricingService = mod.campaignPricingService;
  }
  return _cachedCampaignPricingService;
}

/**
 * High-performance batch product formatter that resolves active campaign presentation badges
 * and authoritative active CampaignProduct pricing.
 */
export async function formatProductsWithCampaigns(
  products: any[],
  locale = 'ar',
  preferredCampaignId?: string | null
): Promise<any[]> {
  if (!Array.isArray(products) || products.length === 0) return [];
  let formatted: any[];
  try {
    const badgeService = await getCampaignBadgeService();
    const presentationMap = await badgeService.batchResolveCampaignPresentations(products, locale);
    formatted = formatProductsForClient(products, presentationMap);
  } catch (err) {
    console.error('[formatProductsWithCampaigns] Failed to resolve badges, falling back without badges:', err);
    formatted = formatProductsForClient(products);
  }

  try {
    const pricingService = await getCampaignPricingService();
    const pricingMap = await pricingService.resolveActiveOffersForProducts(products, {
      preferredCampaignId,
    });
    if (pricingMap && pricingMap.size > 0) {
      formatted = formatted.map((item) =>
        pricingService.applyCampaignPricingToFormattedProduct(item, pricingMap.get(item.id))
      );
    }
  } catch (err) {
    console.error('[formatProductsWithCampaigns] Failed to resolve campaign pricing, keeping base prices:', err);
  }

  return formatted;
}

/**
 * Single product formatter that resolves active campaign presentation badge
 * and authoritative active CampaignProduct pricing.
 */
export async function formatProductWithCampaign(
  product: any,
  locale = 'ar',
  preferredCampaignId?: string | null
): Promise<any> {
  if (!product) return null;
  let formatted: any;
  try {
    const badgeService = await getCampaignBadgeService();
    const presentationMap = await badgeService.batchResolveCampaignPresentations([product], locale);
    const pres = presentationMap.get(product.id) || null;
    formatted = formatProductForClient(product, pres);
  } catch (err) {
    console.error('[formatProductWithCampaign] Failed to resolve badge, falling back without badge:', err);
    formatted = formatProductForClient(product);
  }

  try {
    const pricingService = await getCampaignPricingService();
    const pricingMap = await pricingService.resolveActiveOffersForProducts([product], {
      preferredCampaignId,
    });
    const resolved = pricingMap?.get(product.id);
    if (resolved) {
      formatted = pricingService.applyCampaignPricingToFormattedProduct(formatted, resolved);
    }
  } catch (err) {
    console.error('[formatProductWithCampaign] Failed to resolve campaign pricing, keeping base price:', err);
  }

  return formatted;
}

import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import { DateRange, ProductPerformanceScorecard } from '../types/analytics.types';
import { TaxMath } from '../../tax/tax.math';

export class ProductAnalyticsService {
  /**
   * Returns top products ranked by a configurable metric with full analytical scorecard.
   */
  public static async getTopProducts(
    range: DateRange,
    sellerId?: string,
    sortBy: 'revenue' | 'units' | 'orders' | 'views' | 'conversion' | 'rating' = 'revenue',
    limit: number = 20
  ): Promise<ProductPerformanceScorecard[]> {
    const whereOrder: any = {
      createdAt: { gte: range.startDate, lte: range.endDate },
    };
    if (sellerId) {
      whereOrder.sellerId = sellerId;
    }

    const durationDays = Math.max(1, (range.endDate.getTime() - range.startDate.getTime()) / (1000 * 3600 * 24));

    // Aggregate order items
    const orderItems = await prisma.orderItem.findMany({
      where: {
        sellerOrder: whereOrder,
      },
      select: {
        productId: true,
        quantity: true,
        totalPrice: true,
        sellerOrderId: true,
        product: {
          select: {
            id: true,
            nameAr: true,
            nameEn: true,
            sku: true,
            inventory: { select: { quantity: true } },
            rating: true,
            reviewCount: true,
            soldCount: true,
            category: { select: { nameAr: true } },
          },
        },
      },
    });

    // Refunds by product
    const refundRecords = await prisma.refundRequestItem.findMany({
      where: {
        refundRequest: {
          status: 'REFUNDED' as any,
          resolvedAt: { gte: range.startDate, lte: range.endDate },
          ...(sellerId ? { sellerId } : {}),
        },
      },
      select: { productId: true, quantity: true },
    });

    const refundCountMap = new Map<string, number>();
    for (const r of refundRecords) {
      if (r.productId) {
        refundCountMap.set(r.productId, (refundCountMap.get(r.productId) || 0) + (r.quantity || 1));
      }
    }

    // Cart, Wishlist, and Views tracking (filtered by range & optional seller)
    const [wishlistAgg, cartAgg, recViewsAgg, recWishlistAgg, recCartAgg] = await Promise.all([
      prisma.wishlistItem.groupBy({
        by: ['productId'],
        where: {
          createdAt: { gte: range.startDate, lte: range.endDate },
          ...(sellerId ? { product: { store: { sellerId } } } : {}),
        },
        _count: { id: true },
      }),
      prisma.cartItem.groupBy({
        by: ['productId'],
        where: {
          createdAt: { gte: range.startDate, lte: range.endDate },
          ...(sellerId ? { product: { store: { sellerId } } } : {}),
        },
        _count: { id: true },
      }),
      prisma.recommendationEvent.groupBy({
        by: ['productId'],
        where: {
          productId: { not: null },
          eventType: { in: ['PRODUCT_VIEW', 'PRODUCT_CLICK', 'PRODUCT_IMAGE_VIEW'] as any },
          timestamp: { gte: range.startDate, lte: range.endDate },
          ...(sellerId ? { OR: [{ sellerId }, { product: { store: { sellerId } } }] } : {}),
        },
        _count: { id: true },
      }),
      prisma.recommendationEvent.groupBy({
        by: ['productId'],
        where: {
          productId: { not: null },
          eventType: 'ADD_TO_WISHLIST' as any,
          timestamp: { gte: range.startDate, lte: range.endDate },
          ...(sellerId ? { OR: [{ sellerId }, { product: { store: { sellerId } } }] } : {}),
        },
        _count: { id: true },
      }),
      prisma.recommendationEvent.groupBy({
        by: ['productId'],
        where: {
          productId: { not: null },
          eventType: 'ADD_TO_CART' as any,
          timestamp: { gte: range.startDate, lte: range.endDate },
          ...(sellerId ? { OR: [{ sellerId }, { product: { store: { sellerId } } }] } : {}),
        },
        _count: { id: true },
      }),
    ]);

    const wishlistMap = new Map<string, number>();
    for (const w of wishlistAgg) wishlistMap.set(w.productId, w._count.id);
    for (const rw of recWishlistAgg) {
      if (rw.productId) {
        wishlistMap.set(rw.productId, Math.max(wishlistMap.get(rw.productId) || 0, rw._count.id));
      }
    }

    const cartMap = new Map<string, number>();
    for (const c of cartAgg) cartMap.set(c.productId, c._count.id);
    for (const rc of recCartAgg) {
      if (rc.productId) {
        cartMap.set(rc.productId, Math.max(cartMap.get(rc.productId) || 0, rc._count.id));
      }
    }

    const viewsMap = new Map<string, number>();
    for (const rv of recViewsAgg) {
      if (rv.productId) viewsMap.set(rv.productId, rv._count.id);
    }

    // Group items by productId
    const productStats = new Map<string, {
      product: any;
      unitsSold: number;
      grossRevenue: Prisma.Decimal;
      orderIds: Set<string>;
    }>();

    let totalRevenueSum = new Prisma.Decimal(0);
    let totalOrdersSum = 0;

    for (const item of (orderItems as any[])) {
      if (!item.productId || !item.product) continue;
      const pid = item.productId;
      const cur = productStats.get(pid) || {
        product: item.product,
        unitsSold: 0,
        grossRevenue: new Prisma.Decimal(0),
        orderIds: new Set<string>(),
      };

      cur.unitsSold += item.quantity || 0;
      cur.grossRevenue = TaxMath.addExact(cur.grossRevenue, item.totalPrice);
      if (item.sellerOrderId) cur.orderIds.add(item.sellerOrderId);

      totalRevenueSum = TaxMath.addExact(totalRevenueSum, item.totalPrice);
      totalOrdersSum += 1;

      productStats.set(pid, cur);
    }

    const scorecards: ProductPerformanceScorecard[] = [];

    for (const [pid, stats] of productStats.entries()) {
      const p = stats.product;
      const units = stats.unitsSold;
      const revenue = stats.grossRevenue;
      const ordersCount = stats.orderIds.size;
      const aov = ordersCount > 0 ? TaxMath.divide(revenue, ordersCount) : 0;
      const currentStock = p.inventory
        ? Math.max(0, (p.inventory.quantity || 0) - (p.inventory.reserved || 0))
        : (Array.isArray(p.variants) && p.variants.length > 0
            ? p.variants.reduce((acc: number, v: any) => acc + (v.stockQuantity || v.stock || 0), 0)
            : 0);
      const views = viewsMap.get(pid) || 0;
      const wishlistAdds = wishlistMap.get(pid) || 0;
      const cartAdds = cartMap.get(pid) || 0;
      const refunds = refundCountMap.get(pid) || 0;

      const salesVelocity = Number((units / durationDays).toFixed(2));
      const revenueContributionRate = totalRevenueSum.gt(0)
        ? TaxMath.multiply(TaxMath.divideExact(revenue, totalRevenueSum, 6), 100)
        : 0;
      const orderContributionRate = totalOrdersSum > 0 ? Number(((ordersCount / totalOrdersSum) * 100).toFixed(2)) : 0;
      const conversionRate = views > 0 ? Number(((ordersCount / views) * 100).toFixed(2)) : 0;
      const refundRate = ordersCount > 0 ? Number(((refunds / ordersCount) * 100).toFixed(2)) : 0;
      const stockVelocity = salesVelocity > 0 ? Number((currentStock / salesVelocity).toFixed(1)) : 999;

      const notes: string[] = [];
      if (revenueContributionRate >= 20) {
        notes.push(`يساهم بنسبة استثنائية (${revenueContributionRate}%) من إجمالي مبيعات المتجر.`);
      }
      if (stockVelocity <= 7 && currentStock > 0) {
        notes.push(`تنبيه نفاد: المخزون الحالي يكفي فقط لحوالي ${stockVelocity} أيام بالنظر لمعدل البيع اليومي.`);
      }
      if (currentStock === 0) {
        notes.push('المنتج نفد بالكامل من المخزون مع وجود طلب مستمر.');
      }
      if (refundRate > 10) {
        notes.push(`معدل الاسترجاع مرتفع (${refundRate}%)، يرجى مراجعة الجودة ومطابقة الوصف.`);
      }
      if (views > 50 && conversionRate < 1.0) {
        notes.push(`مشاهدات مرتفعة (${views}) مع معدل تحويل منخفض (${conversionRate}%)، قد يحتاج السعر لمراجعة تنافسية.`);
      }

      scorecards.push({
        productId: pid,
        productName: p.nameEn || p.nameAr || 'Product',
        productNameAr: p.nameAr || p.nameEn || 'منتج',
        sku: p.sku || undefined,
        categoryNameAr: p.category?.nameAr,
        currentStock,
        unitsSold: units,
        grossRevenue: TaxMath.toNumber(revenue),
        ordersCount,
        aov,
        viewsCount: views,
        wishlistAdds,
        cartAdds,
        salesVelocity,
        revenueContributionRate,
        orderContributionRate,
        conversionRate,
        refundRate,
        stockVelocity,
        customerRating: Number((p.rating || 0).toFixed(1)),
        reviewCount: p.reviewCount || 0,
        scorecardNotes: notes,
      });
    }

    // Sort by requested metric
    scorecards.sort((a, b) => {
      switch (sortBy) {
        case 'units':
          return b.unitsSold - a.unitsSold;
        case 'orders':
          return b.ordersCount - a.ordersCount;
        case 'views':
          return b.viewsCount - a.viewsCount;
        case 'conversion':
          return b.conversionRate - a.conversionRate;
        case 'rating':
          return b.customerRating - a.customerRating;
        case 'revenue':
        default:
          return b.grossRevenue - a.grossRevenue;
      }
    });

    return scorecards.slice(0, limit);
  }

  /**
   * Returns complete scorecards for all products in range.
   */
  public static async getProductScorecards(
    range: DateRange,
    sellerId?: string,
    limit: number = 30
  ): Promise<ProductPerformanceScorecard[]> {
    return this.getTopProducts(range, sellerId, 'revenue', limit);
  }
}

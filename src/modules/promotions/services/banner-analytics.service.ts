import { prisma } from '../../../database/prisma';
import { redis } from '../../../database/redis';
import { BannerAnalyticsEventType } from '@prisma/client';
import { TaxMath } from '../../tax/tax.math';

export interface TrackEventParams {
  bannerId: string;
  eventType: BannerAnalyticsEventType;
  customerId?: string | null;
  sessionId?: string | null;
  anonymousId?: string | null;
  platform?: string | null;
  deviceType?: string | null;
  locale?: string | null;
  ipAddress?: string | null;
  metadata?: Record<string, any>;
}

export interface TrackConversionParams {
  bannerId: string;
  orderId?: string | null;
  customerId?: string | null;
  sessionId?: string | null;
  revenue: number;
  currency?: string;
  attributionWindowDays?: number;
}

const DEDUPLICATION_TTL_SECONDS = 600; // 10 minutes per impression session

class BannerAnalyticsService {
  /**
   * Tracks an event with impression deduplication.
   * Returns true if event was newly counted, false if deduplicated.
   */
  async trackEvent(params: TrackEventParams): Promise<boolean> {
    const { bannerId, eventType, customerId, sessionId, anonymousId } = params;

    // Deduplication for IMPRESSION
    if (eventType === 'IMPRESSION') {
      const actorId = customerId || sessionId || anonymousId;
      if (actorId) {
        const dedupKey = `dedup:imp:${bannerId}:${actorId}`;
        const exists = await redis.get(dedupKey);
        if (exists) {
          // Already recorded recently, skip incrementing aggregate count
          return false;
        }
        // Mark as recorded
        await redis.set(dedupKey, '1', DEDUPLICATION_TTL_SECONDS);
      }
    }

    // Resolve banner to find campaignId & placementId
    const banner = await prisma.promotionalBanner.findUnique({
      where: { id: bannerId },
      select: { id: true, campaignId: true, placementId: true },
    });

    if (!banner) return false;

    // Record event in database
    await prisma.bannerAnalyticsEvent.create({
      data: {
        bannerId: banner.id,
        campaignId: banner.campaignId,
        placementId: banner.placementId,
        eventType,
        customerId: customerId || null,
        sessionId: sessionId || null,
        anonymousId: anonymousId || null,
        platform: params.platform || 'MOBILE',
        deviceType: params.deviceType || null,
        locale: params.locale || 'ar',
        ipAddress: params.ipAddress || null,
        metadata: params.metadata || {},
      },
    });

    // Update aggregate denormalized counters on banner
    if (eventType === 'IMPRESSION') {
      await prisma.promotionalBanner.update({
        where: { id: banner.id },
        data: { impressionCount: { increment: 1 } },
      });
    } else if (eventType === 'CLICK') {
      await prisma.promotionalBanner.update({
        where: { id: banner.id },
        data: { clickCount: { increment: 1 } },
      });
    }

    return true;
  }

  /**
   * Tracks a conversion and creates attribution record.
   */
  async trackConversion(params: TrackConversionParams): Promise<void> {
    const { bannerId, orderId, customerId, sessionId, revenue, currency = 'YER', attributionWindowDays = 7 } = params;

    const banner = await prisma.promotionalBanner.findUnique({
      where: { id: bannerId },
      select: { id: true, campaignId: true, placementId: true },
    });

    if (!banner) return;

    // Increment banner conversion counter
    await prisma.promotionalBanner.update({
      where: { id: banner.id },
      data: { conversionCount: { increment: 1 } },
    });

    // Create attribution record
    await prisma.campaignAttribution.create({
      data: {
        campaignId: banner.campaignId,
        bannerId: banner.id,
        placementId: banner.placementId,
        customerId: customerId || null,
        sessionId: sessionId || null,
        orderId: orderId || null,
        touchpointType: 'CLICK',
        revenue: TaxMath.nonNegativeExact(revenue),
        currency,
        attributionWindowDays,
      },
    });

    // Also record analytics event
    await prisma.bannerAnalyticsEvent.create({
      data: {
        bannerId: banner.id,
        campaignId: banner.campaignId,
        placementId: banner.placementId,
        eventType: 'CONVERSION',
        customerId: customerId || null,
        sessionId: sessionId || null,
        metadata: { orderId, revenue, currency },
      },
    });
  }

  /**
   * Generates admin analytics metrics across all or specific campaigns.
   * Supports time windows: '24h', '7d', '30d', 'all'.
   */
  async getAdminAnalytics(campaignId?: string, windowParam?: string) {
    const normalizedWindow = (windowParam || 'all').toLowerCase();
    const now = Date.now();
    let since: Date | undefined;
    let attributionWindowDays = 7;

    if (normalizedWindow === '24h') {
      since = new Date(now - 24 * 60 * 60 * 1000);
      attributionWindowDays = 1;
    } else if (normalizedWindow === '7d') {
      since = new Date(now - 7 * 24 * 60 * 60 * 1000);
      attributionWindowDays = 7;
    } else if (normalizedWindow === '30d') {
      since = new Date(now - 30 * 24 * 60 * 60 * 1000);
      attributionWindowDays = 30;
    }

    const whereBanner = campaignId ? { campaignId } : {};
    const whereEvents: any = {
      ...(campaignId ? { campaignId } : {}),
      ...(since ? { createdAt: { gte: since } } : {}),
    };
    const whereAttributions: any = {
      ...(campaignId ? { campaignId } : {}),
      ...(since ? { convertedAt: { gte: since } } : {}),
    };

    const [
      totalCampaigns,
      activeCampaigns,
      campaignInfo,
      banners,
      attributions,
      recentEvents,
      eventCountsByBanner,
      uniqueEventRows,
      deviceEventRows,
    ] = await Promise.all([
      prisma.campaign.count(),
      prisma.campaign.count({ where: { status: 'ACTIVE' } }),
      campaignId
        ? prisma.campaign.findUnique({
            where: { id: campaignId },
            select: { id: true, name: true, nameAr: true, nameEn: true, status: true },
          })
        : Promise.resolve(null),
      prisma.promotionalBanner.findMany({
        where: whereBanner,
        select: {
          id: true,
          name: true,
          title: true,
          mobileImageUrl: true,
          desktopImageUrl: true,
          impressionCount: true,
          clickCount: true,
          conversionCount: true,
          translations: {
            where: { locale: 'ar' },
            select: { title: true },
            take: 1,
          },
          placement: { select: { key: true, name: true } },
          campaign: { select: { id: true, name: true } },
        },
      }),
      prisma.campaignAttribution.findMany({
        where: whereAttributions,
        select: { bannerId: true, revenue: true, currency: true },
      }),
      prisma.bannerAnalyticsEvent.groupBy({
        by: ['platform', 'locale'],
        where: whereEvents,
        _count: { id: true },
      }),
      prisma.bannerAnalyticsEvent.groupBy({
        by: ['bannerId', 'eventType'],
        where: whereEvents,
        _count: { id: true },
      }),
      prisma.bannerAnalyticsEvent.findMany({
        where: { ...whereEvents, eventType: 'IMPRESSION' },
        select: { customerId: true, sessionId: true, anonymousId: true, ipAddress: true },
      }),
      prisma.bannerAnalyticsEvent.groupBy({
        by: ['platform', 'deviceType'],
        where: { ...whereEvents, eventType: 'IMPRESSION' },
        _count: { id: true },
      }),
    ]);

    const perBannerEvents = new Map<string, { impressions: number; clicks: number; conversions: number }>();
    for (const row of eventCountsByBanner) {
      const entry = perBannerEvents.get(row.bannerId) || { impressions: 0, clicks: 0, conversions: 0 };
      const count = row._count.id;
      if (row.eventType === 'IMPRESSION') entry.impressions += count;
      else if (row.eventType === 'CLICK') entry.clicks += count;
      else if (row.eventType === 'CONVERSION') entry.conversions += count;
      perBannerEvents.set(row.bannerId, entry);
    }

    const useEventCounts = Boolean(since);
    const totalImpressions = banners.reduce(
      (sum, b) => sum + (useEventCounts ? (perBannerEvents.get(b.id)?.impressions ?? 0) : b.impressionCount),
      0
    );
    const totalClicks = banners.reduce(
      (sum, b) => sum + (useEventCounts ? (perBannerEvents.get(b.id)?.clicks ?? 0) : b.clickCount),
      0
    );
    const totalConversions = useEventCounts
      ? attributions.length
      : banners.reduce((sum, b) => sum + b.conversionCount, 0);

    const uniqueVisitors = new Set<string>();
    let anonymousRowsWithoutKey = 0;
    for (const row of uniqueEventRows) {
      const key = row.customerId || row.sessionId || row.anonymousId || row.ipAddress;
      if (key) {
        uniqueVisitors.add(key);
      } else {
        anonymousRowsWithoutKey += 1;
      }
    }
    const uniqueImpressions = uniqueVisitors.size + anonymousRowsWithoutKey;

    let mobileCount = 0;
    let tabletCount = 0;
    let desktopCount = 0;
    for (const row of deviceEventRows) {
      const raw = `${row.deviceType || ''} ${row.platform || ''}`.toUpperCase();
      const count = row._count.id;
      if (raw.includes('TABLET') || raw.includes('IPAD')) {
        tabletCount += count;
      } else if (raw.includes('DESKTOP') || raw.includes('WEB') || raw.includes('WINDOWS') || raw.includes('MACOS') || raw.includes('LINUX')) {
        desktopCount += count;
      } else {
        mobileCount += count;
      }
    }
    const deviceTotal = mobileCount + tabletCount + desktopCount;
    const devices = {
      mobile: deviceTotal > 0 ? Math.round((mobileCount / deviceTotal) * 100) : 0,
      tablet: deviceTotal > 0 ? Math.round((tabletCount / deviceTotal) * 100) : 0,
      desktop: deviceTotal > 0 ? Math.round((desktopCount / deviceTotal) * 100) : 0,
      mobileCount,
      tabletCount,
      desktopCount,
      total: deviceTotal,
    };

    const totalRevenue = TaxMath.toNumber(
      TaxMath.sumExact(attributions.map((a) => a.revenue))
    );
    const overallCtr = totalImpressions > 0 ? (totalClicks / totalImpressions) * 100 : 0.0;
    const conversionRate = totalClicks > 0 ? (totalConversions / totalClicks) * 100 : 0.0;

    // CTR by banner
    const bannerBreakdown = banners.map((b) => {
      const ev = perBannerEvents.get(b.id);
      const impressions = useEventCounts ? (ev?.impressions ?? 0) : b.impressionCount;
      const clicks = useEventCounts ? (ev?.clicks ?? 0) : b.clickCount;
      const conversions = useEventCounts ? (ev?.conversions ?? 0) : b.conversionCount;
      const titleAr = b.translations?.[0]?.title || b.title || b.name;
      return {
        bannerId: b.id,
        id: b.id,
        name: b.name,
        title: b.title || b.name,
        titleAr,
        imageUrl: b.mobileImageUrl || b.desktopImageUrl || null,
        campaignName: b.campaign?.name,
        placementKey: b.placement?.key,
        impressions,
        clicks,
        conversions,
        ctr: impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : 0.0,
      };
    });

    const metrics = {
      window: normalizedWindow,
      attributionWindowDays,
      impressions: totalImpressions,
      uniqueImpressions,
      clicks: totalClicks,
      conversions: totalConversions,
      ctr: Number(overallCtr.toFixed(2)),
      conversionRate: Number(conversionRate.toFixed(2)),
      revenue: totalRevenue,
      devices,
    };

    return {
      window: normalizedWindow,
      attributionWindowDays,
      campaign: campaignInfo
        ? {
            ...campaignInfo,
            banners: bannerBreakdown,
          }
        : undefined,
      metrics,
      totalCampaigns,
      activeCampaigns,
      totalImpressions,
      uniqueImpressions,
      totalClicks,
      totalConversions,
      overallCtr: Number(overallCtr.toFixed(2)),
      conversionRate: Number(conversionRate.toFixed(2)),
      totalRevenue,
      devices,
      bannerBreakdown,
      platformBreakdown: recentEvents,
    };
  }

  /**
   * Seller analytics strictly isolated to seller's owned banners.
   */
  async getSellerAnalytics(sellerId: string) {
    const banners = await prisma.promotionalBanner.findMany({
      where: {
        campaign: {
          ownerType: 'SELLER',
          ownerId: sellerId,
        },
      },
      select: {
        id: true,
        name: true,
        impressionCount: true,
        clickCount: true,
        conversionCount: true,
        campaign: { select: { id: true, name: true, status: true } },
      },
    });

    const bannerIds = banners.map((b) => b.id);

    const attributions = await prisma.campaignAttribution.findMany({
      where: { bannerId: { in: bannerIds } },
      select: { revenue: true, orderId: true },
    });

    const totalImpressions = banners.reduce((acc, b) => acc + b.impressionCount, 0);
    const totalClicks = banners.reduce((acc, b) => acc + b.clickCount, 0);
    const totalConversions = banners.reduce((acc, b) => acc + b.conversionCount, 0);
    const totalRevenue = TaxMath.toNumber(
      TaxMath.sumExact(attributions.map((a) => a.revenue))
    );
    const ctr = totalImpressions > 0 ? (totalClicks / totalImpressions) * 100 : 0.0;

    return {
      totalBanners: banners.length,
      totalImpressions,
      totalClicks,
      totalConversions,
      ctr: Number(ctr.toFixed(2)),
      totalRevenue,
      banners: banners.map((b) => ({
        id: b.id,
        name: b.name,
        campaignName: b.campaign.name,
        impressions: b.impressionCount,
        clicks: b.clickCount,
        conversions: b.conversionCount,
        ctr: b.impressionCount > 0 ? Number(((b.clickCount / b.impressionCount) * 100).toFixed(2)) : 0.0,
      })),
    };
  }
}

export const bannerAnalyticsService = new BannerAnalyticsService();

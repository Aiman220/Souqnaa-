import { redis } from '../../../database/redis';
import { SocketService } from '../../../services/websocket/socket.service';
import { invalidateHomeFeedCache } from '../../home/home.routes';

const DEFAULT_BANNER_CACHE_TTL = 120; // 2 minutes (rapid refresh with L1/L2 Redis caching)

class BannerCacheService {
  buildKey(placementKey: string, locale = 'ar', platform = 'MOBILE', segment = 'ALL', version = '1'): string {
    const p = (placementKey || 'default').toUpperCase();
    const l = (locale || 'ar').toLowerCase();
    const pl = (platform || 'mobile').toLowerCase();
    const s = (segment || 'all').toLowerCase();
    return `banners:v${version}:${p}:${l}:${pl}:${s}`;
  }

  async getCachedBanners<T>(
    placementKey: string,
    locale = 'ar',
    platform = 'MOBILE',
    segment = 'ALL'
  ): Promise<T | null> {
    const version = await redis.getCacheVersion('banners');
    const key = this.buildKey(placementKey, locale, platform, segment, version);
    return redis.getJson<T>(key);
  }

  async setCachedBanners<T>(
    placementKey: string,
    locale = 'ar',
    platform = 'MOBILE',
    segment = 'ALL',
    data: T,
    ttlSeconds = DEFAULT_BANNER_CACHE_TTL
  ): Promise<void> {
    const version = await redis.getCacheVersion('banners');
    const key = this.buildKey(placementKey, locale, platform, segment, version);
    await redis.setJson(key, data, ttlSeconds);
  }

  /**
   * Invalidate all cached banner placements in O(1) using version bump (replaces ~740 Redis commands + SCAN).
   */
  async invalidatePlacement(placementKey: string): Promise<void> {
    const p = (placementKey || '').toUpperCase();

    await Promise.allSettled([
      redis.bumpCacheVersion('banners'),
      invalidateHomeFeedCache(),
    ]);

    // Notify connected clients immediately via real-time WebSocket
    SocketService.get()?.emitGlobal('promotions:banners_updated', {
      placementKey: p,
      timestamp: Date.now(),
    });
  }

  async invalidateAllBanners(): Promise<void> {
    await Promise.allSettled([
      redis.bumpCacheVersion('banners'),
      invalidateHomeFeedCache(),
    ]);

    // Broadcast global invalidation for both banners and campaigns
    SocketService.get()?.emitGlobal('promotions:banners_updated', {
      placementKey: 'ALL',
      timestamp: Date.now(),
    });
    SocketService.get()?.emitGlobal('promotions:campaigns_updated', {
      action: 'INVALIDATE_ALL',
      timestamp: Date.now(),
    });
  }
}

export const bannerCacheService = new BannerCacheService();

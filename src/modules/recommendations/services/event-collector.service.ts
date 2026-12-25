import { prisma } from '../../../database/prisma';
import { redisService } from '../../../database/redis';
import { RecommendationEventType, EventIngestionDto } from '../types/recommendation.types';
import { recommendationConfigManager } from '../config/recommendation.config';

export class EventCollectorService {
  private static readonly MAX_BATCH_SIZE = 100;
  private static readonly RATE_LIMIT_WINDOW_SECONDS = 60;
  private static readonly MAX_EVENTS_PER_WINDOW = 300;

  /**
   * Ingest a batch of events with security validation, anti-fraud checks, and database persistence.
   */
  async ingestBatch(events: EventIngestionDto[], clientIp?: string): Promise<{ accepted: number; rejected: number }> {
    if (!events || !Array.isArray(events) || events.length === 0) {
      return { accepted: 0, rejected: 0 };
    }

    const clampedBatch = events.slice(0, EventCollectorService.MAX_BATCH_SIZE);
    let accepted = 0;
    let rejected = 0;

    // Check anti-fraud rate limit per sessionId / IP and dedupe within the same batch
    const inBatchSeen = new Set<string>();
    const productMetaCache = new Map<string, { categoryId: string | null; sellerId: string | null } | null>();

    for (const evt of clampedBatch) {
      const isValid = await this.validateAndFilterEvent(evt, clientIp, inBatchSeen);
      if (!isValid) {
        rejected++;
        continue;
      }

      try {
        let resolvedCategoryId = evt.categoryId || null;
        let resolvedSellerId = evt.sellerId || null;

        // Resolve authoritative categoryId/sellerId from the real catalog product so
        // mismatched IDs (e.g. storeId passed as sellerId) never trigger FK failures
        // and events from Home/list cards still carry valid affinity signals.
        if (evt.productId) {
          let meta = productMetaCache.get(evt.productId);
          if (meta === undefined) {
            const prod = await prisma.product.findUnique({
              where: { id: evt.productId },
              select: {
                categoryId: true,
                store: { select: { sellerId: true } },
              },
            });
            meta = prod
              ? {
                  categoryId: prod.categoryId || null,
                  sellerId: prod.store?.sellerId || null,
                }
              : null;
            productMetaCache.set(evt.productId, meta);
          }

          if (!meta) {
            rejected++;
            continue;
          }
          resolvedCategoryId = meta.categoryId;
          resolvedSellerId = meta.sellerId;
        }

        const parsedDate = evt.timestamp ? new Date(evt.timestamp) : new Date();
        const timestamp = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
        await prisma.recommendationEvent.create({
          data: {
            userId: evt.userId || null,
            sessionId: evt.sessionId,
            eventType: evt.eventType,
            productId: evt.productId || null,
            categoryId: resolvedCategoryId,
            sellerId: resolvedSellerId,
            searchQuery: evt.searchQuery ? evt.searchQuery.trim().slice(0, 200) : null,
            orderId: evt.orderId || null,
            platform: evt.platform || 'flutter_customer',
            appVersion: evt.appVersion || '1.0.0',
            metadata: evt.metadata ? JSON.stringify(evt.metadata) : null,
            timestamp,
          },
        });

        accepted++;

        // Cache invalidation for state-changing or browsing events so personalization stays fresh
        if (
          evt.eventType === RecommendationEventType.PURCHASE ||
          evt.eventType === RecommendationEventType.ORDER_COMPLETED ||
          evt.eventType === RecommendationEventType.ADD_TO_CART ||
          evt.eventType === RecommendationEventType.REMOVE_FROM_CART ||
          evt.eventType === RecommendationEventType.ADD_TO_WISHLIST ||
          evt.eventType === RecommendationEventType.PRODUCT_VIEW ||
          evt.eventType === RecommendationEventType.PRODUCT_CLICK ||
          evt.eventType === RecommendationEventType.SEARCH_RESULT_CLICK
        ) {
          await this.invalidateUserPersonalizationCache(evt.userId, evt.sessionId);
        }
      } catch (err) {
        console.error('[EventCollector] Error saving event:', err);
        rejected++;
      }
    }

    return { accepted, rejected };
  }

  /**
   * Anti-fraud and payload validation:
   * 1. Rate-limit checks per session/IP
   * 2. Rapid repeated click/view filtering (debounce identical product views within 3 seconds)
   * 3. ID sanitization
   */
  private async validateAndFilterEvent(
    evt: EventIngestionDto,
    clientIp?: string,
    inBatchSeen?: Set<string>
  ): Promise<boolean> {
    if (!evt.sessionId || typeof evt.sessionId !== 'string' || evt.sessionId.length < 3) {
      return false;
    }

    if (!Object.values(RecommendationEventType).includes(evt.eventType)) {
      return false;
    }

    // Optional explicit eventId idempotency guard to prevent duplicate event counting
    const explicitEventId =
      evt.metadata && typeof (evt.metadata as any).eventId === 'string'
        ? (evt.metadata as any).eventId.trim().slice(0, 128)
        : '';
    if (explicitEventId) {
      const idempKey = `dedupe:rec_evt_id:${explicitEventId}`;
      if (inBatchSeen) {
        if (inBatchSeen.has(idempKey)) return false;
        inBatchSeen.add(idempKey);
      }
      const alreadySeen = await redisService.get(idempKey);
      if (alreadySeen) return false;
      await redisService.set(idempKey, '1', 86400);
    }

    // Intra-batch deduplication for identical rapid events
    if (
      inBatchSeen &&
      evt.productId &&
      (evt.eventType === RecommendationEventType.PRODUCT_VIEW ||
        evt.eventType === RecommendationEventType.PRODUCT_CLICK ||
        evt.eventType === RecommendationEventType.SEARCH_RESULT_CLICK)
    ) {
      const batchKey = `${evt.sessionId}:${evt.productId}:${evt.eventType}`;
      if (inBatchSeen.has(batchKey)) {
        return false;
      }
      inBatchSeen.add(batchKey);
    }

    // Rate-limiting using Redis/In-memory
    const rateLimitKey = `rate:rec_events:${evt.sessionId}`;
    const count = await redisService.incr(rateLimitKey);
    if (count === 1) {
      await redisService.expire(rateLimitKey, EventCollectorService.RATE_LIMIT_WINDOW_SECONDS);
    }
    if (count > EventCollectorService.MAX_EVENTS_PER_WINDOW) {
      // Exceeded threshold — potential bot/script
      return false;
    }

    // Rapid duplicate view/click debounce: If same product within 3 seconds, ignore duplicate
    if (evt.productId && (evt.eventType === RecommendationEventType.PRODUCT_VIEW || evt.eventType === RecommendationEventType.PRODUCT_CLICK)) {
      const debounceKey = `debounce:${evt.sessionId}:${evt.productId}:${evt.eventType}`;
      const existing = await redisService.get(debounceKey);
      if (existing) {
        return false; // Skip redundant duplicate
      }
      await redisService.set(debounceKey, '1', 3);
    }

    return true;
  }

  /**
   * Record recommendation impressions into the existing AnalyticsEvent table
   * (eventType = "RECOMMENDATION_IMPRESSION") without conflating them with
   * PRODUCT_VIEW or PRODUCT_CLICK events. Deduplicated per session/section/product.
   */
  async recordImpressions(params: {
    userId?: string;
    sessionId: string;
    sectionType?: string;
    sectionId?: string;
    productIds: string[];
    algorithm?: string;
  }): Promise<{ accepted: number; rejected: number }> {
    const sessionId = params.sessionId?.trim();
    if (!sessionId || sessionId.length < 3 || !Array.isArray(params.productIds) || params.productIds.length === 0) {
      return { accepted: 0, rejected: params.productIds?.length || 0 };
    }

    const uniqueIds = Array.from(
      new Set(params.productIds.filter((id) => typeof id === 'string' && id.trim().length > 0))
    ).slice(0, 50);

    const sectionKey = (params.sectionType || params.sectionId || 'UNKNOWN').slice(0, 64);
    const toInsert: Array<{
      eventType: string;
      customerId: string | null;
      productId: string;
      categoryId: string | null;
      sellerId: string | null;
      sessionId: string;
      metadata: string;
    }> = [];
    let rejected = 0;

    // Validate product IDs against real catalog once per batch
    const realProducts = await prisma.product.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, categoryId: true, store: { select: { sellerId: true } } },
    });
    const productMap = new Map(realProducts.map((p) => [p.id, p]));

    for (const productId of uniqueIds) {
      const real = productMap.get(productId);
      if (!real) {
        rejected++;
        continue;
      }

      const debounceKey = `debounce:imp:${sessionId}:${sectionKey}:${productId}`;
      const seen = await redisService.get(debounceKey);
      if (seen) {
        rejected++;
        continue;
      }
      await redisService.set(debounceKey, '1', 30);

      toInsert.push({
        eventType: 'RECOMMENDATION_IMPRESSION',
        customerId: params.userId || null,
        productId,
        categoryId: real.categoryId || null,
        sellerId: real.store?.sellerId || null,
        sessionId,
        metadata: JSON.stringify({
          sectionType: sectionKey,
          sectionId: params.sectionId || null,
          algorithm: params.algorithm || null,
        }),
      });
    }

    if (toInsert.length > 0) {
      await prisma.analyticsEvent.createMany({ data: toInsert });
    }

    return { accepted: toInsert.length, rejected };
  }

  /**
   * Fire-and-forget helper for authoritative server-side behavioral events
   * (cart, wishlist, order/purchase, search). Never throws.
   */
  async recordServerEvent(evt: EventIngestionDto): Promise<void> {
    try {
      await this.ingestBatch([evt]);
    } catch (_) {}
  }

  /**
   * Merges anonymous guest session behavior into authenticated profile upon login (§6, §25).
   */
  async mergeGuestSessionIntoUser(sessionId: string, userId: string): Promise<number> {
    if (!sessionId || !userId) return 0;

    try {
      const updated = await prisma.recommendationEvent.updateMany({
        where: {
          sessionId,
          userId: null,
        },
        data: {
          userId,
        },
      });

      // Clear both guest and user caches so the fresh merged recommendations are generated
      await this.invalidateUserPersonalizationCache(userId, sessionId);
      return updated.count;
    } catch (err) {
      console.error('[EventCollector] Error merging guest session:', err);
      return 0;
    }
  }

  /**
   * Invalidates recommendation cache for user and session using O(1) version bumps / direct DEL (no SCAN).
   */
  async invalidateUserPersonalizationCache(userId?: string | null, sessionId?: string | null): Promise<void> {
    const directKeys: string[] = [];
    const tasks: Promise<any>[] = [];
    if (userId) {
      tasks.push(redisService.bumpCacheVersion(`rec:u:${userId}`));
      directKeys.push(
        `recommendations:user_profile:u:${userId}`,
        `rec:home:${userId}`,
        `rec:for_you:${userId}`
      );
    }
    if (sessionId) {
      tasks.push(redisService.bumpCacheVersion(`rec:s:${sessionId}`));
      directKeys.push(
        `recommendations:user_profile:s:${sessionId}`,
        `rec:home:${sessionId}`,
        `rec:for_you:${sessionId}`
      );
    }
    if (directKeys.length > 0) {
      tasks.push(redisService.delMany(...directKeys));
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }
}

export const eventCollectorService = new EventCollectorService();

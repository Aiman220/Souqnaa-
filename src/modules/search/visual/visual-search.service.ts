import crypto from 'crypto';
import { prisma } from '../../../database/prisma';
import { redis } from '../../../database/redis';
import { remoteConfigService } from '../../remote-config/remote-config.service';
import { AppError } from '../../../middleware/error.middleware';
import {
  IVisualSearchProvider,
  RuleBasedVisualSearchProvider,
  AIVisualSearchProvider,
  VisualSearchContext,
  VisualSearchResult,
} from './visual-search.provider';
import { catalogVisualIndexService } from './catalog-visual-index.service';
import { VISUAL_FEATURE_VERSION } from './image-hasher.util';

export class VisualSearchService {
  private primaryProvider: IVisualSearchProvider;
  private fallbackProvider: IVisualSearchProvider;

  constructor() {
    this.primaryProvider = new AIVisualSearchProvider();
    this.fallbackProvider = new RuleBasedVisualSearchProvider();
  }

  /**
   * Executes a visual search purely in memory (no public R2 persistence of customer photos),
   * respecting Remote Config toggles, cache versioning, and request cancellation.
   */
  async executeVisualSearch(
    file: Express.Multer.File | undefined,
    options: {
      textQuery?: string;
      categoryId?: string;
      minPrice?: number;
      maxPrice?: number;
      inStock?: boolean;
      userId?: string;
      limit?: number;
      page?: number;
      serviceableStoreIds?: string[];
      cityId?: string;
      requestId?: string;
      signal?: AbortSignal;
      includeDiagnostics?: boolean;
    }
  ): Promise<VisualSearchResult> {
    const tStart = performance.now();

    // 1. Check Remote Config
    const isVisualSearchActive = await remoteConfigService.isFeatureActive('visual_search_enabled');
    if (!isVisualSearchActive) {
      throw new AppError('خدمة البحث بالصور غير مفعلة حالياً في المنصة', 503, 'VISUAL_SEARCH_DISABLED');
    }

    if (options.signal?.aborted) {
      throw new Error('VISUAL_SEARCH_ABORTED');
    }

    const limit = Math.min(Math.max(options.limit || 24, 1), 50);
    const page = Math.max(options.page || 1, 1);

    // 2. Fast cache check keyed by SHA-256 of image bytes + feature/index version + filters
    let cacheKey: string | null = null;
    if (file?.buffer && file.buffer.length > 0) {
      const bufHash = crypto.createHash('sha256').update(file.buffer).digest('hex').substring(0, 24);
      const storeDigest =
        options.serviceableStoreIds && options.serviceableStoreIds.length > 0
          ? crypto
              .createHash('sha256')
              .update([...options.serviceableStoreIds].sort().join(','))
              .digest('hex')
              .substring(0, 12)
          : 'all';
      const indexVersion = catalogVisualIndexService.getIndexVersion();
      cacheKey = [
        `search:visual:v${VISUAL_FEATURE_VERSION}`,
        indexVersion,
        bufHash,
        options.categoryId || 'all',
        options.minPrice ?? 'min',
        options.maxPrice ?? 'max',
        options.inStock ? '1' : '0',
        `p${page}_l${limit}`,
        options.textQuery ? crypto.createHash('sha256').update(options.textQuery.trim()).digest('hex').substring(0, 10) : 'notext',
        options.cityId || 'all',
        storeDigest,
      ].join(':');

      try {
        const cached = await redis.getJson<VisualSearchResult>(cacheKey);
        if (cached && Array.isArray(cached.products)) {
          const totalMs = Math.round((performance.now() - tStart) * 10) / 10;
          this.logSearchAsync(file, options.textQuery, options.userId, cached.products.length);

          return {
            ...cached,
            queryId: `vs_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
            metadata: {
              ...(cached.metadata || {}),
              cacheHit: true,
              timingMs: {
                ...(cached.metadata?.timingMs || {}),
                totalMs,
              },
            },
          };
        }
      } catch {
        // Redis cache failure is non-fatal
      }
    }

    const context: VisualSearchContext = {
      buffer: file?.buffer,
      mimetype: file?.mimetype,
      filename: file?.originalname,
      textQuery: options.textQuery,
      categoryId: options.categoryId,
      minPrice: options.minPrice,
      maxPrice: options.maxPrice,
      inStock: options.inStock,
      limit,
      page,
      serviceableStoreIds: options.serviceableStoreIds,
      signal: options.signal,
      requestId: options.requestId,
      includeDiagnostics: options.includeDiagnostics,
    };

    // 3. Execute against active visual search provider
    let activeProvider = this.fallbackProvider;
    if (await this.primaryProvider.isAvailable()) {
      activeProvider = this.primaryProvider;
    }

    let result: VisualSearchResult;
    try {
      result = await activeProvider.search(context);
    } catch (err: any) {
      if (err?.message === 'VISUAL_SEARCH_ABORTED') {
        throw err;
      }
      throw new AppError(
        err?.message || 'تعذر تحليل الصورة. يرجى المحاولة بصورة أخرى.',
        400,
        'IMAGE_PROCESSING_FAILED'
      );
    }

    const totalMs = Math.round((performance.now() - tStart) * 10) / 10;
    result.metadata = {
      ...(result.metadata || {}),
      cacheHit: false,
      requestId: options.requestId,
      timingMs: {
        ...(result.metadata?.timingMs || {}),
        totalMs,
      },
    };

    // 4. Cache valid results in Redis (short TTL; invalidated automatically when indexVersion updates)
    if (cacheKey && result.products.length > 0) {
      redis.setJson(cacheKey, result, 600).catch(() => {});
    }

    // 5. Log anonymized analytics asynchronously (never blocks response)
    this.logSearchAsync(file, options.textQuery, options.userId, result.products.length);

    if (options.requestId || process.env.NODE_ENV !== 'test') {
      console.log(
        `[VisualSearch] req=${options.requestId || '-'} mode=${result.metadata.matchMode} results=${result.products.length} totalMs=${totalMs}`
      );
    }

    return result;
  }

  private logSearchAsync(
    file: Express.Multer.File | undefined,
    textQuery: string | undefined,
    userId: string | undefined,
    resultCount: number
  ): void {
    // Do not persist user filenames into logs; store a generic anonymized marker
    const logQuery = textQuery?.trim() || (file ? '[IMAGE_UPLOAD]' : '[IMAGE]');
    prisma.searchQueryLog
      .create({
        data: {
          query: logQuery,
          normalizedQuery: logQuery.toLowerCase().trim(),
          userId: userId || null,
          resultCount,
          isVisual: true,
          hasResults: resultCount > 0,
        },
      })
      .catch(() => {});
  }

  /**
   * Reindexes catalog product images.
   */
  async triggerReindex(forceRefresh = true): Promise<void> {
    await catalogVisualIndexService.ensureIndex(forceRefresh);
  }

  /**
   * Returns current visual indexing status and diagnostics.
   */
  getIndexingStatus() {
    return catalogVisualIndexService.getStatus();
  }

  /**
   * Retained for compatibility — visual search no longer persists customer photos to storage.
   */
  async cleanupExpiredUploads(): Promise<number> {
    return 0;
  }
}

export const visualSearchService = new VisualSearchService();

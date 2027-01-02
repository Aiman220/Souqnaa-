import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { ResponseUtil } from '../../utils/response.util';
import { optionalAuth, authenticate, authorize } from '../../middleware/auth.middleware';
import { searchService } from './search.service';
import { deliveryServiceabilityService } from '../../services/delivery/delivery-serviceability.service';
import { visualSearchService } from './visual/visual-search.service';
import { catalogVisualIndexService } from './visual/catalog-visual-index.service';
import { validateAndInspectImageBuffer, DEFAULT_MAX_IMAGE_BYTES } from './visual/image-hasher.util';
import { AppError } from '../../middleware/error.middleware';
import {
  searchLimiter,
  createSharedRateLimitStore,
  sendRateLimitResponse,
} from '../../middleware/rate-limiter.middleware';
import { config } from '../../config';
import { hashClientIp, resolveClientIp } from '../../utils/client-ip.util';
import { RemoteConfigService } from '../remote-config/remote-config.service';
import { eventCollectorService } from '../recommendations/services/event-collector.service';
import { RecommendationEventType } from '../recommendations/types/recommendation.types';

const router = Router();

// Multer configured for visual search images (max 10MB, single file in memory).
// Actual format verification is strictly performed on buffer magic bytes + Sharp decode
// so valid JPEG/PNG/WebP uploads sent with `application/octet-stream` from mobile clients
// are NOT erroneously rejected before inspection.
const visualUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DEFAULT_MAX_IMAGE_BYTES, files: 1 },
});

function handleVisualUpload(req: Request, res: Response, next: NextFunction): void {
  visualUpload.single('image')(req, res, (err: any) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        next(
          new AppError(
            'حجم الصورة يتجاوز الحد الأقصى المسموح به (10 ميجابايت)',
            413,
            'IMAGE_TOO_LARGE',
            undefined,
            {
              ar: 'حجم الصورة يتجاوز الحد الأقصى المسموح به (10 ميجابايت).',
              en: 'Image size exceeds the maximum allowed limit (10MB).',
            }
          )
        );
        return;
      }
      if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
        next(
          new AppError(
            'يرجى رفع صورة واحدة فقط في حقل image',
            400,
            'INVALID_UPLOAD_FIELD',
            undefined,
            {
              ar: 'يرجى رفع صورة واحدة فقط في حقل image.',
              en: 'Please upload a single image file in the "image" field.',
            }
          )
        );
        return;
      }
      next(
        new AppError(
          'تعذر معالجة الصورة المرفوعة',
          400,
          'IMAGE_UPLOAD_ERROR',
          undefined,
          {
            ar: 'تعذر معالجة الصورة المرفوعة. يرجى المحاولة بصورة أخرى.',
            en: 'Failed to process uploaded image. Please try another photo.',
          }
        )
      );
      return;
    }
    next(err);
  });
}

// Stricter rate limiter specifically for visual search to protect computation & storage
const visualSearchWindowMs = 60 * 1000;
const visualSearchLimiter = rateLimit({
  windowMs: visualSearchWindowMs,
  max: config.env === 'development' ? 1000 : (config.rateLimits.visualSearchPerMinute || 30),
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  store: createSharedRateLimitStore({ prefix: 'visual_search', windowMs: visualSearchWindowMs, pgFallback: false }),
  keyGenerator: (req) => {
    const userId = (req as any).user?.userId;
    if (userId) return `u:${userId}`;
    return `ip:${hashClientIp(resolveClientIp(req))}`;
  },
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'VISUAL_SEARCH_RATE_LIMITED',
      ar: 'تم تجاوز حد طلبات البحث بالصورة. يرجى الانتظار {seconds} ثانية.',
      en: 'Too many visual search requests. Please wait {seconds} seconds and try again.',
      fallbackWindowMs: visualSearchWindowMs,
    });
  },
});

// ── 1. Full Catalog Search ──────────────────────────────────────────────────
// GET /api/v1/search — Full catalog search with dynamic filters, typo-tolerance & relevance ranking
router.get('/', searchLimiter, optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = parseInt(String(req.query.page || '1'), 10);
    const limit = parseInt(String(req.query.limit || '20'), 10);
    const {
      q,
      categoryId,
      brandId,
      minPrice,
      maxPrice,
      inStock,
      sortBy = 'relevance',
      sortOrder = 'desc',
      cursor,
    } = req.query;

    let parsedMinPrice: number | undefined;
    let parsedMaxPrice: number | undefined;

    if (minPrice !== undefined && String(minPrice).trim() !== '') {
      parsedMinPrice = parseFloat(String(minPrice));
      if (isNaN(parsedMinPrice) || parsedMinPrice < 0) {
        throw new AppError('Minimum price must be a valid non-negative number', 400);
      }
    }

    if (maxPrice !== undefined && String(maxPrice).trim() !== '') {
      parsedMaxPrice = parseFloat(String(maxPrice));
      if (isNaN(parsedMaxPrice) || parsedMaxPrice < 0) {
        throw new AppError('Maximum price must be a valid non-negative number', 400);
      }
    }

    if (parsedMinPrice !== undefined && parsedMaxPrice !== undefined && parsedMinPrice > parsedMaxPrice) {
      throw new AppError('Minimum price cannot exceed maximum price', 400);
    }

    const locale = req.headers['accept-language']?.includes('en') ? 'en' : 'ar';
    const destination = await deliveryServiceabilityService.resolveCustomerDestination(req);
    const result = await searchService.search({
      destination,
      q: q ? String(q) : undefined,
      categoryId: categoryId ? String(categoryId).trim() : undefined,
      brandId: brandId ? String(brandId).trim() : undefined,
      minPrice: parsedMinPrice,
      maxPrice: parsedMaxPrice,
      inStock: inStock === 'true',
      sortBy: String(sortBy),
      sortOrder: (sortOrder as any) || 'desc',
      page,
      limit,
      cursor: cursor ? String(cursor) : undefined,
      userId: req.user?.userId,
      locale,
    });

    const trimmedQuery = q ? String(q).trim() : '';
    if (trimmedQuery.length >= 2) {
      const sessionId =
        (req.headers['x-session-id'] as string) ||
        (req.user?.userId ? `user_${req.user.userId}` : 'anonymous_search');
      eventCollectorService
        .recordServerEvent({
          userId: req.user?.userId,
          sessionId,
          eventType: RecommendationEventType.SEARCH,
          searchQuery: trimmedQuery,
          categoryId: categoryId ? String(categoryId).trim() : undefined,
          metadata: { resultCount: result.total, source: 'search_api' },
        })
        .catch(() => {});
    }

    ResponseUtil.paginated(
      res,
      result.products,
      result.total,
      result.page,
      result.limit,
      undefined,
      result.nextCursor,
      result.queryCorrection
    );
  } catch (error) {
    next(error);
  }
});

// ── 2. Autocomplete Suggestions ─────────────────────────────────────────────
// GET /api/v1/search/suggestions — Instant multi-type typed suggestions
router.get('/suggestions', searchLimiter, optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { q, limit, locale: queryLocale } = req.query;
    if (!q || String(q).trim().length === 0) {
      return ResponseUtil.success(res, []);
    }

    const parsedLimit = limit !== undefined ? parseInt(String(limit), 10) : 10;
    const safeLimit = Number.isFinite(parsedLimit)
      ? Math.min(Math.max(parsedLimit, 1), 10)
      : 10;
    const localeHeader = String(req.headers['accept-language'] || '').toLowerCase();
    const locale: 'ar' | 'en' =
      String(queryLocale || '').toLowerCase() === 'en' ||
      (!queryLocale && localeHeader.startsWith('en'))
        ? 'en'
        : 'ar';

    const destination = await deliveryServiceabilityService.resolveCustomerDestination(req);
    const suggestions = await searchService.getSuggestions(
      String(q),
      req.user?.userId,
      destination,
      { limit: safeLimit, locale }
    );

    ResponseUtil.success(res, suggestions);
  } catch (error) {
    next(error);
  }
});

// ── 3. Trending Searches ────────────────────────────────────────────────────
// GET /api/v1/search/trending — Marketplace trending terms
router.get('/trending', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const hours = parseInt(String(req.query.windowHours || '24'), 10);
    const trending = await searchService.getTrendingSearches(hours);
    ResponseUtil.success(res, trending);
  } catch (error) {
    next(error);
  }
});

// ── 4. Popular Keywords ─────────────────────────────────────────────────────
// GET /api/v1/search/popular — Popular phrases from catalog
router.get('/popular', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const localeHeader = String(req.headers['accept-language'] || '').toLowerCase();
    const locale: 'ar' | 'en' =
      String(req.query.locale || '').toLowerCase() === 'en' ||
      (!req.query.locale && localeHeader.startsWith('en'))
        ? 'en'
        : 'ar';
    const popular = await searchService.getPopularKeywords(locale);
    ResponseUtil.success(res, popular);
  } catch (error) {
    next(error);
  }
});

// ── 5. User Search History ──────────────────────────────────────────────────
// GET /api/v1/search/history — Get authenticated customer's search history
router.get('/history', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const history = await searchService.getRecentSearches(req.user!.userId);
    ResponseUtil.success(res, history);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/search/history — Add search history entry (idempotent, called on submit)
router.post('/history', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { query } = req.body;
    if (!query || String(query).trim().length === 0) {
      throw new AppError('Search query is required', 400);
    }

    await searchService.addRecentSearch(req.user!.userId, String(query));
    ResponseUtil.success(res, { synced: true });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/search/history/:query — Delete single search history entry
router.delete('/history/:query', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await searchService.deleteRecentSearch(req.user!.userId, String(req.params.query));
    ResponseUtil.success(res, { deleted: true });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/search/history — Clear all search history for authenticated customer
router.delete('/history', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await searchService.clearRecentSearches(req.user!.userId);
    ResponseUtil.success(res, { cleared: true });
  } catch (error) {
    next(error);
  }
});

// ── 6. Visual Search ────────────────────────────────────────────────────────
// POST /api/v1/search/visual — Visual search using uploaded image + optional text/filters
router.post(
  '/visual',
  visualSearchLimiter,
  optionalAuth,
  handleVisualUpload,
  async (req: Request, res: Response, next: NextFunction) => {
    const reqStart = performance.now();
    const requestId = (req as any).requestId || (req.headers['x-request-id'] as string) || undefined;
    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on('close', onClose);

    try {
      const file = req.file;
      const { textQuery, categoryId, minPrice, maxPrice, inStock, limit, page } = req.body || {};

      if (!file && (!textQuery || String(textQuery).trim().length === 0)) {
        throw new AppError(
          'يرجى اختيار صورة أو إدخال وصف نصي للبحث بالصورة',
          400,
          'IMAGE_REQUIRED',
          undefined,
          {
            ar: 'يرجى اختيار صورة أو إدخال وصف نصي للبحث بالصورة.',
            en: 'An image or text description is required for visual search.',
          }
        );
      }

      // Strictly validate magic bytes, decodability, and dimension limits
      let validateMs = 0;
      if (file) {
        const vStart = performance.now();
        const validation = await validateAndInspectImageBuffer(file.buffer, DEFAULT_MAX_IMAGE_BYTES);
        validateMs = Math.round((performance.now() - vStart) * 10) / 10;
        if (!validation.isValid) {
          const isTooLarge = validation.errorCode === 'IMAGE_TOO_LARGE';
          throw new AppError(
            validation.error || 'Invalid or malformed image file',
            isTooLarge ? 413 : 400,
            validation.errorCode || 'INVALID_IMAGE',
            undefined,
            {
              ar: isTooLarge
                ? 'حجم الصورة يتجاوز الحد الأقصى المسموح به (10 ميجابايت).'
                : 'صيغة الصورة غير مدعومة أو الملف تالف. يرجى استخدام صورة بصيغة JPEG أو PNG أو WebP.',
              en: validation.error || 'Unsupported or corrupted image file. Please use JPEG, PNG, or WebP.',
            }
          );
        }
        // Normalize trusted MIME type from actual file signature
        if (validation.mimeType) {
          file.mimetype = validation.mimeType;
        }
      }

      let parsedMinPrice: number | undefined;
      let parsedMaxPrice: number | undefined;

      if (minPrice !== undefined && String(minPrice).trim() !== '') {
        parsedMinPrice = parseFloat(String(minPrice));
        if (isNaN(parsedMinPrice) || parsedMinPrice < 0) {
          throw new AppError('Minimum price must be a valid non-negative number', 400);
        }
      }

      if (maxPrice !== undefined && String(maxPrice).trim() !== '') {
        parsedMaxPrice = parseFloat(String(maxPrice));
        if (isNaN(parsedMaxPrice) || parsedMaxPrice < 0) {
          throw new AppError('Maximum price must be a valid non-negative number', 400);
        }
      }

      if (parsedMinPrice !== undefined && parsedMaxPrice !== undefined && parsedMinPrice > parsedMaxPrice) {
        throw new AppError('Minimum price cannot exceed maximum price', 400);
      }

      const rawLimit = limit !== undefined && String(limit).trim() !== '' ? parseInt(String(limit), 10) : 24;
      const parsedLimit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 50) : 24;
      const rawPage = page !== undefined && String(page).trim() !== '' ? parseInt(String(page), 10) : 1;
      const parsedPage = Number.isFinite(rawPage) ? Math.max(rawPage, 1) : 1;

      const destination = await deliveryServiceabilityService.resolveCustomerDestination(req);
      const isCityDiscoveryActive = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
        userId: req.user?.userId,
      });
      let serviceableStoreIds: string[] | undefined;
      if (isCityDiscoveryActive && destination) {
        if (!destination.isSupported) {
          return ResponseUtil.success(res, {
            queryId: `vs_${Date.now()}`,
            provider: 'RuleBasedVisualSearchProvider',
            detectedTags: [],
            suggestedCategories: [],
            bestMatch: null,
            similarProducts: [],
            products: [],
            metadata: { unsupportedLocation: true, imageProvided: Boolean(file), matchMode: 'VISUAL' },
          });
        }
        const ids = await deliveryServiceabilityService.getServiceableStoreIds(destination);
        serviceableStoreIds = Array.from(ids);
        if (serviceableStoreIds.length === 0) {
          return ResponseUtil.success(res, {
            queryId: `vs_${Date.now()}`,
            provider: 'RuleBasedVisualSearchProvider',
            detectedTags: [],
            suggestedCategories: [],
            bestMatch: null,
            similarProducts: [],
            products: [],
            metadata: { emptyServiceableStores: true, imageProvided: Boolean(file), matchMode: 'VISUAL' },
          });
        }
      }

      // Secure staging/admin-only diagnostic output: NEVER exposed to ordinary customers
      const isDiagEnvEnabled = process.env.VISUAL_SEARCH_DIAGNOSTICS === 'true';
      const includeDiagnostics =
        isDiagEnvEnabled &&
        req.headers['x-visual-debug'] === '1' &&
        (req.user?.role === 'ADMIN' || process.env.NODE_ENV !== 'production');

      const visualResult = await visualSearchService.executeVisualSearch(file, {
        textQuery: textQuery ? String(textQuery).trim() : undefined,
        categoryId: categoryId ? String(categoryId).trim() : undefined,
        minPrice: parsedMinPrice,
        maxPrice: parsedMaxPrice,
        inStock: inStock === 'true' || inStock === true,
        userId: req.user?.userId,
        limit: parsedLimit,
        page: parsedPage,
        serviceableStoreIds,
        cityId: destination?.canonicalCityId || destination?.cityId,
        requestId,
        signal: abortController.signal,
        includeDiagnostics,
      });

      if (abortController.signal.aborted || res.writableEnded) {
        return;
      }

      const totalElapsedMs = Math.round((performance.now() - reqStart) * 10) / 10;
      visualResult.metadata = {
        ...(visualResult.metadata || {}),
        timingMs: {
          validateMs,
          ...(visualResult.metadata?.timingMs || {}),
          totalMs: totalElapsedMs,
        },
      };
      res.setHeader('X-Visual-Search-Time-Ms', String(totalElapsedMs));

      ResponseUtil.success(res, visualResult);
    } catch (error: any) {
      if (error?.message === 'VISUAL_SEARCH_ABORTED' || abortController.signal.aborted) {
        return;
      }
      next(error);
    } finally {
      res.off('close', onClose);
    }
  }
);

// ── 7. Admin Diagnostics & Tools ────────────────────────────────────────────
// GET /api/v1/search/analytics/zero-results — Top zero result queries
router.get(
  '/analytics/zero-results',
  authenticate,
  authorize('ADMIN'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = parseInt(String(req.query.limit || '20'), 10);
      const results = await searchService.getZeroResultSearches(limit);
      ResponseUtil.success(res, results);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/search/admin/status — Visual index status & diagnostics
router.get(
  '/admin/status',
  authenticate,
  authorize('ADMIN'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const status = visualSearchService.getIndexingStatus();
      ResponseUtil.success(res, status);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/search/admin/reindex — Trigger asynchronous reindexing
router.post(
  '/admin/reindex',
  authenticate,
  authorize('ADMIN'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Run reindex non-blocking in background
      visualSearchService.triggerReindex(true).catch(err => {
        console.error('[SearchRoutes] Background reindex error:', err);
      });

      ResponseUtil.success(res, {
        message: 'Visual indexing started in background',
        status: visualSearchService.getIndexingStatus(),
      });
    } catch (error) {
      next(error);
    }
  }
);

export const searchRoutes = router;

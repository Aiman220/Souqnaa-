import { prisma } from '../../../database/prisma';
import crypto from 'crypto';
import net from 'net';
import { storageService } from '../../../services/storage/storage.service';
import {
  extractVisualFeatures,
  calculateColorDistance,
  calculateHistogramSimilarity,
  popcount32,
  validateImageBuffer,
  DEFAULT_MAX_IMAGE_BYTES,
  VISUAL_FEATURE_VERSION,
  VisualFeatureVector,
} from './image-hasher.util';

const MAX_FEATURE_CACHE_ENTRIES = 2000;
const FEATURE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const localFeatureCache = new Map<string, { value: VisualFeatureVector; expiresAt: number }>();

function getCachedFeature(cacheKey: string): VisualFeatureVector | null {
  const entry = localFeatureCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    localFeatureCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU recency
  localFeatureCache.delete(cacheKey);
  localFeatureCache.set(cacheKey, entry);
  return entry.value;
}

function setCachedFeature(cacheKey: string, value: VisualFeatureVector): void {
  if (localFeatureCache.size >= MAX_FEATURE_CACHE_ENTRIES && !localFeatureCache.has(cacheKey)) {
    const oldest = localFeatureCache.keys().next().value;
    if (oldest !== undefined) localFeatureCache.delete(oldest);
  }
  localFeatureCache.set(cacheKey, { value, expiresAt: Date.now() + FEATURE_CACHE_TTL_MS });
}

function parseHexWordPair(hex?: string): [number, number] {
  if (!hex) return [0, 0];
  const padded = hex.padStart(16, '0');
  return [
    parseInt(padded.substring(0, 8), 16) | 0,
    parseInt(padded.substring(8, 16), 16) | 0,
  ];
}

function parseHexWords8(hex?: string): Uint32Array {
  const out = new Uint32Array(8);
  if (!hex) return out;
  const padded = hex.padStart(64, '0');
  for (let i = 0; i < 8; i++) {
    out[i] = parseInt(padded.substring(i * 8, (i + 1) * 8), 16) >>> 0;
  }
  return out;
}

function isBlockedExternalHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  return false;
}

export interface ProductVisualIndexEntry {
  productId: string;
  imageUrl: string;
  features: VisualFeatureVector;
  // Pre-parsed typed words for ultra-fast (<3ms per 10k images) linear comparison
  dHashHi: number;
  dHashLo: number;
  centerHi: number;
  centerLo: number;
  aHashHi: number;
  aHashLo: number;
  dHash256Words: Uint32Array;
  colorHistArr?: Float32Array;
}

export interface VisualMatchResult {
  productId: string;
  score: number;
  distance: number;
  matchedImageUrl: string;
  isExactMatch: boolean;
  matchType: 'EXACT' | 'SIMILAR' | 'RELATED';
}

export interface VisualIndexStatus {
  featureVersion: number;
  indexedImagesCount: number;
  indexedProductsCount: number;
  isIndexing: boolean;
  lastIndexedAt: number;
  lastIndexedAtIso: string;
  cacheTtlMs: number;
  errorCount: number;
  lastError: string | null;
}

function buildIndexEntry(
  productId: string,
  imageUrl: string,
  features: VisualFeatureVector
): ProductVisualIndexEntry {
  const [dHashHi, dHashLo] = parseHexWordPair(features.dHash);
  const [centerHi, centerLo] = parseHexWordPair(features.centerDHash || features.dHash);
  const [aHashHi, aHashLo] = parseHexWordPair(features.aHash);
  const dHash256Words = parseHexWords8(features.dHash256);
  const colorHistArr =
    features.colorHist && features.colorHist.length === 27
      ? Float32Array.from(features.colorHist)
      : undefined;

  return {
    productId,
    imageUrl,
    features,
    dHashHi,
    dHashLo,
    centerHi,
    centerLo,
    aHashHi,
    aHashLo,
    dHash256Words,
    colorHistArr,
  };
}

/**
 * Service that indexes real product images directly from Cloudflare R2 storage & catalog URLs,
 * allowing real visual similarity matching with zero mock data.
 * Features are cached in a bounded in-memory LRU cache to minimize CPU & bandwidth overhead.
 */
export class CatalogVisualIndexService {
  private index: ProductVisualIndexEntry[] = [];
  private sha256Map = new Map<string, ProductVisualIndexEntry[]>();
  private lastIndexedAt = 0;
  private isIndexing = false;
  private indexingPromise: Promise<void> | null = null;
  private errorCount = 0;
  private lastError: string | null = null;
  private readonly CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes in-memory cache

  getIndexVersion(): number {
    return this.lastIndexedAt;
  }

  /**
   * Status reporter for Admin search diagnostics.
   */
  getStatus(): VisualIndexStatus {
    const uniqueProducts = new Set(this.index.map(i => i.productId)).size;
    return {
      featureVersion: VISUAL_FEATURE_VERSION,
      indexedImagesCount: this.index.length,
      indexedProductsCount: uniqueProducts,
      isIndexing: this.isIndexing,
      lastIndexedAt: this.lastIndexedAt,
      lastIndexedAtIso: this.lastIndexedAt ? new Date(this.lastIndexedAt).toISOString() : 'Never',
      cacheTtlMs: this.CACHE_TTL_MS,
      errorCount: this.errorCount,
      lastError: this.lastError,
    };
  }

  private rebuildSha256Map(): void {
    const map = new Map<string, ProductVisualIndexEntry[]>();
    for (const entry of this.index) {
      const sha = entry.features.sha256;
      if (!sha) continue;
      const bucket = map.get(sha);
      if (bucket) {
        bucket.push(entry);
      } else {
        map.set(sha, [entry]);
      }
    }
    this.sha256Map = map;
  }

  /**
   * Resolves a product image URL into a storage key if it belongs to SOUQNAA storage / R2 / CDN.
   */
  private resolveStorageKey(url: string): string | null {
    const trimmed = (url || '').trim();
    if (!trimmed) return null;

    if (
      trimmed.includes('r2.cloudflarestorage.com/') ||
      trimmed.includes('/api/v1/storage/file/') ||
      trimmed.includes('/storage/file/') ||
      trimmed.includes('assets.souqnaa.com/') ||
      trimmed.includes('dev-assets.souqnaa.com/') ||
      trimmed.includes('staging-assets.souqnaa.com/')
    ) {
      const cleaned = storageService.cleanKey(trimmed);
      if (cleaned && !cleaned.includes('..')) {
        return cleaned;
      }
    }

    if (
      trimmed.startsWith('products/') ||
      trimmed.startsWith('uploads/products/') ||
      trimmed.startsWith('sogana/products/')
    ) {
      const cleaned = storageService.cleanKey(trimmed);
      if (cleaned && !cleaned.includes('..')) {
        return cleaned;
      }
    }

    if (trimmed.includes('/products/') && !trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      const match = trimmed.match(/products\/([^?#]+)/);
      if (match) return storageService.cleanKey(`products/${match[1]}`);
    }

    return null;
  }

  /**
   * Helper to fetch an image buffer from R2 storage, local upload mirror, or safe external URL.
   */
  private async fetchImageBuffer(url: string): Promise<Buffer | null> {
    try {
      // 1. First resolve SOUQNAA storage keys (R2 + local disk fallback inside storageService)
      const storageKey = this.resolveStorageKey(url);
      if (storageKey) {
        try {
          const { buffer } = await storageService.getFileBuffer(storageKey);
          if (buffer && buffer.length > 0 && buffer.length <= DEFAULT_MAX_IMAGE_BYTES) {
            return buffer;
          }
        } catch {
          // Fall through to HTTP fetch if URL is an accessible CDN/public URL
        }
      }

      // 2. External public HTTP/HTTPS URL with SSRF protection, size bound & timeout
      if (url.startsWith('http://') || url.startsWith('https://')) {
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          return null;
        }
        if (isBlockedExternalHost(parsed.hostname)) {
          return null;
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4000);
        try {
          const response = await fetch(url, {
            signal: controller.signal,
            headers: { Accept: 'image/jpeg,image/png,image/webp,image/*' },
          });
          if (!response.ok) return null;

          const contentLength = parseInt(response.headers.get('content-length') || '0', 10);
          if (contentLength > DEFAULT_MAX_IMAGE_BYTES) return null;

          const arrayBuf = await response.arrayBuffer();
          const buf = Buffer.from(arrayBuf);
          if (buf.length === 0 || buf.length > DEFAULT_MAX_IMAGE_BYTES) return null;

          const check = validateImageBuffer(buf);
          if (!check.isValid) return null;
          return buf;
        } finally {
          clearTimeout(timeout);
        }
      }
    } catch {
      // Individual image fetch failures are handled safely without crashing indexing
    }
    return null;
  }

  /**
   * Builds or refreshes the visual feature index from real database & storage product images.
   * Concurrent callers await the same in-flight promise so cold-start searches never see an empty index.
   */
  async ensureIndex(forceRefresh = false): Promise<void> {
    const now = Date.now();
    if (!forceRefresh && this.index.length > 0 && now - this.lastIndexedAt < this.CACHE_TTL_MS) {
      return;
    }

    if (this.indexingPromise) {
      return this.indexingPromise;
    }

    this.isIndexing = true;
    const runPromise = (async () => {
      try {
        console.log('[VisualIndex] Refreshing product image visual index from storage and database...');
        const images = await prisma.productImage.findMany({
          where: {
            product: {
              isActive: true,
              isSuspended: false,
              store: { isActive: true },
              category: { isActive: true },
            },
          },
          select: {
            productId: true,
            url: true,
          },
        });

        const newIndex: ProductVisualIndexEntry[] = [];
        const batchSize = 8;

        for (let i = 0; i < images.length; i += batchSize) {
          const batch = images.slice(i, i + batchSize);
          await Promise.all(
            batch.map(async img => {
              try {
                const urlHash = `${VISUAL_FEATURE_VERSION}:${crypto
                  .createHash('sha256')
                  .update(img.url)
                  .digest('hex')}`;
                let features = getCachedFeature(urlHash);

                if (!features || features.version !== VISUAL_FEATURE_VERSION) {
                  const buffer = await this.fetchImageBuffer(img.url);
                  if (buffer && buffer.length > 0) {
                    features = await extractVisualFeatures(buffer);
                    setCachedFeature(urlHash, features);
                  } else {
                    return;
                  }
                }

                if (features) {
                  newIndex.push(buildIndexEntry(img.productId, img.url, features));
                }
              } catch (e: any) {
                this.errorCount++;
                this.lastError = e?.message || 'Failed to index image';
              }
            })
          );
        }

        this.index = newIndex;
        this.rebuildSha256Map();
        this.lastIndexedAt = Date.now();
        console.log(
          `[VisualIndex] Indexed ${newIndex.length} product images (${new Set(newIndex.map(e => e.productId)).size} products).`
        );
      } catch (err: any) {
        this.errorCount++;
        this.lastError = err?.message || 'Index build error';
        console.error('[VisualIndex] Failed to build visual index:', err);
      } finally {
        this.isIndexing = false;
        this.indexingPromise = null;
      }
    })();

    this.indexingPromise = runPromise;
    return runPromise;
  }

  /**
   * Re-indexes a single product's images (called when product images change).
   */
  async indexProduct(productId: string): Promise<void> {
    try {
      const product = await prisma.product.findFirst({
        where: {
          id: productId,
          isActive: true,
          isSuspended: false,
          store: { isActive: true },
          category: { isActive: true },
        },
        select: {
          id: true,
          images: { select: { productId: true, url: true } },
        },
      });

      // Remove existing entries for this product
      this.index = this.index.filter(e => e.productId !== productId);

      if (product) {
        for (const img of product.images) {
          try {
            const buffer = await this.fetchImageBuffer(img.url);
            if (!buffer || buffer.length === 0) continue;
            const features = await extractVisualFeatures(buffer);
            this.index.push(buildIndexEntry(img.productId, img.url, features));
            const urlHash = `${VISUAL_FEATURE_VERSION}:${crypto
              .createHash('sha256')
              .update(img.url)
              .digest('hex')}`;
            setCachedFeature(urlHash, features);
          } catch (imgErr: any) {
            this.errorCount++;
            this.lastError = imgErr?.message || 'Product image index error';
          }
        }
      }

      this.rebuildSha256Map();
      this.lastIndexedAt = Date.now();
    } catch (err: any) {
      console.warn(`[VisualIndex] Failed to reindex product ${productId}:`, err?.message);
    }
  }

  /**
   * Removes a deleted or deactivated product from the visual index.
   */
  removeProduct(productId: string): void {
    const before = this.index.length;
    this.index = this.index.filter(e => e.productId !== productId);
    if (this.index.length !== before) {
      this.rebuildSha256Map();
      this.lastIndexedAt = Date.now();
    }
  }

  /**
   * Compares the uploaded query image against indexed catalog product images.
   * Supports exact SHA-256 matches, re-encoded/resized/cropped images (dHash + centerDHash + dHash256),
   * and lighting/angle/background variations (aHash + foreground 27-bin color histogram).
   * Returns ranked product matches with honest EXACT / SIMILAR / RELATED classification.
   */
  async findVisuallySimilarProducts(
    queryBuffer: Buffer,
    options?: {
      categoryId?: string;
      limit?: number;
      signal?: AbortSignal;
      skipEnsureIndex?: boolean;
    }
  ): Promise<{
    matches: VisualMatchResult[];
    queryFeatures: VisualFeatureVector;
    preprocessMs: number;
    matchMs: number;
  }> {
    if (!options?.skipEnsureIndex) {
      await this.ensureIndex();
    }

    if (options?.signal?.aborted) {
      throw new Error('VISUAL_SEARCH_ABORTED');
    }

    const tPrepStart = performance.now();
    const queryFeatures = await extractVisualFeatures(queryBuffer, { strict: true });
    const preprocessMs = Math.round((performance.now() - tPrepStart) * 10) / 10;

    const tMatchStart = performance.now();
    const limit = Math.min(Math.max(options?.limit || 24, 1), 200);
    const scoredProducts = new Map<string, VisualMatchResult>();

    // Fast path: exact SHA-256 binary matches
    if (queryFeatures.sha256) {
      const exactEntries = this.sha256Map.get(queryFeatures.sha256);
      if (exactEntries) {
        for (const entry of exactEntries) {
          scoredProducts.set(entry.productId, {
            productId: entry.productId,
            score: 15000,
            distance: 0,
            matchedImageUrl: entry.imageUrl,
            isExactMatch: true,
            matchType: 'EXACT',
          });
        }
      }
    }

    // Pre-parse query descriptor integers once outside the loop
    const [qDHashHi, qDHashLo] = parseHexWordPair(queryFeatures.dHash);
    const [qCenterHi, qCenterLo] = parseHexWordPair(queryFeatures.centerDHash || queryFeatures.dHash);
    const [qAHashHi, qAHashLo] = parseHexWordPair(queryFeatures.aHash);
    const qDHash256Words = parseHexWords8(queryFeatures.dHash256);
    const qHist =
      queryFeatures.colorHist && queryFeatures.colorHist.length === 27
        ? Float32Array.from(queryFeatures.colorHist)
        : undefined;

    for (let i = 0; i < this.index.length; i++) {
      const entry = this.index[i];

      // Already matched via exact SHA-256
      const existingExact = scoredProducts.get(entry.productId);
      if (existingExact && existingExact.score >= 15000) {
        continue;
      }

      // 1. Native 32-bit Hamming distances (0..64)
      const fullDist64 =
        popcount32((qDHashHi ^ entry.dHashHi) >>> 0) +
        popcount32((qDHashLo ^ entry.dHashLo) >>> 0);

      const centerDist64 =
        popcount32((qCenterHi ^ entry.centerHi) >>> 0) +
        popcount32((qCenterLo ^ entry.centerLo) >>> 0);

      const bestStructDist = fullDist64 < centerDist64 ? fullDist64 : centerDist64;

      const aHashDist =
        popcount32((qAHashHi ^ entry.aHashHi) >>> 0) +
        popcount32((qAHashLo ^ entry.aHashLo) >>> 0);

      // Fast multi-signal color histogram similarity (0..1)
      let histSim = 0;
      if (qHist && entry.colorHistArr) {
        histSim = calculateHistogramSimilarity(qHist, entry.colorHistArr);
      }

      // Multi-signal early pruning: only reject when structure, brightness layout, AND color histogram all disagree
      if (bestStructDist > 26 && aHashDist > 20 && histSim < 0.72) {
        continue;
      }

      // 2. Color distances (0..441.6)
      const fullColorDist = calculateColorDistance(
        { avgR: queryFeatures.avgR, avgG: queryFeatures.avgG, avgB: queryFeatures.avgB },
        { avgR: entry.features.avgR, avgG: entry.features.avgG, avgB: entry.features.avgB }
      );
      const fgColorDist = calculateColorDistance(
        { avgR: queryFeatures.fgAvgR, avgG: queryFeatures.fgAvgG, avgB: queryFeatures.fgAvgB },
        { avgR: entry.features.fgAvgR, avgG: entry.features.fgAvgG, avgB: entry.features.fgAvgB }
      );

      // Guard against solid-color false positives: require decent color match even if dHash is flat (0000000000000000)
      const isFlatQuery = qDHashHi === 0 && qDHashLo === 0;
      const isFlatEntry = entry.dHashHi === 0 && entry.dHashLo === 0;
      if ((isFlatQuery || isFlatEntry) && fgColorDist > 45 && histSim < 0.75) {
        continue;
      }

      // 3. Composite similarity score & honest match classification
      let score = 0;
      let isExact = false;
      let matchType: 'EXACT' | 'SIMILAR' | 'RELATED' = 'RELATED';

      if (fullDist64 === 0 && fullColorDist < 25) {
        score += 10000;
        isExact = true;
        matchType = 'EXACT';
      } else if (fullDist64 <= 3 && fgColorDist < 40) {
        score += 5500 + (3 - fullDist64) * 650;
        isExact = fullDist64 <= 1 && fgColorDist < 25;
        matchType = isExact ? 'EXACT' : 'SIMILAR';
      } else if (centerDist64 <= 4 && fgColorDist < 45 && histSim >= 0.55) {
        // Cropped / background-changed exact product match
        score += 4200 + (4 - centerDist64) * 400;
        isExact = false;
        matchType = 'SIMILAR';
      } else if (bestStructDist <= 10 && (fgColorDist < 95 || histSim >= 0.45)) {
        score += 2200 + (10 - bestStructDist) * 190;
        matchType = 'SIMILAR';
      } else if (bestStructDist <= 18 && (fgColorDist < 120 || histSim >= 0.45)) {
        score += 900 + (18 - bestStructDist) * 85;
        matchType = 'RELATED';
      } else if (histSim >= 0.72 && aHashDist <= 22 && fgColorDist < 90) {
        // Strong angle/rotation-invariant color + brightness match
        score += 650 + Math.round((histSim - 0.72) * 2000);
        matchType = 'RELATED';
      } else {
        // Too weak visually — skip instead of returning irrelevant noise
        continue;
      }

      // 4. High-definition 256-bit dHash bonus (up to 1000 pts) for close structural matches
      if (fullDist64 <= 18) {
        let dist256 = 0;
        for (let w = 0; w < 8; w++) {
          dist256 += popcount32((qDHash256Words[w] ^ entry.dHash256Words[w]) >>> 0);
        }
        const normDist256 = dist256 >> 2; // 0..64 scale
        if (normDist256 <= 12) {
          score += (12 - normDist256) * 85;
        }
      }

      // 5. Average-hash bonus (lighting/contrast invariance, up to 480 pts)
      if (aHashDist <= 16) {
        score += (16 - aHashDist) * 30;
      }

      // 6. Histogram intersection bonus (angle/rotation invariance, up to 700 pts)
      if (histSim > 0.35) {
        score += Math.round((histSim - 0.35) * 1075);
      }

      // 7. Foreground & full-image color proximity bonuses
      if (fgColorDist < 65) {
        score += Math.round((65 - fgColorDist) * 7);
      }
      if (fullColorDist < 60) {
        score += Math.round((60 - fullColorDist) * 4);
      }

      // 8. Dominant color category bonus
      if (
        queryFeatures.dominantColor !== 'other' &&
        queryFeatures.dominantColor === entry.features.dominantColor
      ) {
        score += 200;
      }

      // 9. Mild aspect ratio penalty only for very different aspect ratios
      const arDiff = Math.abs(queryFeatures.aspectRatio - entry.features.aspectRatio);
      if (arDiff > 0.6) {
        score = Math.max(0, score - Math.round((arDiff - 0.6) * 120));
      }

      if (score < 450) {
        continue;
      }

      const existing = scoredProducts.get(entry.productId);
      if (!existing || score > existing.score) {
        scoredProducts.set(entry.productId, {
          productId: entry.productId,
          score,
          distance: bestStructDist,
          matchedImageUrl: entry.imageUrl,
          isExactMatch: isExact,
          matchType,
        });
      }
    }

    const sorted = Array.from(scoredProducts.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    const matchMs = Math.round((performance.now() - tMatchStart) * 10) / 10;
    return { matches: sorted, queryFeatures, preprocessMs, matchMs };
  }
}

export const catalogVisualIndexService = new CatalogVisualIndexService();

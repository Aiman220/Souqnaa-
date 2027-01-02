import { prisma } from '../../../database/prisma';
import crypto from 'crypto';
import net from 'net';
import { storageService } from '../../../services/storage/storage.service';
import {
  extractVisualFeatures,
  calculateColorDistance,
  calculateHistogramSimilarity,
  calculateCosineSimilarity,
  popcount32,
  validateImageBuffer,
  DEFAULT_MAX_IMAGE_BYTES,
  VISUAL_FEATURE_VERSION,
  VisualFeatureVector,
} from './image-hasher.util';

const MAX_FEATURE_CACHE_ENTRIES = 2000;
const FEATURE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const localFeatureCache = new Map<string, { value: VisualFeatureVector; expiresAt: number }>();

/**
 * Evidence-based v3 matching thresholds calibrated from real SOUQNAA catalog
 * pairwise separation (max wrong-product combo = 0.716, max wrong-product HOG = 0.786).
 */
export const VISUAL_MATCH_THRESHOLDS = {
  exactMaxDist: 1,
  exactMaxFgColor: 28,
  exactMinHog: 0.96,
  similarMinHog: 0.84,
  similarMinCombo: 0.75,
  relatedMinCombo: 0.73,
  relatedMinHog: 0.79,
  relatedMaxStructDist: 26,
  structMatchMaxDist: 18,
  minFgRatioForColor: 0.04,
} as const;

function getCachedFeature(cacheKey: string): VisualFeatureVector | null {
  const entry = localFeatureCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    localFeatureCache.delete(cacheKey);
    return null;
  }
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
  // Pre-parsed typed arrays for ultra-fast linear scan
  dHashHi: number;
  dHashLo: number;
  dHashFlipHi: number;
  dHashFlipLo: number;
  centerHi: number;
  centerLo: number;
  centerFlipHi: number;
  centerFlipLo: number;
  aHashHi: number;
  aHashLo: number;
  dHash256Words: Uint32Array;
  colorHistArr?: Float32Array;
  grayHistArr?: Float32Array;
  hogArr?: Float32Array;
  hogFlipArr?: Float32Array;
  hogCenterArr?: Float32Array;
}

export interface VisualMatchResult {
  productId: string;
  score: number;
  distance: number;
  matchedImageUrl: string;
  isExactMatch: boolean;
  matchType: 'EXACT' | 'SIMILAR' | 'RELATED';
  method?: string;
}

export interface CandidateDiagnostic {
  productId: string;
  score: number;
  combo: number;
  hogSim: number;
  hsvSim: number;
  grayHistSim: number;
  dFull: number;
  dCenter: number;
  dA: number;
  fgColorDist: number;
  accepted: boolean;
  matchType: 'EXACT' | 'SIMILAR' | 'RELATED' | 'REJECTED';
  rejectReason?: string;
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
  const [dHashFlipHi, dHashFlipLo] = parseHexWordPair(features.dHashFlip || features.dHash);
  const [centerHi, centerLo] = parseHexWordPair(features.centerDHash || features.dHash);
  const [centerFlipHi, centerFlipLo] = parseHexWordPair(features.centerDHashFlip || features.centerDHash || features.dHash);
  const [aHashHi, aHashLo] = parseHexWordPair(features.aHash);
  const dHash256Words = parseHexWords8(features.dHash256);

  return {
    productId,
    imageUrl,
    features,
    dHashHi,
    dHashLo,
    dHashFlipHi,
    dHashFlipLo,
    centerHi,
    centerLo,
    centerFlipHi,
    centerFlipLo,
    aHashHi,
    aHashLo,
    dHash256Words,
    colorHistArr: features.colorHist?.length === 18 ? Float32Array.from(features.colorHist) : undefined,
    grayHistArr: features.grayHist?.length === 8 ? Float32Array.from(features.grayHist) : undefined,
    hogArr: features.hog?.length === 128 ? Float32Array.from(features.hog) : undefined,
    hogFlipArr: features.hogFlip?.length === 128 ? Float32Array.from(features.hogFlip) : undefined,
    hogCenterArr: features.hogCenter?.length === 128 ? Float32Array.from(features.hogCenter) : undefined,
  };
}

/**
 * Indexes real eligible product images (ProductImage + unique ProductVariant images)
 * from Cloudflare R2 storage & catalog URLs, supporting exact SHA-256 matches,
 * aspect-preserving perceptual hashes (including mirror invariance), adaptive-foreground
 * HSV/luminance histograms, and L2-normalized HOG edge-orientation similarity.
 */
export class CatalogVisualIndexService {
  private index: ProductVisualIndexEntry[] = [];
  private sha256Map = new Map<string, ProductVisualIndexEntry[]>();
  private lastIndexedAt = 0;
  private isIndexing = false;
  private indexingPromise: Promise<void> | null = null;
  private errorCount = 0;
  private lastError: string | null = null;
  private readonly CACHE_TTL_MS = 15 * 60 * 1000;

  getIndexVersion(): number {
    return this.lastIndexedAt;
  }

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
      if (bucket) bucket.push(entry);
      else map.set(sha, [entry]);
    }
    this.sha256Map = map;
  }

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
      if (cleaned && !cleaned.includes('..')) return cleaned;
    }

    if (
      trimmed.startsWith('products/') ||
      trimmed.startsWith('uploads/products/') ||
      trimmed.startsWith('sogana/products/')
    ) {
      const cleaned = storageService.cleanKey(trimmed);
      if (cleaned && !cleaned.includes('..')) return cleaned;
    }

    if (trimmed.includes('/products/') && !trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      const match = trimmed.match(/products\/([^?#]+)/);
      if (match) return storageService.cleanKey(`products/${match[1]}`);
    }

    return null;
  }

  private async fetchImageBuffer(url: string): Promise<Buffer | null> {
    try {
      const storageKey = this.resolveStorageKey(url);
      if (storageKey) {
        try {
          const { buffer } = await storageService.getFileBuffer(storageKey);
          if (buffer && buffer.length > 0 && buffer.length <= DEFAULT_MAX_IMAGE_BYTES) {
            return buffer;
          }
        } catch {
          // Fall through to HTTP fetch if public URL is reachable
        }
      }

      if (url.startsWith('http://') || url.startsWith('https://')) {
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          return null;
        }
        if (isBlockedExternalHost(parsed.hostname)) return null;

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
      // Individual fetch failures are non-fatal
    }
    return null;
  }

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
        console.log('[VisualIndex] Refreshing v3 visual index (ProductImage + Variant images)...');
        const eligibilityWhere = {
          isActive: true,
          isSuspended: false,
          store: { isActive: true },
          category: { isActive: true },
        };

        const [productImages, variantImages] = await Promise.all([
          prisma.productImage.findMany({
            where: { product: eligibilityWhere },
            select: { productId: true, url: true },
          }),
          prisma.productVariant.findMany({
            where: {
              image: { not: null },
              product: eligibilityWhere,
            },
            select: { productId: true, image: true },
          }),
        ]);

        // Deduplicate (productId, url) pairs
        const seen = new Set<string>();
        const allImages: Array<{ productId: string; url: string }> = [];
        for (const img of productImages) {
          if (!img.url) continue;
          const k = `${img.productId}::${img.url}`;
          if (seen.has(k)) continue;
          seen.add(k);
          allImages.push({ productId: img.productId, url: img.url });
        }
        for (const vi of variantImages) {
          if (!vi.image) continue;
          const k = `${vi.productId}::${vi.image}`;
          if (seen.has(k)) continue;
          seen.add(k);
          allImages.push({ productId: vi.productId, url: vi.image });
        }

        const newIndex: ProductVisualIndexEntry[] = [];
        const batchSize = 8;

        for (let i = 0; i < allImages.length; i += batchSize) {
          const batch = allImages.slice(i, i + batchSize);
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
          `[VisualIndex] Indexed v${VISUAL_FEATURE_VERSION}: ${newIndex.length} images (${new Set(newIndex.map(e => e.productId)).size} products).`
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
          variants: { where: { image: { not: null } }, select: { image: true } },
        },
      });

      this.index = this.index.filter(e => e.productId !== productId);

      if (product) {
        const urls = new Set<string>();
        for (const img of product.images) if (img.url) urls.add(img.url);
        for (const v of product.variants) if (v.image) urls.add(v.image);

        for (const url of urls) {
          try {
            const buffer = await this.fetchImageBuffer(url);
            if (!buffer || buffer.length === 0) continue;
            const features = await extractVisualFeatures(buffer);
            this.index.push(buildIndexEntry(product.id, url, features));
            const urlHash = `${VISUAL_FEATURE_VERSION}:${crypto
              .createHash('sha256')
              .update(url)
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

  removeProduct(productId: string): void {
    const before = this.index.length;
    this.index = this.index.filter(e => e.productId !== productId);
    if (this.index.length !== before) {
      this.rebuildSha256Map();
      this.lastIndexedAt = Date.now();
    }
  }

  async findVisuallySimilarProducts(
    queryBuffer: Buffer,
    options?: {
      categoryId?: string;
      limit?: number;
      signal?: AbortSignal;
      skipEnsureIndex?: boolean;
      collectDiagnostics?: boolean;
    }
  ): Promise<{
    matches: VisualMatchResult[];
    queryFeatures: VisualFeatureVector;
    preprocessMs: number;
    matchMs: number;
    topDiagnostics?: CandidateDiagnostic[];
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
    const collectDiag = Boolean(options?.collectDiagnostics);
    const scoredProducts = new Map<string, VisualMatchResult>();
    const diagByProduct = collectDiag ? new Map<string, CandidateDiagnostic>() : null;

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
            method: 'SHA256_EXACT',
          });
          diagByProduct?.set(entry.productId, {
            productId: entry.productId,
            score: 15000,
            combo: 1,
            hogSim: 1,
            hsvSim: 1,
            grayHistSim: 1,
            dFull: 0,
            dCenter: 0,
            dA: 0,
            fgColorDist: 0,
            accepted: true,
            matchType: 'EXACT',
          });
        }
      }
    }

    // Pre-parse query descriptors once
    const [qDHashHi, qDHashLo] = parseHexWordPair(queryFeatures.dHash);
    const [qCenterHi, qCenterLo] = parseHexWordPair(queryFeatures.centerDHash || queryFeatures.dHash);
    const [qAHashHi, qAHashLo] = parseHexWordPair(queryFeatures.aHash);
    const qDHash256Words = parseHexWords8(queryFeatures.dHash256);
    const qHsv = queryFeatures.colorHist?.length === 18 ? Float32Array.from(queryFeatures.colorHist) : undefined;
    const qGrayH = queryFeatures.grayHist?.length === 8 ? Float32Array.from(queryFeatures.grayHist) : undefined;
    const qHog = queryFeatures.hog?.length === 128 ? Float32Array.from(queryFeatures.hog) : undefined;
    const qHogCenter = queryFeatures.hogCenter?.length === 128 ? Float32Array.from(queryFeatures.hogCenter) : undefined;
    const isSolidQuery = queryFeatures.fgRatio < VISUAL_MATCH_THRESHOLDS.minFgRatioForColor && (!qHog || qHog.every(v => v === 0));

    for (let i = 0; i < this.index.length; i++) {
      const entry = this.index[i];
      const existingExact = scoredProducts.get(entry.productId);
      if (existingExact && existingExact.score >= 15000) continue;

      // 1. Mirror-invariant 64-bit structural Hamming distances (0..64)
      const dFullRaw =
        popcount32((qDHashHi ^ entry.dHashHi) >>> 0) + popcount32((qDHashLo ^ entry.dHashLo) >>> 0);
      const dFullFlip =
        popcount32((qDHashHi ^ entry.dHashFlipHi) >>> 0) + popcount32((qDHashLo ^ entry.dHashFlipLo) >>> 0);
      const dFull = dFullRaw < dFullFlip ? dFullRaw : dFullFlip;

      const dCenterRaw =
        popcount32((qCenterHi ^ entry.centerHi) >>> 0) + popcount32((qCenterLo ^ entry.centerLo) >>> 0);
      const dCenterFlip =
        popcount32((qCenterHi ^ entry.centerFlipHi) >>> 0) + popcount32((qCenterLo ^ entry.centerFlipLo) >>> 0);
      const dCenter = dCenterRaw < dCenterFlip ? dCenterRaw : dCenterFlip;

      const bestStructDist = dFull < dCenter ? dFull : dCenter;

      const dA =
        popcount32((qAHashHi ^ entry.aHashHi) >>> 0) + popcount32((qAHashLo ^ entry.aHashLo) >>> 0);

      // 2. Shape/edge similarity (unsigned HOG — lighting & background resilient)
      let hogSim = 0;
      if (qHog && entry.hogArr) {
        const sOrig = calculateCosineSimilarity(qHog, entry.hogArr);
        const sFlip = entry.hogFlipArr ? calculateCosineSimilarity(qHog, entry.hogFlipArr) : 0;
        const sCenter =
          qHogCenter && entry.hogCenterArr ? calculateCosineSimilarity(qHogCenter, entry.hogCenterArr) : 0;
        hogSim = Math.max(sOrig, sFlip, sCenter);
      }

      // 3. Adaptive-foreground HSV & luminance histogram similarities
      const hsvSim = qHsv && entry.colorHistArr ? calculateHistogramSimilarity(qHsv, entry.colorHistArr) : 0;
      const grayHistSim = qGrayH && entry.grayHistArr ? calculateHistogramSimilarity(qGrayH, entry.grayHistArr) : 0;
      const combo = hogSim * 0.55 + hsvSim * 0.25 + grayHistSim * 0.20;

      const fgColorDist = calculateColorDistance(
        { avgR: queryFeatures.fgAvgR, avgG: queryFeatures.fgAvgG, avgB: queryFeatures.fgAvgB },
        { avgR: entry.features.fgAvgR, avgG: entry.features.fgAvgG, avgB: entry.features.fgAvgB }
      );
      const fullColorDist = calculateColorDistance(
        { avgR: queryFeatures.avgR, avgG: queryFeatures.avgG, avgB: queryFeatures.avgB },
        { avgR: entry.features.avgR, avgG: entry.features.avgG, avgB: entry.features.avgB }
      );

      // Solid/featureless image guard: avoid false positives on blank frames or flat color walls
      if (isSolidQuery || (entry.features.fgRatio < VISUAL_MATCH_THRESHOLDS.minFgRatioForColor && hogSim < 0.1)) {
        if (diagByProduct && !diagByProduct.has(entry.productId)) {
          diagByProduct.set(entry.productId, {
            productId: entry.productId,
            score: 0,
            combo: Number(combo.toFixed(3)),
            hogSim: Number(hogSim.toFixed(3)),
            hsvSim: Number(hsvSim.toFixed(3)),
            grayHistSim: Number(grayHistSim.toFixed(3)),
            dFull,
            dCenter,
            dA,
            fgColorDist: Number(fgColorDist.toFixed(1)),
            accepted: false,
            matchType: 'REJECTED',
            rejectReason: 'SOLID_OR_FEATURELESS_IMAGE',
          });
        }
        continue;
      }

      // 4. Evidence-based classification (calibrated from real catalog pairwise separation)
      let score = 0;
      let isExact = false;
      let matchType: 'EXACT' | 'SIMILAR' | 'RELATED' = 'RELATED';
      let method = 'MULTI_SIGNAL_V3';
      let accepted = false;
      let rejectReason: string | undefined;

      if (
        dFullRaw === 0 &&
        fullColorDist < 22 &&
        hogSim >= VISUAL_MATCH_THRESHOLDS.exactMinHog
      ) {
        score = 12000 + Math.round(combo * 1500);
        isExact = true;
        matchType = 'EXACT';
        method = 'PERCEPTUAL_EXACT';
        accepted = true;
      } else if (
        bestStructDist <= VISUAL_MATCH_THRESHOLDS.exactMaxDist &&
        fgColorDist < VISUAL_MATCH_THRESHOLDS.exactMaxFgColor &&
        hogSim >= VISUAL_MATCH_THRESHOLDS.exactMinHog
      ) {
        score = 9500 + Math.round(combo * 1500);
        isExact = true;
        matchType = 'EXACT';
        method = 'PERCEPTUAL_NEAR_EXACT';
        accepted = true;
      } else if (
        hogSim >= VISUAL_MATCH_THRESHOLDS.similarMinHog &&
        combo >= VISUAL_MATCH_THRESHOLDS.similarMinCombo
      ) {
        // Strong shape + color match (handles different background, lighting, 3:4 portrait framing, rotation, flip, zoom!)
        score = 5000 + Math.round(combo * 3000) + Math.round(hogSim * 1000);
        isExact = false;
        matchType = 'SIMILAR';
        method = 'HOG_ADAPTIVE_FG_SIMILAR';
        accepted = true;
      } else if (hogSim >= 0.88 && bestStructDist <= VISUAL_MATCH_THRESHOLDS.structMatchMaxDist) {
        // Strong shape/edge geometry match across drastically swapped backgrounds
        score = 4600 + Math.round(hogSim * 2200) + Math.round(combo * 1200);
        isExact = false;
        matchType = 'SIMILAR';
        method = 'HIGH_HOG_STRUCT_SIMILAR';
        accepted = true;
      } else if (bestStructDist <= 10 && (fgColorDist < 85 || hogSim >= 0.72)) {
        // Strong structural gradient match (e.g., heavily darkened/warm re-lit photo)
        score = 3500 + (10 - bestStructDist) * 200 + Math.round(hogSim * 1500);
        isExact = false;
        matchType = 'SIMILAR';
        method = 'STRUCTURAL_SIMILAR';
        accepted = true;
      } else if (
        combo >= VISUAL_MATCH_THRESHOLDS.relatedMinCombo &&
        hogSim >= VISUAL_MATCH_THRESHOLDS.relatedMinHog &&
        bestStructDist <= VISUAL_MATCH_THRESHOLDS.relatedMaxStructDist
      ) {
        score = 1800 + Math.round(combo * 1500);
        isExact = false;
        matchType = 'RELATED';
        method = 'MULTI_SIGNAL_RELATED';
        accepted = true;
      } else if (
        bestStructDist <= VISUAL_MATCH_THRESHOLDS.structMatchMaxDist &&
        hogSim >= 0.65 &&
        (fgColorDist < 100 || hsvSim >= 0.55)
      ) {
        score = 1200 + (VISUAL_MATCH_THRESHOLDS.structMatchMaxDist - bestStructDist) * 80 + Math.round(hogSim * 600);
        isExact = false;
        matchType = 'RELATED';
        method = 'STRUCTURAL_RELATED';
        accepted = true;
      } else {
        rejectReason =
          hogSim < VISUAL_MATCH_THRESHOLDS.relatedMinHog && bestStructDist > VISUAL_MATCH_THRESHOLDS.structMatchMaxDist
            ? `LOW_SHAPE_AND_STRUCT(hog=${hogSim.toFixed(2)},dBest=${bestStructDist})`
            : `BELOW_COMBO_THRESHOLD(combo=${combo.toFixed(2)},hog=${hogSim.toFixed(2)},dBest=${bestStructDist})`;
      }

      if (accepted) {
        // Tie-break bonus from 256-bit dHash & aHash & dominant color
        if (dFullRaw <= 18) {
          let dist256 = 0;
          for (let w = 0; w < 8; w++) {
            dist256 += popcount32((qDHash256Words[w] ^ entry.dHash256Words[w]) >>> 0);
          }
          const normDist256 = dist256 >> 2;
          if (normDist256 <= 12) score += (12 - normDist256) * 60;
        }
        if (dA <= 16) score += (16 - dA) * 20;
        if (
          queryFeatures.dominantColor !== 'other' &&
          queryFeatures.dominantColor === entry.features.dominantColor
        ) {
          score += 150;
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
            method,
          });
        }
      }

      if (diagByProduct) {
        const prev = diagByProduct.get(entry.productId);
        if (!prev || score > prev.score || (!prev.accepted && combo > prev.combo)) {
          diagByProduct.set(entry.productId, {
            productId: entry.productId,
            score,
            combo: Number(combo.toFixed(3)),
            hogSim: Number(hogSim.toFixed(3)),
            hsvSim: Number(hsvSim.toFixed(3)),
            grayHistSim: Number(grayHistSim.toFixed(3)),
            dFull,
            dCenter,
            dA,
            fgColorDist: Number(fgColorDist.toFixed(1)),
            accepted,
            matchType: accepted ? matchType : 'REJECTED',
            rejectReason,
          });
        }
      }
    }

    const sorted = Array.from(scoredProducts.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    const topDiagnostics = diagByProduct
      ? Array.from(diagByProduct.values())
          .sort((a, b) => (b.score - a.score) || (b.combo - a.combo))
          .slice(0, 10)
      : undefined;

    const matchMs = Math.round((performance.now() - tMatchStart) * 10) / 10;
    return { matches: sorted, queryFeatures, preprocessMs, matchMs, topDiagnostics };
  }
}

export const catalogVisualIndexService = new CatalogVisualIndexService();

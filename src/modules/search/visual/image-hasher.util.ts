import sharp from 'sharp';
import crypto from 'crypto';

export const VISUAL_FEATURE_VERSION = 2;
export const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB
export const MAX_IMAGE_DIMENSION = 8192;
export const MAX_IMAGE_PIXELS = 50 * 1024 * 1024; // 50MP decompression bomb limit

export interface VisualFeatureVector {
  version?: number;
  sha256?: string; // Exact binary SHA-256 fingerprint for O(1) exact matches
  dHash: string; // 64-bit hex hash of 8x8 horizontal gradient
  dHash256?: string; // 256-bit hex hash of 16x16 horizontal gradient
  centerDHash?: string; // 64-bit dHash of central 70% crop (framing/background robustness)
  aHash?: string; // 64-bit average hash (brightness/contrast robustness)
  colorHist?: number[]; // 27-bin normalized foreground RGB histogram (angle/rotation robustness)
  avgR: number;
  avgG: number;
  avgB: number;
  brightness: number; // 0-255
  dominantColor: string;
  aspectRatio: number;
  // Foreground object stats (excluding white/transparent background)
  fgAvgR: number;
  fgAvgG: number;
  fgAvgB: number;
  fgBrightness: number;
  fgRatio: number; // percentage of image occupied by object
}

export interface ImageValidationResult {
  isValid: boolean;
  format?: 'jpeg' | 'png' | 'webp';
  mimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
  width?: number;
  height?: number;
  error?: string;
  errorCode?: string;
}

/**
 * Validates actual image buffer content using magic numbers (header signatures)
 * to prevent MIME spoofing, malformed files, or oversized payloads.
 */
export function validateImageBuffer(
  buffer: Buffer,
  maxBytes: number = DEFAULT_MAX_IMAGE_BYTES
): ImageValidationResult {
  if (!buffer || buffer.length === 0) {
    return {
      isValid: false,
      error: 'Empty image buffer received',
      errorCode: 'EMPTY_IMAGE',
    };
  }

  if (buffer.length > maxBytes) {
    return {
      isValid: false,
      error: `Image size exceeds maximum limit of ${Math.round(maxBytes / (1024 * 1024))}MB`,
      errorCode: 'IMAGE_TOO_LARGE',
    };
  }

  // JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { isValid: true, format: 'jpeg', mimeType: 'image/jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { isValid: true, format: 'png', mimeType: 'image/png' };
  }

  // WebP: 52 49 46 46 ... 57 45 42 50 ("RIFF" ... "WEBP")
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { isValid: true, format: 'webp', mimeType: 'image/webp' };
  }

  return {
    isValid: false,
    error: 'Unsupported or corrupted image format. Please upload JPEG, PNG, or WebP.',
    errorCode: 'UNSUPPORTED_IMAGE_FORMAT',
  };
}

/**
 * Deeply validates image magic bytes AND decodes header metadata with Sharp
 * to enforce dimension bounds, pixel limits (anti-decompression bomb), and readability.
 */
export async function validateAndInspectImageBuffer(
  buffer: Buffer,
  maxBytes: number = DEFAULT_MAX_IMAGE_BYTES
): Promise<ImageValidationResult> {
  const sig = validateImageBuffer(buffer, maxBytes);
  if (!sig.isValid) return sig;

  try {
    const metadata = await sharp(buffer, {
      failOn: 'truncated',
      limitInputPixels: MAX_IMAGE_PIXELS,
    }).metadata();

    const width = metadata.width || 0;
    const height = metadata.height || 0;
    const fmt = (metadata.format || '').toLowerCase();

    if (width <= 0 || height <= 0) {
      return {
        isValid: false,
        error: 'Image has invalid dimensions or could not be decoded.',
        errorCode: 'INVALID_IMAGE_DIMENSIONS',
      };
    }

    if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
      return {
        isValid: false,
        error: `Image dimensions exceed the maximum allowed limit (${MAX_IMAGE_DIMENSION}x${MAX_IMAGE_DIMENSION}).`,
        errorCode: 'IMAGE_DIMENSIONS_EXCEEDED',
      };
    }

    if (fmt !== 'jpeg' && fmt !== 'png' && fmt !== 'webp') {
      return {
        isValid: false,
        error: 'Unsupported image encoding. Please upload JPEG, PNG, or WebP.',
        errorCode: 'UNSUPPORTED_IMAGE_FORMAT',
      };
    }

    // Account for EXIF orientation tags 5..8 swapping display width/height
    const rotated = Boolean(metadata.orientation && metadata.orientation >= 5 && metadata.orientation <= 8);
    return {
      isValid: true,
      format: fmt,
      mimeType: fmt === 'jpeg' ? 'image/jpeg' : fmt === 'png' ? 'image/png' : 'image/webp',
      width: rotated ? height : width,
      height: rotated ? width : height,
    };
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('pixel limit')) {
      return {
        isValid: false,
        error: 'Image resolution exceeds maximum safe limit.',
        errorCode: 'IMAGE_DIMENSIONS_EXCEEDED',
      };
    }
    return {
      isValid: false,
      error: 'Corrupted or unreadable image file. Please choose another photo.',
      errorCode: 'IMAGE_DECODE_FAILED',
    };
  }
}

/**
 * Downsamples an RGB buffer of size (srcW x srcH) to a grayscale grid (dstW x dstH)
 * using fast integer box averaging, optionally within a fractional sub-rectangle.
 */
function downsampleToGray(
  rgb: Buffer,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  cropStartX = 0,
  cropStartY = 0,
  cropW = srcW,
  cropH = srcH
): Uint8Array {
  const out = new Uint8Array(dstW * dstH);
  for (let gy = 0; gy < dstH; gy++) {
    const y0 = cropStartY + Math.floor((gy * cropH) / dstH);
    const y1 = Math.max(y0 + 1, Math.min(srcH, cropStartY + Math.floor(((gy + 1) * cropH) / dstH)));
    for (let gx = 0; gx < dstW; gx++) {
      const x0 = cropStartX + Math.floor((gx * cropW) / dstW);
      const x1 = Math.max(x0 + 1, Math.min(srcW, cropStartX + Math.floor(((gx + 1) * cropW) / dstW)));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * srcW * 3;
        for (let x = x0; x < x1; x++) {
          const idx = rowOff + x * 3;
          sum += (rgb[idx] * 299 + rgb[idx + 1] * 587 + rgb[idx + 2] * 114) / 1000;
          count++;
        }
      }
      out[gy * dstW + gx] = count > 0 ? Math.round(sum / count) : 0;
    }
  }
  return out;
}

function computeDHashFromGray(gray: Uint8Array, w: number, h: number): string {
  const cols = w - 1;
  const rows = h;
  const totalBits = cols * rows;
  const parts = totalBits / 64;
  let hex = '';
  for (let p = 0; p < parts; p++) {
    let hi = 0;
    let lo = 0;
    const base = p * 64;
    for (let b = 0; b < 64; b++) {
      const bitIdx = base + b;
      const row = Math.floor(bitIdx / cols);
      const col = bitIdx % cols;
      const isSet = gray[row * w + col] < gray[row * w + col + 1] ? 1 : 0;
      if (b < 32) {
        hi = ((hi << 1) | isSet) >>> 0;
      } else {
        lo = ((lo << 1) | isSet) >>> 0;
      }
    }
    hex += hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
  }
  return hex;
}

function computeAHashFromGray8x8(gray: Uint8Array): string {
  let sum = 0;
  for (let i = 0; i < 64; i++) sum += gray[i];
  const avg = sum / 64;
  let hi = 0;
  let lo = 0;
  for (let b = 0; b < 64; b++) {
    const isSet = gray[b] >= avg ? 1 : 0;
    if (b < 32) {
      hi = ((hi << 1) | isSet) >>> 0;
    } else {
      lo = ((lo << 1) | isSet) >>> 0;
    }
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}

/**
 * Extracts multi-signal visual features from an image buffer using a SINGLE Sharp decode pass:
 * - Validates file magic bytes
 * - Auto-orients image based on EXIF tag and strips all metadata
 * - Normalizes alpha transparency onto a pure white background
 * - Computes 64-bit dHash, 256-bit dHash, central-crop 64-bit dHash, 64-bit aHash
 * - Computes 27-bin normalized foreground RGB histogram (rotation/angle invariant)
 * - Computes foreground object color segmentation & dominant color
 * - Computes SHA-256 fingerprint for instant exact-match detection
 */
export async function extractVisualFeatures(
  buffer: Buffer,
  options?: { strict?: boolean }
): Promise<VisualFeatureVector> {
  const strict = options?.strict ?? false;
  const validation = validateImageBuffer(buffer);
  if (!validation.isValid) {
    throw new Error(validation.error || 'Invalid image buffer');
  }

  const sampleSize = 96;

  try {
    // Single decode pass: extracts rotated, flattened 96x96 raw RGB buffer + original metadata
    const pipeline = sharp(buffer, {
      failOn: strict ? 'truncated' : 'none',
      limitInputPixels: MAX_IMAGE_PIXELS,
    });

    const metadata = await pipeline.metadata();
    const rawW = metadata.width || 0;
    const rawH = metadata.height || 0;
    if (strict && (rawW <= 0 || rawH <= 0)) {
      throw new Error('Image has invalid dimensions or could not be decoded.');
    }
    if (rawW > MAX_IMAGE_DIMENSION || rawH > MAX_IMAGE_DIMENSION || rawW * rawH > MAX_IMAGE_PIXELS) {
      throw new Error(`Image dimensions exceed maximum limit (${MAX_IMAGE_DIMENSION}x${MAX_IMAGE_DIMENSION}).`);
    }

    const rotated = Boolean(metadata.orientation && metadata.orientation >= 5 && metadata.orientation <= 8);
    const displayW = rotated ? rawH || 100 : rawW || 100;
    const displayH = rotated ? rawW || 100 : rawH || 100;
    const aspectRatio = displayW / Math.max(displayH, 1);

    const rawRgb = await pipeline
      .rotate()
      .resize(sampleSize, sampleSize, { fit: 'fill', fastShrinkOnLoad: true })
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .removeAlpha()
      .raw()
      .toBuffer();

    // 1. Multi-scale grayscale descriptors directly from the single decoded 96x96 buffer
    const gray9x8 = downsampleToGray(rawRgb, sampleSize, sampleSize, 9, 8);
    const dHash = computeDHashFromGray(gray9x8, 9, 8);

    const gray17x16 = downsampleToGray(rawRgb, sampleSize, sampleSize, 17, 16);
    const dHash256 = computeDHashFromGray(gray17x16, 17, 16);

    // Central 70% crop dHash — matches same product even when margins/background differ
    const margin = Math.floor(sampleSize * 0.15);
    const cropSize = sampleSize - margin * 2;
    const centerGray9x8 = downsampleToGray(
      rawRgb,
      sampleSize,
      sampleSize,
      9,
      8,
      margin,
      margin,
      cropSize,
      cropSize
    );
    const centerDHash = computeDHashFromGray(centerGray9x8, 9, 8);

    const gray8x8 = downsampleToGray(rawRgb, sampleSize, sampleSize, 8, 8);
    const aHash = computeAHashFromGray8x8(gray8x8);

    // 2. Single-pass color statistics, foreground segmentation & 27-bin RGB histogram (3x3x3)
    const totalPixels = sampleSize * sampleSize;
    const histCounts = new Float32Array(27);
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let fgCount = 0;
    let fgSumR = 0;
    let fgSumG = 0;
    let fgSumB = 0;

    for (let i = 0; i < totalPixels; i++) {
      const idx = i * 3;
      const r = rawRgb[idx];
      const g = rawRgb[idx + 1];
      const b = rawRgb[idx + 2];

      sumR += r;
      sumG += g;
      sumB += b;

      // Exclude near-white studio background pixels (R, G, B all >= 242)
      if (r < 242 || g < 242 || b < 242) {
        fgCount++;
        fgSumR += r;
        fgSumG += g;
        fgSumB += b;

        const rBin = r < 85 ? 0 : r < 170 ? 1 : 2;
        const gBin = g < 85 ? 0 : g < 170 ? 1 : 2;
        const bBin = b < 85 ? 0 : b < 170 ? 1 : 2;
        histCounts[rBin * 9 + gBin * 3 + bBin] += 1;
      }
    }

    // If image is nearly all white, build histogram over all pixels instead
    const histNorm = fgCount >= 32 ? fgCount : totalPixels;
    if (fgCount < 32) {
      histCounts.fill(0);
      for (let i = 0; i < totalPixels; i++) {
        const idx = i * 3;
        const rBin = rawRgb[idx] < 85 ? 0 : rawRgb[idx] < 170 ? 1 : 2;
        const gBin = rawRgb[idx + 1] < 85 ? 0 : rawRgb[idx + 1] < 170 ? 1 : 2;
        const bBin = rawRgb[idx + 2] < 85 ? 0 : rawRgb[idx + 2] < 170 ? 1 : 2;
        histCounts[rBin * 9 + gBin * 3 + bBin] += 1;
      }
    }

    const colorHist: number[] = new Array(27);
    for (let i = 0; i < 27; i++) {
      colorHist[i] = Math.round((histCounts[i] / histNorm) * 10000) / 10000;
    }

    const avgR = Math.round(sumR / totalPixels);
    const avgG = Math.round(sumG / totalPixels);
    const avgB = Math.round(sumB / totalPixels);
    const brightness = Math.round((avgR * 299 + avgG * 587 + avgB * 114) / 1000);

    const fgRatio = fgCount / totalPixels;
    const fgAvgR = fgCount > 0 ? Math.round(fgSumR / fgCount) : avgR;
    const fgAvgG = fgCount > 0 ? Math.round(fgSumG / fgCount) : avgG;
    const fgAvgB = fgCount > 0 ? Math.round(fgSumB / fgCount) : avgB;
    const fgBrightness = Math.round((fgAvgR * 299 + fgAvgG * 587 + fgAvgB * 114) / 1000);

    // 3. Dominant color category
    const targetR = fgRatio > 0.05 ? fgAvgR : avgR;
    const targetG = fgRatio > 0.05 ? fgAvgG : avgG;
    const targetB = fgRatio > 0.05 ? fgAvgB : avgB;
    const targetBrightness = fgRatio > 0.05 ? fgBrightness : brightness;

    let dominantColor = 'other';
    if (targetBrightness < 65) {
      dominantColor = 'black_dark';
    } else if (targetBrightness > 210 && fgRatio <= 0.1) {
      dominantColor = 'white_light';
    } else if (targetR > 130 && targetG > 100 && targetB < 85) {
      dominantColor = 'gold_yellow';
    } else if (targetB > targetR + 20 && targetB > targetG + 20) {
      dominantColor = 'blue';
    } else if (targetG > targetR + 20 && targetG > targetB + 20) {
      dominantColor = 'green';
    } else if (targetR > targetG + 30 && targetR > targetB + 30) {
      dominantColor = 'red';
    } else if (targetR > 90 && targetG > 55 && targetB < 50) {
      dominantColor = 'brown';
    } else {
      dominantColor = 'neutral';
    }

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

    return {
      version: VISUAL_FEATURE_VERSION,
      sha256,
      dHash,
      dHash256,
      centerDHash,
      aHash,
      colorHist,
      avgR,
      avgG,
      avgB,
      brightness,
      dominantColor,
      aspectRatio,
      fgAvgR,
      fgAvgG,
      fgAvgB,
      fgBrightness,
      fgRatio,
    };
  } catch (err: any) {
    // Never silently return an all-zero dummy vector — throw so callers reject corrupt query images
    // and skip corrupt catalog images instead of poisoning the visual index.
    throw new Error(err?.message || 'Failed to decode image for visual feature extraction');
  }
}

/**
 * Fast 32-bit integer popcount (number of set bits).
 * Runs directly in CPU registers without BigInt heap overhead.
 */
export function popcount32(x: number): number {
  x = (x | 0) - (((x | 0) >>> 1) & 0x55555555);
  x = ((x & 0x33333333) + ((x >>> 2) & 0x33333333)) | 0;
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/**
 * Calculates the Hamming distance between two 64-bit hex hashes.
 * Lower distance means higher visual similarity (0 = identical).
 */
export function calculateHammingDistance(hash1: string, hash2: string): number {
  if (!hash1 || !hash2) return 64;
  if (hash1 === hash2) return 0;

  try {
    const h1 = hash1.padStart(16, '0');
    const h2 = hash2.padStart(16, '0');

    const high1 = parseInt(h1.substring(0, 8), 16) | 0;
    const low1 = parseInt(h1.substring(8, 16), 16) | 0;
    const high2 = parseInt(h2.substring(0, 8), 16) | 0;
    const low2 = parseInt(h2.substring(8, 16), 16) | 0;

    return popcount32((high1 ^ high2) >>> 0) + popcount32((low1 ^ low2) >>> 0);
  } catch {
    return 64;
  }
}

/**
 * Calculates Hamming distance for arbitrary length hex hashes (e.g. 256-bit).
 * Processes 32-bit (8-hex-character) slices with native bitwise popcount.
 */
export function calculateHammingDistanceHex(hash1: string, hash2: string): number {
  if (!hash1 || !hash2) return 256;
  if (hash1 === hash2) return 0;

  try {
    const len = Math.min(hash1.length, hash2.length);
    let dist = 0;
    for (let i = 0; i < len; i += 8) {
      const v1 = parseInt(hash1.substring(i, i + 8), 16) | 0;
      const v2 = parseInt(hash2.substring(i, i + 8), 16) | 0;
      dist += popcount32((v1 ^ v2) >>> 0);
    }
    if (hash1.length !== hash2.length) {
      dist += Math.abs(hash1.length - hash2.length) * 4;
    }
    return dist;
  } catch {
    return 256;
  }
}

/**
 * Computes color distance (Euclidean in RGB space).
 * Range 0 - 441.6
 */
export function calculateColorDistance(
  c1: { avgR: number; avgG: number; avgB: number },
  c2: { avgR: number; avgG: number; avgB: number }
): number {
  const dr = c1.avgR - c2.avgR;
  const dg = c1.avgG - c2.avgG;
  const db = c1.avgB - c2.avgB;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Computes histogram intersection similarity between two normalized color histograms.
 * Range: 0 (no overlap) to 1 (identical color distribution).
 * Invariant to rotation, mirroring, and moderate shifts in framing.
 */
export function calculateHistogramSimilarity(
  h1?: ArrayLike<number>,
  h2?: ArrayLike<number>
): number {
  if (!h1 || !h2 || h1.length === 0 || h1.length !== h2.length) return 0;
  let intersection = 0;
  for (let i = 0; i < h1.length; i++) {
    intersection += h1[i] < h2[i] ? h1[i] : h2[i];
  }
  return Math.min(1, Math.max(0, intersection));
}

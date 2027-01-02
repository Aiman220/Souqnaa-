import sharp from 'sharp';
import crypto from 'crypto';

export const VISUAL_FEATURE_VERSION = 3;
export const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB
export const MAX_IMAGE_DIMENSION = 8192;
export const MAX_IMAGE_PIXELS = 50 * 1024 * 1024; // 50MP decompression bomb limit

export interface VisualFeatureVector {
  version?: number;
  sha256?: string; // Exact binary SHA-256 fingerprint for O(1) exact matches
  dHash: string; // 64-bit hex hash of 8x8 horizontal gradient (aspect-preserving cover crop)
  dHashFlip?: string; // 64-bit hex dHash of horizontally mirrored image (angle/flip robustness)
  dHash256?: string; // 256-bit hex hash of 16x16 horizontal gradient
  centerDHash?: string; // 64-bit dHash of central 70% crop (framing/background robustness)
  centerDHashFlip?: string; // 64-bit mirrored center dHash
  aHash?: string; // 64-bit average hash (brightness/contrast robustness)
  colorHist?: number[]; // 18-bin adaptive-foreground HSV histogram (12 hue + 3 gray bands + 3 fallback)
  grayHist?: number[]; // 8-bin adaptive-foreground luminance histogram
  hog?: number[]; // 128-dim L2-normalized 4x4x8 unsigned edge-orientation HOG descriptor
  hogFlip?: number[]; // 128-dim mirrored HOG descriptor
  hogCenter?: number[]; // 128-dim central-70% HOG descriptor (background resistant)
  avgR: number;
  avgG: number;
  avgB: number;
  brightness: number; // 0-255
  dominantColor: string;
  aspectRatio: number;
  // Adaptive corner-background foreground object stats
  fgAvgR: number;
  fgAvgG: number;
  fgAvgB: number;
  fgBrightness: number;
  fgRatio: number; // percentage of image occupied by object vs corner background
  bgAvgR?: number;
  bgAvgG?: number;
  bgAvgB?: number;
  width?: number;
  height?: number;
  format?: string;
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
 * Estimates image background RGB using the median of four 6x6 corner patches.
 * Correctly detects light-gray, off-white, dark-studio, and solid-color backdrops
 * instead of assuming backgrounds are pure white (RGB >= 242).
 */
function estimateCornerBackground(rgb: Buffer, w: number, h: number): [number, number, number] {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const patches = [
    [1, 1],
    [w - 7, 1],
    [1, h - 7],
    [w - 7, h - 7],
  ];
  for (const [px, py] of patches) {
    for (let y = py; y < py + 6; y++) {
      for (let x = px; x < px + 6; x++) {
        const idx = (y * w + x) * 3;
        rs.push(rgb[idx]);
        gs.push(rgb[idx + 1]);
        bs.push(rgb[idx + 2]);
      }
    }
  }
  const median = (arr: number[]) => {
    arr.sort((a, b) => a - b);
    return arr[arr.length >> 1];
  };
  return [median(rs), median(gs), median(bs)];
}

function toGrayFloat(rgb: Buffer, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const idx = i * 3;
    out[i] = (rgb[idx] * 299 + rgb[idx + 1] * 587 + rgb[idx + 2] * 114) / 1000;
  }
  return out;
}

function flipGrayHoriz(gray: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      out[rowOff + x] = gray[rowOff + (w - 1 - x)];
    }
  }
  return out;
}

/**
 * Downsamples a grayscale buffer (srcW x srcH) to (dstW x dstH) using fast box averaging.
 */
function downsampleGrayFloat(
  gray: Float32Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  cropStartX = 0,
  cropStartY = 0,
  cropW = srcW,
  cropH = srcH
): Float32Array {
  const out = new Float32Array(dstW * dstH);
  for (let gy = 0; gy < dstH; gy++) {
    const y0 = cropStartY + Math.floor((gy * cropH) / dstH);
    const y1 = Math.max(y0 + 1, Math.min(srcH, cropStartY + Math.floor(((gy + 1) * cropH) / dstH)));
    for (let gx = 0; gx < dstW; gx++) {
      const x0 = cropStartX + Math.floor((gx * cropW) / dstW);
      const x1 = Math.max(x0 + 1, Math.min(srcW, cropStartX + Math.floor(((gx + 1) * cropW) / dstW)));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * srcW;
        for (let x = x0; x < x1; x++) {
          sum += gray[rowOff + x];
          count++;
        }
      }
      out[gy * dstW + gx] = count > 0 ? sum / count : 0;
    }
  }
  return out;
}

function computeDHashFromGray(gray: Float32Array, w: number, h: number): string {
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

function computeAHashFromGray8x8(gray: Float32Array): string {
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
 * Computes a compact 4x4x8 = 128-dim L2-normalized unsigned Histogram of Oriented Gradients (HOG).
 * Captures product shape, contours, and edge geometry robustly across lighting,
 * white balance, and background brightness changes.
 */
function computeHogDescriptor(
  gray: Float32Array,
  w: number,
  h: number,
  cells = 4,
  bins = 8
): number[] {
  const vec = new Float32Array(cells * cells * bins);
  const cellW = w / cells;
  const cellH = h / cells;

  for (let y = 1; y < h - 1; y++) {
    const cy = Math.min(cells - 1, Math.floor(y / cellH));
    const rowOff = y * w;
    for (let x = 1; x < w - 1; x++) {
      const gx = gray[rowOff + x + 1] - gray[rowOff + x - 1];
      const gy = gray[rowOff + w + x] - gray[rowOff - w + x];
      const mag = Math.sqrt(gx * gx + gy * gy);
      if (mag < 2.0) continue; // suppress flat backdrop noise
      // Unsigned angle in [0, PI) — invariant to dark-on-light vs light-on-dark polarity
      let angle = Math.atan2(gy, gx);
      if (angle < 0) angle += Math.PI;
      if (angle >= Math.PI) angle -= Math.PI;
      const bin = Math.min(bins - 1, Math.floor((angle / Math.PI) * bins));
      const cx = Math.min(cells - 1, Math.floor(x / cellW));
      vec[(cy * cells + cx) * bins + bin] += mag;
    }
  }

  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  const out = new Array<number>(vec.length);
  if (norm > 1e-6) {
    for (let i = 0; i < vec.length; i++) {
      out[i] = Math.round((vec[i] / norm) * 10000) / 10000;
    }
  } else {
    out.fill(0);
  }
  return out;
}

/**
 * Extracts v3 multi-signal visual features from an image buffer using a SINGLE Sharp decode pass:
 * - Validates file magic bytes & metadata dimensions
 * - Auto-orients image using EXIF tag
 * - Uses aspect-preserving `fit: 'cover'` crop so portrait 3:4 camera photos are never squashed
 * - Uses adaptive corner-median background subtraction so studio gray/tinted backdrops aren't misread as foreground
 * - Computes: SHA-256, dHash (+flip), 256-bit dHash, center-crop dHash (+flip), aHash
 * - Computes: 4x4x8 L2-normalized unsigned HOG (+flip +center) for shape/edge similarity
 * - Computes: 18-bin foreground HSV color histogram + 8-bin luminance histogram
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

    // Aspect-preserving square center crop prevents distorting portrait phone photos against 1:1 catalog items
    const rawRgb = await pipeline
      .rotate()
      .resize(sampleSize, sampleSize, { fit: 'cover', position: 'centre', fastShrinkOnLoad: true })
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .removeAlpha()
      .raw()
      .toBuffer();

    const bgColor = estimateCornerBackground(rawRgb, sampleSize, sampleSize);
    const gray = toGrayFloat(rawRgb, sampleSize, sampleSize);
    const grayFlip = flipGrayHoriz(gray, sampleSize, sampleSize);

    // 1. Multi-scale perceptual hashes (+ horizontally mirrored variants)
    const gray9x8 = downsampleGrayFloat(gray, sampleSize, sampleSize, 9, 8);
    const dHash = computeDHashFromGray(gray9x8, 9, 8);

    const gray9x8Flip = downsampleGrayFloat(grayFlip, sampleSize, sampleSize, 9, 8);
    const dHashFlip = computeDHashFromGray(gray9x8Flip, 9, 8);

    const gray17x16 = downsampleGrayFloat(gray, sampleSize, sampleSize, 17, 16);
    const dHash256 = computeDHashFromGray(gray17x16, 17, 16);

    const margin = Math.floor(sampleSize * 0.15);
    const cropSize = sampleSize - margin * 2;
    const centerGray9x8 = downsampleGrayFloat(
      gray,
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

    const centerGray9x8Flip = downsampleGrayFloat(
      grayFlip,
      sampleSize,
      sampleSize,
      9,
      8,
      margin,
      margin,
      cropSize,
      cropSize
    );
    const centerDHashFlip = computeDHashFromGray(centerGray9x8Flip, 9, 8);

    const gray8x8 = downsampleGrayFloat(gray, sampleSize, sampleSize, 8, 8);
    const aHash = computeAHashFromGray8x8(gray8x8);

    // 2. Shape / edge-orientation descriptors (HOG) — background & lighting resilient
    const hog = computeHogDescriptor(gray, sampleSize, sampleSize, 4, 8);
    const hogFlip = computeHogDescriptor(grayFlip, sampleSize, sampleSize, 4, 8);
    const centerGrayBuf = new Float32Array(cropSize * cropSize);
    for (let y = 0; y < cropSize; y++) {
      const dstOff = y * cropSize;
      const srcOff = (y + margin) * sampleSize + margin;
      for (let x = 0; x < cropSize; x++) {
        centerGrayBuf[dstOff + x] = gray[srcOff + x];
      }
    }
    const hogCenter = computeHogDescriptor(centerGrayBuf, cropSize, cropSize, 4, 8);

    // 3. Adaptive corner-background foreground segmentation + HSV/luminance histograms
    const totalPixels = sampleSize * sampleSize;
    const hsvCounts = new Float32Array(18); // 0..11 hues, 12..14 dark/mid/light neutrals, 15..17 unused reserve
    const grayCounts = new Float32Array(8);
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

      const dr = r - bgColor[0];
      const dg = g - bgColor[1];
      const db = b - bgColor[2];
      const bgDistSq = dr * dr + dg * dg + db * db;

      // Pixel differs meaningfully from corner backdrop (Euclidean dist > 30)
      if (bgDistSq > 900) {
        fgCount++;
        fgSumR += r;
        fgSumG += g;
        fgSumB += b;

        const lum = (r * 299 + g * 587 + b * 114) / 1000;
        grayCounts[Math.min(7, Math.floor((lum / 256) * 8))] += 1;

        const max = r > g ? (r > b ? r : b) : g > b ? g : b;
        const min = r < g ? (r < b ? r : b) : g < b ? g : b;
        const d = max - min;
        const sat = max === 0 ? 0 : d / max;
        if (sat < 0.18) {
          hsvCounts[lum < 85 ? 12 : lum < 170 ? 13 : 14] += 1;
        } else {
          let h = 0;
          if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
          else if (max === g) h = ((b - r) / d + 2) / 6;
          else h = ((r - g) / d + 4) / 6;
          hsvCounts[Math.min(11, Math.floor(h * 12))] += 1;
        }
      }
    }

    const fgRatio = fgCount / totalPixels;
    const colorHist: number[] = new Array(18).fill(0);
    const grayHist: number[] = new Array(8).fill(0);
    if (fgCount > 0) {
      for (let i = 0; i < 18; i++) colorHist[i] = Math.round((hsvCounts[i] / fgCount) * 10000) / 10000;
      for (let i = 0; i < 8; i++) grayHist[i] = Math.round((grayCounts[i] / fgCount) * 10000) / 10000;
    }

    const avgR = Math.round(sumR / totalPixels);
    const avgG = Math.round(sumG / totalPixels);
    const avgB = Math.round(sumB / totalPixels);
    const brightness = Math.round((avgR * 299 + avgG * 587 + avgB * 114) / 1000);

    const fgAvgR = fgCount > 0 ? Math.round(fgSumR / fgCount) : avgR;
    const fgAvgG = fgCount > 0 ? Math.round(fgSumG / fgCount) : avgG;
    const fgAvgB = fgCount > 0 ? Math.round(fgSumB / fgCount) : avgB;
    const fgBrightness = Math.round((fgAvgR * 299 + fgAvgG * 587 + fgAvgB * 114) / 1000);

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
      dHashFlip,
      dHash256,
      centerDHash,
      centerDHashFlip,
      aHash,
      colorHist,
      grayHist,
      hog,
      hogFlip,
      hogCenter,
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
      bgAvgR: bgColor[0],
      bgAvgG: bgColor[1],
      bgAvgB: bgColor[2],
      width: displayW,
      height: displayH,
      format: validation.format,
    };
  } catch (err: any) {
    throw new Error(err?.message || 'Failed to decode image for visual feature extraction');
  }
}

/**
 * Fast 32-bit integer popcount (number of set bits).
 */
export function popcount32(x: number): number {
  x = (x | 0) - (((x | 0) >>> 1) & 0x55555555);
  x = ((x & 0x33333333) + ((x >>> 2) & 0x33333333)) | 0;
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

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

export function calculateColorDistance(
  c1: { avgR: number; avgG: number; avgB: number },
  c2: { avgR: number; avgG: number; avgB: number }
): number {
  const dr = c1.avgR - c2.avgR;
  const dg = c1.avgG - c2.avgG;
  const db = c1.avgB - c2.avgB;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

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

export function calculateCosineSimilarity(
  a?: ArrayLike<number>,
  b?: ArrayLike<number>
): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  return Math.min(1, Math.max(0, dot));
}

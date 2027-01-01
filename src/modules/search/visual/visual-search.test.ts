import assert from 'assert';
import sharp from 'sharp';
import crypto from 'crypto';
import {
  validateImageBuffer,
  validateAndInspectImageBuffer,
  extractVisualFeatures,
  calculateHammingDistance,
  calculateHistogramSimilarity,
  VISUAL_FEATURE_VERSION,
} from './image-hasher.util';
import { catalogVisualIndexService } from './catalog-visual-index.service';
import { RuleBasedVisualSearchProvider } from './visual-search.provider';
import { prisma } from '../../../database/prisma';

async function makeGradientProductImage(
  fmt: 'jpeg' | 'png' | 'webp',
  opts: {
    width?: number;
    height?: number;
    bg?: { r: number; g: number; b: number };
    fg?: { r: number; g: number; b: number };
    accent?: { r: number; g: number; b: number };
    padding?: number;
    brightnessShift?: number;
  } = {}
): Promise<Buffer> {
  const width = opts.width ?? 400;
  const height = opts.height ?? 400;
  const bg = opts.bg ?? { r: 248, g: 248, b: 248 };
  const fg = opts.fg ?? { r: 230, g: 60, b: 30 };
  const accent = opts.accent ?? { r: 20, g: 30, b: 60 };
  const pad = opts.padding ?? 60;
  const shift = opts.brightnessShift ?? 0;

  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      let r = bg.r;
      let g = bg.g;
      let b = bg.b;

      const inside = x >= pad && x < width - pad && y >= pad && y < height - pad;
      if (inside) {
        const nx = (x - pad) / Math.max(1, width - pad * 2);
        const ny = (y - pad) / Math.max(1, height - pad * 2);
        if (nx > 0.2 && nx < 0.8 && ny > 0.15 && ny < 0.42) {
          r = accent.r;
          g = accent.g;
          b = accent.b;
        } else {
          r = Math.round(fg.r * (0.65 + 0.35 * ny));
          g = Math.round(fg.g * (0.65 + 0.35 * nx));
          b = Math.round(fg.b * (0.55 + 0.45 * (1 - nx)));
        }
      }

      raw[idx] = Math.min(255, Math.max(0, r + shift));
      raw[idx + 1] = Math.min(255, Math.max(0, g + shift));
      raw[idx + 2] = Math.min(255, Math.max(0, b + shift));
    }
  }

  let s = sharp(raw, { raw: { width, height, channels: 3 } });
  if (fmt === 'jpeg') return s.jpeg({ quality: 88 }).toBuffer();
  if (fmt === 'webp') return s.webp({ quality: 86 }).toBuffer();
  return s.png().toBuffer();
}

async function runTests() {
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    try {
      await fn();
      console.log(`  PASS: ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`  FAIL: ${name} -> ${err?.message || err}`);
      failed++;
    }
  }

  console.log('\n=== SOUQNAA Visual Search Verification & Benchmark Suite ===\n');

  // 1. Valid formats (JPEG, PNG, WebP)
  const jpegBuf = await makeGradientProductImage('jpeg');
  const pngBuf = await makeGradientProductImage('png');
  const webpBuf = await makeGradientProductImage('webp');

  await test('Validates JPEG, PNG, and WebP magic bytes and metadata', async () => {
    const j = await validateAndInspectImageBuffer(jpegBuf);
    const p = await validateAndInspectImageBuffer(pngBuf);
    const w = await validateAndInspectImageBuffer(webpBuf);
    assert.strictEqual(j.isValid, true);
    assert.strictEqual(j.mimeType, 'image/jpeg');
    assert.strictEqual(j.width, 400);
    assert.strictEqual(p.isValid, true);
    assert.strictEqual(p.mimeType, 'image/png');
    assert.strictEqual(w.isValid, true);
    assert.strictEqual(w.mimeType, 'image/webp');
  });

  // 2. Rejects invalid / spoofed / empty / oversized / corrupted images
  await test('Rejects empty buffer', async () => {
    const res = await validateAndInspectImageBuffer(Buffer.alloc(0));
    assert.strictEqual(res.isValid, false);
    assert.strictEqual(res.errorCode, 'EMPTY_IMAGE');
  });

  await test('Rejects spoofed PHP/HTML payload', async () => {
    const res = await validateAndInspectImageBuffer(Buffer.from('<html><script>alert(1)</script></html>'));
    assert.strictEqual(res.isValid, false);
    assert.strictEqual(res.errorCode, 'UNSUPPORTED_IMAGE_FORMAT');
  });

  await test('Rejects oversized buffer above limit', async () => {
    const res = await validateAndInspectImageBuffer(jpegBuf, 100);
    assert.strictEqual(res.isValid, false);
    assert.strictEqual(res.errorCode, 'IMAGE_TOO_LARGE');
  });

  await test('Rejects corrupted JPEG header with truncated body', async () => {
    const corrupt = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xde, 0xad, 0xbe, 0xef]);
    const res = await validateAndInspectImageBuffer(corrupt);
    assert.strictEqual(res.isValid, false);
    await assert.rejects(() => extractVisualFeatures(corrupt, { strict: true }));
  });

  await test('Rejects GIF format (only JPEG, PNG, WebP allowed)', async () => {
    const gif = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;');
    const res = validateImageBuffer(gif);
    assert.strictEqual(res.isValid, false);
  });

  // 3. Feature extraction correctness & performance
  let featJpeg: any;
  let featPng: any;
  let featWebp: any;
  await test('Single-decode feature extraction produces v2 descriptors under 300ms', async () => {
    const t0 = performance.now();
    featJpeg = await extractVisualFeatures(jpegBuf, { strict: true });
    const ms = performance.now() - t0;
    console.log(`    [Perf] extractVisualFeatures (400x400 JPEG): ${ms.toFixed(1)} ms`);
    assert.strictEqual(featJpeg.version, VISUAL_FEATURE_VERSION);
    assert.strictEqual(featJpeg.dHash.length, 16);
    assert.strictEqual(featJpeg.dHash256.length, 64);
    assert.strictEqual(featJpeg.centerDHash.length, 16);
    assert.strictEqual(featJpeg.aHash.length, 16);
    assert.strictEqual(featJpeg.colorHist.length, 27);
    assert.ok(featJpeg.sha256 && featJpeg.sha256.length === 64);
    assert.ok(ms < 300, `Expected <300ms, got ${ms.toFixed(1)}ms`);

    featPng = await extractVisualFeatures(pngBuf, { strict: true });
    featWebp = await extractVisualFeatures(webpBuf, { strict: true });
  });

  await test('Cross-format consistency (JPEG vs PNG vs WebP of same product)', async () => {
    assert.ok(calculateHammingDistance(featJpeg.dHash, featPng.dHash) <= 2);
    assert.ok(calculateHammingDistance(featJpeg.dHash, featWebp.dHash) <= 2);
    assert.ok(calculateHistogramSimilarity(featJpeg.colorHist, featWebp.colorHist) > 0.9);
  });

  // 4. Synthetic in-memory index accuracy & performance (1,000+ entries)
  const targetShoeJpeg = await makeGradientProductImage('jpeg', {
    fg: { r: 220, g: 50, b: 25 },
    accent: { r: 15, g: 25, b: 70 },
    padding: 60,
  });
  const targetShoeResized = await sharp(targetShoeJpeg).resize(220, 220).webp({ quality: 75 }).toBuffer();
  const targetShoeRelit = await makeGradientProductImage('jpeg', {
    fg: { r: 220, g: 50, b: 25 },
    accent: { r: 15, g: 25, b: 70 },
    padding: 85, // different framing/margin
    brightnessShift: 18, // different lighting
  });
  const bluePhoneJpeg = await makeGradientProductImage('jpeg', {
    fg: { r: 20, g: 80, b: 220 },
    accent: { r: 240, g: 240, b: 10 },
    padding: 90,
  });
  const greenLampJpeg = await makeGradientProductImage('jpeg', {
    fg: { r: 25, g: 185, b: 70 },
    accent: { r: 120, g: 60, b: 10 },
    padding: 40,
  });
  const unrelatedSolid = await sharp({
    create: { width: 150, height: 150, channels: 3, background: { r: 12, g: 250, b: 220 } },
  }).png().toBuffer();

  const origIndex = (catalogVisualIndexService as any).index;
  const origShaMap = (catalogVisualIndexService as any).sha256Map;
  const origLastIndexed = (catalogVisualIndexService as any).lastIndexedAt;

  try {
    const fTarget = await extractVisualFeatures(targetShoeJpeg);
    const fBlue = await extractVisualFeatures(bluePhoneJpeg);
    const fGreen = await extractVisualFeatures(greenLampJpeg);

    const makeEntry = (productId: string, url: string, f: any) => {
      const hi = (h: string) => parseInt(h.substring(0, 8), 16) | 0;
      const lo = (h: string) => parseInt(h.substring(8, 16), 16) | 0;
      const words = new Uint32Array(8);
      for (let i = 0; i < 8; i++) words[i] = parseInt(f.dHash256.substring(i * 8, (i + 1) * 8), 16) >>> 0;
      return {
        productId,
        imageUrl: url,
        features: f,
        dHashHi: hi(f.dHash),
        dHashLo: lo(f.dHash),
        centerHi: hi(f.centerDHash),
        centerLo: lo(f.centerDHash),
        aHashHi: hi(f.aHash),
        aHashLo: lo(f.aHash),
        dHash256Words: words,
        colorHistArr: Float32Array.from(f.colorHist),
      };
    };

    const syntheticEntries: any[] = [
      makeEntry('prod-shoe', 'products/shoe.jpg', fTarget),
      makeEntry('prod-blue-phone', 'products/blue.jpg', fBlue),
      makeEntry('prod-green-lamp', 'products/green.jpg', fGreen),
    ];

    // Add 1,000 distractor entries for performance benchmark
    for (let i = 0; i < 1000; i++) {
      const fakeHash = crypto.createHash('sha256').update(`distractor_${i}`).digest('hex');
      const dHash = fakeHash.substring(0, 16);
      const fakeVec = {
        version: VISUAL_FEATURE_VERSION,
        sha256: fakeHash,
        dHash,
        dHash256: fakeHash,
        centerDHash: fakeHash.substring(16, 32),
        aHash: fakeHash.substring(32, 48),
        colorHist: new Array(27).fill(0).map((_, k) => (k === i % 27 ? 1 : 0)),
        avgR: (i * 37) % 255,
        avgG: (i * 73) % 255,
        avgB: (i * 113) % 255,
        brightness: 128,
        dominantColor: 'neutral',
        aspectRatio: 1,
        fgAvgR: (i * 37) % 255,
        fgAvgG: (i * 73) % 255,
        fgAvgB: (i * 113) % 255,
        fgBrightness: 128,
        fgRatio: 0.5,
      };
      syntheticEntries.push(makeEntry(`dist-${i}`, `products/d_${i}.jpg`, fakeVec));
    }

    (catalogVisualIndexService as any).index = syntheticEntries;
    (catalogVisualIndexService as any).lastIndexedAt = Date.now();
    (catalogVisualIndexService as any).rebuildSha256Map();

    await test('Exact match returns target product first with EXACT classification', async () => {
      const res = await catalogVisualIndexService.findVisuallySimilarProducts(targetShoeJpeg, {
        limit: 10,
        skipEnsureIndex: true,
      });
      console.log(`    [Perf] 1003-image exact search: preprocess=${res.preprocessMs}ms match=${res.matchMs}ms`);
      assert.ok(res.matches.length >= 1);
      assert.strictEqual(res.matches[0].productId, 'prod-shoe');
      assert.strictEqual(res.matches[0].isExactMatch, true);
      assert.strictEqual(res.matches[0].matchType, 'EXACT');
      assert.ok(res.matchMs < 50, `Expected <50ms linear match, got ${res.matchMs}ms`);
    });

    await test('Resized WebP re-encode matches original JPEG product first', async () => {
      const res = await catalogVisualIndexService.findVisuallySimilarProducts(targetShoeResized, {
        limit: 10,
        skipEnsureIndex: true,
      });
      assert.ok(res.matches.length >= 1);
      assert.strictEqual(res.matches[0].productId, 'prod-shoe');
      assert.ok(res.matches[0].score >= 5000);
    });

    await test('Relit & re-framed (different margins/brightness) matches original product first', async () => {
      const res = await catalogVisualIndexService.findVisuallySimilarProducts(targetShoeRelit, {
        limit: 10,
        skipEnsureIndex: true,
      });
      assert.ok(res.matches.length >= 1);
      assert.strictEqual(res.matches[0].productId, 'prod-shoe');
    });

    await test('Unrelated solid image returns no false exact matches', async () => {
      const res = await catalogVisualIndexService.findVisuallySimilarProducts(unrelatedSolid, {
        limit: 10,
        skipEnsureIndex: true,
      });
      assert.ok(res.matches.every(m => !m.isExactMatch), 'No unrelated image should be labeled exact match');
      assert.ok(res.matches.length <= 1, `Expected minimal/zero matches, got ${res.matches.length}`);
    });

    await test('Concurrent searches succeed without race errors', async () => {
      const results = await Promise.all([
        catalogVisualIndexService.findVisuallySimilarProducts(targetShoeJpeg, { limit: 5, skipEnsureIndex: true }),
        catalogVisualIndexService.findVisuallySimilarProducts(bluePhoneJpeg, { limit: 5, skipEnsureIndex: true }),
        catalogVisualIndexService.findVisuallySimilarProducts(greenLampJpeg, { limit: 5, skipEnsureIndex: true }),
        catalogVisualIndexService.findVisuallySimilarProducts(targetShoeResized, { limit: 5, skipEnsureIndex: true }),
      ]);
      assert.strictEqual(results[0].matches[0]?.productId, 'prod-shoe');
      assert.strictEqual(results[1].matches[0]?.productId, 'prod-blue-phone');
      assert.strictEqual(results[2].matches[0]?.productId, 'prod-green-lamp');
      assert.strictEqual(results[3].matches[0]?.productId, 'prod-shoe');
    });

    await test('AbortSignal cancels search cleanly', async () => {
      const controller = new AbortController();
      controller.abort();
      await assert.rejects(
        () =>
          catalogVisualIndexService.findVisuallySimilarProducts(targetShoeJpeg, {
            limit: 5,
            skipEnsureIndex: true,
            signal: controller.signal,
          }),
        /VISUAL_SEARCH_ABORTED/
      );
    });

    await test('Provider respects empty serviceableStoreIds without querying DB', async () => {
      const provider = new RuleBasedVisualSearchProvider();
      const res = await provider.search({
        buffer: targetShoeJpeg,
        mimetype: 'image/jpeg',
        serviceableStoreIds: [],
      });
      assert.strictEqual(res.products.length, 0);
      assert.strictEqual(res.metadata.emptyServiceableStores, true);
      assert.strictEqual(res.metadata.matchMode, 'VISUAL');
    });

    await test('Provider never silently falls back to text search when only image is provided and no visual match exists', async () => {
      (catalogVisualIndexService as any).index = [];
      (catalogVisualIndexService as any).lastIndexedAt = Date.now();
      (catalogVisualIndexService as any).rebuildSha256Map();

      const provider = new RuleBasedVisualSearchProvider();
      const res = await provider.search({
        buffer: targetShoeJpeg,
        mimetype: 'image/jpeg',
        limit: 10,
      });
      assert.strictEqual(res.products.length, 0);
      assert.strictEqual(res.bestMatch, null);
      assert.strictEqual(res.metadata.matchMode, 'VISUAL');
      assert.strictEqual(res.metadata.noVisualMatches, true);
    });
  } finally {
    (catalogVisualIndexService as any).index = origIndex;
    (catalogVisualIndexService as any).sha256Map = origShaMap;
    (catalogVisualIndexService as any).lastIndexedAt = origLastIndexed;
    await prisma.$disconnect().catch(() => {});
  }

  console.log(`\n=== Visual Search Suite Complete: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

runTests().catch(err => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});

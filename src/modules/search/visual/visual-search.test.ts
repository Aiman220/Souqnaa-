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
  const bg = opts.bg ?? { r: 218, g: 222, b: 225 }; // studio light-gray backdrop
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

  const s = sharp(raw, { raw: { width, height, channels: 3 } });
  if (fmt === 'jpeg') return s.jpeg({ quality: 88 }).toBuffer();
  if (fmt === 'webp') return s.webp({ quality: 86 }).toBuffer();
  return s.png().toBuffer();
}

function makeSyntheticEntry(productId: string, url: string, f: any) {
  const hi = (h: string) => parseInt((h || '0').padStart(16, '0').substring(0, 8), 16) | 0;
  const lo = (h: string) => parseInt((h || '0').padStart(16, '0').substring(8, 16), 16) | 0;
  const words = new Uint32Array(8);
  const h256 = (f.dHash256 || '').padStart(64, '0');
  for (let i = 0; i < 8; i++) words[i] = parseInt(h256.substring(i * 8, (i + 1) * 8), 16) >>> 0;
  return {
    productId,
    imageUrl: url,
    features: f,
    dHashHi: hi(f.dHash),
    dHashLo: lo(f.dHash),
    dHashFlipHi: hi(f.dHashFlip || f.dHash),
    dHashFlipLo: lo(f.dHashFlip || f.dHash),
    centerHi: hi(f.centerDHash || f.dHash),
    centerLo: lo(f.centerDHash || f.dHash),
    centerFlipHi: hi(f.centerDHashFlip || f.centerDHash || f.dHash),
    centerFlipLo: lo(f.centerDHashFlip || f.centerDHash || f.dHash),
    aHashHi: hi(f.aHash),
    aHashLo: lo(f.aHash),
    dHash256Words: words,
    colorHistArr: f.colorHist?.length === 18 ? Float32Array.from(f.colorHist) : undefined,
    grayHistArr: f.grayHist?.length === 8 ? Float32Array.from(f.grayHist) : undefined,
    hogArr: f.hog?.length === 128 ? Float32Array.from(f.hog) : undefined,
    hogFlipArr: f.hogFlip?.length === 128 ? Float32Array.from(f.hogFlip) : undefined,
    hogCenterArr: f.hogCenter?.length === 128 ? Float32Array.from(f.hogCenter) : undefined,
  };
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

  console.log('\n=== SOUQNAA Visual Search v3 Verification & Benchmark Suite ===\n');

  const jpegBuf = await makeGradientProductImage('jpeg');
  const pngBuf = await makeGradientProductImage('png');
  const webpBuf = await makeGradientProductImage('webp');

  await test('Validates JPEG, PNG, and WebP magic bytes and metadata', async () => {
    const j = await validateAndInspectImageBuffer(jpegBuf);
    const p = await validateAndInspectImageBuffer(pngBuf);
    const w = await validateAndInspectImageBuffer(webpBuf);
    assert.strictEqual(j.isValid, true);
    assert.strictEqual(j.mimeType, 'image/jpeg');
    assert.strictEqual(p.isValid, true);
    assert.strictEqual(p.mimeType, 'image/png');
    assert.strictEqual(w.isValid, true);
    assert.strictEqual(w.mimeType, 'image/webp');
  });

  await test('Rejects empty, spoofed, oversized, corrupt, and GIF buffers', async () => {
    assert.strictEqual((await validateAndInspectImageBuffer(Buffer.alloc(0))).errorCode, 'EMPTY_IMAGE');
    assert.strictEqual(
      (await validateAndInspectImageBuffer(Buffer.from('<html><script>alert(1)</script></html>'))).errorCode,
      'UNSUPPORTED_IMAGE_FORMAT'
    );
    assert.strictEqual((await validateAndInspectImageBuffer(jpegBuf, 100)).errorCode, 'IMAGE_TOO_LARGE');
    const corrupt = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xde, 0xad, 0xbe, 0xef]);
    assert.strictEqual((await validateAndInspectImageBuffer(corrupt)).isValid, false);
    await assert.rejects(() => extractVisualFeatures(corrupt, { strict: true }));
    assert.strictEqual(validateImageBuffer(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;')).isValid, false);
  });

  let featJpeg: any;
  let featPng: any;
  let featWebp: any;
  await test('Single-decode v3 feature extraction produces HOG + adaptive FG + mirror hashes under 300ms', async () => {
    const t0 = performance.now();
    featJpeg = await extractVisualFeatures(jpegBuf, { strict: true });
    const ms = performance.now() - t0;
    console.log(`    [Perf] extractVisualFeatures v3 (400x400 JPEG): ${ms.toFixed(1)} ms`);
    assert.strictEqual(featJpeg.version, VISUAL_FEATURE_VERSION);
    assert.strictEqual(featJpeg.dHash.length, 16);
    assert.strictEqual(featJpeg.dHashFlip.length, 16);
    assert.strictEqual(featJpeg.dHash256.length, 64);
    assert.strictEqual(featJpeg.colorHist.length, 18);
    assert.strictEqual(featJpeg.grayHist.length, 8);
    assert.strictEqual(featJpeg.hog.length, 128);
    assert.strictEqual(featJpeg.hogFlip.length, 128);
    assert.strictEqual(featJpeg.hogCenter.length, 128);
    // Adaptive corner background MUST separate the gray backdrop [218,222,225]
    assert.ok(featJpeg.fgRatio < 0.85, `Expected adaptive FG ratio < 0.85, got ${featJpeg.fgRatio}`);
    assert.ok(ms < 300, `Expected <300ms, got ${ms.toFixed(1)}ms`);

    featPng = await extractVisualFeatures(pngBuf, { strict: true });
    featWebp = await extractVisualFeatures(webpBuf, { strict: true });
  });

  await test('Cross-format consistency (JPEG vs PNG vs WebP)', async () => {
    const { calculateCosineSimilarity } = await import('./image-hasher.util');
    // Uniform flat borders can flip tie-broken dHash bits by +/-8 under lossy ringing,
    // while adaptive-FG histogram & HOG shape similarity stay >0.95 across all 3 formats.
    assert.ok(calculateHistogramSimilarity(featJpeg.colorHist, featWebp.colorHist) > 0.95);
    assert.ok(calculateHistogramSimilarity(featJpeg.colorHist, featPng.colorHist) > 0.95);
    assert.ok(calculateCosineSimilarity(featJpeg.hog, featPng.hog) > 0.95);
    assert.ok(calculateCosineSimilarity(featJpeg.hog, featWebp.hog) > 0.95);
    assert.ok(calculateHammingDistance(featJpeg.dHash, featPng.dHash) <= 10);
    assert.ok(calculateHammingDistance(featJpeg.dHash, featWebp.dHash) <= 10);
  });

  const targetShoeJpeg = await makeGradientProductImage('jpeg', {
    fg: { r: 220, g: 50, b: 25 },
    accent: { r: 15, g: 25, b: 70 },
    padding: 60,
  });
  const targetShoeResized = await sharp(targetShoeJpeg).resize(220, 220).webp({ quality: 75 }).toBuffer();
  const targetShoeDiffBgPortrait = await sharp({
    create: { width: 576, height: 768, channels: 3, background: { r: 70, g: 65, b: 60 } },
  })
    .composite([{ input: await sharp(targetShoeJpeg).resize(480, 480, { fit: 'contain' }).toBuffer(), gravity: 'centre' }])
    .jpeg({ quality: 80 })
    .toBuffer();
  const targetShoeFlipped = await sharp(targetShoeJpeg).flop().jpeg({ quality: 80 }).toBuffer();
  const targetShoeDark = await sharp(targetShoeJpeg)
    .modulate({ brightness: 0.72, saturation: 1.2 })
    .jpeg({ quality: 80 })
    .toBuffer();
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

    const syntheticEntries: any[] = [
      makeSyntheticEntry('prod-shoe', 'products/shoe.jpg', fTarget),
      makeSyntheticEntry('prod-blue-phone', 'products/blue.jpg', fBlue),
      makeSyntheticEntry('prod-green-lamp', 'products/green.jpg', fGreen),
    ];

    // Add 1,000 distractors for performance benchmark
    for (let i = 0; i < 1000; i++) {
      const fakeHash = crypto.createHash('sha256').update(`distractor_${i}`).digest('hex');
      const hog = new Array(128).fill(0);
      hog[i % 128] = 1;
      const fakeVec = {
        version: VISUAL_FEATURE_VERSION,
        sha256: fakeHash,
        dHash: fakeHash.substring(0, 16),
        dHashFlip: fakeHash.substring(0, 16),
        dHash256: fakeHash,
        centerDHash: fakeHash.substring(16, 32),
        centerDHashFlip: fakeHash.substring(16, 32),
        aHash: fakeHash.substring(32, 48),
        colorHist: new Array(18).fill(0).map((_, k) => (k === i % 18 ? 1 : 0)),
        grayHist: new Array(8).fill(0).map((_, k) => (k === i % 8 ? 1 : 0)),
        hog,
        hogFlip: hog,
        hogCenter: hog,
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
      syntheticEntries.push(makeSyntheticEntry(`dist-${i}`, `products/d_${i}.jpg`, fakeVec));
    }

    (catalogVisualIndexService as any).index = syntheticEntries;
    (catalogVisualIndexService as any).lastIndexedAt = Date.now();
    (catalogVisualIndexService as any).rebuildSha256Map();

    await test('Exact match returns target first with EXACT classification (<50ms for 1003 images)', async () => {
      const res = await catalogVisualIndexService.findVisuallySimilarProducts(targetShoeJpeg, {
        limit: 10,
        skipEnsureIndex: true,
        collectDiagnostics: true,
      });
      console.log(`    [Perf] 1003-image v3 search: preprocess=${res.preprocessMs}ms match=${res.matchMs}ms`);
      assert.strictEqual(res.matches[0]?.productId, 'prod-shoe');
      assert.strictEqual(res.matches[0]?.isExactMatch, true);
      assert.strictEqual(res.matches[0]?.matchType, 'EXACT');
      assert.ok(res.topDiagnostics && res.topDiagnostics.length > 0);
      assert.ok(res.matchMs < 50, `Expected <50ms match, got ${res.matchMs}ms`);
    });

    await test('Resized WebP, dark/warm lighting, flipped angle, and diff-bg 3:4 portrait all rank target first', async () => {
      for (const [label, buf] of [
        ['resized-webp', targetShoeResized],
        ['dark-warm', targetShoeDark],
        ['flipped-horiz', targetShoeFlipped],
        ['diff-bg-3x4', targetShoeDiffBgPortrait],
      ] as const) {
        const res = await catalogVisualIndexService.findVisuallySimilarProducts(buf, {
          limit: 10,
          skipEnsureIndex: true,
        });
        assert.ok(res.matches.length >= 1, `${label} returned 0 matches`);
        assert.strictEqual(res.matches[0].productId, 'prod-shoe', `${label} top was ${res.matches[0].productId}`);
      }
    });

    await test('Unrelated solid image returns 0 matches', async () => {
      const res = await catalogVisualIndexService.findVisuallySimilarProducts(unrelatedSolid, {
        limit: 10,
        skipEnsureIndex: true,
      });
      assert.strictEqual(res.matches.length, 0);
    });

    await test('Concurrent searches and AbortSignal cancellation work cleanly', async () => {
      const results = await Promise.all([
        catalogVisualIndexService.findVisuallySimilarProducts(targetShoeJpeg, { limit: 5, skipEnsureIndex: true }),
        catalogVisualIndexService.findVisuallySimilarProducts(bluePhoneJpeg, { limit: 5, skipEnsureIndex: true }),
        catalogVisualIndexService.findVisuallySimilarProducts(greenLampJpeg, { limit: 5, skipEnsureIndex: true }),
      ]);
      assert.strictEqual(results[0].matches[0]?.productId, 'prod-shoe');
      assert.strictEqual(results[1].matches[0]?.productId, 'prod-blue-phone');
      assert.strictEqual(results[2].matches[0]?.productId, 'prod-green-lamp');

      const ac = new AbortController();
      ac.abort();
      await assert.rejects(
        () => catalogVisualIndexService.findVisuallySimilarProducts(targetShoeJpeg, { limit: 5, skipEnsureIndex: true, signal: ac.signal }),
        /VISUAL_SEARCH_ABORTED/
      );
    });

    await test('Provider never silently falls back to text search and gates _diagnostics properly', async () => {
      (catalogVisualIndexService as any).index = [];
      (catalogVisualIndexService as any).lastIndexedAt = Date.now();
      (catalogVisualIndexService as any).rebuildSha256Map();

      const provider = new RuleBasedVisualSearchProvider();
      const customerRes = await provider.search({
        buffer: targetShoeJpeg,
        mimetype: 'image/jpeg',
        limit: 10,
        includeDiagnostics: false,
      });
      assert.strictEqual(customerRes.products.length, 0);
      assert.strictEqual(customerRes.metadata.noVisualMatches, true);
      assert.strictEqual(customerRes.metadata._diagnostics, undefined);

      const adminRes = await provider.search({
        buffer: targetShoeJpeg,
        mimetype: 'image/jpeg',
        limit: 10,
        includeDiagnostics: true,
      });
      assert.ok(adminRes.metadata._diagnostics, 'Expected _diagnostics when authorized');
      assert.strictEqual(adminRes.metadata._diagnostics.descriptorVersion, VISUAL_FEATURE_VERSION);
    });
  } finally {
    (catalogVisualIndexService as any).index = origIndex;
    (catalogVisualIndexService as any).sha256Map = origShaMap;
    (catalogVisualIndexService as any).lastIndexedAt = origLastIndexed;
    await prisma.$disconnect().catch(() => {});
  }

  console.log(`\n=== Visual Search v3 Suite Complete: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

runTests().catch(err => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});

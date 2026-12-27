/**
 * SOUQNAA — Production Readiness & Isolated Failure Simulation Tests
 *
 * Uses strictly in-memory object-store mocks, temp dirs, and a local loopback HTTP server.
 * Zero PostgreSQL writes, zero Redis connections, zero R2 network calls, zero Render calls.
 */

import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { MlArtifactStoreService, ObjectStoreAdapter } from '../services/ml-artifact-store.service';
import { PythonBridgeService } from '../services/python-bridge.service';
import { modelRegistryService } from '../services/model-registry.service';

const VALID_SHA = 'a'.repeat(64);
const ELIGIBLE_EVAL = {
  status: 'EVALUATED_HOLDOUT',
  evaluationSufficiencyStatus: 'SUFFICIENT',
  sufficiencyPassed: true,
  sufficiencyReasons: [],
  pairOverlapCount: 0,
  beatsPopularityNDCG10: true,
  'NDCG@10': 0.44,
  popularityBaseline: { 'NDCG@10': 0.31 },
  sampleSizes: { uniqueUsers: 80, evalUsers: 60, trainPairs: 500, testPairs: 220, uniqueItems: 30, purchaseEvents: 15 },
};

class InMemoryObjectStore implements ObjectStoreAdapter {
  objects = new Map<string, Buffer>();
  failAll = false;
  corruptGet = false;

  async putObject(key: string, body: Buffer): Promise<void> {
    if (this.failAll) throw new Error('Simulated R2 network outage');
    this.objects.set(key, Buffer.from(body));
  }
  async getObject(key: string): Promise<Buffer> {
    if (this.failAll) throw new Error('Simulated R2 network outage');
    const b = this.objects.get(key);
    if (!b) throw new Error(`NoSuchKey: ${key}`);
    if (this.corruptGet && key.endsWith('.pkl')) {
      return Buffer.from('corrupted-bytes');
    }
    return Buffer.from(b);
  }
  async headObject(key: string): Promise<{ exists: boolean; contentLength?: number }> {
    if (this.failAll) throw new Error('Simulated R2 network outage');
    const b = this.objects.get(key);
    return b ? { exists: true, contentLength: b.length } : { exists: false };
  }
  async deleteObject(key: string): Promise<void> {
    if (this.failAll) throw new Error('Simulated R2 network outage');
    this.objects.delete(key);
  }
}

let total = 0;
let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  ✓ PASS: ${name}`);
  } catch (err: any) {
    console.error(`  ✗ FAIL: ${name} -> ${err?.message || err}`);
    process.exitCode = 1;
  }
}

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const prev: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) {
    prev[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  const restore = () => {
    for (const k of Object.keys(vars)) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  };
  try {
    const res = fn();
    if (res && typeof (res as Promise<void>).then === 'function') {
      return (res as Promise<void>).finally(restore);
    }
    restore();
    return res;
  } catch (e) {
    restore();
    throw e;
  }
}

async function run() {
  console.log('===================================================================');
  console.log('SOUQNAA PRODUCTION READINESS — ISOLATED FAILURE SIMULATION TESTS');
  console.log('===================================================================\n');

  // 1. R2 unavailable
  await test('1. R2 unavailable fails closed without crashing', async () => {
    const adapter = new InMemoryObjectStore();
    adapter.failAll = true;
    const store = new MlArtifactStoreService({ adapter });
    const res = await store.downloadAndVerifyModelArtifact('model_v2');
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason?.includes('Simulated R2 network outage'));
  });

  // 2. Missing artifact
  await test('2. Missing artifact returns manifest_missing', async () => {
    const store = new MlArtifactStoreService({ adapter: new InMemoryObjectStore() });
    const res = await store.downloadAndVerifyModelArtifact('model_missing');
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.reason, 'manifest_missing');
  });

  // 3. Invalid manifest (path traversal / bad size / wrong env)
  await test('3. Invalid manifest (traversal, wrong env, bad size) is rejected', async () => {
    await withEnv(
      { REC_ML_ENVIRONMENT: 'production', REC_ML_S3_BUCKET: 'souqnaa-ml-production', REC_ML_STRICT_STORAGE_ISOLATION: 'true' },
      async () => {
        const adapter = new InMemoryObjectStore();
        const store = new MlArtifactStoreService({ adapter });
        await adapter.putObject(
          'private/ml-models/model_bad/manifest.json',
          Buffer.from(
            JSON.stringify({
              modelVersion: 'model_bad',
              algorithm: 'LIGHTFM_WARP_HYBRID',
              sha256: VALID_SHA,
              sizeBytes: 10,
              storageType: 's3_r2_private',
              environment: 'staging',
              bucket: 'souqnaa-ml-production',
              modelKey: 'private/ml-models/model_bad/model.pkl',
              metadataKey: 'private/ml-models/model_bad/metadata.json',
              uploadedAt: new Date().toISOString(),
            })
          )
        );
        const envMismatch = await store.downloadAndVerifyModelArtifact('model_bad');
        assert.strictEqual(envMismatch.ok, false);
        assert.strictEqual(envMismatch.reason, 'manifest_environment_mismatch');

        await adapter.putObject(
          'private/ml-models/model_bad/manifest.json',
          Buffer.from(
            JSON.stringify({
              modelVersion: 'model_bad',
              algorithm: 'LIGHTFM_WARP_HYBRID',
              sha256: VALID_SHA,
              sizeBytes: 10,
              storageType: 's3_r2_private',
              bucket: 'souqnaa-ml-production',
              modelKey: 'private/ml-models/model_bad/../other/model.pkl',
              metadataKey: 'private/ml-models/model_bad/metadata.json',
              uploadedAt: new Date().toISOString(),
            })
          )
        );
        const traversal = await store.downloadAndVerifyModelArtifact('model_bad');
        assert.strictEqual(traversal.ok, false);
        assert.strictEqual(traversal.reason, 'manifest_key_scope_violation');

        await adapter.putObject(
          'private/ml-models/model_bad/manifest.json',
          Buffer.from(
            JSON.stringify({
              modelVersion: 'model_bad',
              algorithm: 'LIGHTFM_WARP_HYBRID',
              sha256: VALID_SHA,
              sizeBytes: 999_999_999,
              storageType: 's3_r2_private',
              bucket: 'souqnaa-ml-production',
              modelKey: 'private/ml-models/model_bad/model.pkl',
              metadataKey: 'private/ml-models/model_bad/metadata.json',
              uploadedAt: new Date().toISOString(),
            })
          )
        );
        const oversize = await store.downloadAndVerifyModelArtifact('model_bad');
        assert.strictEqual(oversize.ok, false);
        assert.strictEqual(oversize.reason, 'invalid_manifest_size');
      }
    );
  });

  // 4. SHA-256 mismatch
  await test('4. SHA-256 mismatch on download is rejected', async () => {
    await withEnv(
      {
        REC_ML_ENVIRONMENT: 'production',
        REC_ML_STORAGE_PROVIDER: 's3',
        REC_ML_S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
        REC_ML_S3_ACCESS_KEY_ID: 'dummy_key',
        REC_ML_S3_SECRET_ACCESS_KEY: 'test_dummy_secret',
        REC_ML_S3_BUCKET: 'souqnaa-ml-production',
        REC_ML_STRICT_STORAGE_ISOLATION: 'true',
      },
      async () => {
        const adapter = new InMemoryObjectStore();
        const store = new MlArtifactStoreService({ adapter });
        const buf = Buffer.from('fake-model-binary-content');
        const up = await store.uploadModelArtifact({
          modelVersion: 'model_sha_test',
          algorithm: 'LIGHTFM_WARP_HYBRID',
          modelBuffer: buf,
          metadata: { dataSource: 'postgresql' },
          evaluationReport: ELIGIBLE_EVAL,
        });
        assert.strictEqual(up.ok, true);
        assert.strictEqual(up.manifest?.modelFilename, 'model.pkl');
        assert.strictEqual(up.manifest?.schemaVersion, '2.0');
        assert.ok(up.storageUri?.endsWith('/private/ml-models/model_sha_test/model.pkl'));

        // Wrong expected SHA
        const wrongExp = await store.downloadAndVerifyModelArtifact('model_sha_test', 'b'.repeat(64));
        assert.strictEqual(wrongExp.ok, false);
        assert.strictEqual(wrongExp.reason, 'manifest_checksum_mismatch');

        // Corrupted binary (same length)
        const corrupted = Buffer.from(buf);
        corrupted[0] = corrupted[0] ^ 0xff;
        adapter.objects.set('private/ml-models/model_sha_test/model.pkl', corrupted);
        const badBin = await store.downloadAndVerifyModelArtifact('model_sha_test', up.sha256);
        assert.strictEqual(badBin.ok, false);
        assert.strictEqual(badBin.reason, 'artifact_checksum_mismatch');
      }
    );
  });

  // 5. Staging/production bidirectional bucket isolation
  await test('5. Strict staging & production bucket isolation blocks cross-env buckets', () => {
    const store = new MlArtifactStoreService();
    withEnv(
      {
        REC_ML_ENVIRONMENT: 'staging',
        REC_ML_STRICT_STORAGE_ISOLATION: 'true',
        REC_ML_STORAGE_PROVIDER: 's3',
        REC_ML_S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
        REC_ML_S3_ACCESS_KEY_ID: 'dummy_key',
        REC_ML_S3_SECRET_ACCESS_KEY: 'test_dummy_secret',
        REC_ML_S3_BUCKET: 'souqnaa-ml-production',
      },
      () => {
        assert.strictEqual(store.isDurableStoreConfigured(), false);
      }
    );
    withEnv(
      {
        REC_ML_ENVIRONMENT: 'staging',
        REC_ML_STRICT_STORAGE_ISOLATION: 'true',
        REC_ML_STORAGE_PROVIDER: 's3',
        REC_ML_S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
        REC_ML_S3_ACCESS_KEY_ID: 'dummy_key',
        REC_ML_S3_SECRET_ACCESS_KEY: 'test_dummy_secret',
        REC_ML_S3_BUCKET: 'sogana',
      },
      () => {
        assert.strictEqual(store.isDurableStoreConfigured(), false);
      }
    );
    withEnv(
      {
        REC_ML_ENVIRONMENT: 'production',
        REC_ML_STRICT_STORAGE_ISOLATION: 'true',
        REC_ML_STORAGE_PROVIDER: 's3',
        REC_ML_S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
        REC_ML_S3_ACCESS_KEY_ID: 'dummy_key',
        REC_ML_S3_SECRET_ACCESS_KEY: 'test_dummy_secret',
        REC_ML_S3_BUCKET: 'souqnaa-ml-staging',
      },
      () => {
        assert.strictEqual(store.isDurableStoreConfigured(), false);
      }
    );
    withEnv(
      {
        REC_ML_ENVIRONMENT: 'staging',
        REC_ML_STRICT_STORAGE_ISOLATION: 'true',
        REC_ML_STORAGE_PROVIDER: 's3',
        REC_ML_S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
        REC_ML_S3_ACCESS_KEY_ID: 'dummy_key',
        REC_ML_S3_SECRET_ACCESS_KEY: 'test_dummy_secret',
        REC_ML_S3_BUCKET: 'souqnaa-ml-staging',
      },
      () => {
        assert.strictEqual(store.isDurableStoreConfigured(), true);
      }
    );
  });

  // 6, 7, 8, 9, 10: Local loopback mock HTTP server for Python bridge failure simulations
  let serverMode: 'ok' | 'timeout' | 'invalid' | 'mismatch' = 'ok';
  let requestCount = 0;
  let lastRequestId: string | undefined;

  const server = http.createServer((req, res) => {
    requestCount++;
    lastRequestId = req.headers['x-request-id'] as string | undefined;
    if (serverMode === 'timeout') {
      // Never respond within timeout window
      return;
    }
    if (serverMode === 'invalid') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"recommendations":"not-an-array"}');
      return;
    }
    if (serverMode === 'mismatch') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ userId: 'u1', modelVersion: 'model_stale', recommendations: [{ productId: 'p1', score: 0.9 }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ userId: 'u1', modelVersion: 'model_prod_v9', recommendations: [{ productId: 'p1', score: 0.9 }] }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await test('6. Node-to-Python timeout fails safely without retry storm and opens circuit', async () => {
      serverMode = 'timeout';
      requestCount = 0;
      const bridge = new PythonBridgeService();
      await withEnv({ REC_ML_ENABLED: 'true', REC_ML_URL: baseUrl, REC_ML_INTERNAL_TOKEN: 'tok' }, async () => {
        const res = await bridge.getPythonRecommendationsDetailed('u1', 10, { timeoutMs: 180 });
        assert.strictEqual(res.succeeded, false);
        assert.strictEqual(res.fallbackReason, 'timeout');
        assert.strictEqual(requestCount, 1); // No retry after timeout
        assert.strictEqual(bridge.isCircuitOpen(), true);
        // 7. Circuit breaker open immediately falls back without hitting server
        const res2 = await bridge.getPythonRecommendationsDetailed('u1', 10, { timeoutMs: 180 });
        assert.strictEqual(res2.fallbackReason, 'circuit_open');
        assert.strictEqual(requestCount, 1);
      });
    });

    await test('8. Invalid Python response falls back cleanly', async () => {
      serverMode = 'invalid';
      const bridge = new PythonBridgeService();
      await withEnv({ REC_ML_ENABLED: 'true', REC_ML_URL: baseUrl }, async () => {
        const res = await bridge.getPythonRecommendationsDetailed('u1', 10, { timeoutMs: 500 });
        assert.strictEqual(res.succeeded, false);
        assert.strictEqual(res.fallbackReason, 'invalid_ml_response');
      });
    });

    await test('9. Version mismatch response is rejected and correlation header forwarded', async () => {
      serverMode = 'mismatch';
      lastRequestId = undefined;
      const bridge = new PythonBridgeService();
      await withEnv({ REC_ML_ENABLED: 'true', REC_ML_URL: baseUrl }, async () => {
        const res = await bridge.getPythonRecommendationsDetailed('u1', 10, {
          timeoutMs: 500,
          requestId: 'corr-12345',
          expectedModelVersion: 'model_prod_v9',
        });
        assert.strictEqual(res.succeeded, false);
        assert.strictEqual(res.fallbackReason, 'model_version_mismatch');
        assert.strictEqual(lastRequestId, 'corr-12345');
      });
    });

    await test('10. Stopped Python process (unreachable port) falls back cleanly', async () => {
      const bridge = new PythonBridgeService();
      await withEnv({ REC_ML_ENABLED: 'true', REC_ML_URL: 'http://127.0.0.1:1' }, async () => {
        const res = await bridge.getPythonRecommendationsDetailed('u1', 10, { timeoutMs: 250 });
        assert.strictEqual(res.succeeded, false);
        assert.strictEqual(res.fallbackReason, 'ml_unavailable');
      });
    });
  } finally {
    server.close();
  }

  // 11 & 12. Insufficient eval / missing durable artifact promotion gate
  await test('11. Promotion gate rejects INSUFFICIENT_DATA with NDCG@10=1 and non-durable URI', () => {
    const res1 = modelRegistryService.validatePromotionEligibility({
      artifactPath: 's3://souqnaa-ml-production/private/ml-models/m/model.pkl',
      parameters: { sha256: VALID_SHA },
      metrics: {
        status: 'INSUFFICIENT_DATA',
        evaluationSufficiencyStatus: 'INSUFFICIENT_DATA',
        sufficiencyPassed: false,
        'NDCG@10': 1,
        beatsPopularityNDCG10: true,
      },
    });
    assert.strictEqual(res1.eligible, false);
    assert.ok(res1.reasons.includes('insufficient_evaluation_data'));

    const res2 = modelRegistryService.validatePromotionEligibility({
      artifactPath: 'recommendations/models/model_v1.pkl',
      parameters: {},
      metrics: ELIGIBLE_EVAL,
    });
    assert.strictEqual(res2.eligible, false);
    assert.ok(res2.reasons.includes('non_durable_artifact_storage'));
    assert.ok(res2.reasons.includes('missing_or_invalid_artifact_sha256'));
  });

  // 13. Fresh container artifact recovery & abandoned .tmp cleanup
  await test('12. Fresh container recovers v2 artifact atomically and cleans abandoned .tmp files', async () => {
    await withEnv(
      {
        REC_ML_ENVIRONMENT: 'production',
        REC_ML_STORAGE_PROVIDER: 's3',
        REC_ML_S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
        REC_ML_S3_ACCESS_KEY_ID: 'dummy_key',
        REC_ML_S3_SECRET_ACCESS_KEY: 'test_dummy_secret',
        REC_ML_S3_BUCKET: 'souqnaa-ml-production',
        REC_ML_STRICT_STORAGE_ISOLATION: 'true',
      },
      async () => {
        const adapter = new InMemoryObjectStore();
        const store = new MlArtifactStoreService({ adapter });
        const payload = Buffer.from('serialized-model-bytes-v2');
        const sha = crypto.createHash('sha256').update(payload).digest('hex');

        const up = await store.uploadModelArtifact({
          modelVersion: 'model_prod_v2',
          algorithm: 'LIGHTFM_WARP_HYBRID',
          modelBuffer: payload,
          metadata: { dataSource: 'postgresql', trainedAt: '2026-12-27T12:00:00Z', num_users: 80, num_items: 30 },
          evaluationReport: ELIGIBLE_EVAL,
        });
        assert.strictEqual(up.ok, true);
        assert.strictEqual(up.sha256, sha);

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'souqna-ml-recover-'));
        try {
          // Place an abandoned .tmp file and an existing rollback model to prove only .tmp is removed
          fs.writeFileSync(path.join(tmpDir, 'abandoned.tmp'), 'junk');
          fs.writeFileSync(path.join(tmpDir, 'model_rollback_v1.pkl'), 'keep-me');

          const synced = await store.syncActiveProductionModelFromDb(tmpDir, async () => ({
            modelVersion: 'model_prod_v2',
            artifactPath: up.storageUri!,
            parameters: JSON.stringify({ sha256: sha }),
          }));
          assert.strictEqual(synced.ok, true);
          assert.strictEqual(synced.sha256, sha);
          assert.ok(fs.existsSync(path.join(tmpDir, 'model_prod_v2.pkl')));
          assert.ok(fs.existsSync(path.join(tmpDir, 'metadata.json')));
          assert.ok(fs.existsSync(path.join(tmpDir, 'evaluation_metrics.json')));
          assert.ok(fs.existsSync(path.join(tmpDir, 'model_rollback_v1.pkl')));
          assert.strictEqual(fs.existsSync(path.join(tmpDir, 'abandoned.tmp')), false);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }
    );
  });

  console.log(`\nSUMMARY: ${passed}/${total} FAILURE SIMULATION TESTS PASSED`);
}

run().catch((err) => {
  console.error('Fatal test error:', err);
  process.exitCode = 1;
});

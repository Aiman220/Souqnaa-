/**
 * SOUQNAA — Temporary R2 Connectivity Diagnostic Tests
 *
 * Pure isolated unit tests (zero real R2 network calls, zero PostgreSQL writes,
 * zero Redis connections, zero training/promotion calls).
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { MlArtifactStoreService, ObjectStoreAdapter } from '../services/ml-artifact-store.service';
import { authorize } from '../../../middleware/auth.middleware';

const VALID_PROD_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  REC_ML_ENVIRONMENT: 'production',
  APP_ENV: 'production',
  REC_ML_STRICT_STORAGE_ISOLATION: 'true',
  REC_ML_STORAGE_PROVIDER: 's3',
  REC_ML_S3_ENDPOINT: 'https://account123.r2.cloudflarestorage.com',
  REC_ML_S3_BUCKET: 'souqnaa-ml-production',
  REC_ML_S3_REGION: 'auto',
  REC_ML_S3_ACCESS_KEY_ID: 'test_access_key_secret_xyz',
  REC_ML_S3_SECRET_ACCESS_KEY: 'test_secret_key_value_98765',
};

const VALID_STAGING_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  REC_ML_ENVIRONMENT: 'staging',
  APP_ENV: 'staging',
  REC_ML_STRICT_STORAGE_ISOLATION: 'true',
  REC_ML_STORAGE_PROVIDER: 's3',
  REC_ML_S3_ENDPOINT: 'https://account123.r2.cloudflarestorage.com',
  REC_ML_S3_BUCKET: 'souqnaa-ml-staging',
  REC_ML_S3_REGION: 'auto',
  REC_ML_S3_ACCESS_KEY_ID: 'test_access_key_secret_xyz',
  REC_ML_S3_SECRET_ACCESS_KEY: 'test_secret_key_value_98765',
};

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

class MockProbeAdapter implements ObjectStoreAdapter {
  objects = new Map<string, Buffer>();
  putCalls: string[] = [];
  getCalls: string[] = [];
  deleteCalls: string[] = [];
  headCalls: string[] = [];

  failPut: Error | null = null;
  failGet: Error | null = null;
  corruptGet = false;
  failDelete: Error | null = null;
  headMode: 'normal' | 'still_exists' | 'auth_error' = 'normal';

  async putObject(key: string, body: Buffer): Promise<void> {
    this.putCalls.push(key);
    if (this.failPut) throw this.failPut;
    this.objects.set(key, Buffer.from(body));
  }

  async getObject(key: string): Promise<Buffer> {
    this.getCalls.push(key);
    if (this.failGet) throw this.failGet;
    const buf = this.objects.get(key);
    if (!buf) throw new Error(`NoSuchKey: ${key}`);
    if (this.corruptGet) {
      const bad = Buffer.from(buf);
      bad[0] = bad[0] ^ 0xff;
      return bad;
    }
    return Buffer.from(buf);
  }

  async headObject(key: string): Promise<{ exists: boolean; contentLength?: number }> {
    this.headCalls.push(key);
    const buf = this.objects.get(key);
    return buf ? { exists: true, contentLength: buf.length } : { exists: false };
  }

  async headObjectStrict(key: string): Promise<{
    exists: boolean;
    notFound: boolean;
    httpStatusCode: number | null;
    error?: string;
  }> {
    this.headCalls.push(key);
    if (this.headMode === 'still_exists') {
      return { exists: true, notFound: false, httpStatusCode: 200 };
    }
    if (this.headMode === 'auth_error') {
      return { exists: false, notFound: false, httpStatusCode: 403, error: 'AccessDenied' };
    }
    if (this.objects.has(key)) {
      return { exists: true, notFound: false, httpStatusCode: 200 };
    }
    return { exists: false, notFound: true, httpStatusCode: 404 };
  }

  async deleteObject(key: string): Promise<void> {
    this.deleteCalls.push(key);
    if (this.failDelete) throw this.failDelete;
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
    console.error(`  ✗ FAIL: ${name} -> ${err?.stack || err?.message || err}`);
    process.exitCode = 1;
  }
}

function assertNoSecrets(obj: unknown) {
  const serialized = JSON.stringify(obj);
  assert.ok(!serialized.includes(VALID_PROD_ENV.REC_ML_S3_ACCESS_KEY_ID), 'Must never leak access key');
  assert.ok(!serialized.includes(VALID_PROD_ENV.REC_ML_S3_SECRET_ACCESS_KEY), 'Must never leak secret key');
}

async function run() {
  console.log('===================================================================');
  console.log('SOUQNAA R2 CONNECTIVITY DIAGNOSTIC — ISOLATED TEST SUITE');
  console.log('===================================================================\n');

  // 1. Missing credentials
  await test('1. Missing credentials fails closed with zero R2 calls and no leaked secrets', async () => {
    const adapter = new MockProbeAdapter();
    const store = new MlArtifactStoreService({ adapter });
    await withEnv(
      { ...VALID_PROD_ENV, REC_ML_S3_ACCESS_KEY_ID: undefined, REC_ML_S3_SECRET_ACCESS_KEY: undefined },
      async () => {
        const res = await store.runConnectivityDiagnostic();
        assert.strictEqual(res.status, 'FAIL');
        assert.strictEqual(res.ok, false);
        assert.strictEqual(res.failureReason, 'invalid_configuration');
        assert.strictEqual(res.configuration.credentialsPresent, false);
        assert.ok(res.configuration.errors.includes('missing_r2_credentials'));
        assert.strictEqual(adapter.putCalls.length, 0);
        assert.strictEqual(adapter.deleteCalls.length, 0);
        assertNoSecrets(res);
      }
    );
  });

  // 2. Invalid configuration (development, unset env, strict disabled, sogana, unknown/shared, http endpoint, wrong provider)
  await test('2. Invalid configuration rejects development, unset env, non-strict, sogana, unknown/shared, HTTP endpoint, and wrong provider', async () => {
    const adapter = new MockProbeAdapter();
    const store = new MlArtifactStoreService({ adapter });
    const badCases: Array<[string, Record<string, string | undefined>, string]> = [
      ['development env', { REC_ML_ENVIRONMENT: 'development', APP_ENV: 'development' }, 'unsupported_diagnostic_environment:development'],
      ['unset explicit env', { REC_ML_ENVIRONMENT: undefined, APP_ENV: undefined }, 'unsupported_diagnostic_environment:production'],
      ['strict disabled', { REC_ML_STRICT_STORAGE_ISOLATION: 'false' }, 'strict_storage_isolation_disabled'],
      ['public sogana bucket', { REC_ML_S3_BUCKET: 'sogana' }, 'disallowed_bucket_for_environment'],
      ['unknown bucket in prod', { REC_ML_S3_BUCKET: 'souqnaa-ml-shared' }, 'unexpected_bucket_for_environment'],
      ['non-https endpoint', { REC_ML_S3_ENDPOINT: 'http://insecure.example.com' }, 'invalid_or_missing_REC_ML_S3_ENDPOINT'],
      ['wrong provider', { REC_ML_STORAGE_PROVIDER: 'local' }, 'invalid_or_missing_REC_ML_STORAGE_PROVIDER'],
    ];

    for (const [label, overrides, expectedErr] of badCases) {
      await withEnv({ ...VALID_PROD_ENV, ...overrides }, async () => {
        const res = await store.runConnectivityDiagnostic();
        assert.strictEqual(res.status, 'FAIL', label);
        assert.strictEqual(res.failureReason, 'invalid_configuration', label);
        assert.ok(
          res.configuration.errors.includes(expectedErr),
          `${label}: expected '${expectedErr}' in ${JSON.stringify(res.configuration.errors)}`
        );
        assert.strictEqual(adapter.putCalls.length, 0, `${label}: must not call putObject`);
        assertNoSecrets(res);
      });
    }
  });

  // 2b. Cross-environment bucket isolation (bidirectional)
  await test('2b. Cross-environment isolation rejects staging bucket in prod, prod/sogana/unknown/shared buckets in staging, and unset strict flag in staging', async () => {
    const adapter = new MockProbeAdapter();
    const store = new MlArtifactStoreService({ adapter });
    const crossCases: Array<[string, Record<string, string | undefined>, string]> = [
      ['prod using staging bucket', { ...VALID_PROD_ENV, REC_ML_S3_BUCKET: 'souqnaa-ml-staging' }, 'disallowed_bucket_for_environment'],
      ['staging using prod bucket', { ...VALID_STAGING_ENV, REC_ML_S3_BUCKET: 'souqnaa-ml-production' }, 'disallowed_bucket_for_environment'],
      ['staging using public sogana bucket', { ...VALID_STAGING_ENV, REC_ML_S3_BUCKET: 'sogana' }, 'disallowed_bucket_for_environment'],
      ['staging using shared/unknown bucket', { ...VALID_STAGING_ENV, REC_ML_S3_BUCKET: 'souqnaa-ml-shared' }, 'unexpected_bucket_for_environment'],
      ['staging using prod-suffix bucket', { ...VALID_STAGING_ENV, REC_ML_S3_BUCKET: 'custom-prod' }, 'disallowed_bucket_for_environment'],
      ['staging without explicit strict flag', { ...VALID_STAGING_ENV, REC_ML_STRICT_STORAGE_ISOLATION: undefined }, 'strict_storage_isolation_disabled'],
    ];

    for (const [label, envCfg, expectedErr] of crossCases) {
      await withEnv(envCfg, async () => {
        const res = await store.runConnectivityDiagnostic();
        assert.strictEqual(res.status, 'FAIL', label);
        assert.strictEqual(res.failureReason, 'invalid_configuration', label);
        assert.ok(
          res.configuration.errors.includes(expectedErr),
          `${label}: expected '${expectedErr}' in ${JSON.stringify(res.configuration.errors)}`
        );
        assert.strictEqual(adapter.putCalls.length, 0, `${label}: must not call putObject`);
        assertNoSecrets(res);
      });
    }
  });

  // 3. Failed upload (and secret redaction + cleanup attempt)
  await test('3. Failed upload reports upload_failed, attempts cleanup, and redacts leaked secret in SDK error', async () => {
    const adapter = new MockProbeAdapter();
    adapter.failPut = new Error(
      `AccessDenied with key ${VALID_PROD_ENV.REC_ML_S3_ACCESS_KEY_ID} and secret ${VALID_PROD_ENV.REC_ML_S3_SECRET_ACCESS_KEY}`
    );
    const store = new MlArtifactStoreService({ adapter });
    await withEnv(VALID_PROD_ENV, async () => {
      const res = await store.runConnectivityDiagnostic();
      assert.strictEqual(res.status, 'FAIL');
      assert.strictEqual(res.failureReason, 'upload_failed');
      assert.strictEqual(res.upload.attempted, true);
      assert.strictEqual(res.upload.ok, false);
      assert.strictEqual(res.deletion.attempted, true);
      assert.ok(res.upload.error?.includes('[REDACTED]'));
      assertNoSecrets(res);
    });
  });

  // 4. Failed download (still cleans up uploaded probe)
  await test('4. Failed download reports download_failed and cleans up temporary probe object', async () => {
    const adapter = new MockProbeAdapter();
    adapter.failGet = new Error('Simulated R2 read error');
    const store = new MlArtifactStoreService({ adapter });
    await withEnv(VALID_PROD_ENV, async () => {
      const res = await store.runConnectivityDiagnostic();
      assert.strictEqual(res.status, 'FAIL');
      assert.strictEqual(res.failureReason, 'download_failed');
      assert.strictEqual(res.upload.ok, true);
      assert.strictEqual(res.download.ok, false);
      assert.strictEqual(res.deletion.ok, true);
      assert.strictEqual(res.deletion.verifiedGone, true);
      assert.strictEqual(adapter.objects.size, 0);
      assertNoSecrets(res);
    });
  });

  // 5. Checksum mismatch (still cleans up uploaded probe)
  await test('5. Checksum mismatch reports checksum_mismatch and deletes temporary probe object', async () => {
    const adapter = new MockProbeAdapter();
    adapter.corruptGet = true;
    const store = new MlArtifactStoreService({ adapter });
    await withEnv(VALID_PROD_ENV, async () => {
      const res = await store.runConnectivityDiagnostic();
      assert.strictEqual(res.status, 'FAIL');
      assert.strictEqual(res.failureReason, 'checksum_mismatch');
      assert.strictEqual(res.upload.ok, true);
      assert.strictEqual(res.download.ok, true);
      assert.strictEqual(res.checksum.verified, false);
      assert.strictEqual(res.checksum.error, 'sha256_mismatch');
      assert.strictEqual(res.deletion.ok, true);
      assert.strictEqual(res.deletion.verifiedGone, true);
      assert.strictEqual(adapter.objects.size, 0);
      assertNoSecrets(res);
    });
  });

  // 6. Failed deletion
  await test('6. Failed deletion reports deletion_failed and verifiedGone=false', async () => {
    const adapter = new MockProbeAdapter();
    adapter.failDelete = new Error('Delete denied');
    const store = new MlArtifactStoreService({ adapter });
    await withEnv(VALID_PROD_ENV, async () => {
      const res = await store.runConnectivityDiagnostic();
      assert.strictEqual(res.status, 'FAIL');
      assert.strictEqual(res.failureReason, 'deletion_failed');
      assert.strictEqual(res.upload.ok, true);
      assert.strictEqual(res.download.ok, true);
      assert.strictEqual(res.checksum.verified, true);
      assert.strictEqual(res.deletion.ok, false);
      assert.strictEqual(res.deletion.verifiedGone, false);
      assertNoSecrets(res);
    });
  });

  // 7. Deletion verification failure (still exists / head error)
  await test('7. Deletion verification failure does NOT report false PASS when HEAD fails or object remains', async () => {
    for (const mode of ['still_exists', 'auth_error'] as const) {
      const adapter = new MockProbeAdapter();
      adapter.headMode = mode;
      const store = new MlArtifactStoreService({ adapter });
      await withEnv(VALID_PROD_ENV, async () => {
        const res = await store.runConnectivityDiagnostic();
        assert.strictEqual(res.status, 'FAIL', mode);
        assert.strictEqual(res.failureReason, 'deletion_verification_failed', mode);
        assert.strictEqual(res.deletion.ok, true, mode);
        assert.strictEqual(res.deletion.verifiedGone, false, mode);
        assertNoSecrets(res);
      });
    }
  });

  // 8. Successful verification (does not touch existing private/ml-models/ objects)
  await test('8. Successful verification passes end-to-end, deletes only its own key, and preserves existing artifacts', async () => {
    const adapter = new MockProbeAdapter();
    const existingKey = 'private/ml-models/model_existing/model.pkl';
    adapter.objects.set(existingKey, Buffer.from('existing-production-model-bytes'));
    const store = new MlArtifactStoreService({ adapter });
    await withEnv(VALID_PROD_ENV, async () => {
      const res = await store.runConnectivityDiagnostic();
      assert.strictEqual(res.status, 'PASS');
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.failureReason, null);
      assert.ok(res.probeKey?.startsWith('private/ml-connectivity-probes/probe-'));
      assert.ok(!res.probeKey?.includes('ml-models'));
      assert.strictEqual(res.configuration.ok, true);
      assert.strictEqual(res.configuration.bucket, 'souqnaa-ml-production');
      assert.strictEqual(res.configuration.endpointHost, 'https://account123.r2.cloudflarestorage.com');
      assert.strictEqual(res.upload.ok, true);
      assert.strictEqual(res.download.ok, true);
      assert.strictEqual(res.download.sizeMatched, true);
      assert.strictEqual(res.checksum.verified, true);
      assert.strictEqual(res.checksum.actualSha256, res.upload.expectedSha256);
      assert.strictEqual(res.deletion.ok, true);
      assert.strictEqual(res.deletion.verifiedGone, true);
      assert.strictEqual(res.deletion.headStatusCode, 404);
      // Only its own probe key was touched — existing model artifact untouched!
      assert.deepStrictEqual(adapter.deleteCalls, [res.probeKey]);
      assert.deepStrictEqual(adapter.putCalls, [res.probeKey]);
      assert.strictEqual(
        adapter.objects.get(existingKey)?.toString(),
        'existing-production-model-bytes'
      );
      assertNoSecrets(res);
    });
  });

  // 8b. Staging success (strictly uses souqnaa-ml-staging and private/ml-connectivity-probes/)
  await test('8b. Staging verification passes end-to-end against souqnaa-ml-staging with isolated probe key', async () => {
    const adapter = new MockProbeAdapter();
    const existingKey = 'private/ml-models/model_staging_existing/model.pkl';
    adapter.objects.set(existingKey, Buffer.from('existing-staging-model-bytes'));
    const store = new MlArtifactStoreService({ adapter });
    await withEnv(VALID_STAGING_ENV, async () => {
      const res = await store.runConnectivityDiagnostic();
      assert.strictEqual(res.status, 'PASS');
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.configuration.environment, 'staging');
      assert.strictEqual(res.configuration.isStaging, true);
      assert.strictEqual(res.configuration.isProduction, false);
      assert.strictEqual(res.configuration.bucket, 'souqnaa-ml-staging');
      assert.strictEqual(res.configuration.expectedBucket, 'souqnaa-ml-staging');
      assert.ok(res.probeKey?.startsWith('private/ml-connectivity-probes/probe-'));
      assert.strictEqual(res.upload.ok, true);
      assert.strictEqual(res.download.ok, true);
      assert.strictEqual(res.checksum.verified, true);
      assert.strictEqual(res.deletion.ok, true);
      assert.strictEqual(res.deletion.verifiedGone, true);
      assert.strictEqual(
        adapter.objects.get(existingKey)?.toString(),
        'existing-staging-model-bytes'
      );
      assertNoSecrets(res);
    });
  });

  // 9. Authorization enforcement: unauthenticated=401, CUSTOMER=403, SELLER=403, ADMIN=allowed
  await test('9. Route requires authenticate + authorize(ADMIN); blocks unauthenticated, CUSTOMER, and SELLER', () => {
    const routesSrc = fs.readFileSync(
      path.resolve(__dirname, '../routes/admin-recommendation.routes.ts'),
      'utf8'
    );
    const useIdx = routesSrc.indexOf("adminRecommendationRoutes.use(authenticate, authorize('ADMIN'))");
    const diagIdx = routesSrc.indexOf("'/diagnostics/r2-connectivity'");
    assert.ok(useIdx >= 0, 'Must enforce authenticate + authorize(ADMIN) middleware');
    assert.ok(diagIdx > useIdx, 'Diagnostic route must be registered after ADMIN middleware');

    const guard = authorize('ADMIN');
    const checkRole = (user?: { role: string }) => {
      let nextErr: any = 'NOT_CALLED';
      guard({ user } as any, {} as any, (err?: any) => {
        nextErr = err ?? null;
      });
      return nextErr;
    };

    assert.strictEqual(checkRole(undefined)?.statusCode, 401);
    assert.strictEqual(checkRole({ role: 'CUSTOMER' })?.statusCode, 403);
    assert.strictEqual(checkRole({ role: 'SELLER' })?.statusCode, 403);
    assert.strictEqual(checkRole({ role: 'ADMIN' }), null);
  });

  console.log(`\nSUMMARY: ${passed}/${total} R2 CONNECTIVITY DIAGNOSTIC TESTS PASSED`);
}

run().catch((err) => {
  console.error('Fatal test error:', err);
  process.exitCode = 1;
});

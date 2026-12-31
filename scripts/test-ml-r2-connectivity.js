/**
 * SOUQNAA — Standalone Production Cloudflare R2 Connectivity Probe
 *
 * SAFETY GUARANTEES:
 *  - Requires explicit `--execute` flag before making ANY network request.
 *  - Uses ONLY explicit REC_ML_* environment variables (zero fallback to public media `sogana` or AWS_*).
 *  - Uploads a uniquely named temporary JSON object strictly under `private/ml-connectivity-probes/`
 *    (completely outside `private/ml-models/` so existing model artifacts/manifests can never be touched).
 *  - Downloads the object back and verifies exact byte length + constant-time SHA-256 match.
 *  - Deletes ONLY its own temporary key in `finally`, then confirms 404 via HeadObject.
 *  - Never calls ListObjects, never touches PostgreSQL, never triggers training or promotion.
 *  - Never prints credentials or secret values.
 *
 * Usage (after review, inside Render Shell or with explicit production REC_ML_* env vars):
 *   Dry-run config check (no network calls):
 *     node scripts/test-ml-r2-connectivity.js
 *
 *   Live connectivity probe (PUT -> GET + SHA-256 -> DELETE -> HEAD confirm gone):
 *     node scripts/test-ml-r2-connectivity.js --execute
 */

'use strict';

const crypto = require('crypto');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} = require('@aws-sdk/client-s3');

const PROBE_PREFIX = 'private/ml-connectivity-probes';
const MAX_PROBE_BYTES = 16 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function timingSafeHexEqual(a, b) {
  const na = String(a || '').trim().toLowerCase();
  const nb = String(b || '').trim().toLowerCase();
  if (!na || !nb || na.length !== nb.length) return false;
  return crypto.timingSafeEqual(Buffer.from(na, 'utf8'), Buffer.from(nb, 'utf8'));
}

function redactEndpoint(raw) {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '<invalid-endpoint-url>';
  }
}

async function streamToBuffer(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    stream.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        reject(new Error(`Downloaded probe exceeds max size (${maxBytes} bytes)`));
        return;
      }
      chunks.push(buf);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function validateConfig() {
  const env = (process.env.REC_ML_ENVIRONMENT || process.env.APP_ENV || '').trim().toLowerCase();
  const strict = process.env.REC_ML_STRICT_STORAGE_ISOLATION === 'true';
  const provider = (process.env.REC_ML_STORAGE_PROVIDER || '').trim().toLowerCase();
  const endpoint = (process.env.REC_ML_S3_ENDPOINT || '').trim();
  const bucket = (process.env.REC_ML_S3_BUCKET || '').trim();
  const region = (process.env.REC_ML_S3_REGION || 'auto').trim();
  const accessKeyId = (process.env.REC_ML_S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.REC_ML_S3_SECRET_ACCESS_KEY || '').trim();

  const errors = [];
  if (env !== 'production') {
    errors.push(`REC_ML_ENVIRONMENT must be "production" (got "${env || '<unset>'}")`);
  }
  if (!strict) {
    errors.push('REC_ML_STRICT_STORAGE_ISOLATION must be "true"');
  }
  if (provider !== 's3' && provider !== 'r2') {
    errors.push(`REC_ML_STORAGE_PROVIDER must be "s3" or "r2" (got "${provider || '<unset>'}")`);
  }
  if (!endpoint || !endpoint.startsWith('https://')) {
    errors.push('REC_ML_S3_ENDPOINT must be a valid https:// URL');
  }
  if (!bucket) {
    errors.push('REC_ML_S3_BUCKET is not set');
  } else {
    const bLower = bucket.toLowerCase();
    if (bLower === 'sogana') {
      errors.push('Refusing public media bucket "sogana" for private ML artifacts');
    }
    if (bLower === 'souqnaa-ml-staging' || /-staging$/i.test(bLower)) {
      errors.push(`Refusing staging bucket "${bucket}" in production probe`);
    }
  }
  if (!accessKeyId) errors.push('REC_ML_S3_ACCESS_KEY_ID is not set');
  if (!secretAccessKey) errors.push('REC_ML_S3_SECRET_ACCESS_KEY is not set');

  return {
    ok: errors.length === 0,
    errors,
    config: { env, strict, provider, endpoint, bucket, region, accessKeyId, secretAccessKey },
  };
}

async function runWithTimeout(client, command) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await client.send(command, { abortSignal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const execute = process.argv.includes('--execute');
  const check = validateConfig();

  const summary = {
    mode: execute ? 'execute' : 'dry-run',
    environment: check.config.env || null,
    strictIsolation: check.config.strict,
    provider: check.config.provider || null,
    endpointHost: check.config.endpoint ? redactEndpoint(check.config.endpoint) : null,
    bucket: check.config.bucket || null,
    region: check.config.region || null,
    credentialsPresent: Boolean(check.config.accessKeyId && check.config.secretAccessKey),
    configValid: check.ok,
    configErrors: check.errors,
  };

  if (!check.ok) {
    console.error(JSON.stringify({ ok: false, ...summary }, null, 2));
    process.exit(1);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const nonce = crypto.randomUUID();
  const probeKey = `${PROBE_PREFIX}/probe-${stamp}-${nonce}.json`;

  if (!execute) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          ...summary,
          plannedProbeKey: probeKey,
          note: 'Dry-run complete. No network requests made. Re-run with --execute after review.',
        },
        null,
        2
      )
    );
    return;
  }

  const payloadObj = {
    purpose: 'souqnaa_ml_r2_connectivity_probe',
    nonce,
    createdAt: new Date().toISOString(),
  };
  const payloadBuf = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const expectedSha256 = sha256Hex(payloadBuf);

  const client = new S3Client({
    region: check.config.region,
    endpoint: check.config.endpoint,
    credentials: {
      accessKeyId: check.config.accessKeyId,
      secretAccessKey: check.config.secretAccessKey,
    },
    forcePathStyle: true,
  });

  const result = {
    ok: false,
    ...summary,
    probeKey,
    sizeBytes: payloadBuf.length,
    expectedSha256,
    uploaded: false,
    downloaded: false,
    sizeMatched: false,
    checksumMatched: false,
    deleted: false,
    deletionVerifiedGone: false,
    error: null,
  };

  try {
    // 1. PUT uniquely named temporary probe object
    await runWithTimeout(
      client,
      new PutObjectCommand({
        Bucket: check.config.bucket,
        Key: probeKey,
        Body: payloadBuf,
        ContentType: 'application/json',
        CacheControl: 'private, no-store',
      })
    );
    result.uploaded = true;

    // 2. GET back and verify exact size + SHA-256
    const getRes = await runWithTimeout(
      client,
      new GetObjectCommand({
        Bucket: check.config.bucket,
        Key: probeKey,
      })
    );
    const downloadedBuf = await streamToBuffer(getRes.Body, MAX_PROBE_BYTES);
    result.downloaded = true;
    result.sizeMatched = downloadedBuf.length === payloadBuf.length;
    const actualSha256 = sha256Hex(downloadedBuf);
    result.actualSha256 = actualSha256;
    result.checksumMatched = timingSafeHexEqual(actualSha256, expectedSha256);

    if (!result.sizeMatched || !result.checksumMatched) {
      throw new Error('Probe integrity verification failed (size or SHA-256 mismatch)');
    }
  } catch (err) {
    result.error = {
      name: err && err.name ? String(err.name) : 'Error',
      httpStatusCode: (err && err.$metadata && err.$metadata.httpStatusCode) || null,
      message: err && err.message ? String(err.message).slice(0, 200) : 'Unknown error',
    };
  } finally {
    // 3. Always delete ONLY this probe's exact temporary key
    if (result.uploaded) {
      try {
        await runWithTimeout(
          client,
          new DeleteObjectCommand({
            Bucket: check.config.bucket,
            Key: probeKey,
          })
        );
        result.deleted = true;
      } catch (delErr) {
        result.deleteError = delErr && delErr.message ? String(delErr.message).slice(0, 160) : 'Delete failed';
      }

      // 4. Confirm deletion via HeadObject (expect 404 / NotFound)
      if (result.deleted) {
        try {
          await runWithTimeout(
            client,
            new HeadObjectCommand({
              Bucket: check.config.bucket,
              Key: probeKey,
            })
          );
          result.deletionVerifiedGone = false;
        } catch (headErr) {
          const code = headErr && headErr.$metadata && headErr.$metadata.httpStatusCode;
          const name = headErr && headErr.name;
          if (code === 404 || name === 'NotFound' || name === 'NoSuchKey') {
            result.deletionVerifiedGone = true;
          }
        }
      }
    }
  }

  result.ok = Boolean(
    result.uploaded &&
      result.downloaded &&
      result.sizeMatched &&
      result.checksumMatched &&
      result.deleted &&
      result.deletionVerifiedGone &&
      !result.error
  );

  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err && err.message ? String(err.message).slice(0, 200) : 'Fatal error' }));
  process.exit(1);
});

/**
 * SOUQNAA — Durable ML Artifact Store Service
 *
 * Stores and verifies LightFM model artifacts outside ephemeral container storage
 * using the existing S3-compatible / Cloudflare R2 configuration (`config.storage.s3`),
 * isolated strictly under the private prefix `private/ml-models/<modelVersion>/`.
 *
 * Security & Integrity Guarantees:
 *  - Never stores model binaries in PostgreSQL.
 *  - Never exposes storage credentials, keys, or signed URLs to mobile clients.
 *  - Uses `private, no-store` Cache-Control on every uploaded artifact.
 *  - Performs SHA-256 checksum verification on both upload read-back and retrieval.
 *  - Writes an immutable manifest last so partial uploads are never treated as active.
 *  - Validates `modelVersion` strictly against path traversal.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { config } from '../../../config';

const VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;
const PRIVATE_PREFIX = 'private/ml-models';
const CONNECTIVITY_PROBE_PREFIX = 'private/ml-connectivity-probes';
const MAX_PROBE_BYTES = 16 * 1024; // 16 KB hard cap for temporary probe objects
const DEFAULT_PROBE_TIMEOUT_MS = 10_000;
const DIAGNOSTIC_ALLOWED_BUCKETS: Readonly<Record<'production' | 'staging', string>> = {
  production: 'souqnaa-ml-production',
  staging: 'souqnaa-ml-staging',
};
const MAX_MODEL_BYTES = 50 * 1024 * 1024; // 50 MB hard cap
const MAX_JSON_BYTES = 2 * 1024 * 1024;   // 2 MB hard cap
const MANIFEST_SCHEMA_VERSION = '2.0';
const CANONICAL_MODEL_FILENAME = 'model.pkl';

export type MlEnvironment = 'production' | 'staging' | 'development';

export interface ArtifactManifest {
  schemaVersion?: string;
  modelVersion: string;
  algorithm: string;
  modelFilename?: string;
  sha256: string;
  sizeBytes: number;
  storageType: 's3_r2_private';
  environment?: MlEnvironment;
  bucket: string;
  modelKey: string;
  metadataKey: string;
  evalKey?: string;
  trainingMetadata?: Record<string, any>;
  evaluationMetadata?: Record<string, any>;
  createdAt?: string;
  uploadedAt: string;
}

export interface ArtifactVerificationResult {
  ok: boolean;
  reason?: string;
  sha256?: string;
  sizeBytes?: number;
  storageUri?: string;
  manifest?: ArtifactManifest;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const normA = (a || '').trim().toLowerCase();
  const normB = (b || '').trim().toLowerCase();
  if (!normA || !normB || normA.length !== normB.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(normA, 'utf8'), Buffer.from(normB, 'utf8'));
  } catch {
    return false;
  }
}

async function streamToBuffer(stream: NodeJS.ReadableStream, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    stream.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        reject(new Error(`Artifact exceeds maximum size (${maxBytes} bytes)`));
        return;
      }
      chunks.push(buf);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

export interface ObjectStoreAdapter {
  putObject(key: string, body: Buffer, contentType: string, cacheControl: string, timeoutMs?: number): Promise<void>;
  getObject(key: string, maxBytes: number, timeoutMs?: number): Promise<Buffer>;
  headObject(key: string, timeoutMs?: number): Promise<{ exists: boolean; contentLength?: number }>;
  headObjectStrict?(
    key: string,
    timeoutMs?: number
  ): Promise<{ exists: boolean; notFound: boolean; httpStatusCode: number | null; error?: string }>;
  deleteObject(key: string, timeoutMs?: number): Promise<void>;
}

export interface R2ConnectivityDiagnosticResult {
  status: 'PASS' | 'FAIL';
  ok: boolean;
  checkedAt: string;
  durationMs: number;
  probeKey: string | null;
  configuration: {
    ok: boolean;
    environment: MlEnvironment;
    isProduction: boolean;
    isStaging: boolean;
    strictIsolation: boolean;
    durableStoreConfigured: boolean;
    provider: string | null;
    endpointHost: string | null;
    bucket: string | null;
    expectedBucket: string | null;
    region: string | null;
    credentialsPresent: boolean;
    errors: string[];
  };
  upload: {
    attempted: boolean;
    ok: boolean;
    sizeBytes: number;
    expectedSha256: string | null;
    error: string | null;
  };
  download: {
    attempted: boolean;
    ok: boolean;
    sizeBytes: number | null;
    sizeMatched: boolean;
    error: string | null;
  };
  checksum: {
    verified: boolean;
    actualSha256: string | null;
    error: string | null;
  };
  deletion: {
    attempted: boolean;
    ok: boolean;
    verifiedGone: boolean;
    headStatusCode: number | null;
    error: string | null;
  };
  failureReason: string | null;
}

function redactEndpointOrigin(raw: string): string | null {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

function sanitizeDiagnosticError(err: any, secrets: string[]): string {
  let msg = err?.name ? `${String(err.name)}: ${String(err?.message || 'error')}` : String(err?.message || err || 'error');
  for (const s of secrets) {
    if (s && s.length >= 4) {
      msg = msg.split(s).join('[REDACTED]');
    }
  }
  const code = err?.$metadata?.httpStatusCode;
  if (typeof code === 'number' && !msg.includes(String(code))) {
    msg = `[HTTP ${code}] ${msg}`;
  }
  return msg.slice(0, 200);
}

export class MlArtifactStoreService {
  private s3Client: S3Client | null = null;
  private customAdapter: ObjectStoreAdapter | null = null;

  constructor(options?: { adapter?: ObjectStoreAdapter }) {
    if (options?.adapter) {
      this.customAdapter = options.adapter;
    }
  }

  static validateModelVersion(version: string): string {
    const v = (version || '').trim();
    if (!VERSION_PATTERN.test(v) || v.includes('..')) {
      throw new Error(`Invalid modelVersion format: "${v}"`);
    }
    return v;
  }

  getEnvironmentName(): MlEnvironment {
    const raw = (
      process.env.REC_ML_ENVIRONMENT ||
      process.env.APP_ENV ||
      process.env.NODE_ENV ||
      'development'
    )
      .trim()
      .toLowerCase();
    if (raw === 'staging') return 'staging';
    if (raw === 'production') return 'production';
    return 'development';
  }

  isStrictStagingIsolation(): boolean {
    const env = (process.env.REC_ML_ENVIRONMENT || process.env.APP_ENV || '').trim().toLowerCase();
    return env === 'staging' || process.env.REC_ML_STRICT_STORAGE_ISOLATION === 'true';
  }

  /**
   * Validates that a target bucket never violates environment or public-media isolation.
   */
  private isBucketAllowedForEnvironment(bucket: string, env: MlEnvironment, strict: boolean): boolean {
    const b = bucket.trim().toLowerCase();
    if (!b) return false;
    // Never store private ML artifacts in the public media bucket when strict isolation is active
    if (strict && b === 'sogana') return false;
    if (env === 'staging') {
      if (b === 'sogana' || b === 'souqnaa-ml-production' || /-(production|prod)$/i.test(b)) {
        return false;
      }
    }
    if (env === 'production') {
      if (b === 'souqnaa-ml-staging' || /-staging$/i.test(b)) {
        return false;
      }
      if (strict && b === 'sogana') {
        return false;
      }
    }
    return true;
  }

  private resolveStorageConfig(): {
    provider: string;
    endpoint: string;
    accessKeyId: string;
    secretAccessKey: string;
    region: string;
    bucket: string;
  } | null {
    const env = this.getEnvironmentName();
    const strict = this.isStrictStagingIsolation() || env === 'staging';
    const provider = strict
      ? (process.env.REC_ML_STORAGE_PROVIDER || '').trim().toLowerCase()
      : (process.env.REC_ML_STORAGE_PROVIDER || config.storage.provider || '').trim().toLowerCase();
    if (provider !== 's3' && provider !== 'r2') return null;

    const endpoint = strict
      ? (process.env.REC_ML_S3_ENDPOINT || '').trim()
      : (process.env.REC_ML_S3_ENDPOINT?.trim() || config.storage.s3.endpoint || '').trim();
    const accessKeyId = strict
      ? (process.env.REC_ML_S3_ACCESS_KEY_ID || '').trim()
      : (process.env.REC_ML_S3_ACCESS_KEY_ID?.trim() || config.storage.s3.accessKeyId || '').trim();
    const secretAccessKey = strict
      ? (process.env.REC_ML_S3_SECRET_ACCESS_KEY || '').trim()
      : (process.env.REC_ML_S3_SECRET_ACCESS_KEY?.trim() || config.storage.s3.secretAccessKey || '').trim();
    const region = (process.env.REC_ML_S3_REGION?.trim() || config.storage.s3.region || 'auto').trim();
    const bucket = strict
      ? (process.env.REC_ML_S3_BUCKET || '').trim()
      : (process.env.REC_ML_S3_BUCKET?.trim() || config.storage.s3.bucket || '').trim();

    if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) return null;
    if (!this.isBucketAllowedForEnvironment(bucket, env, strict)) return null;

    return { provider, endpoint, accessKeyId, secretAccessKey, region, bucket };
  }

  getBucketNameOrNull(): string | null {
    const cfg = this.resolveStorageConfig();
    return cfg ? cfg.bucket : null;
  }

  getBucketName(): string {
    const b = this.getBucketNameOrNull();
    if (b) return b;
    if (this.isStrictStagingIsolation()) {
      const env = this.getEnvironmentName();
      throw new Error(
        `Strict ML storage isolation requires explicit REC_ML_STORAGE_PROVIDER, REC_ML_S3_ENDPOINT, REC_ML_S3_BUCKET (dedicated for ${env}), REC_ML_S3_ACCESS_KEY_ID, and REC_ML_S3_SECRET_ACCESS_KEY`
      );
    }
    return process.env.REC_ML_S3_BUCKET?.trim() || config.storage.s3.bucket || '';
  }

  isDurableStoreConfigured(): boolean {
    if (this.customAdapter) return true;
    return this.resolveStorageConfig() !== null;
  }

  private getAdapter(): ObjectStoreAdapter {
    if (this.customAdapter) return this.customAdapter;
    const cfg = this.resolveStorageConfig();
    if (!cfg) {
      throw new Error(
        this.isStrictStagingIsolation()
          ? 'Staging ML object store requires explicit REC_ML_STORAGE_PROVIDER, REC_ML_S3_ENDPOINT, REC_ML_S3_BUCKET (non-production), REC_ML_S3_ACCESS_KEY_ID, and REC_ML_S3_SECRET_ACCESS_KEY'
          : 'Durable ML object store is not configured (requires STORAGE_PROVIDER=s3 and valid R2/S3 credentials)'
      );
    }
    if (!this.s3Client) {
      this.s3Client = new S3Client({
        region: cfg.region,
        endpoint: cfg.endpoint,
        credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
        forcePathStyle: true,
      });
    }
    const client = this.s3Client;
    const bucket = cfg.bucket;
    const sendWithTimeout = async <T>(command: any, timeoutMs?: number): Promise<T> => {
      if (!timeoutMs || timeoutMs <= 0) {
        return (await client.send(command)) as T;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return (await client.send(command, { abortSignal: controller.signal })) as T;
      } finally {
        clearTimeout(timer);
      }
    };
    return {
      async putObject(key, body, contentType, cacheControl, timeoutMs) {
        await sendWithTimeout(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentType: contentType,
            CacheControl: cacheControl,
          }),
          timeoutMs
        );
      },
      async getObject(key, maxBytes, timeoutMs) {
        const res = await sendWithTimeout<any>(new GetObjectCommand({ Bucket: bucket, Key: key }), timeoutMs);
        return streamToBuffer(res.Body as unknown as NodeJS.ReadableStream, maxBytes);
      },
      async headObject(key, timeoutMs) {
        try {
          const head = await sendWithTimeout<any>(new HeadObjectCommand({ Bucket: bucket, Key: key }), timeoutMs);
          return { exists: true, contentLength: head.ContentLength };
        } catch {
          return { exists: false };
        }
      },
      async headObjectStrict(key, timeoutMs) {
        try {
          await sendWithTimeout(new HeadObjectCommand({ Bucket: bucket, Key: key }), timeoutMs);
          return { exists: true, notFound: false, httpStatusCode: 200 };
        } catch (err: any) {
          const status = typeof err?.$metadata?.httpStatusCode === 'number' ? err.$metadata.httpStatusCode : null;
          const name = String(err?.name || '');
          if (status === 404 || name === 'NotFound' || name === 'NoSuchKey') {
            return { exists: false, notFound: true, httpStatusCode: status ?? 404 };
          }
          return {
            exists: false,
            notFound: false,
            httpStatusCode: status,
            error: sanitizeDiagnosticError(err, [cfg.accessKeyId, cfg.secretAccessKey]),
          };
        }
      },
      async deleteObject(key, timeoutMs) {
        await sendWithTimeout(new DeleteObjectCommand({ Bucket: bucket, Key: key }), timeoutMs);
      },
    };
  }

  getObjectPrefix(modelVersion: string): string {
    const safeVersion = MlArtifactStoreService.validateModelVersion(modelVersion);
    return `${PRIVATE_PREFIX}/${safeVersion}`;
  }

  getArtifactUri(key: string): string {
    return `s3://${this.getBucketName()}/${key.replace(/^\/+/, '')}`;
  }

  /**
   * Atomically uploads model binary + metadata + optional evaluation report,
   * reads back the uploaded binary to verify SHA-256, and writes `manifest.json` last.
   */
  async uploadModelArtifact(params: {
    modelVersion: string;
    algorithm: string;
    modelBuffer: Buffer;
    metadata: Record<string, any>;
    evaluationReport?: Record<string, any>;
  }): Promise<ArtifactVerificationResult> {
    const safeVersion = MlArtifactStoreService.validateModelVersion(params.modelVersion);
    if (!Buffer.isBuffer(params.modelBuffer) || params.modelBuffer.length === 0) {
      return { ok: false, reason: 'empty_model_buffer' };
    }
    if (params.modelBuffer.length > MAX_MODEL_BYTES) {
      return { ok: false, reason: 'model_exceeds_max_size' };
    }

    const adapter = this.getAdapter();
    const prefix = this.getObjectPrefix(safeVersion);
    const expectedSha = sha256Hex(params.modelBuffer);
    const nonce = crypto.randomBytes(6).toString('hex');

    const modelKey = `${prefix}/${CANONICAL_MODEL_FILENAME}`;
    const tmpModelKey = `${prefix}/.${safeVersion}.${nonce}.tmp`;
    const metadataKey = `${prefix}/metadata.json`;
    const evalKey = params.evaluationReport ? `${prefix}/evaluation_metrics.json` : undefined;
    const manifestKey = `${prefix}/manifest.json`;
    const envName = this.getEnvironmentName();
    const nowIso = new Date().toISOString();

    const enrichedMeta = {
      ...params.metadata,
      modelVersion: safeVersion,
      algorithm: params.algorithm,
      modelFilename: CANONICAL_MODEL_FILENAME,
      environment: envName,
      sha256: expectedSha,
      sizeBytes: params.modelBuffer.length,
    };

    let manifestCommitted = false;
    const writtenKeys: string[] = [];
    try {
      // 1. Stage binary under temp key first and verify integrity via read-back
      await adapter.putObject(tmpModelKey, params.modelBuffer, 'application/octet-stream', 'private, no-store');
      const stagedReadback = await adapter.getObject(tmpModelKey, MAX_MODEL_BYTES);
      const stagedSha = sha256Hex(stagedReadback);
      if (!timingSafeHexEqual(stagedSha, expectedSha)) {
        await adapter.deleteObject(tmpModelKey).catch(() => {});
        return { ok: false, reason: 'upload_checksum_mismatch' };
      }

      // 2. Write final binary, metadata, and evaluation report (track for orphan cleanup if manifest not committed)
      await adapter.putObject(modelKey, params.modelBuffer, 'application/octet-stream', 'private, no-store');
      writtenKeys.push(modelKey);
      await adapter.putObject(
        metadataKey,
        Buffer.from(JSON.stringify(enrichedMeta, null, 2), 'utf8'),
        'application/json',
        'private, no-store'
      );
      writtenKeys.push(metadataKey);
      if (evalKey && params.evaluationReport) {
        await adapter.putObject(
          evalKey,
          Buffer.from(JSON.stringify(params.evaluationReport, null, 2), 'utf8'),
          'application/json',
          'private, no-store'
        );
        writtenKeys.push(evalKey);
      }

      // 3. Re-verify final object checksum before publishing manifest
      const finalReadback = await adapter.getObject(modelKey, MAX_MODEL_BYTES);
      if (!timingSafeHexEqual(sha256Hex(finalReadback), expectedSha)) {
        await adapter.deleteObject(tmpModelKey).catch(() => {});
        await Promise.allSettled(writtenKeys.map((k) => adapter.deleteObject(k)));
        return { ok: false, reason: 'final_readback_checksum_mismatch' };
      }

      const manifest: ArtifactManifest = {
        schemaVersion: MANIFEST_SCHEMA_VERSION,
        modelVersion: safeVersion,
        algorithm: params.algorithm,
        modelFilename: CANONICAL_MODEL_FILENAME,
        sha256: expectedSha,
        sizeBytes: params.modelBuffer.length,
        storageType: 's3_r2_private',
        environment: envName,
        bucket: this.getBucketName(),
        modelKey,
        metadataKey,
        evalKey,
        trainingMetadata: {
          dataSource: params.metadata?.dataSource ?? null,
          trainedAt: params.metadata?.trainedAt ?? null,
          num_users: params.metadata?.num_users ?? null,
          num_items: params.metadata?.num_items ?? null,
          parameters: params.metadata?.parameters ?? null,
        },
        evaluationMetadata: params.evaluationReport
          ? {
              status: params.evaluationReport.status ?? null,
              evaluationSufficiencyStatus: params.evaluationReport.evaluationSufficiencyStatus ?? null,
              sufficiencyPassed: params.evaluationReport.sufficiencyPassed ?? null,
              beatsPopularityNDCG10: params.evaluationReport.beatsPopularityNDCG10 ?? null,
              ndcg10: params.evaluationReport['NDCG@10'] ?? null,
              popularityBaselineNdcg10: params.evaluationReport.popularityBaseline?.['NDCG@10'] ?? null,
              sampleSizes: params.evaluationReport.sampleSizes ?? null,
            }
          : undefined,
        createdAt: nowIso,
        uploadedAt: nowIso,
      };

      // 4. Commit manifest last (atomic visibility marker)
      await adapter.putObject(
        manifestKey,
        Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
        'application/json',
        'private, no-store'
      );
      manifestCommitted = true;
      await adapter.deleteObject(tmpModelKey).catch(() => {});

      return {
        ok: true,
        sha256: expectedSha,
        sizeBytes: params.modelBuffer.length,
        storageUri: this.getArtifactUri(modelKey),
        manifest,
      };
    } catch (err: any) {
      await adapter.deleteObject(tmpModelKey).catch(() => {});
      if (!manifestCommitted && writtenKeys.length > 0) {
        await Promise.allSettled(writtenKeys.map((k) => adapter.deleteObject(k)));
      }
      return {
        ok: false,
        reason: err?.message ? `storage_upload_error:${String(err.message).slice(0, 120)}` : 'storage_upload_error',
      };
    }
  }

  /**
   * Retrieves and strictly verifies a model artifact and its metadata against its manifest SHA-256.
   */
  async downloadAndVerifyModelArtifact(
    modelVersion: string,
    expectedSha256?: string
  ): Promise<{
    ok: boolean;
    reason?: string;
    modelBuffer?: Buffer;
    metadata?: Record<string, any>;
    evaluationReport?: Record<string, any>;
    manifest?: ArtifactManifest;
  }> {
    let safeVersion: string;
    try {
      safeVersion = MlArtifactStoreService.validateModelVersion(modelVersion);
    } catch {
      return { ok: false, reason: 'invalid_model_version' };
    }

    const adapter = this.getAdapter();
    const prefix = this.getObjectPrefix(safeVersion);
    const manifestKey = `${prefix}/manifest.json`;

    try {
      const head = await adapter.headObject(manifestKey);
      if (!head.exists) {
        return { ok: false, reason: 'manifest_missing' };
      }

      const manifestBuf = await adapter.getObject(manifestKey, MAX_JSON_BYTES);
      const manifest = JSON.parse(manifestBuf.toString('utf8')) as ArtifactManifest;
      if (
        !manifest ||
        manifest.modelVersion !== safeVersion ||
        !manifest.sha256 ||
        !SHA256_HEX_PATTERN.test(manifest.sha256) ||
        !manifest.modelKey ||
        !manifest.metadataKey
      ) {
        return { ok: false, reason: 'invalid_manifest' };
      }
      if (
        !manifest.modelKey.startsWith(`${PRIVATE_PREFIX}/${safeVersion}/`) ||
        manifest.modelKey.includes('..') ||
        !manifest.metadataKey.startsWith(`${PRIVATE_PREFIX}/${safeVersion}/`) ||
        manifest.metadataKey.includes('..')
      ) {
        return { ok: false, reason: 'manifest_key_scope_violation' };
      }
      if (
        typeof manifest.sizeBytes !== 'number' ||
        !Number.isFinite(manifest.sizeBytes) ||
        manifest.sizeBytes <= 0 ||
        manifest.sizeBytes > MAX_MODEL_BYTES
      ) {
        return { ok: false, reason: 'invalid_manifest_size' };
      }
      const currentEnv = this.getEnvironmentName();
      if (
        manifest.environment &&
        (currentEnv === 'production' || currentEnv === 'staging') &&
        manifest.environment !== currentEnv
      ) {
        return { ok: false, reason: 'manifest_environment_mismatch' };
      }

      if (expectedSha256 && !timingSafeHexEqual(manifest.sha256, expectedSha256)) {
        return { ok: false, reason: 'manifest_checksum_mismatch' };
      }

      const modelBuffer = await adapter.getObject(manifest.modelKey, MAX_MODEL_BYTES);
      if (modelBuffer.length !== manifest.sizeBytes) {
        return { ok: false, reason: 'artifact_size_mismatch' };
      }
      const actualSha = sha256Hex(modelBuffer);
      if (!timingSafeHexEqual(actualSha, manifest.sha256)) {
        return { ok: false, reason: 'artifact_checksum_mismatch' };
      }

      const metadataBuf = await adapter.getObject(manifest.metadataKey, MAX_JSON_BYTES);
      const metadata = JSON.parse(metadataBuf.toString('utf8'));
      if (metadata?.modelVersion && metadata.modelVersion !== safeVersion) {
        return { ok: false, reason: 'metadata_version_mismatch' };
      }

      let evaluationReport: Record<string, any> | undefined;
      if (manifest.evalKey) {
        try {
          const evalBuf = await adapter.getObject(manifest.evalKey, MAX_JSON_BYTES);
          evaluationReport = JSON.parse(evalBuf.toString('utf8'));
        } catch {
          // Optional report missing should not falsely declare a verified binary corrupted
        }
      }

      return {
        ok: true,
        modelBuffer,
        metadata,
        evaluationReport,
        manifest,
      };
    } catch (err: any) {
      return {
        ok: false,
        reason: err?.message ? `storage_retrieve_error:${String(err.message).slice(0, 120)}` : 'storage_retrieve_error',
      };
    }
  }

  /**
   * Syncs a verified model version from the durable private store into a local directory
   * atomically (temp file + rename) for the Python FastAPI process.
   */
  async syncToLocalDir(
    modelVersion: string,
    targetDir: string,
    expectedSha256?: string
  ): Promise<ArtifactVerificationResult> {
    const res = await this.downloadAndVerifyModelArtifact(modelVersion, expectedSha256);
    if (!res.ok || !res.modelBuffer || !res.metadata || !res.manifest) {
      return { ok: false, reason: res.reason || 'sync_failed' };
    }

    const safeVersion = MlArtifactStoreService.validateModelVersion(modelVersion);
    fs.mkdirSync(targetDir, { recursive: true });

    const writeAtomic = (filename: string, content: Buffer) => {
      const dest = path.join(targetDir, filename);
      const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, content);
      fs.renameSync(tmp, dest);
    };

    // Safely clean abandoned *.tmp staging files only (never remove active or rollback artifacts)
    try {
      for (const entry of fs.readdirSync(targetDir)) {
        if (entry.endsWith('.tmp')) {
          fs.rmSync(path.join(targetDir, entry), { force: true });
        }
      }
    } catch {}

    writeAtomic(`${safeVersion}.pkl`, res.modelBuffer);
    writeAtomic('metadata.json', Buffer.from(JSON.stringify(res.metadata, null, 2), 'utf8'));
    if (res.evaluationReport) {
      writeAtomic('evaluation_metrics.json', Buffer.from(JSON.stringify(res.evaluationReport, null, 2), 'utf8'));
    }

    return {
      ok: true,
      sha256: res.manifest.sha256,
      sizeBytes: res.manifest.sizeBytes,
      storageUri: this.getArtifactUri(res.manifest.modelKey),
      manifest: res.manifest,
    };
  }

  /**
   * Startup retrieval helper for fresh containers:
   *  1. Reads the active production model row from PostgreSQL.
   *  2. Verifies its `artifactPath` uses the configured private S3/R2 bucket & version prefix.
   *  3. Downloads manifest, model binary, metadata, and evaluation report with SHA-256 verification.
   *  4. Atomically writes files into `targetDir` only after all integrity checks pass.
   */
  async syncActiveProductionModelFromDb(
    targetDir: string,
    dbLookup?: () => Promise<{ modelVersion: string; artifactPath: string | null; parameters: string | null } | null>
  ): Promise<ArtifactVerificationResult & { modelVersion?: string }> {
    if (!this.isDurableStoreConfigured()) {
      return { ok: false, reason: 'durable_store_not_configured' };
    }

    let active: { modelVersion: string; artifactPath: string | null; parameters: string | null } | null = null;
    try {
      if (dbLookup) {
        active = await dbLookup();
      } else {
        const { prisma } = await import('../../../database/prisma');
        active = await prisma.recommendationModel.findFirst({
          where: { isProduction: true, status: 'ACTIVE' },
          orderBy: { trainedAt: 'desc' },
          select: { modelVersion: true, artifactPath: true, parameters: true },
        });
      }
    } catch (err: any) {
      return { ok: false, reason: `db_lookup_failed:${String(err?.message || err).slice(0, 100)}` };
    }

    if (!active || !active.modelVersion) {
      return { ok: false, reason: 'no_active_production_model' };
    }

    let safeVersion: string;
    try {
      safeVersion = MlArtifactStoreService.validateModelVersion(active.modelVersion);
    } catch {
      return { ok: false, reason: 'invalid_active_model_version' };
    }

    const uri = (active.artifactPath || '').trim();
    if (!uri.startsWith('s3://')) {
      return { ok: false, reason: 'active_model_not_durable_s3_uri', modelVersion: safeVersion };
    }

    const bucket = this.getBucketName();
    const expectedPrefix = `s3://${bucket}/${PRIVATE_PREFIX}/${safeVersion}/`;
    if (!uri.startsWith(expectedPrefix)) {
      return { ok: false, reason: 'active_model_bucket_or_prefix_mismatch', modelVersion: safeVersion };
    }

    let expectedSha256: string | undefined;
    if (active.parameters) {
      try {
        const params = JSON.parse(active.parameters);
        if (typeof params?.sha256 === 'string' && params.sha256.trim().length === 64) {
          expectedSha256 = params.sha256.trim();
        }
      } catch {}
    }

    const syncRes = await this.syncToLocalDir(safeVersion, targetDir, expectedSha256);
    return { ...syncRes, modelVersion: safeVersion };
  }

  /**
   * TEMPORARY PRODUCTION/STAGING-SAFE R2 CONNECTIVITY DIAGNOSTIC.
   *
   * Strictly verifies:
   *  - Explicit `staging` or `production` environment + explicit `REC_ML_STRICT_STORAGE_ISOLATION=true`
   *    + exact environment-dedicated bucket match (`souqnaa-ml-staging` or `souqnaa-ml-production`).
   *  - PutObject -> GetObject -> SHA-256 verification under `private/ml-connectivity-probes/`.
   *  - Guaranteed DeleteObject cleanup (only its own unique key) + strict HeadObject 404 check.
   * Never lists buckets/objects, never touches `private/ml-models/`, never writes to PostgreSQL,
   * and never returns or logs credentials.
   */
  async runConnectivityDiagnostic(options?: { timeoutMs?: number }): Promise<R2ConnectivityDiagnosticResult> {
    const startedAt = Date.now();
    const timeoutMs = Math.max(500, Math.min(20_000, Math.floor(options?.timeoutMs || DEFAULT_PROBE_TIMEOUT_MS)));

    const explicitEnv = (process.env.REC_ML_ENVIRONMENT || process.env.APP_ENV || '').trim().toLowerCase();
    const env = this.getEnvironmentName();
    const strictFlagExplicit = process.env.REC_ML_STRICT_STORAGE_ISOLATION === 'true';
    const strict = strictFlagExplicit && this.isStrictStagingIsolation();
    const rawProvider = (process.env.REC_ML_STORAGE_PROVIDER || '').trim().toLowerCase();
    const rawEndpoint = (process.env.REC_ML_S3_ENDPOINT || '').trim();
    const rawBucket = (process.env.REC_ML_S3_BUCKET || '').trim();
    const rawRegion = (process.env.REC_ML_S3_REGION || 'auto').trim();
    const rawAccessKey = (process.env.REC_ML_S3_ACCESS_KEY_ID || '').trim();
    const rawSecretKey = (process.env.REC_ML_S3_SECRET_ACCESS_KEY || '').trim();
    const secrets = [rawAccessKey, rawSecretKey];

    const expectedBucket =
      env === 'production' || env === 'staging' ? DIAGNOSTIC_ALLOWED_BUCKETS[env] : null;

    const configErrors: string[] = [];
    if (explicitEnv !== 'production' && explicitEnv !== 'staging') {
      configErrors.push(`unsupported_diagnostic_environment:${explicitEnv || env}`);
    } else if (env !== explicitEnv) {
      configErrors.push(`environment_mismatch:${env}!=${explicitEnv}`);
    }
    if (!strictFlagExplicit) {
      configErrors.push('strict_storage_isolation_disabled');
    }
    if (rawProvider !== 's3' && rawProvider !== 'r2') {
      configErrors.push('invalid_or_missing_REC_ML_STORAGE_PROVIDER');
    }
    const endpointHost = rawEndpoint ? redactEndpointOrigin(rawEndpoint) : null;
    if (!rawEndpoint || !rawEndpoint.startsWith('https://') || !endpointHost) {
      configErrors.push('invalid_or_missing_REC_ML_S3_ENDPOINT');
    }
    if (!rawBucket) {
      configErrors.push('missing_REC_ML_S3_BUCKET');
    } else if (expectedBucket && rawBucket !== expectedBucket) {
      configErrors.push(
        this.isBucketAllowedForEnvironment(rawBucket, env, true)
          ? 'unexpected_bucket_for_environment'
          : 'disallowed_bucket_for_environment'
      );
    } else if (!this.isBucketAllowedForEnvironment(rawBucket, env, true)) {
      configErrors.push('disallowed_bucket_for_environment');
    }
    const credentialsPresent = Boolean(rawAccessKey && rawSecretKey);
    if (!credentialsPresent) {
      configErrors.push('missing_r2_credentials');
    }
    const durableConfigured = this.isDurableStoreConfigured();
    if (!durableConfigured) {
      configErrors.push('durable_store_not_configured');
    }

    const baseResult: R2ConnectivityDiagnosticResult = {
      status: 'FAIL',
      ok: false,
      checkedAt: new Date(startedAt).toISOString(),
      durationMs: 0,
      probeKey: null,
      configuration: {
        ok: configErrors.length === 0,
        environment: env,
        isProduction: env === 'production',
        isStaging: env === 'staging',
        strictIsolation: strict,
        durableStoreConfigured: durableConfigured,
        provider: rawProvider || null,
        endpointHost,
        bucket: rawBucket || null,
        expectedBucket,
        region: rawRegion || null,
        credentialsPresent,
        errors: configErrors,
      },
      upload: { attempted: false, ok: false, sizeBytes: 0, expectedSha256: null, error: null },
      download: { attempted: false, ok: false, sizeBytes: null, sizeMatched: false, error: null },
      checksum: { verified: false, actualSha256: null, error: null },
      deletion: { attempted: false, ok: false, verifiedGone: false, headStatusCode: null, error: null },
      failureReason: null,
    };

    if (configErrors.length > 0) {
      baseResult.failureReason = 'invalid_configuration';
      baseResult.durationMs = Date.now() - startedAt;
      return baseResult;
    }

    const nonce = crypto.randomUUID();
    const stamp = new Date(startedAt).toISOString().replace(/[:.]/g, '-');
    const probeKey = `${CONNECTIVITY_PROBE_PREFIX}/probe-${stamp}-${nonce}.json`;
    baseResult.probeKey = probeKey;

    const payloadBuf = Buffer.from(
      JSON.stringify({
        purpose: 'souqnaa_ml_r2_connectivity_diagnostic',
        nonce,
        createdAt: new Date(startedAt).toISOString(),
      }),
      'utf8'
    );
    const expectedSha = sha256Hex(payloadBuf);
    baseResult.upload.sizeBytes = payloadBuf.length;
    baseResult.upload.expectedSha256 = expectedSha;

    const withAdapterTimeout = <T>(promise: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`TimeoutError: operation exceeded ${timeoutMs}ms`)), timeoutMs);
        promise.then(
          (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          (e) => {
            clearTimeout(timer);
            reject(e);
          }
        );
      });

    let adapter: ObjectStoreAdapter;
    try {
      adapter = this.getAdapter();
    } catch (err: any) {
      baseResult.failureReason = 'adapter_init_failed';
      baseResult.configuration.ok = false;
      baseResult.configuration.errors.push(sanitizeDiagnosticError(err, secrets));
      baseResult.durationMs = Date.now() - startedAt;
      return baseResult;
    }

    try {
      // 1. PUT uniquely named temporary probe object
      baseResult.upload.attempted = true;
      await withAdapterTimeout(
        adapter.putObject(probeKey, payloadBuf, 'application/json', 'private, no-store', timeoutMs)
      );
      baseResult.upload.ok = true;

      // 2. GET back and verify exact byte length + constant-time SHA-256 checksum
      baseResult.download.attempted = true;
      const downloadedBuf = await withAdapterTimeout(adapter.getObject(probeKey, MAX_PROBE_BYTES, timeoutMs));
      baseResult.download.ok = true;
      baseResult.download.sizeBytes = downloadedBuf.length;
      baseResult.download.sizeMatched = downloadedBuf.length === payloadBuf.length;

      const actualSha = sha256Hex(downloadedBuf);
      baseResult.checksum.actualSha256 = actualSha;
      if (!baseResult.download.sizeMatched) {
        baseResult.checksum.verified = false;
        baseResult.checksum.error = 'size_mismatch';
        baseResult.failureReason = 'checksum_mismatch';
      } else if (!timingSafeHexEqual(actualSha, expectedSha)) {
        baseResult.checksum.verified = false;
        baseResult.checksum.error = 'sha256_mismatch';
        baseResult.failureReason = 'checksum_mismatch';
      } else {
        baseResult.checksum.verified = true;
      }
    } catch (err: any) {
      const safeErr = sanitizeDiagnosticError(err, secrets);
      if (!baseResult.upload.ok) {
        baseResult.upload.error = safeErr;
        baseResult.failureReason = 'upload_failed';
      } else if (!baseResult.download.ok) {
        baseResult.download.error = safeErr;
        baseResult.failureReason = 'download_failed';
      } else {
        baseResult.checksum.error = safeErr;
        baseResult.failureReason = 'checksum_verification_failed';
      }
    } finally {
      // 3. Always attempt cleanup of ONLY this probe's unique temporary key after any upload attempt
      if (baseResult.upload.attempted) {
        baseResult.deletion.attempted = true;
        try {
          await withAdapterTimeout(adapter.deleteObject(probeKey, timeoutMs));
          baseResult.deletion.ok = true;
        } catch (delErr: any) {
          baseResult.deletion.error = sanitizeDiagnosticError(delErr, secrets);
          if (!baseResult.failureReason) {
            baseResult.failureReason = 'deletion_failed';
          }
        }

        // 4. Confirm the temporary object no longer exists
        if (baseResult.deletion.ok) {
          try {
            if (typeof adapter.headObjectStrict === 'function') {
              const head = await withAdapterTimeout(adapter.headObjectStrict(probeKey, timeoutMs));
              baseResult.deletion.headStatusCode = head.httpStatusCode;
              if (head.notFound) {
                baseResult.deletion.verifiedGone = true;
              } else if (head.exists) {
                baseResult.deletion.verifiedGone = false;
                baseResult.deletion.error = 'probe_object_still_exists_after_delete';
                if (!baseResult.failureReason) baseResult.failureReason = 'deletion_verification_failed';
              } else {
                baseResult.deletion.verifiedGone = false;
                baseResult.deletion.error = head.error || 'head_verification_error';
                if (!baseResult.failureReason) baseResult.failureReason = 'deletion_verification_failed';
              }
            } else {
              const head = await withAdapterTimeout(adapter.headObject(probeKey, timeoutMs));
              baseResult.deletion.verifiedGone = !head.exists;
              if (head.exists) {
                baseResult.deletion.error = 'probe_object_still_exists_after_delete';
                if (!baseResult.failureReason) baseResult.failureReason = 'deletion_verification_failed';
              }
            }
          } catch (headErr: any) {
            baseResult.deletion.verifiedGone = false;
            baseResult.deletion.error = sanitizeDiagnosticError(headErr, secrets);
            if (!baseResult.failureReason) baseResult.failureReason = 'deletion_verification_failed';
          }
        }
      }
    }

    const allPassed = Boolean(
      baseResult.configuration.ok &&
        baseResult.upload.ok &&
        baseResult.download.ok &&
        baseResult.download.sizeMatched &&
        baseResult.checksum.verified &&
        baseResult.deletion.ok &&
        baseResult.deletion.verifiedGone &&
        !baseResult.failureReason
    );
    baseResult.ok = allPassed;
    baseResult.status = allPassed ? 'PASS' : 'FAIL';
    baseResult.durationMs = Date.now() - startedAt;
    return baseResult;
  }
}

export const mlArtifactStoreService = new MlArtifactStoreService();

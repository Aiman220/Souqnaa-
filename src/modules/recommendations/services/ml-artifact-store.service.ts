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
const PRIVATE_PREFIX = 'private/ml-models';
const MAX_MODEL_BYTES = 50 * 1024 * 1024; // 50 MB hard cap
const MAX_JSON_BYTES = 2 * 1024 * 1024;   // 2 MB hard cap

export interface ArtifactManifest {
  modelVersion: string;
  algorithm: string;
  sha256: string;
  sizeBytes: number;
  storageType: 's3_r2_private';
  bucket: string;
  modelKey: string;
  metadataKey: string;
  evalKey?: string;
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
  putObject(key: string, body: Buffer, contentType: string, cacheControl: string): Promise<void>;
  getObject(key: string, maxBytes: number): Promise<Buffer>;
  headObject(key: string): Promise<{ exists: boolean; contentLength?: number }>;
  deleteObject(key: string): Promise<void>;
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

  isStrictStagingIsolation(): boolean {
    const env = (process.env.REC_ML_ENVIRONMENT || process.env.APP_ENV || '').trim().toLowerCase();
    return env === 'staging' || process.env.REC_ML_STRICT_STORAGE_ISOLATION === 'true';
  }

  private resolveStorageConfig(): {
    provider: string;
    endpoint: string;
    accessKeyId: string;
    secretAccessKey: string;
    region: string;
    bucket: string;
  } | null {
    const strict = this.isStrictStagingIsolation();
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
    // Block staging from accidentally targeting the hardcoded production media bucket
    if (strict && bucket.toLowerCase() === 'sogana') return null;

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
      throw new Error('REC_ML_S3_BUCKET must be explicitly set to a dedicated non-production bucket in staging');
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
    return {
      async putObject(key, body, contentType, cacheControl) {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentType: contentType,
            CacheControl: cacheControl,
          })
        );
      },
      async getObject(key, maxBytes) {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        return streamToBuffer(res.Body as unknown as NodeJS.ReadableStream, maxBytes);
      },
      async headObject(key) {
        try {
          const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
          return { exists: true, contentLength: head.ContentLength };
        } catch {
          return { exists: false };
        }
      },
      async deleteObject(key) {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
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

    const modelKey = `${prefix}/${safeVersion}.pkl`;
    const tmpModelKey = `${prefix}/.${safeVersion}.${nonce}.tmp`;
    const metadataKey = `${prefix}/metadata.json`;
    const evalKey = params.evaluationReport ? `${prefix}/evaluation_metrics.json` : undefined;
    const manifestKey = `${prefix}/manifest.json`;

    const enrichedMeta = {
      ...params.metadata,
      modelVersion: safeVersion,
      algorithm: params.algorithm,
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
        modelVersion: safeVersion,
        algorithm: params.algorithm,
        sha256: expectedSha,
        sizeBytes: params.modelBuffer.length,
        storageType: 's3_r2_private',
        bucket: this.getBucketName(),
        modelKey,
        metadataKey,
        evalKey,
        uploadedAt: new Date().toISOString(),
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
      if (!manifest || manifest.modelVersion !== safeVersion || !manifest.sha256 || !manifest.modelKey) {
        return { ok: false, reason: 'invalid_manifest' };
      }
      if (!manifest.modelKey.startsWith(`${PRIVATE_PREFIX}/${safeVersion}/`)) {
        return { ok: false, reason: 'manifest_key_scope_violation' };
      }

      if (expectedSha256 && !timingSafeHexEqual(manifest.sha256, expectedSha256)) {
        return { ok: false, reason: 'manifest_checksum_mismatch' };
      }

      const modelBuffer = await adapter.getObject(manifest.modelKey, MAX_MODEL_BYTES);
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
}

export const mlArtifactStoreService = new MlArtifactStoreService();

/**
 * SOUQNAA — Internal ML Artifact CLI Bridge
 *
 * Allows Python training/export workflows and container startup to upload,
 * verify, and sync model artifacts against the private S3/R2 object store
 * using @aws-sdk/client-s3 (zero boto3 dependency required).
 *
 * Never prints credentials or signed URLs.
 */

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

// Load backend .env when running compiled dist/scripts/ml-artifact-cli.js locally.
// override: false ensures platform-injected env vars (e.g. Render) always take precedence.
for (const envCandidate of [
  path.resolve(__dirname, '../.env'),
  path.resolve(__dirname, '../../.env'),
]) {
  if (fs.existsSync(envCandidate)) {
    dotenv.config({ path: envCandidate, override: false });
    break;
  }
}

import { mlArtifactStoreService } from '../src/modules/recommendations/services/ml-artifact-store.service';

async function main() {
  const [cmd, ...args] = process.argv.slice(2);

  if (cmd === 'upload') {
    const modelsDir = args[0] || path.resolve(__dirname, '../recommendations/models');
    const metaPath = path.join(modelsDir, 'metadata.json');
    if (!fs.existsSync(metaPath)) {
      console.error(JSON.stringify({ ok: false, reason: 'metadata_missing' }));
      process.exit(1);
    }
    const metadata = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const modelVersion = String(metadata.modelVersion || '');
    const algorithm = String(metadata.algorithm || 'LIGHTFM_WARP_HYBRID');
    const modelPath = path.join(modelsDir, `${modelVersion}.pkl`);
    if (!fs.existsSync(modelPath)) {
      console.error(JSON.stringify({ ok: false, reason: 'model_binary_missing' }));
      process.exit(1);
    }
    const evalPath = path.join(modelsDir, 'evaluation_metrics.json');
    const evaluationReport = fs.existsSync(evalPath)
      ? JSON.parse(fs.readFileSync(evalPath, 'utf8'))
      : undefined;

    if (!mlArtifactStoreService.isDurableStoreConfigured()) {
      console.error(JSON.stringify({ ok: false, reason: 'durable_store_not_configured' }));
      process.exit(2);
    }

    const res = await mlArtifactStoreService.uploadModelArtifact({
      modelVersion,
      algorithm,
      modelBuffer: fs.readFileSync(modelPath),
      metadata,
      evaluationReport,
    });
    console.log(JSON.stringify(res));
    process.exit(res.ok ? 0 : 1);
  }

  if (cmd === 'sync') {
    const modelVersion = args[0] || '';
    const targetDir = args[1] || path.resolve(__dirname, '../recommendations/models');
    const expectedSha = args[2] || undefined;
    const res = await mlArtifactStoreService.syncToLocalDir(modelVersion, targetDir, expectedSha);
    console.log(JSON.stringify(res));
    process.exit(res.ok ? 0 : 1);
  }

  if (cmd === 'sync-active') {
    const targetDir = args[0] || path.resolve(__dirname, '../recommendations/models');
    const res = await mlArtifactStoreService.syncActiveProductionModelFromDb(targetDir);
    console.log(JSON.stringify(res));
    process.exit(res.ok ? 0 : 1);
  }

  if (cmd === 'status') {
    console.log(
      JSON.stringify({
        ok: true,
        durableStoreConfigured: mlArtifactStoreService.isDurableStoreConfigured(),
        bucket: mlArtifactStoreService.getBucketNameOrNull(),
        environment: process.env.REC_ML_ENVIRONMENT || process.env.APP_ENV || process.env.NODE_ENV || 'development',
        strictIsolation: mlArtifactStoreService.isStrictStagingIsolation(),
      })
    );
    process.exit(0);
  }

  console.error(JSON.stringify({ ok: false, reason: 'usage: upload|sync|sync-active|status' }));
  process.exit(1);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, reason: String(err?.message || err).slice(0, 120) }));
  process.exit(1);
});

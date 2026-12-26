/**
 * SOUQNAA — Internal ML Artifact CLI Bridge
 *
 * Allows Python training/export workflows to upload/verify/sync model artifacts
 * against the existing private S3/R2 object store using @aws-sdk/client-s3,
 * avoiding a duplicate boto3 dependency inside the production Docker image.
 *
 * Never prints credentials or signed URLs.
 */

import fs from 'fs';
import path from 'path';
import { mlArtifactStoreService } from '../modules/recommendations/services/ml-artifact-store.service';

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

  if (cmd === 'status') {
    console.log(
      JSON.stringify({
        ok: true,
        durableStoreConfigured: mlArtifactStoreService.isDurableStoreConfigured(),
        bucket: mlArtifactStoreService.getBucketName(),
      })
    );
    process.exit(0);
  }

  console.error(JSON.stringify({ ok: false, reason: 'usage: upload|sync|status' }));
  process.exit(1);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, reason: String(err?.message || err).slice(0, 120) }));
  process.exit(1);
});

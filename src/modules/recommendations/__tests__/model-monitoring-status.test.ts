/**
 * SOUQNAA — Model Registry, Artifact Status & Evaluation Accuracy Tests
 *
 * Pure unit tests (zero DB writes, zero Redis, zero R2, zero Render calls, zero training).
 * Covers all 12 required audit scenarios plus URI redaction and NDCG@10=1 fail-closed check.
 */

import assert from 'assert';
import { buildModelInfoSnapshot, ModelInfoInput } from '../services/recommendation-monitoring.service';
import { modelRegistryService, redactArtifactUri } from '../services/model-registry.service';
import { PythonMlHealthSnapshot } from '../services/python-bridge.service';

const VALID_SHA = 'a'.repeat(64);
const WRONG_SHA = 'b'.repeat(64);

const BASE_PYTHON_UNLOADED: PythonMlHealthSnapshot = {
  status: 'degraded',
  enabled: true,
  modelLoaded: false,
  modelVersion: 'none',
  dataSource: 'unknown',
  latencyMs: 3,
  circuitOpen: false,
  inFlightRequests: 0,
  maxConcurrency: 4,
  lastFallbackReason: 'no_model_loaded',
  lastSuccessfulLoadAt: null,
  lastSuccessfulDownloadAt: null,
  lastLoadError: 'insufficient_evaluation_data',
  artifactSha256: null,
  artifactStorageType: 'none',
  checksumStatus: 'missing',
  sufficiencyStatus: 'INSUFFICIENT_DATA',
};

const ELIGIBLE_EVAL = {
  status: 'EVALUATED_HOLDOUT',
  evaluationSufficiencyStatus: 'SUFFICIENT',
  sufficiencyPassed: true,
  sufficiencyReasons: [],
  pairOverlapCount: 0,
  beatsPopularityNDCG10: true,
  'NDCG@10': 0.42,
  popularityBaseline: { 'NDCG@10': 0.31 },
  sampleSizes: { uniqueUsers: 120, evalUsers: 80, trainPairs: 900, testPairs: 250, uniqueItems: 45, purchaseEvents: 60 },
};

const INSUFFICIENT_EVAL_NDCG_ONE = {
  status: 'INSUFFICIENT_DATA',
  evaluationSufficiencyStatus: 'INSUFFICIENT_DATA',
  sufficiencyPassed: false,
  sufficiencyReasons: ['eval_users_below_min:2<50', 'test_pairs_below_min:3<200'],
  pairOverlapCount: 0,
  beatsPopularityNDCG10: false,
  rawBeatsPopularityNDCG10: true,
  'NDCG@10': 1,
  popularityBaseline: { 'NDCG@10': 0.5 },
  sampleSizes: { uniqueUsers: 2, evalUsers: 2, trainPairs: 5, testPairs: 3, uniqueItems: 4, purchaseEvents: 1 },
};

function makeInput(overrides: Partial<ModelInfoInput>): ModelInfoInput {
  return {
    localMeta: null,
    evalReport: null,
    localArtifactExistsForVersion: () => false,
    computeLocalSha256ForVersion: () => null,
    activeProductionModel: null,
    latestRegisteredModel: null,
    dbUnavailable: false,
    pythonHealth: BASE_PYTHON_UNLOADED,
    lastModelLoadedAtFallback: null,
    remoteArtifactUrl: null,
    remoteMetadataUrl: null,
    ...overrides,
  };
}

let total = 0;
let passed = 0;
function test(name: string, fn: () => void) {
  total++;
  try {
    fn();
    passed++;
    console.log(`  ✓ PASS: ${name}`);
  } catch (err: any) {
    console.error(`  ✗ FAIL: ${name} -> ${err?.message || err}`);
    process.exitCode = 1;
  }
}

console.log('==========================================================');
console.log('SOUQNAA MODEL REGISTRY & ARTIFACT STATUS AUDIT — 12 TESTS');
console.log('==========================================================\n');

// 1. Candidate artifact available but model not loaded
test('1. Candidate artifact available locally but model not loaded', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      localMeta: {
        modelVersion: 'model_cand_20261226_162245_21594b',
        algorithm: 'LIGHTFM_WARP_HYBRID',
        dataSource: 'postgresql',
        trainedAt: '2026-12-26T16:22:45Z',
      },
      evalReport: INSUFFICIENT_EVAL_NDCG_ONE,
      localArtifactExistsForVersion: (v) => v === 'model_cand_20261226_162245_21594b',
    })
  );
  assert.strictEqual(snap.candidateModelVersion, 'model_cand_20261226_162245_21594b');
  assert.strictEqual(snap.activeProductionVersion, null);
  assert.strictEqual(snap.pythonLoadedModelVersion, null);
  assert.strictEqual(snap.modelLoaded, false);
  assert.strictEqual(snap.modelRole, 'CANDIDATE');
  assert.strictEqual(snap.artifactStatus, 'ARTIFACT_LOCAL_ONLY');
  assert.strictEqual(snap.artifactIsTemporary, true);
  assert.strictEqual(snap.checksumStatus, 'CHECKSUM_MISSING');
  assert.strictEqual(snap.promotionEligible, false);
  assert.strictEqual(snap.inferenceOperational, false);
  assert.ok(snap.statusFlags.includes('CANDIDATE'));
  assert.ok(snap.statusFlags.includes('ARTIFACT_LOCAL_ONLY'));
  assert.ok(snap.statusFlags.includes('INSUFFICIENT_DATA'));
  assert.ok(!snap.statusFlags.includes('LOADED_IN_MEMORY'));
  assert.ok(!snap.statusFlags.includes('ACTIVE_PRODUCTION'));
});

// 2. Model loaded with matching version
test('2. Model loaded with matching active production registry version', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      activeProductionModel: {
        modelVersion: 'model_prod_v3',
        algorithm: 'LIGHTFM_WARP_HYBRID',
        status: 'ACTIVE',
        isProduction: true,
        artifactPath: 's3://souqna-ml-bucket/private/ml-models/model_prod_v3/model_prod_v3.pkl',
        parameters: JSON.stringify({ sha256: VALID_SHA }),
        metrics: JSON.stringify(ELIGIBLE_EVAL),
        trainedAt: new Date('2026-12-25T10:00:00Z'),
      },
      pythonHealth: {
        ...BASE_PYTHON_UNLOADED,
        status: 'healthy',
        modelLoaded: true,
        modelVersion: 'model_prod_v3',
        dataSource: 'postgresql',
        lastSuccessfulLoadAt: '2026-12-25T10:05:00Z',
        lastSuccessfulDownloadAt: '2026-12-25T10:04:55Z',
        lastLoadError: null,
        checksumStatus: 'verified',
      },
    })
  );
  assert.strictEqual(snap.activeProductionVersion, 'model_prod_v3');
  assert.strictEqual(snap.pythonLoadedModelVersion, 'model_prod_v3');
  assert.strictEqual(snap.loadedVersionMatchesRegistry, true);
  assert.strictEqual(snap.versionMismatchDetected, false);
  assert.strictEqual(snap.inferenceOperational, true);
  assert.strictEqual(snap.artifactStatus, 'ARTIFACT_DURABLE');
  assert.strictEqual(snap.checksumStatus, 'CHECKSUM_VERIFIED');
  assert.ok(snap.statusFlags.includes('ACTIVE_PRODUCTION'));
  assert.ok(snap.statusFlags.includes('LOADED_IN_MEMORY'));
  assert.ok(snap.statusFlags.includes('ARTIFACT_DURABLE'));
  assert.ok(snap.statusFlags.includes('CHECKSUM_VERIFIED'));
});

// 3. Model loaded with mismatched registry version
test('3. Model loaded with mismatched registry version', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      activeProductionModel: {
        modelVersion: 'model_prod_v4',
        algorithm: 'LIGHTFM_WARP_HYBRID',
        status: 'ACTIVE',
        isProduction: true,
        artifactPath: 's3://souqna-ml-bucket/private/ml-models/model_prod_v4/model_prod_v4.pkl',
        parameters: JSON.stringify({ sha256: VALID_SHA }),
        metrics: JSON.stringify(ELIGIBLE_EVAL),
      },
      pythonHealth: {
        ...BASE_PYTHON_UNLOADED,
        status: 'healthy',
        modelLoaded: true,
        modelVersion: 'model_prod_v3',
        lastLoadError: null,
        checksumStatus: 'verified',
      },
    })
  );
  assert.strictEqual(snap.activeProductionVersion, 'model_prod_v4');
  assert.strictEqual(snap.pythonLoadedModelVersion, 'model_prod_v3');
  assert.strictEqual(snap.loadedVersionMatchesRegistry, false);
  assert.strictEqual(snap.versionMismatchDetected, true);
  assert.strictEqual(snap.inferenceOperational, false);
  // Checksum from v3 must NOT falsely verify v4
  assert.strictEqual(snap.checksumStatus, 'CHECKSUM_MISSING');
  assert.ok(snap.statusFlags.includes('ACTIVE_PRODUCTION'));
  assert.ok(snap.statusFlags.includes('LOADED_IN_MEMORY'));
  assert.ok(!snap.statusFlags.includes('CHECKSUM_VERIFIED'));
});

// 4. Durable artifact available
test('4. Durable R2/S3 artifact available with redacted URI', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      latestRegisteredModel: {
        modelVersion: 'model_reg_v2',
        algorithm: 'LIGHTFM_WARP_HYBRID',
        status: 'STAGED',
        isProduction: false,
        artifactPath: 's3://souqna-ml-private/private/ml-models/model_reg_v2/model_reg_v2.pkl?X-Amz-Signature=secret',
        parameters: JSON.stringify({ sha256: VALID_SHA }),
        metrics: JSON.stringify(ELIGIBLE_EVAL),
      },
    })
  );
  assert.strictEqual(snap.modelRole, 'REGISTERED');
  assert.strictEqual(snap.artifactStatus, 'ARTIFACT_DURABLE');
  assert.strictEqual(snap.artifactStorageProvider, 'r2_s3');
  assert.strictEqual(snap.artifactIsTemporary, false);
  assert.strictEqual(snap.artifactUri, 's3://souqna-ml-private/private/ml-models/model_reg_v2/model_reg_v2.pkl');
  assert.ok(!String(snap.artifactUri).includes('secret'));
  assert.ok(snap.statusFlags.includes('REGISTERED'));
  assert.ok(snap.statusFlags.includes('ARTIFACT_DURABLE'));
});

// 5. Ephemeral local artifact only
test('5. Ephemeral local artifact only is marked temporary', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      localMeta: {
        modelVersion: 'model_cand_local',
        algorithm: 'LIGHTFM_WARP_HYBRID',
        // Even if metadata claims s3_r2_private without an actual durable URI, never trust it!
        storageType: 's3_r2_private',
      },
      localArtifactExistsForVersion: (v) => v === 'model_cand_local',
    })
  );
  assert.strictEqual(snap.artifactStatus, 'ARTIFACT_LOCAL_ONLY');
  assert.strictEqual(snap.artifactStorageProvider, 'ephemeral_local_disk');
  assert.strictEqual(snap.artifactIsTemporary, true);
  assert.strictEqual(snap.durableArtifactConfigured, false);
  assert.ok(snap.statusFlags.includes('ARTIFACT_LOCAL_ONLY'));
  assert.ok(!snap.statusFlags.includes('ARTIFACT_DURABLE'));
});

// 6. Missing artifact
test('6. Missing artifact reported as ARTIFACT_MISSING', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      latestRegisteredModel: {
        modelVersion: 'model_ghost',
        algorithm: 'LIGHTFM_WARP_HYBRID',
        status: 'STAGED',
        isProduction: false,
        artifactPath: null,
        parameters: null,
        metrics: null,
      },
      localArtifactExistsForVersion: () => false,
    })
  );
  assert.strictEqual(snap.artifactAvailable, false);
  assert.strictEqual(snap.artifactStatus, 'ARTIFACT_MISSING');
  assert.strictEqual(snap.artifactStorageProvider, 'none');
  assert.ok(snap.statusFlags.includes('ARTIFACT_MISSING'));
  assert.ok(snap.promotionEligibilityReasons.includes('non_durable_artifact_storage'));
  assert.ok(snap.promotionEligibilityReasons.includes('missing_evaluation_metrics'));
  assert.ok(snap.promotionEligibilityReasons.includes('missing_or_invalid_artifact_sha256'));
});

// 7. Valid SHA-256
test('7. Valid matching SHA-256 sets CHECKSUM_VERIFIED', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      localMeta: { modelVersion: 'model_cand_ok', sha256: VALID_SHA },
      localArtifactExistsForVersion: (v) => v === 'model_cand_ok',
      computeLocalSha256ForVersion: (v) => (v === 'model_cand_ok' ? VALID_SHA : null),
    })
  );
  assert.strictEqual(snap.checksumStatus, 'CHECKSUM_VERIFIED');
  assert.strictEqual(snap.artifactSha256, VALID_SHA);
  assert.ok(snap.statusFlags.includes('CHECKSUM_VERIFIED'));
  assert.ok(!snap.statusFlags.includes('CHECKSUM_FAILED'));
});

// 8. Missing SHA-256
test('8. Missing SHA-256 does not report CHECKSUM_VERIFIED', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      localMeta: { modelVersion: 'model_cand_nosha' },
      localArtifactExistsForVersion: (v) => v === 'model_cand_nosha',
      computeLocalSha256ForVersion: (v) => (v === 'model_cand_nosha' ? VALID_SHA : null),
    })
  );
  assert.strictEqual(snap.checksumStatus, 'CHECKSUM_MISSING');
  assert.ok(!snap.statusFlags.includes('CHECKSUM_VERIFIED'));
  assert.ok(!snap.statusFlags.includes('CHECKSUM_FAILED'));
  assert.ok(snap.promotionEligibilityReasons.includes('missing_or_invalid_artifact_sha256'));
});

// 9. Failed checksum verification
test('9. Mismatched SHA-256 sets CHECKSUM_FAILED and blocks eligibility', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      latestRegisteredModel: {
        modelVersion: 'model_bad_sha',
        status: 'STAGED',
        isProduction: false,
        artifactPath: 's3://souqna-ml-bucket/private/ml-models/model_bad_sha/model_bad_sha.pkl',
        parameters: JSON.stringify({ sha256: VALID_SHA }),
        metrics: JSON.stringify(ELIGIBLE_EVAL),
      },
      localArtifactExistsForVersion: (v) => v === 'model_bad_sha',
      computeLocalSha256ForVersion: (v) => (v === 'model_bad_sha' ? WRONG_SHA : null),
    })
  );
  assert.strictEqual(snap.checksumStatus, 'CHECKSUM_FAILED');
  assert.strictEqual(snap.promotionEligible, false);
  assert.ok(snap.statusFlags.includes('CHECKSUM_FAILED'));
  assert.ok(snap.promotionEligibilityReasons.includes('artifact_checksum_mismatch'));
});

// 10. Insufficient evaluation data (even with NDCG@10 = 1)
test('10. INSUFFICIENT_DATA with NDCG@10=1 remains blocked with exact reasons', () => {
  const check = modelRegistryService.validatePromotionEligibility({
    artifactPath: 's3://souqna-ml-bucket/private/ml-models/m/m.pkl',
    parameters: { sha256: VALID_SHA },
    metrics: INSUFFICIENT_EVAL_NDCG_ONE,
  });
  assert.strictEqual(check.eligible, false);
  assert.ok(check.reasons.includes('insufficient_evaluation_data'));
  assert.ok(check.reasons.includes('eval_users_below_min:2<50'));
  assert.ok(check.reasons.includes('test_pairs_below_min:3<200'));
  assert.ok(check.reasons.includes('below_popularity_baseline'));

  const snap = buildModelInfoSnapshot(
    makeInput({
      localMeta: { modelVersion: 'model_cand_ndcg1', sha256: VALID_SHA },
      evalReport: INSUFFICIENT_EVAL_NDCG_ONE,
      localArtifactExistsForVersion: (v) => v === 'model_cand_ndcg1',
      computeLocalSha256ForVersion: () => VALID_SHA,
    })
  );
  assert.strictEqual(snap.ndcg10, 1);
  assert.strictEqual(snap.promotionEligible, false);
  assert.ok(snap.statusFlags.includes('INSUFFICIENT_DATA'));
  assert.ok(snap.promotionEligibilityReasons.includes('insufficient_evaluation_data'));
  assert.ok(snap.promotionEligibilityReasons.includes('non_durable_artifact_storage'));
});

// 11. Eligible evaluation but missing durable artifact
test('11. Eligible evaluation with local-only artifact is NOT promotion-eligible', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      localMeta: { modelVersion: 'model_cand_good_eval_local', sha256: VALID_SHA },
      evalReport: ELIGIBLE_EVAL,
      localArtifactExistsForVersion: (v) => v === 'model_cand_good_eval_local',
      computeLocalSha256ForVersion: () => VALID_SHA,
    })
  );
  assert.strictEqual(snap.evaluationSufficiencyStatus, 'SUFFICIENT');
  assert.strictEqual(snap.artifactStatus, 'ARTIFACT_LOCAL_ONLY');
  assert.strictEqual(snap.promotionEligible, false);
  assert.ok(snap.promotionEligibilityReasons.includes('non_durable_artifact_storage'));
});

// 12. Candidate model cannot be mistaken for active production model
test('12. Candidate model stays distinct from active production model', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      activeProductionModel: {
        modelVersion: 'model_prod_v1',
        algorithm: 'LIGHTFM_WARP_HYBRID',
        status: 'ACTIVE',
        isProduction: true,
        artifactPath: 's3://souqna-ml-bucket/private/ml-models/model_prod_v1/model_prod_v1.pkl',
        parameters: JSON.stringify({ sha256: VALID_SHA }),
        metrics: JSON.stringify(ELIGIBLE_EVAL),
      },
      localMeta: {
        modelVersion: 'model_cand_20261226_162245_21594b',
        algorithm: 'LIGHTFM_WARP_HYBRID',
      },
      evalReport: INSUFFICIENT_EVAL_NDCG_ONE,
      localArtifactExistsForVersion: (v) => v === 'model_cand_20261226_162245_21594b',
    })
  );
  assert.strictEqual(snap.modelVersion, 'model_prod_v1');
  assert.strictEqual(snap.activeProductionVersion, 'model_prod_v1');
  assert.strictEqual(snap.candidateModelVersion, 'model_cand_20261226_162245_21594b');
  assert.strictEqual(snap.modelRole, 'ACTIVE_PRODUCTION');
  // Candidate local file must NOT pollute active production's artifact status!
  assert.strictEqual(snap.artifactStatus, 'ARTIFACT_DURABLE');
  assert.strictEqual(snap.evaluationSufficiencyStatus, 'SUFFICIENT');
  assert.ok(snap.statusFlags.includes('ACTIVE_PRODUCTION'));
  assert.ok(snap.statusFlags.includes('CANDIDATE'));
  assert.ok(!snap.statusFlags.includes('INSUFFICIENT_DATA'));
});

// Bonus: URI redaction
test('Bonus: redactArtifactUri strips query strings, fragments, and absolute local paths', () => {
  assert.strictEqual(
    redactArtifactUri('https://cdn.example.com/models/v1.pkl?X-Amz-Credential=SECRET#frag'),
    'https://cdn.example.com/models/v1.pkl'
  );
  assert.strictEqual(
    redactArtifactUri('s3://my-bucket/private/ml-models/v1/v1.pkl?token=abc'),
    's3://my-bucket/private/ml-models/v1/v1.pkl'
  );
  assert.strictEqual(
    redactArtifactUri('/usr/src/app/recommendations/models/model_cand_1.pkl'),
    'ephemeral_local_disk://recommendations/models/model_cand_1.pkl'
  );
  assert.strictEqual(redactArtifactUri(null), null);
});

// 13. Legacy unverified active production model + separate latestCandidate summary
test('13. Legacy active production model flags legacyUnverifiedProductionModel and exposes separate candidateSummary', () => {
  const snap = buildModelInfoSnapshot(
    makeInput({
      activeProductionModel: {
        modelVersion: 'model_v1',
        algorithm: 'LIGHTFM_WARP_HYBRID',
        status: 'ACTIVE',
        isProduction: true,
        artifactPath: '/usr/src/app/recommendations/models/model_v1.pkl',
        parameters: JSON.stringify({ no_components: 32, loss: 'warp' }),
        metrics: JSON.stringify({ status: 'EVALUATED_HOLDOUT', trainPairs: 8, testPairs: 3, beatsPopularityNDCG10: true }),
      },
      latestCandidate: {
        modelVersion: 'model_cand_20261231_154022_40adba',
        status: 'INSUFFICIENT_DATA',
        promoted: false,
        gateReason: 'insufficient_evaluation_data',
        evaluationSufficiencyStatus: 'INSUFFICIENT_DATA',
        sufficiencyReasons: ['eval_users_below_min:2<50'],
        ndcg10: 0.25,
        popularityBaselineNdcg10: 0.3,
        trainedAt: '2026-12-31T15:40:22Z',
      },
      localArtifactExistsForVersion: () => false,
    })
  );
  assert.strictEqual(snap.activeProductionVersion, 'model_v1');
  assert.strictEqual(snap.candidateModelVersion, 'model_cand_20261231_154022_40adba');
  assert.strictEqual(snap.artifactStatus, 'ARTIFACT_MISSING');
  assert.strictEqual(snap.legacyUnverifiedProductionModel, true);
  assert.strictEqual(snap.promotionEligible, false);
  assert.ok(snap.promotionEligibilityReasons.includes('insufficient_evaluation_data'));
  assert.ok(snap.promotionEligibilityReasons.includes('non_durable_artifact_storage'));
  assert.ok(snap.promotionEligibilityReasons.includes('missing_or_invalid_artifact_sha256'));
  assert.ok(snap.candidateSummary);
  assert.strictEqual(snap.candidateSummary!.modelVersion, 'model_cand_20261231_154022_40adba');
  assert.strictEqual(snap.candidateSummary!.promoted, false);
  assert.strictEqual(snap.candidateSummary!.gateReason, 'insufficient_evaluation_data');
});

console.log(`\nSUMMARY: ${passed}/${total} TESTS PASSED`);

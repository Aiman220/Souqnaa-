/**
 * SOUQNAA — Recommendation Engine Monitoring Service
 *
 * Lightweight, bounded, PII-free monitoring layer reusing:
 *  - Existing PythonBridgeService health probe & fallback classification
 *  - Existing PostgreSQL models (RecommendationModel, RecommendationEvent, RecommendationMetric, AnalyticsEvent)
 *  - Existing AdminNotificationRouterService for cooldown-guarded alerts
 *
 * Reliability guarantee:
 *  - Recording methods NEVER throw and NEVER block recommendation responses.
 *  - All in-memory buffers are strictly bounded (zero unbounded growth).
 *  - Missing metrics are returned as `null`, never fabricated as `0`.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { prisma } from '../../../database/prisma';
import { redis } from '../../../database/redis';
import { pythonBridgeService, PythonMlHealthSnapshot } from './python-bridge.service';
import { modelRegistryService, redactArtifactUri } from './model-registry.service';
import { adminNotificationRouter } from '../../notifications/services/admin-notification-router.service';

export type ModelStatusFlag =
  | 'CANDIDATE'
  | 'REGISTERED'
  | 'ACTIVE_PRODUCTION'
  | 'LOADED_IN_MEMORY'
  | 'ARTIFACT_LOCAL_ONLY'
  | 'ARTIFACT_DURABLE'
  | 'ARTIFACT_MISSING'
  | 'CHECKSUM_VERIFIED'
  | 'CHECKSUM_FAILED'
  | 'INSUFFICIENT_DATA';

export type ModelRole = 'ACTIVE_PRODUCTION' | 'REGISTERED' | 'CANDIDATE' | 'NONE';
export type ArtifactStatus = 'ARTIFACT_DURABLE' | 'ARTIFACT_LOCAL_ONLY' | 'ARTIFACT_MISSING';
export type ArtifactStorageProvider = 'r2_s3' | 'https_object_store' | 'ephemeral_local_disk' | 'none';
export type ChecksumStatus = 'CHECKSUM_VERIFIED' | 'CHECKSUM_FAILED' | 'CHECKSUM_MISSING';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function timingSafeShaEqual(a: string, b: string): boolean {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(na) || !SHA256_HEX_RE.test(nb)) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(na, 'utf8'), Buffer.from(nb, 'utf8'));
  } catch {
    return false;
  }
}

function parseJsonSafe(raw: unknown): Record<string, any> | null {
  if (!raw) return null;
  if (typeof raw === 'object') return raw as Record<string, any>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

export interface ModelInfoInput {
  localMeta: Record<string, any> | null;
  evalReport: Record<string, any> | null;
  latestCandidate?: Record<string, any> | null;
  localArtifactExistsForVersion: (version: string) => boolean;
  computeLocalSha256ForVersion?: (version: string) => string | null;
  activeProductionModel: any | null;
  latestRegisteredModel: any | null;
  dbUnavailable: boolean;
  pythonHealth: PythonMlHealthSnapshot;
  lastModelLoadedAtFallback: string | null;
  remoteArtifactUrl?: string | null;
  remoteMetadataUrl?: string | null;
}

/**
 * Pure, side-effect-free builder that computes truthful, orthogonal status flags
 * separating candidate, registered, active production, loaded-in-memory, storage,
 * checksum verification, and evaluation sufficiency states.
 */
export function buildModelInfoSnapshot(input: ModelInfoInput) {
  const {
    localMeta,
    evalReport,
    latestCandidate,
    localArtifactExistsForVersion,
    computeLocalSha256ForVersion,
    activeProductionModel,
    latestRegisteredModel,
    dbUnavailable,
    pythonHealth,
    lastModelLoadedAtFallback,
  } = input;

  const isSafeVersion = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.trim().length > 0 &&
    v !== 'none' &&
    v !== 'unknown' &&
    !v.includes('/') &&
    !v.includes('\\') &&
    !v.includes('..');

  const activeProductionVersion =
    activeProductionModel &&
    activeProductionModel.isProduction === true &&
    activeProductionModel.status === 'ACTIVE' &&
    isSafeVersion(activeProductionModel.modelVersion)
      ? activeProductionModel.modelVersion.trim()
      : null;

  const registeredModelVersion =
    latestRegisteredModel &&
    latestRegisteredModel.isProduction !== true &&
    isSafeVersion(latestRegisteredModel.modelVersion)
      ? latestRegisteredModel.modelVersion.trim()
      : null;

  const localVersion = isSafeVersion(localMeta?.modelVersion) ? localMeta!.modelVersion.trim() : null;
  const latestCandVersion = isSafeVersion(latestCandidate?.modelVersion)
    ? latestCandidate!.modelVersion.trim()
    : null;
  const candidateModelVersion =
    localVersion && localVersion !== activeProductionVersion
      ? localVersion
      : latestCandVersion && latestCandVersion !== activeProductionVersion
        ? latestCandVersion
        : null;

  const pythonLoadedModelVersion =
    pythonHealth.modelLoaded && isSafeVersion(pythonHealth.modelVersion)
      ? pythonHealth.modelVersion.trim()
      : null;

  // Determine which model record we are inspecting for artifact/evaluation/eligibility.
  // Active production always takes precedence over candidate/registered records so a
  // rejected candidate on local disk can NEVER mask or impersonate active production.
  const modelRole: ModelRole = activeProductionVersion
    ? 'ACTIVE_PRODUCTION'
    : registeredModelVersion
      ? 'REGISTERED'
      : candidateModelVersion
        ? 'CANDIDATE'
        : 'NONE';

  const inspectedVersion =
    activeProductionVersion ||
    registeredModelVersion ||
    candidateModelVersion ||
    pythonLoadedModelVersion ||
    null;

  const inspectedDbModel =
    modelRole === 'ACTIVE_PRODUCTION'
      ? activeProductionModel
      : modelRole === 'REGISTERED'
        ? latestRegisteredModel
        : null;

  const inspectedDbParams = parseJsonSafe(inspectedDbModel?.parameters);
  const inspectedDbMetrics = parseJsonSafe(inspectedDbModel?.metrics);
  const localMatchesInspected = Boolean(localVersion && inspectedVersion && localVersion === inspectedVersion);
  const pythonMatchesInspected = Boolean(
    pythonLoadedModelVersion && inspectedVersion && pythonLoadedModelVersion === inspectedVersion
  );

  // Version mismatch detection: loaded model vs active production registry
  const loadedVersionMatchesRegistry =
    pythonLoadedModelVersion && activeProductionVersion
      ? pythonLoadedModelVersion === activeProductionVersion
      : null;
  const versionMismatchDetected = loadedVersionMatchesRegistry === false;

  // Local artifact presence strictly for the inspected version
  const localArtifactExists = inspectedVersion ? localArtifactExistsForVersion(inspectedVersion) : false;

  // Durable URI strictly for the inspected version (never mix candidate localMeta with prod DB row)
  const dbUriRaw = typeof inspectedDbModel?.artifactPath === 'string' ? inspectedDbModel.artifactPath.trim() : '';
  const dbDurableUri =
    dbUriRaw.startsWith('s3://') || dbUriRaw.startsWith('https://') ? dbUriRaw : null;

  const localDurableRaw =
    localMatchesInspected && typeof localMeta?.durableUri === 'string'
      ? localMeta.durableUri.trim()
      : '';
  const localDurableUri =
    localDurableRaw.startsWith('s3://') || localDurableRaw.startsWith('https://')
      ? localDurableRaw
      : null;

  const remoteUrlRaw = (input.remoteArtifactUrl || '').trim();
  const remoteMetaRaw = (input.remoteMetadataUrl || '').trim();
  const envRemoteDurableUri =
    remoteUrlRaw.startsWith('https://') && remoteMetaRaw.startsWith('https://') && !dbDurableUri && localMatchesInspected
      ? remoteUrlRaw
      : null;

  const effectiveDurableUri = dbDurableUri || localDurableUri || envRemoteDurableUri;

  let artifactStatus: ArtifactStatus;
  let artifactStorageProvider: ArtifactStorageProvider;
  let artifactStorageType: 's3_r2_private' | 'persistent_https_object_store' | 'ephemeral_local_disk' | 'none';
  let artifactIsTemporary = false;
  let artifactUri: string | null = null;

  if (effectiveDurableUri) {
    artifactStatus = 'ARTIFACT_DURABLE';
    if (effectiveDurableUri.startsWith('s3://')) {
      artifactStorageProvider = 'r2_s3';
      artifactStorageType = 's3_r2_private';
    } else {
      artifactStorageProvider = 'https_object_store';
      artifactStorageType = 'persistent_https_object_store';
    }
    artifactIsTemporary = false;
    artifactUri = redactArtifactUri(effectiveDurableUri);
  } else if (localArtifactExists && inspectedVersion) {
    artifactStatus = 'ARTIFACT_LOCAL_ONLY';
    artifactStorageProvider = 'ephemeral_local_disk';
    artifactStorageType = 'ephemeral_local_disk';
    artifactIsTemporary = true;
    artifactUri = redactArtifactUri(`recommendations/models/${inspectedVersion}.pkl`);
  } else {
    artifactStatus = 'ARTIFACT_MISSING';
    artifactStorageProvider = 'none';
    artifactStorageType = 'none';
    artifactIsTemporary = false;
    artifactUri = null;
  }

  const durableArtifactConfigured = artifactStatus === 'ARTIFACT_DURABLE';

  // SHA-256 checksum & verification strictly for the inspected version
  const rawExpectedSha =
    (typeof inspectedDbParams?.sha256 === 'string' ? inspectedDbParams.sha256.trim() : '') ||
    (localMatchesInspected && typeof localMeta?.sha256 === 'string' ? localMeta.sha256.trim() : '');
  const hasExpectedSha = rawExpectedSha.length > 0;
  const expectedShaValidFormat = SHA256_HEX_RE.test(rawExpectedSha);

  const computedLocalSha =
    localArtifactExists && inspectedVersion && computeLocalSha256ForVersion
      ? computeLocalSha256ForVersion(inspectedVersion)
      : null;

  const pythonReportedChecksum = pythonHealth.checksumStatus || null;
  const pythonReportedChecksumMismatch =
    (pythonMatchesInspected && pythonReportedChecksum === 'failed') ||
    (!pythonHealth.modelLoaded &&
      pythonHealth.lastLoadError === 'artifact_checksum_mismatch' &&
      (localMatchesInspected || modelRole === 'CANDIDATE'));

  let checksumStatus: ChecksumStatus;
  if (pythonReportedChecksumMismatch) {
    checksumStatus = 'CHECKSUM_FAILED';
  } else if (hasExpectedSha && !expectedShaValidFormat) {
    checksumStatus = 'CHECKSUM_FAILED';
  } else if (expectedShaValidFormat) {
    if (computedLocalSha) {
      checksumStatus = timingSafeShaEqual(computedLocalSha, rawExpectedSha)
        ? 'CHECKSUM_VERIFIED'
        : 'CHECKSUM_FAILED';
    } else if (pythonMatchesInspected && pythonReportedChecksum === 'verified') {
      checksumStatus = 'CHECKSUM_VERIFIED';
    } else {
      checksumStatus = 'CHECKSUM_MISSING';
    }
  } else {
    checksumStatus = 'CHECKSUM_MISSING';
  }

  const displaySha256 = expectedShaValidFormat
    ? rawExpectedSha.toLowerCase()
    : computedLocalSha && SHA256_HEX_RE.test(computedLocalSha)
      ? computedLocalSha.toLowerCase()
      : null;

  // Evaluation report strictly aligned with the inspected version
  const effectiveEval =
    (localMatchesInspected ? evalReport : null) ||
    inspectedDbMetrics ||
    (modelRole === 'CANDIDATE' ? evalReport : null) ||
    null;

  const ndcg10 = typeof effectiveEval?.['NDCG@10'] === 'number' ? effectiveEval['NDCG@10'] : null;
  const baselineNdcg10 =
    typeof effectiveEval?.popularityBaseline?.['NDCG@10'] === 'number'
      ? effectiveEval.popularityBaseline['NDCG@10']
      : null;
  const beatsBaseline =
    typeof effectiveEval?.beatsPopularityNDCG10 === 'boolean'
      ? effectiveEval.beatsPopularityNDCG10
      : null;

  const evalSampleSizes =
    effectiveEval?.sampleSizes ||
    (effectiveEval
      ? {
          uniqueUsers: null,
          evalUsers: null,
          trainPairs: typeof effectiveEval.trainPairs === 'number' ? effectiveEval.trainPairs : null,
          testPairs: typeof effectiveEval.testPairs === 'number' ? effectiveEval.testPairs : null,
          uniqueItems: null,
          catalogSize: null,
          purchaseEvents: null,
          candidateAvailabilityPct: null,
        }
      : null);

  const evaluationSufficiencyStatus =
    typeof effectiveEval?.evaluationSufficiencyStatus === 'string'
      ? effectiveEval.evaluationSufficiencyStatus
      : typeof effectiveEval?.sufficiencyPassed === 'boolean'
        ? effectiveEval.sufficiencyPassed
          ? 'SUFFICIENT'
          : 'INSUFFICIENT_DATA'
        : effectiveEval?.status === 'INSUFFICIENT_DATA'
          ? 'INSUFFICIENT_DATA'
          : effectiveEval
            ? 'UNVERIFIED_LEGACY'
            : 'MISSING';

  const sufficiencyReasons = Array.isArray(effectiveEval?.sufficiencyReasons)
    ? effectiveEval.sufficiencyReasons.map((r: any) => String(r))
    : [];
  const ndcg10DeltaCi95 = effectiveEval?.ndcg10DeltaCi95 || null;

  // Authoritative fail-closed promotion eligibility check (never bypassed by NDCG@10 == 1)
  const gateParams: Record<string, any> = {
    ...(inspectedDbParams || {}),
    ...(expectedShaValidFormat ? { sha256: rawExpectedSha } : {}),
  };
  const eligibilityCheck = modelRegistryService.validatePromotionEligibility({
    artifactPath: effectiveDurableUri || (localArtifactExists ? artifactUri : null),
    parameters: gateParams,
    metrics: effectiveEval,
  });
  const promotionEligibilityReasons = [...eligibilityCheck.reasons];
  if (checksumStatus === 'CHECKSUM_FAILED' && !promotionEligibilityReasons.includes('artifact_checksum_mismatch')) {
    promotionEligibilityReasons.push('artifact_checksum_mismatch');
  }
  const promotionEligible = eligibilityCheck.eligible && checksumStatus !== 'CHECKSUM_FAILED';

  // Orthogonal status flags — strictly independent facts, never misleading combined labels
  const statusFlags: ModelStatusFlag[] = [];
  if (candidateModelVersion) statusFlags.push('CANDIDATE');
  if (registeredModelVersion) statusFlags.push('REGISTERED');
  if (activeProductionVersion) statusFlags.push('ACTIVE_PRODUCTION');
  if (pythonHealth.modelLoaded) statusFlags.push('LOADED_IN_MEMORY');
  statusFlags.push(artifactStatus);
  if (checksumStatus === 'CHECKSUM_VERIFIED') statusFlags.push('CHECKSUM_VERIFIED');
  if (checksumStatus === 'CHECKSUM_FAILED') statusFlags.push('CHECKSUM_FAILED');
  if (evaluationSufficiencyStatus === 'INSUFFICIENT_DATA') statusFlags.push('INSUFFICIENT_DATA');

  const promotionStatus = activeProductionVersion
    ? 'ACTIVE_PRODUCTION'
    : evaluationSufficiencyStatus === 'INSUFFICIENT_DATA'
      ? 'BLOCKED_INSUFFICIENT_DATA'
      : beatsBaseline === false
        ? 'BLOCKED_BELOW_BASELINE'
        : promotionEligible
          ? 'ELIGIBLE_NOT_PROMOTED'
          : !durableArtifactConfigured && inspectedVersion
            ? 'BLOCKED_NON_DURABLE_ARTIFACT'
            : registeredModelVersion
              ? 'STAGED_NOT_PROMOTED'
              : candidateModelVersion
                ? 'CANDIDATE_NOT_PROMOTED'
                : 'NO_MODEL';

  const lastSuccessfulDownloadAt = pythonHealth.lastSuccessfulDownloadAt || null;
  const lastSuccessfulModelLoadAt = pythonHealth.lastSuccessfulLoadAt || lastModelLoadedAtFallback || null;
  const inferenceOperational =
    pythonHealth.modelLoaded &&
    pythonHealth.status === 'healthy' &&
    loadedVersionMatchesRegistry !== false;

  const legacyUnverifiedProductionModel = Boolean(
    activeProductionVersion &&
      (!promotionEligible || artifactStatus === 'ARTIFACT_MISSING' || checksumStatus === 'CHECKSUM_FAILED')
  );

  const candidateSummary =
    candidateModelVersion && latestCandidate && latestCandidate.modelVersion === candidateModelVersion
      ? {
          modelVersion: candidateModelVersion,
          status: typeof latestCandidate.status === 'string' ? latestCandidate.status : null,
          promoted: Boolean(latestCandidate.promoted),
          gateReason: typeof latestCandidate.gateReason === 'string' ? latestCandidate.gateReason : null,
          evaluationSufficiencyStatus:
            typeof latestCandidate.evaluationSufficiencyStatus === 'string'
              ? latestCandidate.evaluationSufficiencyStatus
              : null,
          sufficiencyReasons: Array.isArray(latestCandidate.sufficiencyReasons)
            ? latestCandidate.sufficiencyReasons.map((r: any) => String(r))
            : [],
          ndcg10: typeof latestCandidate.ndcg10 === 'number' ? latestCandidate.ndcg10 : null,
          popularityBaselineNdcg10:
            typeof latestCandidate.popularityBaselineNdcg10 === 'number'
              ? latestCandidate.popularityBaselineNdcg10
              : null,
          sampleSizes: latestCandidate.sampleSizes || null,
          trainedAt: typeof latestCandidate.trainedAt === 'string' ? latestCandidate.trainedAt : null,
        }
      : null;

  return {
    modelName:
      (localMatchesInspected ? localMeta?.algorithm : null) ||
      inspectedDbModel?.algorithm ||
      (pythonMatchesInspected ? pythonHealth.algorithm : null) ||
      localMeta?.algorithm ||
      'LIGHTFM_WARP_HYBRID',
    modelVersion: inspectedVersion,
    modelRole,
    candidateModelVersion,
    candidateSummary,
    registeredModelVersion,
    activeProductionVersion,
    legacyUnverifiedProductionModel,
    pythonLoadedModelVersion,
    loadedVersionMatchesRegistry,
    versionMismatchDetected,
    inferenceOperational,
    modelLoaded: pythonHealth.modelLoaded,
    pythonLoadError: pythonHealth.lastLoadError || null,
    dataSource:
      (pythonMatchesInspected && pythonHealth.dataSource !== 'unknown' && pythonHealth.dataSource !== 'none'
        ? pythonHealth.dataSource
        : null) ||
      (localMatchesInspected ? localMeta?.dataSource : null) ||
      inspectedDbModel?.trainingDataRange ||
      null,
    statusFlags,
    artifactAvailable: artifactStatus !== 'ARTIFACT_MISSING',
    artifactStatus,
    artifactStorageProvider,
    artifactStorageType,
    artifactIsTemporary,
    artifactUri,
    durableArtifactConfigured,
    artifactSha256: displaySha256,
    artifactSha256Prefix: displaySha256 ? displaySha256.slice(0, 16) : null,
    checksumStatus,
    lastSuccessfulDownloadAt,
    lastSuccessfulModelLoadAt,
    lastEvaluationAt:
      (localMatchesInspected ? localMeta?.trainedAt : null) ||
      (inspectedDbModel?.trainedAt ? new Date(inspectedDbModel.trainedAt).toISOString() : null),
    ndcg10,
    popularityBaselineNdcg10: baselineNdcg10,
    ndcg10DeltaCi95,
    evalSampleSizes,
    evaluationSufficiencyStatus,
    sufficiencyReasons,
    qualityGatePassed: beatsBaseline,
    qualityGateStatus:
      effectiveEval?.status ||
      (beatsBaseline === null ? 'NOT_EVALUATED' : beatsBaseline ? 'PASSED' : 'FAILED'),
    promotionEligible,
    promotionEligibilityReasons,
    promotionStatus,
    dbUnavailable,
    readOnlyNotice: 'Model activation, retraining, and promotion are intentionally disabled on this monitoring view.',
  };
}

export type MonitoringRange = '15m' | '1h' | '24h' | '7d' | '30d';

export type FallbackReasonCode =
  | 'model_not_loaded'
  | 'python_unavailable'
  | 'internal_auth_failure'
  | 'inference_timeout'
  | 'circuit_breaker_open'
  | 'invalid_ml_response'
  | 'ml_disabled'
  | 'concurrency_limit'
  | 'empty_ml_response'
  | 'ml_candidates_filtered_or_ineligible'
  | 'cold_start'
  | 'rule_based_fallback'
  | 'classified_error';

export type EngineSourceCode =
  | 'python_ml'
  | 'rule_based'
  | 'popularity_trending'
  | 'mixed_hybrid'
  | 'error';

export interface RecommendationEventRecord {
  id: string;
  timestamp: string;
  surface: 'home' | 'product' | 'user';
  engineSource: EngineSourceCode;
  primarySource?: string | null;
  isAuthenticated: boolean;
  userRole?: string | null;
  mlAttempted: boolean;
  mlSucceeded: boolean;
  mlContributed: boolean;
  mlContributedCount: number;
  personalizedCount?: number;
  trendingCount?: number;
  popularityFallbackCount?: number;
  candidateCount?: number;
  modelVersion: string | null;
  fallbackUsed: boolean;
  fallbackReason: FallbackReasonCode | null;
  latencyMs: number;
  pythonLatencyMs: number | null;
  isEmpty: boolean;
  isError: boolean;
  errorCode: string | null;
}

interface MinuteBucket {
  epochMinute: number;
  requests: number;
  authenticatedRequests: number;
  successes: number;
  failures: number;
  emptyResponses: number;
  personalizedCount: number;
  trendingCount: number;
  popularityFallbackCount: number;
  totalCandidatesGenerated: number;
  candidateSampleCount: number;
  mlAttempts: number;
  mlSuccesses: number;
  mlFailures: number;
  mlReturnedCandidateResponses: number;
  mlContributedResponses: number;
  mlContributedItems: number;
  fallbacks: number;
  coldStartFallbacks: number;
  ruleBasedFallbacks: number;
  apiLatencies: number[];
  pythonLatencies: number[];
  nodeRssMb: number | null;
}

export interface MonitoringAlertItem {
  code: string;
  severity: 'critical' | 'warning' | 'info';
  titleEn: string;
  titleAr: string;
  messageEn: string;
  messageAr: string;
  metricValue: number | string | null;
  threshold: number | string | null;
  active: boolean;
  lastTriggeredAt: string;
}

const RANGE_MS: Record<MonitoringRange, number> = {
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

const MAX_BUCKETS = 1440; // 24 hours of 1-minute buckets
const MAX_RECENT_EVENTS = 250;
const MAX_BUCKET_LATENCY_SAMPLES = 120;
const ALERT_COOLDOWN_MS = 15 * 60 * 1000;

export function parseMonitoringRange(raw: unknown): MonitoringRange {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '24h';
  if (s === '15m' || s === '1h' || s === '24h' || s === '7d' || s === '30d') {
    return s;
  }
  return '24h';
}

export function normalizeFallbackReason(raw?: string | null): FallbackReasonCode | null {
  if (!raw || raw === 'none') return null;
  switch (raw) {
    case 'model_not_loaded':
    case 'no_model_loaded':
      return 'model_not_loaded';
    case 'python_unavailable':
    case 'ml_unavailable':
      return 'python_unavailable';
    case 'internal_auth_failure':
    case 'ml_auth_error':
      return 'internal_auth_failure';
    case 'inference_timeout':
    case 'timeout':
      return 'inference_timeout';
    case 'circuit_breaker_open':
    case 'circuit_open':
      return 'circuit_breaker_open';
    case 'invalid_ml_response':
      return 'invalid_ml_response';
    case 'ml_disabled':
      return 'ml_disabled';
    case 'concurrency_limit':
      return 'concurrency_limit';
    case 'empty_ml_response':
      return 'empty_ml_response';
    case 'ml_candidates_filtered_or_ineligible':
      return 'ml_candidates_filtered_or_ineligible';
    case 'model_version_mismatch':
      return 'model_not_loaded';
    case 'cold_start':
      return 'cold_start';
    case 'rule_based_fallback':
      return 'rule_based_fallback';
    default:
      return 'classified_error';
  }
}

function calcStats(values: number[]): {
  avg: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  min: number | null;
  max: number | null;
} {
  if (values.length === 0) return { avg: null, p50: null, p95: null, p99: null, min: null, max: null };
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const pct = (q: number) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] * 100) / 100;
  return {
    avg: Math.round((sum / sorted.length) * 100) / 100,
    p50: pct(0.5),
    p95: pct(0.95),
    p99: pct(0.99),
    min: Math.round(sorted[0] * 100) / 100,
    max: Math.round(sorted[sorted.length - 1] * 100) / 100,
  };
}

class RecommendationMonitoringService {
  private buckets = new Map<number, MinuteBucket>();
  private recentEvents: RecommendationEventRecord[] = [];
  private eventSeq = 0;
  private lastMlInferenceAt: string | null = null;
  private lastPythonLatencyMs: number | null = null;
  private lastNodeErrorAt: string | null = null;
  private lastModelLoadedAt: string | null = null;
  private lastKnownModelLoaded = false;

  // Alert deduplication & cooldown state
  private activeAlerts = new Map<string, { item: MonitoringAlertItem; lastNotifiedAt: number }>();

  // Configurable thresholds (env-overridable)
  private getThresholds() {
    const num = (k: string, fallback: number) => {
      const v = Number(process.env[k]);
      return Number.isFinite(v) && v > 0 ? v : fallback;
    };
    return {
      maxFallbackRatePct: num('REC_ALERT_FALLBACK_RATE_PCT', 80),
      maxEmptyRatePct: num('REC_ALERT_EMPTY_RATE_PCT', 30),
      maxP95LatencyMs: num('REC_ALERT_P95_LATENCY_MS', 2500),
      maxTimeoutCount: num('REC_ALERT_TIMEOUT_COUNT', 5),
      maxNodeRssMb: num('REC_ALERT_NODE_RSS_MB', 430),
      minSamplesForRateAlert: num('REC_ALERT_MIN_SAMPLES', 10),
    };
  }

  private getOrCreateBucket(nowMs: number): MinuteBucket {
    const epochMinute = Math.floor(nowMs / 60_000);
    let b = this.buckets.get(epochMinute);
    if (!b) {
      b = {
        epochMinute,
        requests: 0,
        authenticatedRequests: 0,
        successes: 0,
        failures: 0,
        emptyResponses: 0,
        personalizedCount: 0,
        trendingCount: 0,
        popularityFallbackCount: 0,
        totalCandidatesGenerated: 0,
        candidateSampleCount: 0,
        mlAttempts: 0,
        mlSuccesses: 0,
        mlFailures: 0,
        mlReturnedCandidateResponses: 0,
        mlContributedResponses: 0,
        mlContributedItems: 0,
        fallbacks: 0,
        coldStartFallbacks: 0,
        ruleBasedFallbacks: 0,
        apiLatencies: [],
        pythonLatencies: [],
        nodeRssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
      };
      this.buckets.set(epochMinute, b);
      // Bound buffer to MAX_BUCKETS
      if (this.buckets.size > MAX_BUCKETS) {
        const oldest = this.buckets.keys().next().value;
        if (oldest !== undefined) this.buckets.delete(oldest);
      }
    }
    return b;
  }

  /**
   * Records a Python ML inference attempt outcome (separate from API fallback success).
   * Never throws.
   */
  recordMlInference(params: {
    succeeded: boolean;
    returnedCandidates?: boolean;
    latencyMs: number;
    reason?: string | null;
  }): void {
    try {
      const now = Date.now();
      const b = this.getOrCreateBucket(now);
      b.mlAttempts++;
      if (params.succeeded) {
        b.mlSuccesses++;
        this.lastMlInferenceAt = new Date(now).toISOString();
      } else {
        b.mlFailures++;
      }
      if (params.returnedCandidates) {
        b.mlReturnedCandidateResponses++;
      }
      if (Number.isFinite(params.latencyMs) && params.latencyMs >= 0) {
        this.lastPythonLatencyMs = Math.round(params.latencyMs * 100) / 100;
        if (b.pythonLatencies.length >= MAX_BUCKET_LATENCY_SAMPLES) b.pythonLatencies.shift();
        b.pythonLatencies.push(this.lastPythonLatencyMs);
      }
    } catch (_) {}
  }

  /**
   * Records a recommendation API request outcome. Never throws.
   */
  recordRecommendationResponse(params: {
    surface: 'home' | 'product' | 'user';
    engineSource: EngineSourceCode;
    primarySource?: string | null;
    isAuthenticated?: boolean;
    userRole?: string | null;
    mlAttempted: boolean;
    mlSucceeded: boolean;
    mlContributed?: boolean;
    mlContributedCount?: number;
    personalizedCount?: number;
    trendingCount?: number;
    popularityFallbackCount?: number;
    candidateCounts?: Record<string, number> | null;
    modelVersion?: string | null;
    fallbackUsed: boolean;
    fallbackReason?: string | null;
    latencyMs: number;
    isEmpty: boolean;
    isError: boolean;
    errorCode?: string | null;
  }): void {
    try {
      const now = Date.now();
      const b = this.getOrCreateBucket(now);
      const isAuth = Boolean(params.isAuthenticated);
      const mlContributed = Boolean(params.mlContributed);
      const mlContributedCount = Math.max(0, Math.floor(params.mlContributedCount || 0));
      const personalizedCount = Math.max(0, Math.floor(params.personalizedCount || 0));
      const trendingCount = Math.max(0, Math.floor(params.trendingCount || 0));
      const popularityFallbackCount = Math.max(0, Math.floor(params.popularityFallbackCount || 0));
      const candidateTotal = params.candidateCounts
        ? Object.entries(params.candidateCounts)
            .filter(([k, v]) => k !== 'sections' && k !== 'hydrated' && typeof v === 'number' && Number.isFinite(v))
            .reduce((sum, [, v]) => sum + Math.max(0, Math.floor(v)), 0)
        : 0;
      b.requests++;
      if (isAuth) b.authenticatedRequests++;
      b.personalizedCount += personalizedCount;
      b.trendingCount += trendingCount;
      b.popularityFallbackCount += popularityFallbackCount;
      if (params.candidateCounts) {
        b.totalCandidatesGenerated += candidateTotal;
        b.candidateSampleCount++;
      }
      if (params.isError) {
        b.failures++;
        this.lastNodeErrorAt = new Date(now).toISOString();
      } else {
        b.successes++;
        if (params.isEmpty) b.emptyResponses++;
      }
      if (mlContributed) {
        b.mlContributedResponses++;
        b.mlContributedItems += mlContributedCount;
      }
      const normalizedReason = normalizeFallbackReason(params.fallbackReason);
      if (params.fallbackUsed) {
        b.fallbacks++;
        if (normalizedReason === 'cold_start' || params.engineSource === 'popularity_trending') {
          b.coldStartFallbacks++;
        } else {
          b.ruleBasedFallbacks++;
        }
      }
      const lat = Math.max(0, Math.round(params.latencyMs * 100) / 100);
      if (b.apiLatencies.length >= MAX_BUCKET_LATENCY_SAMPLES) b.apiLatencies.shift();
      b.apiLatencies.push(lat);

      const evt: RecommendationEventRecord = {
        id: `rec_evt_${++this.eventSeq}_${now}`,
        timestamp: new Date(now).toISOString(),
        surface: params.surface,
        engineSource: params.engineSource,
        primarySource: params.primarySource || null,
        isAuthenticated: isAuth,
        userRole: params.userRole || (isAuth ? 'CUSTOMER' : 'GUEST'),
        mlAttempted: params.mlAttempted,
        mlSucceeded: params.mlSucceeded,
        mlContributed,
        mlContributedCount,
        personalizedCount,
        trendingCount,
        popularityFallbackCount,
        candidateCount: params.candidateCounts ? candidateTotal : undefined,
        modelVersion: params.modelVersion || null,
        fallbackUsed: params.fallbackUsed,
        fallbackReason: normalizedReason,
        latencyMs: lat,
        pythonLatencyMs: params.mlAttempted ? this.lastPythonLatencyMs : null,
        isEmpty: params.isEmpty,
        isError: params.isError,
        errorCode: params.errorCode || null,
      };
      this.recentEvents.unshift(evt);
      if (this.recentEvents.length > MAX_RECENT_EVENTS) {
        this.recentEvents.length = MAX_RECENT_EVENTS;
      }
    } catch (_) {}
  }

  private getWindowBuckets(range: MonitoringRange): MinuteBucket[] {
    const cutoffMin = Math.floor((Date.now() - RANGE_MS[range]) / 60_000);
    const out: MinuteBucket[] = [];
    for (const b of this.buckets.values()) {
      if (b.epochMinute >= cutoffMin) out.push(b);
    }
    out.sort((a, b) => a.epochMinute - b.epochMinute);
    return out;
  }

  private aggregateWindow(range: MonitoringRange) {
    const buckets = this.getWindowBuckets(range);
    let requests = 0;
    let authenticatedRequests = 0;
    let successes = 0;
    let failures = 0;
    let emptyResponses = 0;
    let personalizedCount = 0;
    let trendingCount = 0;
    let popularityFallbackCount = 0;
    let totalCandidatesGenerated = 0;
    let candidateSampleCount = 0;
    let mlAttempts = 0;
    let mlSuccesses = 0;
    let mlFailures = 0;
    let mlReturnedCandidateResponses = 0;
    let mlContributedResponses = 0;
    let mlContributedItems = 0;
    let fallbacks = 0;
    let coldStartFallbacks = 0;
    let ruleBasedFallbacks = 0;
    const allApiLat: number[] = [];
    const allPyLat: number[] = [];
    for (const b of buckets) {
      requests += b.requests;
      authenticatedRequests += b.authenticatedRequests;
      successes += b.successes;
      failures += b.failures;
      emptyResponses += b.emptyResponses;
      personalizedCount += b.personalizedCount;
      trendingCount += b.trendingCount;
      popularityFallbackCount += b.popularityFallbackCount;
      totalCandidatesGenerated += b.totalCandidatesGenerated;
      candidateSampleCount += b.candidateSampleCount;
      mlAttempts += b.mlAttempts;
      mlSuccesses += b.mlSuccesses;
      mlFailures += b.mlFailures;
      mlReturnedCandidateResponses += b.mlReturnedCandidateResponses;
      mlContributedResponses += b.mlContributedResponses;
      mlContributedItems += b.mlContributedItems;
      fallbacks += b.fallbacks;
      coldStartFallbacks += b.coldStartFallbacks;
      ruleBasedFallbacks += b.ruleBasedFallbacks;
      allApiLat.push(...b.apiLatencies);
      allPyLat.push(...b.pythonLatencies);
    }

    const cutoffMs = Date.now() - RANGE_MS[range];
    const engineDistribution: Record<string, number> = {};
    const roleDistribution: Record<string, number> = {};
    const fallbackReasons: Record<string, number> = {};
    let timeoutCount = 0;
    for (const e of this.recentEvents) {
      if (new Date(e.timestamp).getTime() < cutoffMs) continue;
      engineDistribution[e.engineSource] = (engineDistribution[e.engineSource] || 0) + 1;
      const roleKey = e.userRole || (e.isAuthenticated ? 'CUSTOMER' : 'GUEST');
      roleDistribution[roleKey] = (roleDistribution[roleKey] || 0) + 1;
      if (e.fallbackReason) {
        fallbackReasons[e.fallbackReason] = (fallbackReasons[e.fallbackReason] || 0) + 1;
        if (e.fallbackReason === 'inference_timeout') timeoutCount++;
      }
    }

    const apiLat = calcStats(allApiLat);
    const pyLat = calcStats(allPyLat);

    return {
      buckets,
      requests,
      authenticatedRequests,
      successes,
      failures,
      emptyResponses,
      personalizedCount,
      trendingCount,
      popularityFallbackCount,
      totalCandidatesGenerated,
      avgCandidateCount:
        candidateSampleCount > 0
          ? Math.round((totalCandidatesGenerated / candidateSampleCount) * 100) / 100
          : null,
      mlAttempts,
      mlSuccesses,
      mlFailures,
      mlReturnedCandidateResponses,
      mlContributedResponses,
      mlContributedItems,
      guestRequests: Math.max(0, requests - authenticatedRequests),
      fallbacks,
      coldStartFallbacks,
      ruleBasedFallbacks,
      timeoutCount,
      engineDistribution,
      roleDistribution,
      fallbackReasons,
      mlSuccessRatePct: mlAttempts > 0 ? Math.round((mlSuccesses / mlAttempts) * 10000) / 100 : null,
      mlContributionRatePct:
        authenticatedRequests > 0
          ? Math.round((mlContributedResponses / authenticatedRequests) * 10000) / 100
          : null,
      fallbackRatePct: requests > 0 ? Math.round((fallbacks / requests) * 10000) / 100 : null,
      coldStartFallbackRatePct:
        requests > 0 ? Math.round((coldStartFallbacks / requests) * 10000) / 100 : null,
      ruleBasedFallbackRatePct:
        requests > 0 ? Math.round((ruleBasedFallbacks / requests) * 10000) / 100 : null,
      emptyRatePct: successes > 0 ? Math.round((emptyResponses / successes) * 10000) / 100 : null,
      avgLatencyMs: apiLat.avg,
      p50LatencyMs: apiLat.p50,
      p95LatencyMs: apiLat.p95,
      p99LatencyMs: apiLat.p99,
      pythonAvgLatencyMs: pyLat.avg,
      pythonP50LatencyMs: pyLat.p50,
      pythonP95LatencyMs: pyLat.p95,
      pythonP99LatencyMs: pyLat.p99,
    };
  }

  /**
   * Read-only inspection of model metadata, holdout metrics, DB registry & storage durability.
   */
  async getModelInfo() {
    const modelsDir = path.resolve(process.cwd(), 'recommendations/models');
    const metaPath = path.join(modelsDir, 'metadata.json');
    const evalPath = path.join(modelsDir, 'evaluation_metrics.json');
    const latestCandPath = path.join(modelsDir, 'latest_candidate.json');

    let localMeta: Record<string, any> | null = null;
    let evalReport: Record<string, any> | null = null;
    let latestCandidate: Record<string, any> | null = null;

    try {
      if (fs.existsSync(metaPath)) {
        localMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      }
    } catch (_) {}
    try {
      if (fs.existsSync(evalPath)) {
        evalReport = JSON.parse(fs.readFileSync(evalPath, 'utf8'));
      }
    } catch (_) {}
    try {
      if (fs.existsSync(latestCandPath)) {
        latestCandidate = JSON.parse(fs.readFileSync(latestCandPath, 'utf8'));
      }
    } catch (_) {}

    let activeProductionModel: any = null;
    let latestRegisteredModel: any = null;
    let dbUnavailable = false;
    try {
      [activeProductionModel, latestRegisteredModel] = await Promise.all([
        prisma.recommendationModel.findFirst({
          where: { isProduction: true, status: 'ACTIVE' },
          orderBy: { trainedAt: 'desc' },
        }),
        prisma.recommendationModel.findFirst({
          where: { isProduction: false },
          orderBy: { trainedAt: 'desc' },
        }),
      ]);
    } catch (_) {
      dbUnavailable = true;
    }

    const pythonHealth = await pythonBridgeService.probeHealth();
    if (pythonHealth.modelLoaded && !this.lastKnownModelLoaded) {
      this.lastModelLoadedAt = new Date().toISOString();
    }
    this.lastKnownModelLoaded = pythonHealth.modelLoaded;

    return buildModelInfoSnapshot({
      localMeta,
      evalReport,
      latestCandidate,
      localArtifactExistsForVersion: (version: string) => {
        try {
          return fs.existsSync(path.join(modelsDir, `${version}.pkl`));
        } catch {
          return false;
        }
      },
      computeLocalSha256ForVersion: (version: string) => {
        try {
          const p = path.join(modelsDir, `${version}.pkl`);
          if (!fs.existsSync(p)) return null;
          return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
        } catch {
          return null;
        }
      },
      activeProductionModel,
      latestRegisteredModel,
      dbUnavailable,
      pythonHealth,
      lastModelLoadedAtFallback: this.lastModelLoadedAt,
      remoteArtifactUrl: process.env.REC_ML_ARTIFACT_URL || null,
      remoteMetadataUrl: process.env.REC_ML_METADATA_URL || null,
    });
  }

  /**
   * Evaluates alerts with cooldown, deduplication, and recovery notifications via AdminNotificationRouterService.
   */
  async evaluateAlerts(overview: {
    pythonHealth: any;
    agg: ReturnType<RecommendationMonitoringService['aggregateWindow']>;
    modelInfo: any;
    nodeRssMb: number;
  }): Promise<MonitoringAlertItem[]> {
    const t = this.getThresholds();
    const nowIso = new Date().toISOString();
    const candidates: Array<Omit<MonitoringAlertItem, 'active' | 'lastTriggeredAt'>> = [];

    if (!overview.pythonHealth.enabled) {
      candidates.push({
        code: 'PYTHON_ML_DISABLED',
        severity: 'info',
        titleEn: 'Python ML Bridge Disabled',
        titleAr: 'جسر تعلم الآلة (Python ML) معطل',
        messageEn: 'REC_ML_ENABLED is false. Rule-based and popularity recommendations remain active.',
        messageAr: 'المتغير REC_ML_ENABLED معطل حالياً. محرك القواعد والشعبية يعمل بشكل طبيعي.',
        metricValue: 'disabled',
        threshold: 'enabled',
      });
    } else if (overview.pythonHealth.status === 'unavailable' || overview.pythonHealth.circuitOpen) {
      candidates.push({
        code: 'PYTHON_ML_UNAVAILABLE',
        severity: 'critical',
        titleEn: 'Python ML Service Unavailable',
        titleAr: 'خدمة تعلم الآلة (Python ML) غير متاحة',
        messageEn: overview.pythonHealth.circuitOpen
          ? 'Circuit breaker is open after repeated ML failures. Rule-based fallback is serving traffic.'
          : 'Internal Python FastAPI process is unreachable on localhost. Rule-based fallback is active.',
        messageAr: overview.pythonHealth.circuitOpen
          ? 'تم فتح قاطع الدائرة مؤقتاً بعد تعثر الخدمة. محرك القواعد يتولى الردود حالياً.'
          : 'تعذر الوصول إلى خدمة Python الداخلية. يتم تقديم التوصيات الاحتياطية بأمان.',
        metricValue: overview.pythonHealth.status,
        threshold: 'healthy',
      });
    }

    if (!overview.modelInfo.modelLoaded) {
      candidates.push({
        code: 'MODEL_NOT_LOADED',
        severity: 'warning',
        titleEn: 'No ML Model Loaded',
        titleAr: 'لا يوجد نموذج تعلم آلة محمل',
        messageEn: 'Rule-based / popularity fallback is serving recommendations safely until a gated model is promoted.',
        messageAr: 'يتم حالياً تقديم التوصيات عبر محرك القواعد والشعبية حتى ترقية نموذج يجتاز بوابة الجودة.',
        metricValue: overview.modelInfo.modelVersion || 'none',
        threshold: 'loaded',
      });
    }

    if (overview.modelInfo.versionMismatchDetected) {
      candidates.push({
        code: 'MODEL_VERSION_MISMATCH',
        severity: 'warning',
        titleEn: 'Loaded Model Version Mismatch',
        titleAr: 'عدم تطابق إصدار النموذج المحمّل',
        messageEn: `Python loaded '${overview.modelInfo.pythonLoadedModelVersion}' while active production registry expects '${overview.modelInfo.activeProductionVersion}'.`,
        messageAr: `النموذج المحمّل في Python هو '${overview.modelInfo.pythonLoadedModelVersion}' بينما السجل الإنتاجي يعتمد '${overview.modelInfo.activeProductionVersion}'.`,
        metricValue: overview.modelInfo.pythonLoadedModelVersion,
        threshold: overview.modelInfo.activeProductionVersion,
      });
    }

    if (overview.modelInfo.activeProductionVersion && overview.modelInfo.artifactStatus === 'ARTIFACT_MISSING') {
      candidates.push({
        code: 'ACTIVE_MODEL_ARTIFACT_MISSING',
        severity: 'warning',
        titleEn: 'Active Production Model Artifact Missing',
        titleAr: 'ملف النموذج الإنتاجي النشط مفقود',
        messageEn: `Registry version '${overview.modelInfo.activeProductionVersion}' is marked ACTIVE_PRODUCTION but its artifact is missing from durable storage and local disk. Rule-based fallback is serving traffic safely.`,
        messageAr: `الإصدار المسجّل '${overview.modelInfo.activeProductionVersion}' معلّم كإنتاجي نشط، لكن ملفه غير موجود على التخزين الدائم أو القرص المحلي. محرك القواعد الاحتياطي يخدم الطلبات بأمان.`,
        metricValue: 'ARTIFACT_MISSING',
        threshold: 'ARTIFACT_DURABLE',
      });
    }

    if (overview.modelInfo.checksumStatus === 'CHECKSUM_FAILED') {
      candidates.push({
        code: 'ARTIFACT_CHECKSUM_FAILED',
        severity: 'critical',
        titleEn: 'Model Artifact Checksum Verification Failed',
        titleAr: 'فشل التحقق من بصمة ملف النموذج',
        messageEn: 'SHA-256 verification failed for the model artifact. Do not serve or promote this artifact.',
        messageAr: 'فشل التحقق من بصمة SHA-256 لملف النموذج. لا يُسمح بتشغيله أو ترقيته.',
        metricValue: 'CHECKSUM_FAILED',
        threshold: 'CHECKSUM_VERIFIED',
      });
    }

    if (overview.modelInfo.qualityGatePassed === false) {
      candidates.push({
        code: 'MODEL_QUALITY_GATE_FAILED',
        severity: 'warning',
        titleEn: 'Model Quality Gate Not Passed',
        titleAr: 'النموذج لم يجتز بوابة الجودة',
        messageEn: `Latest NDCG@10 (${overview.modelInfo.ndcg10 ?? 'N/A'}) did not beat popularity baseline (${overview.modelInfo.popularityBaselineNdcg10 ?? 'N/A'}).`,
        messageAr: `قيمة NDCG@10 (${overview.modelInfo.ndcg10 ?? 'غير متاح'}) لم تتجاوز خط الأساس (${overview.modelInfo.popularityBaselineNdcg10 ?? 'غير متاح'}).`,
        metricValue: overview.modelInfo.ndcg10,
        threshold: overview.modelInfo.popularityBaselineNdcg10,
      });
    }

    if (overview.agg.timeoutCount >= t.maxTimeoutCount) {
      candidates.push({
        code: 'INFERENCE_TIMEOUT_SPIKE',
        severity: 'warning',
        titleEn: 'ML Inference Timeout Spike',
        titleAr: 'ارتفاع مهل استجابة تعلم الآلة',
        messageEn: `${overview.agg.timeoutCount} inference timeouts recorded in window.`,
        messageAr: `تم تسجيل ${overview.agg.timeoutCount} حالة انتهاء مهلة في الفترة المحددة.`,
        metricValue: overview.agg.timeoutCount,
        threshold: t.maxTimeoutCount,
      });
    }

    if (
      overview.agg.requests >= t.minSamplesForRateAlert &&
      overview.agg.fallbackRatePct !== null &&
      overview.agg.fallbackRatePct >= t.maxFallbackRatePct
    ) {
      candidates.push({
        code: 'HIGH_FALLBACK_RATE',
        severity: 'warning',
        titleEn: 'High Rule-Based Fallback Rate',
        titleAr: 'ارتفاع نسبة التحويل للمحرك الاحتياطي',
        messageEn: `Fallback rate is ${overview.agg.fallbackRatePct}% (threshold: ${t.maxFallbackRatePct}%).`,
        messageAr: `نسبة التحويل الاحتياطي ${overview.agg.fallbackRatePct}% (الحد الأقصى: ${t.maxFallbackRatePct}%).`,
        metricValue: overview.agg.fallbackRatePct,
        threshold: t.maxFallbackRatePct,
      });
    }

    if (
      overview.agg.successes >= t.minSamplesForRateAlert &&
      overview.agg.emptyRatePct !== null &&
      overview.agg.emptyRatePct >= t.maxEmptyRatePct
    ) {
      candidates.push({
        code: 'HIGH_EMPTY_RATE',
        severity: 'warning',
        titleEn: 'High Empty Recommendation Rate',
        titleAr: 'ارتفاع نسبة التوصيات الفارغة',
        messageEn: `Empty response rate is ${overview.agg.emptyRatePct}% (threshold: ${t.maxEmptyRatePct}%).`,
        messageAr: `نسبة الاستجابات الفارغة ${overview.agg.emptyRatePct}% (الحد الأقصى: ${t.maxEmptyRatePct}%).`,
        metricValue: overview.agg.emptyRatePct,
        threshold: t.maxEmptyRatePct,
      });
    }

    if (overview.agg.p95LatencyMs !== null && overview.agg.p95LatencyMs >= t.maxP95LatencyMs) {
      candidates.push({
        code: 'HIGH_LATENCY_P95',
        severity: 'warning',
        titleEn: 'High Recommendation Latency (p95)',
        titleAr: 'ارتفاع زمن استجابة التوصيات (p95)',
        messageEn: `p95 latency is ${overview.agg.p95LatencyMs}ms (threshold: ${t.maxP95LatencyMs}ms).`,
        messageAr: `زمن الاستجابة p95 بلغ ${overview.agg.p95LatencyMs} مللي ثانية (الحد: ${t.maxP95LatencyMs}).`,
        metricValue: overview.agg.p95LatencyMs,
        threshold: t.maxP95LatencyMs,
      });
    }

    if (overview.nodeRssMb >= t.maxNodeRssMb) {
      candidates.push({
        code: 'HIGH_NODE_MEMORY',
        severity: 'warning',
        titleEn: 'High Node.js Memory Usage',
        titleAr: 'ارتفاع استهلاك ذاكرة Node.js',
        messageEn: `Node.js RSS is ${overview.nodeRssMb}MB (threshold: ${t.maxNodeRssMb}MB).`,
        messageAr: `استهلاك الذاكرة RSS بلغ ${overview.nodeRssMb} ميجابايت (الحد: ${t.maxNodeRssMb}).`,
        metricValue: overview.nodeRssMb,
        threshold: t.maxNodeRssMb,
      });
    }

    const nowMs = Date.now();
    const activeCodes = new Set(candidates.map((c) => c.code));

    // Cooldown-guarded notifications for critical/warning alerts only
    for (const c of candidates) {
      const prev = this.activeAlerts.get(c.code);
      const item: MonitoringAlertItem = {
        ...c,
        active: true,
        lastTriggeredAt: prev?.item.lastTriggeredAt || nowIso,
      };
      if (!prev || nowMs - prev.lastNotifiedAt >= ALERT_COOLDOWN_MS) {
        this.activeAlerts.set(c.code, { item, lastNotifiedAt: nowMs });
        if (c.severity === 'critical') {
          void adminNotificationRouter
            .routeAndDispatch({
              eventType: `REC_ENGINE_${c.code}`,
              priority: 'HIGH',
              titleAr: c.titleAr,
              titleEn: c.titleEn,
              messageAr: c.messageAr,
              messageEn: c.messageEn,
              incidentId: `rec_alert_${c.code}`,
              requiredPermission: 'settings:manage',
              deepLink: '/admin/recommendations/monitoring',
            })
            .catch(() => {});
        }
      } else {
        this.activeAlerts.set(c.code, { item, lastNotifiedAt: prev.lastNotifiedAt });
      }
    }

    // Recovery notifications for previously active critical alerts
    for (const [code, prev] of Array.from(this.activeAlerts.entries())) {
      if (!activeCodes.has(code)) {
        this.activeAlerts.delete(code);
        if (prev.item.severity === 'critical') {
          void adminNotificationRouter
            .routeAndDispatch({
              eventType: `REC_ENGINE_${code}_RECOVERED`,
              priority: 'NORMAL',
              titleAr: `تعافي: ${prev.item.titleAr}`,
              titleEn: `Recovered: ${prev.item.titleEn}`,
              messageAr: 'عادت الخدمة للوضع الطبيعي.',
              messageEn: 'Recommendation service condition has recovered.',
              incidentId: `rec_alert_${code}`,
              isResolved: true,
              requiredPermission: 'settings:manage',
              deepLink: '/admin/recommendations/monitoring',
            })
            .catch(() => {});
        }
      }
    }

    return Array.from(this.activeAlerts.values()).map((v) => v.item);
  }

  async getOverview(rawRange: unknown) {
    const range = parseMonitoringRange(rawRange);
    const [pythonHealth, modelInfo, dbHealth, redisHealth] = await Promise.all([
      pythonBridgeService.probeHealth(),
      this.getModelInfo(),
      (async () => {
        try {
          await prisma.$queryRaw`SELECT 1`;
          return { status: 'healthy' as const };
        } catch {
          return { status: 'unhealthy' as const };
        }
      })(),
      redis.ping().catch(() => ({ ok: false, enabled: false, mode: 'error', configured: false, connected: false, fallbackActive: true, latencyMs: null })),
    ]);
    const cacheStatus = !redisHealth.enabled
      ? 'disabled'
      : redisHealth.ok
        ? 'healthy'
        : 'degraded';
    const agg = this.aggregateWindow(range);
    const mem = process.memoryUsage();
    const nodeRssMb = Math.round((mem.rss / (1024 * 1024)) * 10) / 10;
    const nodeHeapUsedMb = Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10;

    const currentServingEngine: EngineSourceCode =
      pythonHealth.modelLoaded && pythonHealth.status === 'healthy'
        ? 'python_ml'
        : 'rule_based';

    const nodeServiceStatus =
      agg.requests >= 5 && agg.failures / agg.requests > 0.25 ? 'degraded' : 'healthy';

    const overallStatus =
      nodeServiceStatus === 'degraded'
        ? 'degraded'
        : modelInfo.versionMismatchDetected || modelInfo.checksumStatus === 'CHECKSUM_FAILED'
          ? 'degraded'
          : pythonHealth.status === 'healthy'
            ? 'healthy'
            : pythonHealth.status === 'degraded' || pythonHealth.status === 'disabled'
              ? 'degraded_fallback'
              : 'fallback_active';

    const alerts = await this.evaluateAlerts({ pythonHealth, agg, modelInfo, nodeRssMb });

    return {
      range,
      timestamp: new Date().toISOString(),
      overallStatus,
      nodeServiceStatus,
      pythonService: pythonHealth,
      dependencies: {
        database: { status: dbHealth.status },
        cache: {
          status: cacheStatus,
          enabled: Boolean(redisHealth.enabled),
          mode: redisHealth.mode || 'unknown',
          fallbackActive: Boolean(redisHealth.fallbackActive),
          latencyMs: typeof redisHealth.latencyMs === 'number' ? redisHealth.latencyMs : null,
        },
      },
      currentServingEngine,
      lastSuccessfulInferenceAt: this.lastMlInferenceAt,
      telemetrySource: agg.requests > 0 ? 'live_in_memory' : 'no_traffic_in_window',
      telemetryPersistenceNote:
        '15m/1h/24h request, latency, fallback, and ML funnel counters are bounded in-memory buffers and reset on process restart; 7d/30d history reads persisted PostgreSQL RecommendationMetric rows.',
      metrics: {
        totalRequests: agg.requests,
        guestRequests: agg.guestRequests,
        authenticatedRequests: agg.authenticatedRequests,
        successfulResponses: agg.successes,
        failedRequests: agg.failures,
        emptyResponses: agg.emptyResponses,
        personalizedCount: agg.personalizedCount,
        trendingCount: agg.trendingCount,
        popularityFallbackCount: agg.popularityFallbackCount,
        totalCandidatesGenerated: agg.totalCandidatesGenerated,
        avgCandidateCount: agg.avgCandidateCount,
        mlAttempts: agg.mlAttempts,
        mlSuccesses: agg.mlSuccesses,
        mlFailures: agg.mlFailures,
        mlReturnedCandidateResponses: agg.mlReturnedCandidateResponses,
        mlSuccessRatePct: agg.mlSuccessRatePct,
        mlContributedResponses: agg.mlContributedResponses,
        mlContributedItems: agg.mlContributedItems,
        mlContributionRatePct: agg.mlContributionRatePct,
        fallbackResponses: agg.fallbacks,
        fallbackRatePct: agg.fallbackRatePct,
        coldStartFallbackRatePct: agg.coldStartFallbackRatePct,
        ruleBasedFallbackRatePct: agg.ruleBasedFallbackRatePct,
        emptyRatePct: agg.emptyRatePct,
        avgLatencyMs: agg.avgLatencyMs,
        p50LatencyMs: agg.p50LatencyMs,
        p95LatencyMs: agg.p95LatencyMs,
        p99LatencyMs: agg.p99LatencyMs,
        pythonAvgLatencyMs: agg.pythonAvgLatencyMs,
        pythonP50LatencyMs: agg.pythonP50LatencyMs,
        pythonP95LatencyMs: agg.pythonP95LatencyMs,
        pythonP99LatencyMs: agg.pythonP99LatencyMs,
      },
      resources: {
        nodeRssMb,
        nodeHeapUsedMb,
        nodeUptimeSeconds: Math.floor(process.uptime()),
        pythonRssMb: null, // Not exposed cross-process without OS probe
        cpuLoadAvailable: false,
      },
      engineDistribution: agg.engineDistribution,
      roleDistribution: agg.roleDistribution,
      fallbackReasons: agg.fallbackReasons,
      model: modelInfo,
      alertsCount: alerts.length,
    };
  }

  async getPerformanceHistory(rawRange: unknown) {
    const range = parseMonitoringRange(rawRange);
    const cutoff = new Date(Date.now() - RANGE_MS[range]);
    const isLongRange = range === '7d' || range === '30d';

    if (isLongRange) {
      // Reuse existing persisted RecommendationMetric rows for 7d/30d without inventing missing points
      let dbRows: any[] = [];
      let dbUnavailable = false;
      try {
        dbRows = await prisma.recommendationMetric.findMany({
          where: { date: { gte: cutoff } },
          orderBy: { date: 'asc' },
          take: 100,
        });
      } catch (_) {
        dbUnavailable = true;
      }

      return {
        range,
        source: dbRows.length > 0 ? 'postgresql_daily_metrics' : 'unavailable_in_range',
        dbUnavailable,
        granularity: 'daily',
        points: dbRows.map((r) => ({
          timestamp: new Date(r.date).toISOString(),
          requests: null,
          requestsPerMinute: null,
          avgLatencyMs: null,
          p95LatencyMs: null,
          pythonAvgLatencyMs: null,
          mlSuccessRatePct: null,
          fallbackRatePct: typeof r.fallbackPercentage === 'number' ? r.fallbackPercentage : null,
          emptyRatePct: null,
          nodeRssMb: null,
          impressions: r.impressions,
          clicks: r.clicks,
          purchases: r.purchases,
        })),
      };
    }

    const buckets = this.getWindowBuckets(range);
    const points = buckets.map((b) => {
      const apiLat = calcStats(b.apiLatencies);
      const pyLat = calcStats(b.pythonLatencies);
      return {
        timestamp: new Date(b.epochMinute * 60_000).toISOString(),
        requests: b.requests,
        requestsPerMinute: b.requests,
        avgLatencyMs: apiLat.avg,
        p95LatencyMs: apiLat.p95,
        pythonAvgLatencyMs: pyLat.avg,
        mlSuccessRatePct: b.mlAttempts > 0 ? Math.round((b.mlSuccesses / b.mlAttempts) * 10000) / 100 : null,
        fallbackRatePct: b.requests > 0 ? Math.round((b.fallbacks / b.requests) * 10000) / 100 : null,
        emptyRatePct: b.successes > 0 ? Math.round((b.emptyResponses / b.successes) * 10000) / 100 : null,
        nodeRssMb: b.nodeRssMb,
      };
    });

    return {
      range,
      source: points.length > 0 ? 'live_in_memory' : 'no_traffic_in_window',
      dbUnavailable: false,
      granularity: '1m',
      points,
    };
  }

  getRecentEvents(params: { range?: unknown; page?: unknown; limit?: unknown; filter?: unknown }) {
    const range = parseMonitoringRange(params.range);
    const cutoffMs = Date.now() - RANGE_MS[range];
    const page = Math.max(1, Math.floor(Number(params.page) || 1));
    const limit = Math.max(1, Math.min(100, Math.floor(Number(params.limit) || 25)));
    const filter = typeof params.filter === 'string' ? params.filter.toLowerCase() : 'all';

    const filtered = this.recentEvents.filter((e) => {
      if (new Date(e.timestamp).getTime() < cutoffMs) return false;
      if (filter === 'error') return e.isError;
      if (filter === 'fallback') return e.fallbackUsed;
      if (filter === 'empty') return e.isEmpty;
      return true;
    });

    const total = filtered.length;
    const offset = (page - 1) * limit;
    return {
      range,
      filter,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      items: filtered.slice(offset, offset + limit),
    };
  }

  /**
   * Computes honest recommendation-attributed business conversion metrics from existing
   * AnalyticsEvent (RECOMMENDATION_IMPRESSION) and RecommendationEvent tables.
   * Never fabricates attribution or invents missing metrics.
   */
  async getBusinessMetrics(rawRange: unknown) {
    const range = parseMonitoringRange(rawRange);
    const cutoff = new Date(Date.now() - RANGE_MS[range]);

    try {
      const [impressions, eventsGrouped] = await Promise.all([
        prisma.analyticsEvent.count({
          where: {
            eventType: 'RECOMMENDATION_IMPRESSION',
            createdAt: { gte: cutoff },
          },
        }),
        prisma.recommendationEvent.groupBy({
          by: ['eventType'],
          where: {
            timestamp: { gte: cutoff },
            eventType: {
              in: ['PRODUCT_CLICK', 'ADD_TO_CART', 'PURCHASE', 'ORDER_COMPLETED'] as any,
            },
          },
          _count: { id: true },
        }),
      ]);

      const countOf = (t: string) => eventsGrouped.find((g) => g.eventType === t)?._count.id || 0;
      const clicks = countOf('PRODUCT_CLICK');
      const addToCart = countOf('ADD_TO_CART');
      const purchases = countOf('PURCHASE') + countOf('ORDER_COMPLETED');

      return {
        range,
        available: true,
        source: 'postgresql_events',
        attributionNote:
          'Rates are computed only when recorded RECOMMENDATION_IMPRESSION rows exist in the selected range. Unrelated orders are not fabricated.',
        impressions,
        clicks,
        addToCart,
        purchases,
        ctrPct: impressions > 0 ? Math.round((clicks / impressions) * 10000) / 100 : null,
        addToCartRatePct: clicks > 0 ? Math.round((addToCart / clicks) * 10000) / 100 : null,
        purchaseConversionRatePct: clicks > 0 ? Math.round((purchases / clicks) * 10000) / 100 : null,
      };
    } catch (_) {
      return {
        range,
        available: false,
        source: 'unavailable',
        attributionNote: 'Monitoring database query failed; recommendation delivery remains unaffected.',
        impressions: null,
        clicks: null,
        addToCart: null,
        purchases: null,
        ctrPct: null,
        addToCartRatePct: null,
        purchaseConversionRatePct: null,
      };
    }
  }

  async getAlertsSnapshot(rawRange: unknown) {
    const overview = await this.getOverview(rawRange);
    return {
      range: overview.range,
      thresholds: this.getThresholds(),
      alerts: Array.from(this.activeAlerts.values()).map((v) => v.item),
    };
  }

  resetForTests(): void {
    this.buckets.clear();
    this.recentEvents.length = 0;
    this.activeAlerts.clear();
    this.lastMlInferenceAt = null;
    this.lastPythonLatencyMs = null;
    this.lastNodeErrorAt = null;
    this.lastModelLoadedAt = null;
    this.lastKnownModelLoaded = false;
  }
}

export const recommendationMonitoringService = new RecommendationMonitoringService();

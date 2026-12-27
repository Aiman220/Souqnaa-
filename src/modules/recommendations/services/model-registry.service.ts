import { prisma } from '../../../database/prisma';

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;

/**
 * Safely redacts credentials, signed query strings, and fragments from an artifact URI.
 */
export function redactArtifactUri(rawUri?: string | null): string | null {
  const uri = String(rawUri || '').trim();
  if (!uri) return null;
  if (uri.startsWith('s3://')) {
    const withoutQuery = uri.split('?')[0].split('#')[0];
    return withoutQuery;
  }
  if (uri.startsWith('https://') || uri.startsWith('http://')) {
    try {
      const u = new URL(uri);
      return `${u.protocol}//${u.host}${u.pathname}`;
    } catch {
      return uri.split('?')[0].split('#')[0];
    }
  }
  // Local filesystem path: strip absolute directory prefixes to avoid leaking host layout
  const normalized = uri.replace(/\\/g, '/');
  const idx = normalized.indexOf('recommendations/models/');
  if (idx >= 0) {
    return `ephemeral_local_disk://${normalized.slice(idx)}`;
  }
  const base = normalized.split('/').pop() || 'unknown';
  return `ephemeral_local_disk://${base}`;
}

export class ModelRegistryService {
  /**
   * Deterministic experiment assignment for A/B testing (§70).
   * hash(userId || sessionId) % 100
   */
  assignExperimentGroup(userIdOrSessionId: string): 'CONTROL' | 'VARIANT' {
    let hash = 0;
    for (let i = 0; i < userIdOrSessionId.length; i++) {
      const char = userIdOrSessionId.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash |= 0; // Convert to 32bit integer
    }
    const bucket = Math.abs(hash) % 100;
    return bucket < 50 ? 'CONTROL' : 'VARIANT';
  }

  /**
   * Get the active production model metadata.
   */
  async getActiveProductionModel(): Promise<any> {
    return await prisma.recommendationModel.findFirst({
      where: {
        isProduction: true,
        status: 'ACTIVE',
      },
      orderBy: { trainedAt: 'desc' },
    });
  }

  /**
   * Authoritative production promotion check (mirrors Python promotion_gate.py).
   * Fails closed on missing evaluation evidence, INSUFFICIENT_DATA, leakage,
   * below-baseline performance, or non-durable artifacts.
   * Collects ALL failing reasons so monitoring dashboards can explain every blocker.
   */
  validatePromotionEligibility(params: {
    artifactPath?: string | null;
    parameters?: Record<string, any> | null;
    metrics?: Record<string, any> | null;
  }): { eligible: boolean; reason: string; reasons: string[] } {
    const reasons: string[] = [];
    const m = params.metrics;
    if (!m || typeof m !== 'object') {
      reasons.push('missing_evaluation_metrics');
    } else {
      const isInsufficient =
        m.status === 'INSUFFICIENT_DATA' ||
        m.evaluationSufficiencyStatus === 'INSUFFICIENT_DATA' ||
        m.sufficiencyPassed !== true;
      if (isInsufficient) {
        reasons.push('insufficient_evaluation_data');
        if (Array.isArray(m.sufficiencyReasons)) {
          for (const sr of m.sufficiencyReasons) {
            const text = String(sr || '').trim();
            if (text && !reasons.includes(text)) {
              reasons.push(text);
            }
          }
        }
      }
      if (Number(m.pairOverlapCount || 0) > 0) {
        reasons.push('train_test_pair_leakage');
      }
      if (m.status !== 'EVALUATED_HOLDOUT' && m.status !== 'INSUFFICIENT_DATA') {
        reasons.push(`invalid_eval_status:${String(m.status || 'missing')}`);
      }
      if (m.beatsPopularityNDCG10 !== true) {
        reasons.push('below_popularity_baseline');
      }
    }

    const uri = String(params.artifactPath || '').trim();
    if (!uri.startsWith('s3://') && !uri.startsWith('https://')) {
      reasons.push('non_durable_artifact_storage');
    }
    const sha = String(params.parameters?.sha256 || '').trim();
    if (!SHA256_HEX_PATTERN.test(sha)) {
      reasons.push('missing_or_invalid_artifact_sha256');
    }

    return {
      eligible: reasons.length === 0,
      reason: reasons[0] || 'ok',
      reasons,
    };
  }

  /**
   * Register a newly trained candidate model as STAGED (`isProduction: false`).
   * Refuses to overwrite an existing production model version or auto-promote
   * without passing validatePromotionEligibility().
   */
  async registerModel(data: {
    modelVersion: string;
    algorithm: string;
    artifactPath?: string;
    parameters?: Record<string, any>;
    metrics?: Record<string, any>;
    trainingDataRange?: string;
    isProduction?: boolean;
  }): Promise<any> {
    const existing = await prisma.recommendationModel.findUnique({
      where: { modelVersion: data.modelVersion },
    });
    if (existing?.isProduction) {
      throw new Error(`Refusing to overwrite existing production model version '${data.modelVersion}'.`);
    }

    const wantPromote = data.isProduction === true;
    if (wantPromote) {
      const check = this.validatePromotionEligibility({
        artifactPath: data.artifactPath,
        parameters: data.parameters,
        metrics: data.metrics,
      });
      if (!check.eligible) {
        throw new Error(`Production promotion rejected by quality gate (${check.reason}).`);
      }
      await prisma.recommendationModel.updateMany({
        where: { isProduction: true },
        data: { isProduction: false, status: 'ARCHIVED' },
      });
    }

    const status = wantPromote ? 'ACTIVE' : 'STAGED';
    return await prisma.recommendationModel.upsert({
      where: { modelVersion: data.modelVersion },
      create: {
        modelVersion: data.modelVersion,
        algorithm: data.algorithm,
        status,
        artifactPath: data.artifactPath || null,
        parameters: data.parameters ? JSON.stringify(data.parameters) : null,
        metrics: data.metrics ? JSON.stringify(data.metrics) : null,
        trainingDataRange: data.trainingDataRange || null,
        isProduction: wantPromote,
      },
      update: {
        status,
        artifactPath: data.artifactPath || null,
        parameters: data.parameters ? JSON.stringify(data.parameters) : null,
        metrics: data.metrics ? JSON.stringify(data.metrics) : null,
        isProduction: wantPromote,
      },
    });
  }

  /**
   * Explicitly promote an already-registered STAGED candidate after full gate verification.
   */
  async promoteModel(modelVersion: string): Promise<any> {
    const target = await prisma.recommendationModel.findUnique({
      where: { modelVersion },
    });
    if (!target) {
      throw new Error(`Model version '${modelVersion}' not found.`);
    }
    if (target.isProduction) {
      throw new Error(`Model version '${modelVersion}' is already production.`);
    }
    const params = target.parameters ? JSON.parse(target.parameters) : null;
    const metrics = target.metrics ? JSON.parse(target.metrics) : null;
    const check = this.validatePromotionEligibility({
      artifactPath: target.artifactPath,
      parameters: params,
      metrics,
    });
    if (!check.eligible) {
      throw new Error(`Production promotion rejected by quality gate (${check.reason}).`);
    }

    await prisma.recommendationModel.updateMany({
      where: { isProduction: true },
      data: { isProduction: false, status: 'ARCHIVED' },
    });

    return await prisma.recommendationModel.update({
      where: { modelVersion },
      data: { isProduction: true, status: 'ACTIVE' },
    });
  }

  /**
   * Rollback active model to a previous verified version (§21, §66).
   * Fails closed if target lacks durable storage, valid SHA-256, or passing evaluation evidence.
   */
  async rollbackModel(targetVersion: string): Promise<any> {
    const target = await prisma.recommendationModel.findUnique({
      where: { modelVersion: targetVersion },
    });

    if (!target) {
      throw new Error(`Model version ${targetVersion} not found.`);
    }
    if (target.status === 'FAILED' || target.status === 'INSUFFICIENT_DATA') {
      throw new Error(`Cannot rollback to ineligible model version ${targetVersion} (${target.status}).`);
    }

    const params = target.parameters ? JSON.parse(target.parameters) : null;
    const metrics = target.metrics ? JSON.parse(target.metrics) : null;
    const check = this.validatePromotionEligibility({
      artifactPath: target.artifactPath,
      parameters: params,
      metrics,
    });
    if (!check.eligible) {
      throw new Error(
        `Cannot rollback to unverified model version ${targetVersion} (${check.reasons.join(', ')}).`
      );
    }

    await prisma.recommendationModel.updateMany({
      where: { isProduction: true },
      data: { isProduction: false, status: 'ARCHIVED' },
    });

    return await prisma.recommendationModel.update({
      where: { modelVersion: targetVersion },
      data: { isProduction: true, status: 'ACTIVE' },
    });
  }

  /**
   * Record recommendation business and evaluation metrics (§67, §68).
   */
  async recordMetrics(metricData: {
    modelVersion?: string;
    experimentId?: string;
    variant?: string;
    impressions?: number;
    clicks?: number;
    cartAdditions?: number;
    purchases?: number;
    revenue?: number;
    coverage?: number;
    coldStartPercentage?: number;
    fallbackPercentage?: number;
  }): Promise<void> {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const ctr =
      metricData.impressions && metricData.clicks
        ? (metricData.clicks / metricData.impressions) * 100
        : 0;

    const conversionRate =
      metricData.clicks && metricData.purchases
        ? (metricData.purchases / metricData.clicks) * 100
        : 0;

    await prisma.recommendationMetric.create({
      data: {
        date: today,
        modelVersion: metricData.modelVersion || 'rule_v1',
        experimentId: metricData.experimentId || null,
        variant: metricData.variant || 'CONTROL',
        impressions: metricData.impressions || 0,
        clicks: metricData.clicks || 0,
        cartAdditions: metricData.cartAdditions || 0,
        purchases: metricData.purchases || 0,
        revenue: metricData.revenue || 0,
        ctr,
        conversionRate,
        coverage: metricData.coverage || 100.0,
        coldStartPercentage: metricData.coldStartPercentage || 0,
        fallbackPercentage: metricData.fallbackPercentage || 0,
      },
    });
  }
}

export const modelRegistryService = new ModelRegistryService();

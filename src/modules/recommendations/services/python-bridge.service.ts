import http from 'http';
import https from 'https';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { backendTelemetry } from '../../../services/telemetry/backend-telemetry.service';

const ALLOWED_TRAINING_SCRIPTS = new Set([
  'build_dataset.py',
  'build_features.py',
  'train_lightfm.py',
  'train_collaborative.py',
  'train_similarity.py',
  'evaluate.py',
  'export_model.py',
  'train_and_promote.py',
]);

export interface PythonMlHealthSnapshot {
  status: 'healthy' | 'degraded' | 'disabled' | 'unavailable';
  enabled: boolean;
  modelLoaded: boolean;
  modelVersion: string;
  dataSource: string;
  latencyMs: number;
  circuitOpen: boolean;
  inFlightRequests: number;
  maxConcurrency: number;
  lastFallbackReason: string;
  algorithm?: string | null;
  lastSuccessfulLoadAt?: string | null;
  lastSuccessfulDownloadAt?: string | null;
  lastLoadError?: string | null;
  artifactSha256?: string | null;
  artifactStorageType?: string | null;
  checksumStatus?: string | null;
  sufficiencyStatus?: string | null;
}

export class PythonBridgeService {
  private static readonly CIRCUIT_OPEN_MS = 30_000;
  private static readonly MAX_RETRIES = 1;
  private static readonly ACTIVE_VERSION_CACHE_MS = 30_000;
  private circuitOpenUntil = 0;
  private inFlight = 0;
  private lastFallbackReason = 'none';
  private cachedActiveVersion: { version: string | null; fetchedAt: number } | null = null;

  getLastFallbackReason(): string {
    return this.lastFallbackReason;
  }

  private recordFallback(reason: string): void {
    this.lastFallbackReason = reason;
    backendTelemetry.recordRecommendationFallback(reason);
  }

  private getMaxConcurrency(): number {
    const parsed = parseInt(process.env.REC_ML_MAX_CONCURRENCY || '4', 10);
    return Number.isFinite(parsed) && parsed >= 1 ? Math.min(32, parsed) : 4;
  }

  private getServiceEndpoint(overrideTimeoutMs?: number): {
    baseUrl: URL;
    timeoutMs: number;
    internalToken: string;
  } {
    const rawUrl = (process.env.REC_ML_URL || '').trim();
    const envTimeout = parseInt(process.env.REC_ML_TIMEOUT_MS || '800', 10) || 800;
    const rawTimeout = overrideTimeoutMs ?? envTimeout;
    const timeoutMs = Math.max(150, Math.min(5000, rawTimeout));
    const internalToken = (process.env.REC_ML_INTERNAL_TOKEN || '').trim();

    if (rawUrl) {
      const normalized =
        rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
          ? rawUrl
          : rawUrl.includes('.onrender.com')
            ? `https://${rawUrl}`
            : `http://${rawUrl}`;
      return {
        baseUrl: new URL(normalized),
        timeoutMs,
        internalToken,
      };
    }

    // Default to internal localhost FastAPI process inside the unified container
    const host = process.env.REC_ML_HOST || '127.0.0.1';
    const port = parseInt(process.env.REC_ML_PORT || '8001', 10) || 8001;
    return {
      baseUrl: new URL(`http://${host}:${port}`),
      timeoutMs,
      internalToken,
    };
  }

  isEnabled(): boolean {
    return process.env.REC_ML_ENABLED === 'true';
  }

  isCircuitOpen(): boolean {
    return Date.now() < this.circuitOpenUntil;
  }

  private openCircuit(): void {
    this.circuitOpenUntil = Date.now() + PythonBridgeService.CIRCUIT_OPEN_MS;
  }

  private resetCircuit(): void {
    this.circuitOpenUntil = 0;
  }

  /**
   * Lightweight non-blocking health probe for /ready (never leaks secrets or model paths).
   */
  async probeHealth(): Promise<PythonMlHealthSnapshot> {
    const maxConcurrency = this.getMaxConcurrency();
    if (!this.isEnabled()) {
      return {
        status: 'disabled',
        enabled: false,
        modelLoaded: false,
        modelVersion: 'none',
        dataSource: 'none',
        latencyMs: 0,
        circuitOpen: false,
        inFlightRequests: this.inFlight,
        maxConcurrency,
        lastFallbackReason: 'ml_disabled',
      };
    }

    const { baseUrl } = this.getServiceEndpoint(400);
    const target = new URL('/health', baseUrl);
    const client = target.protocol === 'https:' ? https : http;
    const start = Date.now();

    return new Promise((resolve) => {
      const req = client.get(target, { timeout: 400 }, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          const latencyMs = Date.now() - start;
          if (res.statusCode === 200) {
            this.resetCircuit();
            try {
              const parsed = JSON.parse(body);
              const modelLoaded = parsed.modelLoaded === true;
              if (!modelLoaded) {
                this.lastFallbackReason = 'no_model_loaded';
              }
              resolve({
                status: modelLoaded ? 'healthy' : 'degraded',
                enabled: true,
                modelLoaded,
                modelVersion: typeof parsed.modelVersion === 'string' ? parsed.modelVersion : 'none',
                dataSource: typeof parsed.dataSource === 'string' ? parsed.dataSource : 'unknown',
                latencyMs,
                circuitOpen: false,
                inFlightRequests: this.inFlight,
                maxConcurrency,
                lastFallbackReason: modelLoaded ? 'none' : 'no_model_loaded',
                algorithm: typeof parsed.algorithm === 'string' ? parsed.algorithm : null,
                lastSuccessfulLoadAt:
                  typeof parsed.lastSuccessfulLoadAt === 'string' ? parsed.lastSuccessfulLoadAt : null,
                lastSuccessfulDownloadAt:
                  typeof parsed.lastSuccessfulDownloadAt === 'string' ? parsed.lastSuccessfulDownloadAt : null,
                lastLoadError: typeof parsed.lastLoadError === 'string' ? parsed.lastLoadError : null,
                artifactSha256: typeof parsed.artifactSha256 === 'string' ? parsed.artifactSha256 : null,
                artifactStorageType:
                  typeof parsed.artifactStorageType === 'string' ? parsed.artifactStorageType : null,
                checksumStatus: typeof parsed.checksumStatus === 'string' ? parsed.checksumStatus : null,
                sufficiencyStatus:
                  typeof parsed.sufficiencyStatus === 'string' ? parsed.sufficiencyStatus : null,
              });
              return;
            } catch {
              resolve({
                status: 'degraded',
                enabled: true,
                modelLoaded: false,
                modelVersion: 'unknown',
                dataSource: 'unknown',
                latencyMs,
                circuitOpen: false,
                inFlightRequests: this.inFlight,
                maxConcurrency,
                lastFallbackReason: 'ml_error',
              });
              return;
            }
          }
          resolve({
            status: 'unavailable',
            enabled: true,
            modelLoaded: false,
            modelVersion: 'none',
            dataSource: 'unknown',
            latencyMs,
            circuitOpen: this.isCircuitOpen(),
            inFlightRequests: this.inFlight,
            maxConcurrency,
            lastFallbackReason: this.lastFallbackReason,
          });
        });
      });

      req.on('error', () => {
        resolve({
          status: 'unavailable',
          enabled: true,
          modelLoaded: false,
          modelVersion: 'none',
          dataSource: 'unknown',
          latencyMs: Date.now() - start,
          circuitOpen: this.isCircuitOpen(),
          inFlightRequests: this.inFlight,
          maxConcurrency,
          lastFallbackReason: this.lastFallbackReason,
        });
      });
      req.on('timeout', () => {
        req.destroy();
        resolve({
          status: 'unavailable',
          enabled: true,
          modelLoaded: false,
          modelVersion: 'none',
          dataSource: 'unknown',
          latencyMs: Date.now() - start,
          circuitOpen: this.isCircuitOpen(),
          inFlightRequests: this.inFlight,
          maxConcurrency,
          lastFallbackReason: 'timeout',
        });
      });
    });
  }

  /**
   * Check if Python FastAPI recommendation service is alive and serving a promoted real model.
   */
  async isPythonServiceHealthy(): Promise<boolean> {
    const snap = await this.probeHealth();
    return snap.enabled && snap.status === 'healthy' && snap.modelLoaded;
  }

  private async resolveExpectedActiveVersion(override?: string | null): Promise<string | null> {
    if (override !== undefined) return override;
    if (process.env.REC_ML_REQUIRE_VERSION_MATCH !== 'true') return null;
    if (
      this.cachedActiveVersion &&
      Date.now() - this.cachedActiveVersion.fetchedAt < PythonBridgeService.ACTIVE_VERSION_CACHE_MS
    ) {
      return this.cachedActiveVersion.version;
    }
    try {
      const { modelRegistryService } = await import('./model-registry.service');
      const active = await modelRegistryService.getActiveProductionModel();
      const version =
        active && active.isProduction === true && active.status === 'ACTIVE' && typeof active.modelVersion === 'string'
          ? active.modelVersion
          : null;
      this.cachedActiveVersion = { version, fetchedAt: Date.now() };
      return version;
    } catch {
      return this.cachedActiveVersion?.version ?? null;
    }
  }

  private postRecommendationsOnce(
    userId: string,
    limit: number,
    timeoutMs: number,
    requestId?: string
  ): Promise<{
    ok: boolean;
    retryable: boolean;
    reason?: string;
    modelVersion: string | null;
    recs: Array<{ productId: string; score: number }>;
  }> {
    const { baseUrl, internalToken } = this.getServiceEndpoint(timeoutMs);
    const target = new URL('/recommendations/user', baseUrl);
    const client = target.protocol === 'https:' ? https : http;
    const postData = JSON.stringify({ userId, limit });
    const headers: Record<string, string | number> = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(postData),
    };
    if (internalToken) {
      headers['X-Internal-Token'] = internalToken;
    }
    if (requestId) {
      headers['X-Request-Id'] = String(requestId).slice(0, 64);
    }

    return new Promise((resolve) => {
      let settled = false;
      const done = (val: {
        ok: boolean;
        retryable: boolean;
        reason?: string;
        modelVersion: string | null;
        recs: Array<{ productId: string; score: number }>;
      }) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };

      const req = client.request(
        {
          hostname: target.hostname,
          port: target.port || (target.protocol === 'https:' ? 443 : 80),
          path: target.pathname,
          method: 'POST',
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          let body = '';
          res.on('data', (chunk) => {
            if (body.length < 256_000) body += chunk;
          });
          res.on('end', () => {
            const status = res.statusCode || 0;
            if (status === 200) {
              try {
                const parsed = JSON.parse(body);
                if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.recommendations)) {
                  done({ ok: false, retryable: false, reason: 'invalid_ml_response', modelVersion: null, recs: [] });
                  return;
                }
                const modelVersion =
                  typeof parsed.modelVersion === 'string' && parsed.modelVersion.trim().length > 0
                    ? parsed.modelVersion.trim()
                    : null;
                const seen = new Set<string>();
                const validRecs: Array<{ productId: string; score: number }> = [];
                for (const r of parsed.recommendations) {
                  if (
                    r &&
                    typeof r.productId === 'string' &&
                    r.productId.trim().length > 0 &&
                    r.productId.length <= 128 &&
                    typeof r.score === 'number' &&
                    Number.isFinite(r.score) &&
                    !seen.has(r.productId)
                  ) {
                    seen.add(r.productId);
                    validRecs.push({ productId: r.productId, score: r.score });
                    if (validRecs.length >= limit) break;
                  }
                }
                const emptyReason =
                  validRecs.length === 0
                    ? (modelVersion === 'rule_fallback' ? 'no_model_loaded' : 'empty_ml_response')
                    : undefined;
                done({ ok: true, retryable: false, reason: emptyReason, modelVersion, recs: validRecs });
              } catch {
                done({ ok: false, retryable: false, reason: 'invalid_ml_response', modelVersion: null, recs: [] });
              }
            } else if (status >= 500) {
              done({ ok: false, retryable: true, reason: 'ml_error', modelVersion: null, recs: [] });
            } else {
              // 400/401/403/404 are non-retryable configuration/client errors
              done({
                ok: false,
                retryable: false,
                reason: status === 401 || status === 403 ? 'ml_auth_error' : 'ml_error',
                modelVersion: null,
                recs: [],
              });
            }
          });
        }
      );

      req.on('error', () => done({ ok: false, retryable: true, reason: 'ml_unavailable', modelVersion: null, recs: [] }));
      req.on('timeout', () => {
        req.destroy();
        // Do not retry after a timeout to avoid piling up slow inference calls
        done({ ok: false, retryable: false, reason: 'timeout', modelVersion: null, recs: [] });
      });

      req.write(postData);
      req.end();
    });
  }

  /**
   * Detailed per-request ML inference call returning recommendations plus exact
   * attribution metadata so callers never confuse fallback/empty responses with ML hits.
   */
  async getPythonRecommendationsDetailed(
    userId: string,
    limit = 20,
    options?: { timeoutMs?: number; requestId?: string; expectedModelVersion?: string | null }
  ): Promise<{
    recs: Array<{ productId: string; score: number }>;
    attempted: boolean;
    succeeded: boolean;
    modelVersion: string | null;
    fallbackReason: string | null;
  }> {
    if (!this.isEnabled()) {
      this.recordFallback('ml_disabled');
      return { recs: [], attempted: false, succeeded: false, modelVersion: null, fallbackReason: 'ml_disabled' };
    }
    if (!userId) {
      return { recs: [], attempted: false, succeeded: false, modelVersion: null, fallbackReason: null };
    }
    if (this.isCircuitOpen()) {
      this.recordFallback('circuit_open');
      return { recs: [], attempted: true, succeeded: false, modelVersion: null, fallbackReason: 'circuit_open' };
    }

    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    if (this.inFlight >= this.getMaxConcurrency()) {
      this.recordFallback('concurrency_limit');
      return { recs: [], attempted: true, succeeded: false, modelVersion: null, fallbackReason: 'concurrency_limit' };
    }

    const expectedVersion = await this.resolveExpectedActiveVersion(options?.expectedModelVersion);
    const { timeoutMs } = this.getServiceEndpoint(options?.timeoutMs);
    this.inFlight++;
    const mlStart = Date.now();
    try {
      for (let attempt = 0; attempt <= PythonBridgeService.MAX_RETRIES; attempt++) {
        const res = await this.postRecommendationsOnce(userId, safeLimit, timeoutMs, options?.requestId);
        if (res.ok) {
          this.resetCircuit();
          const mlLatency = Date.now() - mlStart;
          if (expectedVersion && res.modelVersion !== expectedVersion) {
            const fb = 'model_version_mismatch';
            this.recordFallback(fb);
            void import('./recommendation-monitoring.service')
              .then((m) =>
                m.recommendationMonitoringService.recordMlInference({
                  succeeded: false,
                  returnedCandidates: false,
                  latencyMs: mlLatency,
                  reason: fb,
                })
              )
              .catch(() => {});
            return { recs: [], attempted: true, succeeded: false, modelVersion: res.modelVersion, fallbackReason: fb };
          }
          if (res.recs.length === 0) {
            const fb = res.reason || 'empty_ml_response';
            this.recordFallback(fb);
            void import('./recommendation-monitoring.service')
              .then((m) =>
                m.recommendationMonitoringService.recordMlInference({
                  succeeded: false,
                  returnedCandidates: false,
                  latencyMs: mlLatency,
                  reason: fb,
                })
              )
              .catch(() => {});
            return { recs: [], attempted: true, succeeded: false, modelVersion: res.modelVersion, fallbackReason: fb };
          }
          this.lastFallbackReason = 'none';
          void import('./recommendation-monitoring.service')
            .then((m) =>
              m.recommendationMonitoringService.recordMlInference({
                succeeded: true,
                returnedCandidates: true,
                latencyMs: mlLatency,
              })
            )
            .catch(() => {});
          return { recs: res.recs, attempted: true, succeeded: true, modelVersion: res.modelVersion, fallbackReason: null };
        }
        if (!res.retryable || attempt === PythonBridgeService.MAX_RETRIES) {
          const mlLatency = Date.now() - mlStart;
          const fb = res.reason || 'ml_error';
          this.openCircuit();
          this.recordFallback(fb);
          void import('./recommendation-monitoring.service')
            .then((m) =>
              m.recommendationMonitoringService.recordMlInference({
                succeeded: false,
                returnedCandidates: false,
                latencyMs: mlLatency,
                reason: fb,
              })
            )
            .catch(() => {});
          return { recs: [], attempted: true, succeeded: false, modelVersion: null, fallbackReason: fb };
        }
      }
      return { recs: [], attempted: true, succeeded: false, modelVersion: null, fallbackReason: 'ml_error' };
    } finally {
      this.inFlight = Math.max(0, this.inFlight - 1);
    }
  }

  /**
   * Request Hybrid ML inference from internal Python service (127.0.0.1:8001).
   * Backward-compatible wrapper around getPythonRecommendationsDetailed().
   */
  async getPythonRecommendations(
    userId: string,
    limit = 20,
    options?: { timeoutMs?: number }
  ): Promise<Array<{ productId: string; score: number }>> {
    const detailed = await this.getPythonRecommendationsDetailed(userId, limit, options);
    return detailed.recs;
  }

  /**
   * Triggers gated remote training on the internal or configured ML service.
   */
  async triggerRemoteTraining(pipelineName = 'train_and_promote.py'): Promise<boolean> {
    if (!this.isEnabled() || !ALLOWED_TRAINING_SCRIPTS.has(path.basename(pipelineName))) {
      return false;
    }

    const { baseUrl, internalToken } = this.getServiceEndpoint();
    const target = new URL('/training/trigger', baseUrl);
    const client = target.protocol === 'https:' ? https : http;
    const postData = JSON.stringify({ pipelineName: path.basename(pipelineName) });
    const headers: Record<string, string | number> = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(postData),
    };
    if (internalToken) {
      headers['X-Internal-Token'] = internalToken;
    }

    return new Promise((resolve) => {
      const req = client.request(
        {
          hostname: target.hostname,
          port: target.port || (target.protocol === 'https:' ? 443 : 80),
          path: target.pathname,
          method: 'POST',
          headers,
          timeout: 4000,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300);
        }
      );
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.write(postData);
      req.end();
    });
  }

  /**
   * Dynamically resolves the Python executable path across environments.
   */
  getPythonExecutable(): string {
    if (process.env.PYTHON_PATH && fs.existsSync(process.env.PYTHON_PATH)) {
      return process.env.PYTHON_PATH;
    }

    if (fs.existsSync('/opt/ml-venv/bin/python')) {
      return '/opt/ml-venv/bin/python';
    }

    if (process.platform === 'win32') {
      const localWinPath = 'C:\\Users\\Aiman\\python311\\python.exe';
      if (fs.existsSync(localWinPath)) {
        return localWinPath;
      }
      return 'python';
    }

    return 'python3';
  }

  /**
   * Triggers allowlisted offline model training asynchronously via internal HTTP
   * (preferred inside the unified container) or direct subprocess fallback.
   */
  async runOfflineTrainingScript(scriptName: string): Promise<boolean> {
    const safeName = path.basename(scriptName);
    if (!ALLOWED_TRAINING_SCRIPTS.has(safeName)) {
      console.warn(`[PythonBridge] Rejected non-allowlisted script: ${scriptName}`);
      return false;
    }

    if (this.isEnabled() && (process.env.REC_ML_URL || process.env.REC_ML_HOST)) {
      const remoteOk = await this.triggerRemoteTraining(safeName);
      if (remoteOk) return true;
    }

    const pythonExe = this.getPythonExecutable();
    const trainingDir = path.resolve(process.cwd(), 'recommendations/training');
    const scriptPath = path.join(trainingDir, safeName);

    if (!fs.existsSync(scriptPath)) {
      console.warn(`[PythonBridge] Training script not found at ${scriptPath}, skipping execution.`);
      return false;
    }

    console.log(`[PythonBridge] Starting offline training using '${pythonExe}': ${scriptPath}`);

    try {
      const child = spawn(pythonExe, [scriptPath], {
        cwd: trainingDir,
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return true;
    } catch (err) {
      console.error(`[PythonBridge] Failed to launch ${safeName}:`, err);
      return false;
    }
  }
}

export const pythonBridgeService = new PythonBridgeService();

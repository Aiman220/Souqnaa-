import http from 'http';
import https from 'https';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';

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

export class PythonBridgeService {
  private static readonly CIRCUIT_OPEN_MS = 30_000;
  private circuitOpenUntil = 0;

  private getServiceEndpoint(): { baseUrl: URL; timeoutMs: number; internalToken: string } {
    const rawUrl = (process.env.REC_ML_URL || '').trim();
    const timeoutMs = Math.max(150, parseInt(process.env.REC_ML_TIMEOUT_MS || '800', 10) || 800);
    const internalToken = (process.env.REC_ML_INTERNAL_TOKEN || '').trim();

    if (rawUrl) {
      // Support Render fromService `property: hostport` (e.g. "souqna-ml-recommendations:8008")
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

    const host = process.env.REC_ML_HOST || '127.0.0.1';
    const port = parseInt(process.env.REC_ML_PORT || '8008', 10) || 8008;
    return {
      baseUrl: new URL(`http://${host}:${port}`),
      timeoutMs,
      internalToken,
    };
  }

  isEnabled(): boolean {
    return process.env.REC_ML_ENABLED === 'true';
  }

  private isCircuitOpen(): boolean {
    return Date.now() < this.circuitOpenUntil;
  }

  private openCircuit(): void {
    this.circuitOpenUntil = Date.now() + PythonBridgeService.CIRCUIT_OPEN_MS;
  }

  private resetCircuit(): void {
    this.circuitOpenUntil = 0;
  }

  /**
   * Check if Python FastAPI recommendation service is alive and serving a promoted real model.
   */
  async isPythonServiceHealthy(): Promise<boolean> {
    if (!this.isEnabled()) return false;
    const { baseUrl } = this.getServiceEndpoint();
    const target = new URL('/health', baseUrl);
    const client = target.protocol === 'https:' ? https : http;

    return new Promise((resolve) => {
      const req = client.get(target, { timeout: 600 }, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          if (res.statusCode === 200) {
            this.resetCircuit();
            try {
              const parsed = JSON.parse(body);
              resolve(parsed.modelLoaded === true);
            } catch {
              resolve(false);
            }
          } else {
            this.openCircuit();
            resolve(false);
          }
        });
      });
      req.on('error', () => {
        this.openCircuit();
        resolve(false);
      });
      req.on('timeout', () => {
        req.destroy();
        this.openCircuit();
        resolve(false);
      });
    });
  }

  /**
   * Request LightFM/Hybrid inference from Python service.
   * Disabled unless REC_ML_ENABLED=true. Circuit-breaks for 30s on failure so
   * Node.js rule-based recommendations suffer zero latency penalty when offline.
   */
  async getPythonRecommendations(
    userId: string,
    limit = 20
  ): Promise<Array<{ productId: string; score: number }>> {
    if (!this.isEnabled() || !userId || this.isCircuitOpen()) {
      return [];
    }

    const { baseUrl, timeoutMs, internalToken } = this.getServiceEndpoint();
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

    return new Promise((resolve) => {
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
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () => {
            if (res.statusCode === 200) {
              this.resetCircuit();
              try {
                const parsed = JSON.parse(body);
                const recs = Array.isArray(parsed.recommendations) ? parsed.recommendations : [];
                resolve(
                  recs.filter(
                    (r: any) =>
                      r &&
                      typeof r.productId === 'string' &&
                      r.productId.length > 0 &&
                      typeof r.score === 'number' &&
                      Number.isFinite(r.score)
                  )
                );
              } catch {
                resolve([]);
              }
            } else {
              this.openCircuit();
              resolve([]);
            }
          });
        }
      );

      req.on('error', () => {
        this.openCircuit();
        resolve([]);
      });
      req.on('timeout', () => {
        req.destroy();
        this.openCircuit();
        resolve([]);
      });

      req.write(postData);
      req.end();
    });
  }

  /**
   * Triggers gated remote training on the Render ML service when REC_ML_ENABLED=true.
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
   * Spawns allowlisted offline model training script asynchronously, or delegates
   * to the remote Render ML service when REC_ML_URL is configured.
   */
  async runOfflineTrainingScript(scriptName: string): Promise<boolean> {
    const safeName = path.basename(scriptName);
    if (!ALLOWED_TRAINING_SCRIPTS.has(safeName)) {
      console.warn(`[PythonBridge] Rejected non-allowlisted script: ${scriptName}`);
      return false;
    }

    if (this.isEnabled() && process.env.REC_ML_URL) {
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

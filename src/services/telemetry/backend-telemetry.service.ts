/**
 * SOUQNA Backend Telemetry & Performance Instrumentation Service
 * Tracks API request duration (p50, p95, p99), error rates, database query duration,
 * response payload sizes, cold-start duration, and socket lifecycle events.
 * 
 * Strict Privacy Guarantees:
 * - Never stores or logs authentication tokens, passwords, payment info, OTPs, or signed URLs.
 * - Bounded memory usage via a fixed-size rolling reservoir (max 1000 items).
 */

export interface SlowQuerySample {
  durationMs: number;
  query: string;
  target: string;
  timestamp: string;
}

export interface PerformanceSnapshot {
  timestamp: string;
  uptimeSeconds: number;
  coldStartDurationMs: number;
  requests: {
    total: number;
    success: number;
    errors: number;
    errorRatePercent: number;
    statusCodes: Record<string, number>;
  };
  latencyMs: {
    min: number;
    max: number;
    avg: number;
    p50: number;
    p95: number;
    p99: number;
  };
  database: {
    totalQueries: number;
    slowQueries: number;
    failedQueries: number;
    avgQueryDurationMs: number;
    recentSlowQueries: SlowQuerySample[];
  };
  payloadBytes: {
    totalResponseBytes: number;
    avgResponseBytes: number;
  };
  realtime: {
    activeSocketConnections: number;
    reconnectCount: number;
    duplicateInitPrevented: number;
  };
  recommendations: {
    requests: {
      total: number;
      home: number;
      product: number;
      user: number;
    };
    engineSource: Record<string, number>;
    fallbackReasons: Record<string, number>;
    emptyResponses: number;
    errors: number;
    latencyMs: {
      min: number;
      max: number;
      avg: number;
      p50: number;
      p95: number;
      p99: number;
    };
  };
}

export class BackendTelemetryService {
  private static instance: BackendTelemetryService;

  private readonly processStartTime = Date.now();
  private coldStartDurationMs = 0;
  private isFirstRequestRecorded = false;

  // Request & Latency metrics
  private totalRequests = 0;
  private successfulRequests = 0;
  private errorRequests = 0;
  private readonly statusCodes: Record<string, number> = {};
  private readonly latencies: number[] = [];
  private readonly MAX_LATENCY_SAMPLES = 1000;

  // Database metrics
  private totalDbQueries = 0;
  private slowDbQueries = 0;
  private failedDbQueries = 0;
  private totalDbDurationMs = 0;
  private readonly recentSlowQueries: SlowQuerySample[] = [];
  private readonly MAX_SLOW_QUERY_SAMPLES = 50;

  // Bandwidth & Payload
  private totalResponseBytes = 0;

  // Realtime Socket metrics
  private activeSockets = 0;
  private socketReconnects = 0;
  private duplicateSocketInitsPrevented = 0;

  // Recommendation Engine metrics (bounded, PII-free)
  private recRequests = { total: 0, home: 0, product: 0, user: 0 };
  private readonly recEngineSources: Record<string, number> = {};
  private readonly recFallbackReasons: Record<string, number> = {};
  private recEmptyResponses = 0;
  private recErrors = 0;
  private readonly recLatencies: number[] = [];
  private readonly MAX_REC_LATENCY_SAMPLES = 500;

  private constructor() {}

  public static get(): BackendTelemetryService {
    if (!BackendTelemetryService.instance) {
      BackendTelemetryService.instance = new BackendTelemetryService();
    }
    return BackendTelemetryService.instance;
  }

  /**
   * Records completed HTTP request duration and response size.
   */
  public recordRequest(params: {
    method: string;
    endpoint: string;
    statusCode: number;
    durationMs: number;
    responseBytes: number;
    dbDurationMs?: number;
  }): void {
    if (!this.isFirstRequestRecorded) {
      this.isFirstRequestRecorded = true;
      this.coldStartDurationMs = Date.now() - this.processStartTime;
    }

    this.totalRequests++;
    if (params.statusCode >= 400) {
      this.errorRequests++;
    } else {
      this.successfulRequests++;
    }

    const codeKey = String(params.statusCode);
    this.statusCodes[codeKey] = (this.statusCodes[codeKey] || 0) + 1;

    this.totalResponseBytes += params.responseBytes;

    if (this.latencies.length >= this.MAX_LATENCY_SAMPLES) {
      this.latencies.shift();
    }
    this.latencies.push(params.durationMs);
  }

  /**
   * Records a database query executed by Prisma.
   */
  public recordDbQuery(durationMs: number, isSlow = false, sample?: SlowQuerySample): void {
    this.totalDbQueries++;
    this.totalDbDurationMs += durationMs;
    if (isSlow) {
      this.slowDbQueries++;
      if (sample) {
        if (this.recentSlowQueries.length >= this.MAX_SLOW_QUERY_SAMPLES) {
          this.recentSlowQueries.shift();
        }
        this.recentSlowQueries.push(sample);
      }
    }
  }

  public recordDbError(): void {
    this.failedDbQueries++;
  }

  /**
   * Tracks active WebSocket connection count and reconnected clients.
   */
  public recordSocketConnection(isReconnect = false): void {
    this.activeSockets++;
    if (isReconnect) {
      this.socketReconnects++;
    }
  }

  public recordSocketDisconnection(): void {
    if (this.activeSockets > 0) {
      this.activeSockets--;
    }
  }

  public recordDuplicateSocketInitPrevented(): void {
    this.duplicateSocketInitsPrevented++;
  }

  /**
   * Records a recommendation surface request without storing any user/product PII.
   */
  public recordRecommendationRequest(params: {
    surface: 'home' | 'product' | 'user';
    engineSource: string;
    durationMs: number;
    isEmpty: boolean;
    isError?: boolean;
    fallbackReason?: string;
  }): void {
    this.recRequests.total++;
    this.recRequests[params.surface]++;
    this.recEngineSources[params.engineSource] = (this.recEngineSources[params.engineSource] || 0) + 1;
    if (params.isError) {
      this.recErrors++;
    } else if (params.isEmpty) {
      this.recEmptyResponses++;
    }
    if (params.fallbackReason) {
      this.recFallbackReasons[params.fallbackReason] =
        (this.recFallbackReasons[params.fallbackReason] || 0) + 1;
    }
    if (this.recLatencies.length >= this.MAX_REC_LATENCY_SAMPLES) {
      this.recLatencies.shift();
    }
    this.recLatencies.push(Math.round(params.durationMs * 100) / 100);
  }

  public recordRecommendationFallback(reason: string): void {
    if (!reason) return;
    this.recFallbackReasons[reason] = (this.recFallbackReasons[reason] || 0) + 1;
  }

  /**
   * Generates a point-in-time performance and latency snapshot.
   */
  public getSnapshot(): PerformanceSnapshot {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const count = sorted.length;

    let min = 0;
    let max = 0;
    let avg = 0;
    let p50 = 0;
    let p95 = 0;
    let p99 = 0;

    if (count > 0) {
      min = sorted[0];
      max = sorted[count - 1];
      avg = Math.round((sorted.reduce((a, b) => a + b, 0) / count) * 100) / 100;
      p50 = sorted[Math.floor(count * 0.5)];
      p95 = sorted[Math.min(count - 1, Math.floor(count * 0.95))];
      p99 = sorted[Math.min(count - 1, Math.floor(count * 0.99))];
    }

    const errorRate = this.totalRequests > 0
      ? Math.round((this.errorRequests / this.totalRequests) * 10000) / 100
      : 0;

    const avgDbDuration = this.totalDbQueries > 0
      ? Math.round((this.totalDbDurationMs / this.totalDbQueries) * 100) / 100
      : 0;

    const avgResponseBytes = this.totalRequests > 0
      ? Math.round(this.totalResponseBytes / this.totalRequests)
      : 0;

    const recSorted = [...this.recLatencies].sort((a, b) => a - b);
    const recCount = recSorted.length;
    const recLatencyMs = recCount > 0
      ? {
          min: recSorted[0],
          max: recSorted[recCount - 1],
          avg: Math.round((recSorted.reduce((a, b) => a + b, 0) / recCount) * 100) / 100,
          p50: recSorted[Math.floor(recCount * 0.5)],
          p95: recSorted[Math.min(recCount - 1, Math.floor(recCount * 0.95))],
          p99: recSorted[Math.min(recCount - 1, Math.floor(recCount * 0.99))],
        }
      : { min: 0, max: 0, avg: 0, p50: 0, p95: 0, p99: 0 };

    return {
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      coldStartDurationMs: this.coldStartDurationMs,
      requests: {
        total: this.totalRequests,
        success: this.successfulRequests,
        errors: this.errorRequests,
        errorRatePercent: errorRate,
        statusCodes: { ...this.statusCodes },
      },
      latencyMs: {
        min,
        max,
        avg,
        p50,
        p95,
        p99,
      },
      database: {
        totalQueries: this.totalDbQueries,
        slowQueries: this.slowDbQueries,
        failedQueries: this.failedDbQueries,
        avgQueryDurationMs: avgDbDuration,
        recentSlowQueries: [...this.recentSlowQueries],
      },
      payloadBytes: {
        totalResponseBytes: this.totalResponseBytes,
        avgResponseBytes,
      },
      realtime: {
        activeSocketConnections: this.activeSockets,
        reconnectCount: this.socketReconnects,
        duplicateInitPrevented: this.duplicateSocketInitsPrevented,
      },
      recommendations: {
        requests: { ...this.recRequests },
        engineSource: { ...this.recEngineSources },
        fallbackReasons: { ...this.recFallbackReasons },
        emptyResponses: this.recEmptyResponses,
        errors: this.recErrors,
        latencyMs: recLatencyMs,
      },
    };
  }

  public reset(): void {
    this.totalRequests = 0;
    this.successfulRequests = 0;
    this.errorRequests = 0;
    this.totalResponseBytes = 0;
    this.latencies.length = 0;
    this.totalDbQueries = 0;
    this.slowDbQueries = 0;
    this.failedDbQueries = 0;
    this.totalDbDurationMs = 0;
    this.recentSlowQueries.length = 0;
    this.socketReconnects = 0;
    this.duplicateSocketInitsPrevented = 0;
    this.recRequests = { total: 0, home: 0, product: 0, user: 0 };
    for (const k of Object.keys(this.recEngineSources)) delete this.recEngineSources[k];
    for (const k of Object.keys(this.recFallbackReasons)) delete this.recFallbackReasons[k];
    this.recEmptyResponses = 0;
    this.recErrors = 0;
    this.recLatencies.length = 0;
  }
}

export const backendTelemetry = BackendTelemetryService.get();


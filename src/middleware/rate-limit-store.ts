import type { Store, IncrementResponse, Options, ClientRateLimitInfo } from 'express-rate-limit';
import { redis } from '../database/redis';
import { AuthStateService } from '../modules/auth/auth-state.service';

export type RateLimitStoreBackend = 'redis' | 'postgres' | 'memory';

export interface SharedRateLimitStoreOptions {
  /** Logical limiter namespace (e.g. `auth_ip`, `otp_send_ip`, `global`). */
  prefix: string;
  /** Default window duration in ms (overridden by express-rate-limit `init`). */
  windowMs: number;
  /**
   * When Redis is unavailable/disabled, fall back to shared PostgreSQL
   * (`auth_rate_limit_buckets`) so limits remain consistent across Render instances.
   * Keep `true` for security/auth/OTP/financial limiters and `false` for very
   * high-frequency public read limiters to avoid saturating the DB pool.
   */
  pgFallback?: boolean;
}

const MAX_MEMORY_ENTRIES = 10_000;

interface MemoryBucket {
  hits: number;
  resetTimeMs: number;
}

/**
 * Distributed `express-rate-limit` store:
 *  1. Primary: Atomic Redis Lua script (`INCR` + `PEXPIRE` + `PTTL`) — shared across all instances.
 *  2. Fallback 1 (optional): Shared PostgreSQL `auth_rate_limit_buckets` — still shared across Render instances during Redis outages.
 *  3. Fallback 2: Bounded process-local memory map — ensures availability if both Redis and DB are unreachable.
 *
 * Automatically resumes using Redis on the next request after Redis recovers.
 */
export class SharedRedisRateLimitStore implements Store {
  public readonly prefix: string;
  public readonly localKeys = false;
  private windowMs: number;
  private readonly pgFallback: boolean;
  private memoryBuckets = new Map<string, MemoryBucket>();
  private lastBackendUsed: RateLimitStoreBackend = 'memory';

  constructor(options: SharedRateLimitStoreOptions) {
    this.prefix = options.prefix;
    this.windowMs = options.windowMs;
    this.pgFallback = options.pgFallback ?? false;
  }

  public init(options: Options): void {
    if (options?.windowMs && Number.isFinite(options.windowMs)) {
      this.windowMs = options.windowMs;
    }
  }

  public getLastBackendUsed(): RateLimitStoreBackend {
    return this.lastBackendUsed;
  }

  private buildKey(key: string): string {
    return `rl:${this.prefix}:${key}`;
  }

  private incrementMemory(namespacedKey: string): IncrementResponse {
    const now = Date.now();
    const existing = this.memoryBuckets.get(namespacedKey);

    if (!existing || existing.resetTimeMs <= now) {
      this.sweepMemoryIfNeeded(now);
      const resetTimeMs = now + this.windowMs;
      this.memoryBuckets.set(namespacedKey, { hits: 1, resetTimeMs });
      return { totalHits: 1, resetTime: new Date(resetTimeMs) };
    }

    existing.hits += 1;
    return { totalHits: existing.hits, resetTime: new Date(existing.resetTimeMs) };
  }

  private sweepMemoryIfNeeded(now: number): void {
    if (this.memoryBuckets.size < MAX_MEMORY_ENTRIES) return;
    for (const [k, v] of this.memoryBuckets) {
      if (v.resetTimeMs <= now) {
        this.memoryBuckets.delete(k);
      }
      if (this.memoryBuckets.size < MAX_MEMORY_ENTRIES) return;
    }
    const oldest = this.memoryBuckets.keys().next().value;
    if (oldest !== undefined) {
      this.memoryBuckets.delete(oldest);
    }
  }

  public async increment(key: string): Promise<IncrementResponse> {
    const namespacedKey = this.buildKey(key);

    // 1. Primary: shared Redis (atomic INCR + PEXPIRE + PTTL)
    try {
      const redisRes = await redis.atomicRateLimitIncrement(namespacedKey, this.windowMs);
      if (redisRes) {
        this.lastBackendUsed = 'redis';
        return {
          totalHits: redisRes.totalHits,
          resetTime: new Date(redisRes.resetTimeMs),
        };
      }
    } catch {
      // Fall through cleanly to PostgreSQL / memory fallback
    }

    // 2. Fallback 1: shared PostgreSQL (cross-instance consistency when Redis is down)
    if (this.pgFallback) {
      try {
        const windowSeconds = Math.max(1, Math.ceil(this.windowMs / 1000));
        const bucket = await AuthStateService.incrementBucket(namespacedKey, windowSeconds);
        this.lastBackendUsed = 'postgres';
        return {
          totalHits: Number(bucket.count),
          resetTime: bucket.windowEndsAt,
        };
      } catch {
        // Fall through to bounded in-memory bucket
      }
    }

    // 3. Fallback 2: bounded process-local memory map
    this.lastBackendUsed = 'memory';
    return this.incrementMemory(namespacedKey);
  }

  public async decrement(key: string): Promise<void> {
    const namespacedKey = this.buildKey(key);

    try {
      const client = redis.getClient();
      if (redis.isHealthy() && client) {
        await client.decr(redis.prefixedKey(namespacedKey));
        return;
      }
    } catch {
      // Ignore and try local decrement
    }

    const existing = this.memoryBuckets.get(namespacedKey);
    if (existing && existing.hits > 0) {
      existing.hits -= 1;
    }
  }

  public async resetKey(key: string): Promise<void> {
    const namespacedKey = this.buildKey(key);
    this.memoryBuckets.delete(namespacedKey);

    try {
      await redis.del(namespacedKey);
    } catch {
      // Ignore
    }

    if (this.pgFallback) {
      try {
        await AuthStateService.deleteBucket(namespacedKey);
      } catch {
        // Ignore
      }
    }
  }

  public async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const namespacedKey = this.buildKey(key);

    try {
      const client = redis.getClient();
      if (redis.isHealthy() && client) {
        const fullKey = redis.prefixedKey(namespacedKey);
        const [val, ttlMs] = await Promise.all([client.get(fullKey), client.pttl(fullKey)]);
        if (val !== null) {
          return {
            totalHits: parseInt(val, 10) || 0,
            resetTime: ttlMs > 0 ? new Date(Date.now() + ttlMs) : undefined,
          };
        }
        return undefined;
      }
    } catch {
      // Fall through
    }

    if (this.pgFallback) {
      try {
        const bucket = await AuthStateService.getActiveBucket(namespacedKey);
        if (bucket) {
          return {
            totalHits: Number(bucket.count),
            resetTime: bucket.windowEndsAt,
          };
        }
        return undefined;
      } catch {
        // Fall through
      }
    }

    const existing = this.memoryBuckets.get(namespacedKey);
    if (existing && existing.resetTimeMs > Date.now()) {
      return {
        totalHits: existing.hits,
        resetTime: new Date(existing.resetTimeMs),
      };
    }
    return undefined;
  }

  public async resetAll(): Promise<void> {
    this.memoryBuckets.clear();
  }
}

export function createSharedRateLimitStore(
  options: SharedRateLimitStoreOptions
): SharedRedisRateLimitStore {
  return new SharedRedisRateLimitStore(options);
}

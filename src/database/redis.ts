import Redis, { RedisOptions } from 'ioredis';
import crypto from 'crypto';
import { config } from '../config';

export interface RedisHealthStatus {
  ok: boolean;
  latencyMs: number;
  mode: 'upstash_redis' | 'local_redis' | 'memory_fallback';
  connected: boolean;
  fallbackActive?: boolean;
  restConfigured?: boolean;
  restReachable?: boolean;
  error?: string;
}

export interface RedisCacheMetrics {
  hits: number;
  misses: number;
  l1Hits: number;
  l2Hits: number;
  errors: number;
  fallbacks: number;
  memoryCacheEntries: number;
  maxMemoryCacheEntries: number;
}

export interface LockResult {
  acquired: boolean;
  token: string;
}

const MAX_MEMORY_CACHE_ENTRIES = 5000;
const L1_MAX_TTL_MS = 30_000;
const ERROR_LOG_THROTTLE_MS = 60_000;

/**
 * Financial state MUST NEVER be cached as authoritative data in Redis/memory.
 * Cache invalidation keys (e.g. `order_summary:*`) are fine to delete, and
 * `idempotency:`/`lock:` namespaces are coordination primitives, not balances.
 */
const FORBIDDEN_FINANCIAL_CACHE_KEY_RE = /^(wallet|balance|ledger|settlement|seller_balance|payout|refund_amount|financial_tx):/i;

function escapeGlobToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + escaped + '$');
}

class RedisService {
  private client: Redis | null = null;
  private isConnected = false;
  private connectPromise: Promise<void> | null = null;
  private memoryCache = new Map<string, { value: string; expiry: number }>();
  private memorySets = new Map<string, Set<string>>();
  private memoryCounters = new Map<string, number>();
  private lastErrorLogAt = 0;
  private metrics = { hits: 0, misses: 0, l1Hits: 0, l2Hits: 0, errors: 0, fallbacks: 0 };

  private logThrottledError(context: string, message: string): void {
    this.metrics.errors++;
    const now = Date.now();
    if (now - this.lastErrorLogAt >= ERROR_LOG_THROTTLE_MS) {
      this.lastErrorLogAt = now;
      console.warn(`[Redis] ${context}: ${message}`);
    }
  }

  private setMemoryEntry(key: string, value: string, expiryMs: number): void {
    if (this.memoryCache.size >= MAX_MEMORY_CACHE_ENTRIES && !this.memoryCache.has(key)) {
      const now = Date.now();
      for (const [k, v] of this.memoryCache) {
        if (v.expiry > 0 && v.expiry <= now) this.memoryCache.delete(k);
        if (this.memoryCache.size < MAX_MEMORY_CACHE_ENTRIES) break;
      }
      if (this.memoryCache.size >= MAX_MEMORY_CACHE_ENTRIES) {
        const oldestKey = this.memoryCache.keys().next().value;
        if (oldestKey !== undefined) this.memoryCache.delete(oldestKey);
      }
    }
    this.memoryCache.set(key, { value, expiry: expiryMs });
  }

  /**
   * Builds a namespaced cache key using the configured environment prefix.
   */
  buildKey(...parts: string[]): string {
    const prefix = config.redis.keyPrefix || 'souqna:';
    const normalized = prefix.endsWith(':') ? prefix : `${prefix}:`;
    return `${normalized}${parts.join(':')}`;
  }

  private assertNotFinancialCacheKey(key: string): void {
    if (FORBIDDEN_FINANCIAL_CACHE_KEY_RE.test(key)) {
      throw new Error(`[Redis] Refusing to cache authoritative financial state under key "${key}"`);
    }
  }

  constructor() {
    try {
      const redisOptions: RedisOptions = {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 5000,
        retryStrategy: (times) => (times > 3 ? null : Math.min(times * 100, 1000)),
      };

      if (config.redis.url) {
        if (config.redis.tls) {
          redisOptions.tls = { rejectUnauthorized: true };
        }
        this.client = new Redis(config.redis.url, redisOptions);
      } else {
        redisOptions.host = config.redis.host;
        redisOptions.port = config.redis.port;
        redisOptions.password = config.redis.password;
        if (config.redis.tls) {
          redisOptions.tls = { rejectUnauthorized: true };
        }
        this.client = new Redis(redisOptions);
      }

      this.connectPromise = this.client.connect().then(() => {
        this.isConnected = true;
        const targetType = (config.redis.url || config.redis.host).includes('upstash.io')
          ? 'Upstash Redis (TLS)'
          : 'Redis';
        console.log(`[Redis] Connected successfully to ${targetType}.`);
      }).catch((err) => {
        this.isConnected = false;
        console.warn(`[Redis] Server not reachable (${err.message}). Using in-memory cache fallback.`);
      });

      this.client.on('error', (err) => {
        this.isConnected = false;
        this.logThrottledError('connection error', err?.message || 'unknown');
      });

      this.client.on('connect', () => {
        this.isConnected = true;
      });

      this.client.on('close', () => {
        this.isConnected = false;
      });
    } catch (e) {
      this.isConnected = false;
    }
  }

  // ── String / JSON ─────────────────────────────────────────────────────────

  async get(key: string): Promise<string | null> {
    this.assertNotFinancialCacheKey(key);
    // 1. Check L1 in-memory cache first (0ms latency, eliminates transatlantic network hops)
    const item = this.memoryCache.get(key);
    if (item) {
      if (item.expiry === 0 || Date.now() < item.expiry) {
        this.metrics.hits++;
        this.metrics.l1Hits++;
        return item.value;
      }
      this.memoryCache.delete(key);
    }

    // 2. Fetch from Redis (L2) if connected
    if (this.isConnected && this.client) {
      try {
        const [val, ttlSec] = await Promise.all([
          this.client.get(key),
          this.client.ttl(key).catch(() => -1),
        ]);
        if (val !== null) {
          this.metrics.hits++;
          this.metrics.l2Hits++;
          // Respect shorter Redis TTLs so L1 never serves expired values past L2 expiration
          const l1Ms = ttlSec > 0 ? Math.min(ttlSec * 1000, L1_MAX_TTL_MS) : L1_MAX_TTL_MS;
          this.setMemoryEntry(key, val, Date.now() + l1Ms);
          return val;
        }
        this.metrics.misses++;
        return null;
      } catch (err: any) {
        this.logThrottledError('get failed', err?.message || 'unknown');
      }
    } else {
      this.metrics.fallbacks++;
    }

    this.metrics.misses++;
    return null;
  }

  async set(key: string, value: string, ttlSeconds = 0): Promise<void> {
    this.assertNotFinancialCacheKey(key);
    // 1. Update bounded L1 in-memory cache immediately (cap L1 TTL to L1_MAX_TTL_MS when L2 is active)
    const effectiveL1Ms = ttlSeconds > 0
      ? (this.isConnected ? Math.min(ttlSeconds * 1000, L1_MAX_TTL_MS) : ttlSeconds * 1000)
      : (this.isConnected ? L1_MAX_TTL_MS : 0);
    const expiry = effectiveL1Ms > 0 ? Date.now() + effectiveL1Ms : 0;
    this.setMemoryEntry(key, value, expiry);

    // 2. Write through to Redis (L2)
    if (this.isConnected && this.client) {
      try {
        if (ttlSeconds > 0) {
          await this.client.setex(key, ttlSeconds, value);
        } else {
          await this.client.set(key, value);
        }
        return;
      } catch (err: any) {
        this.logThrottledError('set failed', err?.message || 'unknown');
      }
    } else {
      this.metrics.fallbacks++;
    }
  }

  private async ensureAuthoritativeReady(): Promise<boolean> {
    if (this.isConnected && this.client) return true;
    if (this.connectPromise) {
      await this.connectPromise;
    }
    return Boolean(this.isConnected && this.client);
  }

  /** Read security state from shared Redis, bypassing the process-local cache. */
  async getAuthoritative(key: string): Promise<string | null> {
    if (await this.ensureAuthoritativeReady() && this.client) return this.client.get(key);
    if (config.env === 'development' || config.env === 'test') {
      const item = this.memoryCache.get(key);
      if (item && (!item.expiry || item.expiry > Date.now())) return item.value;
      return null;
    }
    throw new Error('Shared Redis is unavailable for security-sensitive state');
  }

  async setAuthoritative(key: string, value: string, ttlSeconds = 0): Promise<void> {
    if (await this.ensureAuthoritativeReady() && this.client) {
      if (ttlSeconds > 0) await this.client.set(key, value, 'EX', ttlSeconds);
      else await this.client.set(key, value);
      this.memoryCache.set(key, { value, expiry: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0 });
      return;
    }
    if (config.env === 'development' || config.env === 'test') return this.set(key, value, ttlSeconds);
    throw new Error('Shared Redis is unavailable for security-sensitive state');
  }

  async deleteAuthoritative(key: string): Promise<void> {
    if (await this.ensureAuthoritativeReady() && this.client) await this.client.del(key);
    else if (config.env !== 'development' && config.env !== 'test') {
      throw new Error('Shared Redis is unavailable for security-sensitive state');
    }
    this.memoryCache.delete(key);
  }

  async getAndDeleteAuthoritative(key: string): Promise<string | null> {
    if (await this.ensureAuthoritativeReady() && this.client) {
      const value = await this.client.getdel(key);
      this.memoryCache.delete(key);
      return value;
    }
    if (config.env === 'development' || config.env === 'test') {
      const item = this.memoryCache.get(key);
      this.memoryCache.delete(key);
      return !item || (item.expiry && item.expiry <= Date.now()) ? null : item.value;
    }
    throw new Error('Shared Redis is unavailable for security-sensitive state');
  }

  /** Atomically rotate a refresh token only when the stored token still matches. */
  async compareAndSetAuthoritative(key: string, expected: string, replacement: string, ttlSeconds: number): Promise<boolean> {
    if (await this.ensureAuthoritativeReady() && this.client) {
      const result = await this.client.eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]); return 1 else return 0 end",
        1, key, expected, replacement, String(ttlSeconds)
      );
      if (Number(result) === 1) {
        this.memoryCache.set(key, { value: replacement, expiry: Date.now() + ttlSeconds * 1000 });
        return true;
      }
      return false;
    }
    if (config.env === 'development' || config.env === 'test') {
      const current = this.memoryCache.get(key);
      if (!current || (current.expiry && current.expiry <= Date.now()) || current.value !== expected) return false;
      this.memoryCache.set(key, { value: replacement, expiry: Date.now() + ttlSeconds * 1000 });
      return true;
    }
    throw new Error('Shared Redis is unavailable for security-sensitive state');
  }

  async del(key: string): Promise<void> {
    // 1. Invalidate L1 memory cache immediately (0ms)
    this.memoryCache.delete(key);
    this.memorySets.delete(key);
    this.memoryCounters.delete(key);

    // 2. Invalidate in Redis (L2)
    if (this.isConnected && this.client) {
      try {
        await this.client.del(key);
        return;
      } catch (_) {}
    }
  }

  /**
   * Invalidate all keys matching a glob-style pattern (e.g. 'reviews:product:123:*').
   * Clears matching keys from L1 memory and uses Redis SCAN stream for L2.
   */
  async delPattern(pattern: string): Promise<void> {
    // 1. Invalidate matching L1 memory keys with properly escaped glob-to-regex conversion
    const regexPattern = escapeGlobToRegex(pattern);
    for (const key of this.memoryCache.keys()) {
      if (regexPattern.test(key)) {
        this.memoryCache.delete(key);
      }
    }
    for (const key of this.memorySets.keys()) {
      if (regexPattern.test(key)) {
        this.memorySets.delete(key);
      }
    }
    for (const key of this.memoryCounters.keys()) {
      if (regexPattern.test(key)) {
        this.memoryCounters.delete(key);
      }
    }

    // 2. Invalidate matching L2 Redis keys via non-blocking SCAN
    if (this.isConnected && this.client) {
      try {
        await new Promise<void>((resolve) => {
          const stream = this.client!.scanStream({ match: pattern, count: 100 });
          const pendingDeletes: Promise<any>[] = [];

          stream.on('data', (keys: string[]) => {
            if (keys && keys.length > 0) {
              const pipeline = this.client!.pipeline();
              keys.forEach((k) => pipeline.del(k));
              pendingDeletes.push(pipeline.exec().catch(() => null));
            }
          });

          stream.on('end', async () => {
            try {
              if (pendingDeletes.length > 0) {
                await Promise.allSettled(pendingDeletes);
              }
            } catch (_) {}
            resolve();
          });

          stream.on('error', () => {
            resolve();
          });
        });
      } catch (_) {}
    }
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setJson(key: string, value: any, ttlSeconds = 0): Promise<void> {
    await this.set(key, JSON.stringify(value), ttlSeconds);
  }

  // ── Atomic Counters ───────────────────────────────────────────────────────

  /** Atomically increment a counter and return the new value. */
  async incr(key: string): Promise<number> {
    if (this.isConnected && this.client) {
      try {
        return await this.client.incr(key);
      } catch (_) {}
    }
    const existing = this.memoryCache.get(key);
    const active = existing && (existing.expiry === 0 || existing.expiry > Date.now());
    const current = active ? (parseInt(existing.value, 10) || 0) : 0;
    const next = current + 1;
    this.memoryCounters.set(key, next);
    this.memoryCache.set(key, { value: String(next), expiry: active ? existing!.expiry : 0 });
    return next;
  }

  /** Atomically decrement a counter (floor at 0 in memory fallback) and return the new value. */
  async decr(key: string): Promise<number> {
    if (this.isConnected && this.client) {
      try {
        return await this.client.decr(key);
      } catch (_) {}
    }
    const existing = this.memoryCache.get(key);
    const active = existing && (existing.expiry === 0 || existing.expiry > Date.now());
    const current = active ? (parseInt(existing.value, 10) || 0) : 0;
    const next = Math.max(0, current - 1);
    this.memoryCounters.set(key, next);
    this.memoryCache.set(key, { value: String(next), expiry: active ? existing!.expiry : 0 });
    return next;
  }

  /** Atomically increment by n and return the new value. */
  async incrBy(key: string, n: number): Promise<number> {
    if (this.isConnected && this.client) {
      try {
        return await this.client.incrby(key, n);
      } catch (_) {}
    }
    const existing = this.memoryCache.get(key);
    const active = existing && (existing.expiry === 0 || existing.expiry > Date.now());
    const current = active ? (parseInt(existing.value, 10) || 0) : 0;
    const next = current + n;
    this.memoryCounters.set(key, next);
    this.memoryCache.set(key, { value: String(next), expiry: active ? existing!.expiry : 0 });
    return next;
  }

  /** Set a counter to a specific value. */
  async setCounter(key: string, value: number): Promise<void> {
    if (this.isConnected && this.client) {
      try {
        await this.client.set(key, String(value));
        return;
      } catch (_) {}
    }
    this.memoryCounters.set(key, value);
    this.memoryCache.set(key, { value: String(value), expiry: 0 });
  }

  /** Get a counter value (returns 0 if not set). */
  async getCounter(key: string): Promise<number> {
    if (this.isConnected && this.client) {
      try {
        const val = await this.client.get(key);
        return val ? parseInt(val, 10) : 0;
      } catch (_) {}
    }
    const existing = this.memoryCache.get(key);
    if (existing) {
      if (existing.expiry === 0 || existing.expiry > Date.now()) {
        return parseInt(existing.value, 10) || 0;
      }
      this.memoryCache.delete(key);
      this.memoryCounters.delete(key);
      return 0;
    }
    return this.memoryCounters.get(key) ?? 0;
  }

  // ── Sets (for deduplication / notification grouping) ─────────────────────

  /** Add members to a Redis set. Returns number of members actually added. */
  async sadd(key: string, ...members: string[]): Promise<number> {
    if (this.isConnected && this.client) {
      try {
        return await this.client.sadd(key, ...members);
      } catch (_) {}
    }
    const set = this.memorySets.get(key) ?? new Set<string>();
    let added = 0;
    for (const m of members) {
      if (!set.has(m)) {
        set.add(m);
        added++;
      }
    }
    this.memorySets.set(key, set);
    return added;
  }

  /** Check if a member exists in a set. */
  async sismember(key: string, member: string): Promise<boolean> {
    if (this.isConnected && this.client) {
      try {
        const result = await this.client.sismember(key, member);
        return result === 1;
      } catch (_) {}
    }
    return this.memorySets.get(key)?.has(member) ?? false;
  }

  /** Get all members of a set. */
  async smembers(key: string): Promise<string[]> {
    if (this.isConnected && this.client) {
      try {
        return await this.client.smembers(key);
      } catch (_) {}
    }
    return Array.from(this.memorySets.get(key) ?? []);
  }

  /** Get the cardinality (size) of a set. */
  async scard(key: string): Promise<number> {
    if (this.isConnected && this.client) {
      try {
        return await this.client.scard(key);
      } catch (_) {}
    }
    return this.memorySets.get(key)?.size ?? 0;
  }

  /** Remove members from a set. */
  async srem(key: string, ...members: string[]): Promise<number> {
    if (this.isConnected && this.client) {
      try {
        return await this.client.srem(key, ...members);
      } catch (_) {}
    }
    const set = this.memorySets.get(key);
    if (!set) return 0;
    let removed = 0;
    for (const m of members) {
      if (set.delete(m)) removed++;
    }
    return removed;
  }

  // ── TTL ───────────────────────────────────────────────────────────────────

  /** Set a TTL (in seconds) on an existing key. */
  async expire(key: string, seconds: number): Promise<void> {
    if (this.isConnected && this.client) {
      try {
        await this.client.expire(key, seconds);
        return;
      } catch (_) {}
    }
    const item = this.memoryCache.get(key);
    if (item) {
      item.expiry = Date.now() + seconds * 1000;
    }
  }

  /** Get remaining TTL (in seconds) on a key. Returns -2 if not found, -1 if no expiry. */
  async ttl(key: string): Promise<number> {
    if (this.isConnected && this.client) {
      try {
        return await this.client.ttl(key);
      } catch (_) {}
    }
    const item = this.memoryCache.get(key);
    if (!item) return -2;
    if (item.expiry <= 0) return -1;
    const remainingMs = item.expiry - Date.now();
    return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : -2;
  }

  // ── Distributed Locks (SET NX EX + Atomic Lua Release) ───────────────────

  /**
   * Acquire a distributed lock with TTL using Redis SET NX EX (or in-memory mutex fallback).
   */
  async acquireLock(lockKey: string, ttlSeconds = 10, customToken?: string): Promise<LockResult> {
    const token = customToken || crypto.randomUUID();
    const key = `lock:${lockKey}`;

    if (await this.ensureAuthoritativeReady() && this.client) {
      try {
        const result = await this.client.set(key, token, 'EX', ttlSeconds, 'NX');
        if (result === 'OK') {
          return { acquired: true, token };
        }
        return { acquired: false, token: '' };
      } catch (err) {
        console.warn(`[Redis] acquireLock network failure, fallback to memory: ${err}`);
      }
    }

    if (config.env !== 'development' && config.env !== 'test') {
      throw new Error('Shared Redis is unavailable for idempotency state');
    }

    // In-memory fallback for isolated local development/tests only.
    const now = Date.now();
    const existing = this.memoryCache.get(key);
    if (existing && (existing.expiry === 0 || existing.expiry > now)) {
      return { acquired: false, token: '' };
    }
    this.memoryCache.set(key, { value: token, expiry: now + ttlSeconds * 1000 });
    return { acquired: true, token };
  }

  /**
   * Release a distributed lock safely using an atomic Lua script (releases only if token matches).
   */
  async releaseLock(lockKey: string, token: string): Promise<boolean> {
    const key = `lock:${lockKey}`;

    if (await this.ensureAuthoritativeReady() && this.client) {
      try {
        const luaScript = `
          if redis.call("get", KEYS[1]) == ARGV[1] then
            return redis.call("del", KEYS[1])
          else
            return 0
          end
        `;
        const result = await this.client.eval(luaScript, 1, key, token);
        return result === 1;
      } catch (err) {
        console.warn(`[Redis] releaseLock network failure, fallback to memory: ${err}`);
      }
    }

    // In-memory fallback
    const existing = this.memoryCache.get(key);
    if (existing && existing.value === token) {
      this.memoryCache.delete(key);
      return true;
    }
    return false;
  }

  // ── Idempotency Keys ─────────────────────────────────────────────────────

  /**
   * Atomically acquire an idempotency record for financial / critical mutations.
   * Prevents concurrent execution of duplicate client submissions.
   */
  async acquireIdempotency(
    idempotencyKey: string,
    ttlSeconds = 86400
  ): Promise<{ isFirstAttempt: boolean; status?: 'PENDING' | 'COMPLETED'; result?: any }> {
    const key = `idempotency:${idempotencyKey}`;
    const initialPayload = JSON.stringify({ status: 'PENDING', createdAt: Date.now() });

    if (await this.ensureAuthoritativeReady() && this.client) {
      try {
        const res = await this.client.set(key, initialPayload, 'EX', ttlSeconds, 'NX');
        if (res === 'OK') {
          return { isFirstAttempt: true, status: 'PENDING' };
        }
        const existingRaw = await this.client.get(key);
        if (existingRaw) {
          try {
            const parsed = JSON.parse(existingRaw);
            return { isFirstAttempt: false, status: parsed.status, result: parsed.result };
          } catch (_) {
            return { isFirstAttempt: false, status: 'COMPLETED' };
          }
        }
      } catch (err: any) {
        this.logThrottledError('acquireIdempotency failed', err?.message || 'unknown');
        if (config.env !== 'development' && config.env !== 'test') {
          throw new Error('Shared Redis is unavailable for idempotency state');
        }
      }
    } else if (config.env !== 'development' && config.env !== 'test') {
      throw new Error('Shared Redis is unavailable for idempotency state');
    }

    // In-memory fallback (isolated development/test environments only)
    const existing = this.memoryCache.get(key);
    const now = Date.now();
    if (existing && (existing.expiry === 0 || existing.expiry > now)) {
      try {
        const parsed = JSON.parse(existing.value);
        return { isFirstAttempt: false, status: parsed.status, result: parsed.result };
      } catch {
        return { isFirstAttempt: false, status: 'COMPLETED' };
      }
    }

    this.setMemoryEntry(key, initialPayload, now + ttlSeconds * 1000);
    return { isFirstAttempt: true, status: 'PENDING' };
  }

  /**
   * Complete an idempotency record with cached execution response.
   */
  async completeIdempotency(
    idempotencyKey: string,
    result: any,
    ttlSeconds = 86400
  ): Promise<void> {
    const key = `idempotency:${idempotencyKey}`;
    const payload = JSON.stringify({ status: 'COMPLETED', completedAt: Date.now(), result });
    await this.setAuthoritative(key, payload, ttlSeconds);
  }

  /**
   * Release a pending idempotency key after a non-2xx or aborted request so retries succeed.
   */
  async releaseIdempotency(idempotencyKey: string): Promise<void> {
    const key = `idempotency:${idempotencyKey}`;
    await this.deleteAuthoritative(key);
  }

  // ── Observability & Health Check ──────────────────────────────────────────

  getCacheMetrics(): RedisCacheMetrics {
    return {
      ...this.metrics,
      memoryCacheEntries: this.memoryCache.size,
      maxMemoryCacheEntries: MAX_MEMORY_CACHE_ENTRIES,
    };
  }

  /**
   * Verifies Upstash Redis REST API connectivity if configured (non-blocking, 3s timeout).
   */
  async pingRest(): Promise<{ configured: boolean; reachable: boolean; latencyMs: number; error?: string }> {
    const restUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
    const restToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
    if (!restUrl || !restToken) {
      return { configured: false, reachable: false, latencyMs: 0 };
    }
    const start = Date.now();
    try {
      const response = await fetch(`${restUrl.replace(/\/$/, '')}/ping`, {
        headers: { Authorization: `Bearer ${restToken}` },
        signal: AbortSignal.timeout(3000),
      });
      return {
        configured: true,
        reachable: response.ok,
        latencyMs: Date.now() - start,
        ...(response.ok ? {} : { error: `HTTP ${response.status}` }),
      };
    } catch (err: any) {
      return {
        configured: true,
        reachable: false,
        latencyMs: Date.now() - start,
        error: err?.cause?.code || err?.message || 'unreachable',
      };
    }
  }

  /**
   * Ping Redis to test connectivity and measure round-trip latency.
   * Accurately reports ok=false when Redis is unreachable (memory fallback active)
   * so readiness endpoints report degraded cache state instead of false healthy.
   */
  async ping(): Promise<RedisHealthStatus> {
    const start = Date.now();
    const isUpstash = Boolean(
      (config.redis.url || config.redis.host || '').includes('upstash.io')
    );
    const restConfigured = Boolean(
      process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim()
    );
    const mode = this.isConnected
      ? (isUpstash ? 'upstash_redis' : 'local_redis')
      : 'memory_fallback';

    if (this.isConnected && this.client) {
      try {
        const reply = await this.client.ping();
        const latencyMs = Date.now() - start;
        return {
          ok: reply === 'PONG',
          latencyMs,
          mode,
          connected: true,
          fallbackActive: false,
          restConfigured,
        };
      } catch (err: any) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          mode: 'memory_fallback',
          connected: false,
          fallbackActive: true,
          restConfigured,
          error: err.message,
        };
      }
    }

    return {
      ok: false,
      latencyMs: 0,
      mode: 'memory_fallback',
      connected: false,
      fallbackActive: true,
      restConfigured,
      error: 'Redis offline; memory fallback active',
    };
  }

  /**
   * Returns current connection state.
   */
  isHealthy(): boolean {
    return this.isConnected;
  }

  /**
   * Returns underlying ioredis client or null.
   */
  getClient(): Redis | null {
    return this.client;
  }

  /**
   * Disconnect Redis client (e.g. during graceful shutdown).
   */
  async disconnect(): Promise<void> {
    if (this.client) {
      try {
        await this.client.quit();
      } catch (_) {
        this.client.disconnect();
      }
      this.isConnected = false;
    }
  }
}

export const redis = new RedisService();
export const redisService = redis;

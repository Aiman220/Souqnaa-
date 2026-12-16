import { PrismaClient } from '@prisma/client';
import { config } from '../config';
import { backendTelemetry } from '../services/telemetry/backend-telemetry.service';

const globalForPrisma = global as unknown as {
  prisma?: PrismaClient;
  readPrisma?: PrismaClient;
};

/**
 * Ensures bounded connection pool and acquisition/socket timeouts are present
 * without overriding explicitly configured DATABASE_URL parameters.
 */
export function getNormalizedDatabaseUrl(rawUrl?: string, role: 'primary' | 'replica' = 'primary'): string {
  const url = rawUrl || process.env.DATABASE_URL || config.database?.url || '';
  if (!url) return url;

  const paramsToAppend: string[] = [];
  const defaultLimit = role === 'replica'
    ? (process.env.DB_READ_POOL_LIMIT || '10')
    : (process.env.DB_POOL_LIMIT || '15');
  const defaultPoolTimeout = process.env.DB_POOL_TIMEOUT_SEC || '20';
  const defaultConnectTimeout = process.env.DB_CONNECT_TIMEOUT_SEC || '15';

  if (!/[?&]connection_limit=/.test(url)) {
    paramsToAppend.push(`connection_limit=${defaultLimit}`);
  }
  if (!/[?&]pool_timeout=/.test(url)) {
    paramsToAppend.push(`pool_timeout=${defaultPoolTimeout}`);
  }
  if (!/[?&]connect_timeout=/.test(url)) {
    paramsToAppend.push(`connect_timeout=${defaultConnectTimeout}`);
  }
  // Optional server-side timeouts via PostgreSQL libpq options (never forced unless configured)
  const pgOptions: string[] = [];
  if (process.env.DB_STATEMENT_TIMEOUT_MS) {
    const ms = Math.max(1000, parseInt(process.env.DB_STATEMENT_TIMEOUT_MS, 10) || 0);
    if (ms > 0 && !/statement_timeout/.test(url)) pgOptions.push(`-c statement_timeout=${ms}`);
  }
  if (process.env.DB_LOCK_TIMEOUT_MS) {
    const ms = Math.max(500, parseInt(process.env.DB_LOCK_TIMEOUT_MS, 10) || 0);
    if (ms > 0 && !/lock_timeout/.test(url)) pgOptions.push(`-c lock_timeout=${ms}`);
  }
  if (process.env.DB_IDLE_IN_TX_TIMEOUT_MS) {
    const ms = Math.max(1000, parseInt(process.env.DB_IDLE_IN_TX_TIMEOUT_MS, 10) || 0);
    if (ms > 0 && !/idle_in_transaction_session_timeout/.test(url)) {
      pgOptions.push(`-c idle_in_transaction_session_timeout=${ms}`);
    }
  }
  if (pgOptions.length > 0 && !/[?&]options=/.test(url)) {
    paramsToAppend.push(`options=${encodeURIComponent(pgOptions.join(' '))}`);
  }

  if (paramsToAppend.length === 0) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}${paramsToAppend.join('&')}`;
}

const slowQueryThreshold = parseInt(process.env.SLOW_QUERY_THRESHOLD_MS || '250', 10);

function sanitizeSql(raw: string): string {
  return (raw || '')
    .replace(/'(?:''|[^'])*'/g, '?')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function attachQueryTelemetry(client: PrismaClient, role: 'primary' | 'replica'): void {
  (client as any).$on('query', (e: { query: string; duration: number; timestamp: Date; target: string }) => {
    const isSlow = e.duration >= slowQueryThreshold;
    const sanitizedQuery = sanitizeSql(e.query);
    backendTelemetry.recordDbQuery(e.duration, isSlow, isSlow ? {
      durationMs: e.duration,
      query: sanitizedQuery,
      target: `${role}:${e.target || 'postgres'}`,
      timestamp: e.timestamp.toISOString(),
    } : undefined);

    if (isSlow) {
      console.warn(
        `[DB Slow Query] role=${role} duration=${e.duration}ms query="${sanitizedQuery}" target=${e.target || 'postgres'} timestamp=${e.timestamp.toISOString()}`
      );
    }
  });

  (client as any).$on('error', () => {
    backendTelemetry.recordDbError();
  });
}

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    datasources: {
      db: {
        url: getNormalizedDatabaseUrl(undefined, 'primary'),
      },
    },
    log: [
      { emit: 'event', level: 'query' },
      { emit: 'event', level: 'error' },
      { emit: 'stdout', level: 'error' },
      { emit: 'stdout', level: 'warn' },
    ],
  });

attachQueryTelemetry(prisma, 'primary');

/**
 * Optional read-replica Prisma client.
 * Defaults strictly to the primary database unless DATABASE_READ_REPLICA_URL is set.
 * Financial writes, balances, orders, refunds, settlements, and inventory commits
 * MUST always use `prisma` (primary), never `getReadPrisma()`.
 */
export function getReadPrisma(): PrismaClient {
  const replicaUrl = process.env.DATABASE_READ_REPLICA_URL?.trim();
  if (!replicaUrl) return prisma;
  if (!globalForPrisma.readPrisma) {
    globalForPrisma.readPrisma = new PrismaClient({
      datasources: { db: { url: getNormalizedDatabaseUrl(replicaUrl, 'replica') } },
      log: [
        { emit: 'event', level: 'query' },
        { emit: 'event', level: 'error' },
        { emit: 'stdout', level: 'error' },
        { emit: 'stdout', level: 'warn' },
      ],
    });
    attachQueryTelemetry(globalForPrisma.readPrisma, 'replica');
  }
  return globalForPrisma.readPrisma;
}

if (config.env !== 'production') globalForPrisma.prisma = prisma;

export interface DatabaseHealthSnapshot {
  status: 'healthy' | 'warning' | 'degraded';
  collectedAt: string;
  cached: boolean;
  readReplicaConfigured: boolean;
  poolConfig: {
    connectionLimit: string | null;
    poolTimeoutSec: string | null;
  };
  connections: {
    maxConnections: number;
    reservedConnections: number;
    usableConnections: number;
    totalBackends: number;
    active: number;
    idle: number;
    idleInTransaction: number;
    waitingOnLocks: number;
    utilizationPercent: number;
  };
  activity: {
    commits: string;
    rollbacks: string;
    rollbackRatePercent: number;
    cacheHitPercent: number;
    deadlocks: string;
    conflicts: string;
    tempFiles: string;
    tempSize: string;
  };
  storage: {
    databaseSize: string;
    databaseBytes: string;
    topTables: Array<{
      table: string;
      totalSize: string;
      liveRows: string;
      deadRows: string;
      deadPercent: number;
      seqScan: string;
      idxScan: string;
    }>;
  };
  indexes: {
    totalIndexes: number;
    invalidIndexes: number;
    unusedNonUniqueCount: number;
  };
  backupAndWal: {
    walLevel: string;
    archiveMode: string;
    maxWalSize: string;
    statementTimeoutMs: string;
    lockTimeoutMs: string;
    idleInTxTimeoutMs: string;
    pgStatStatementsInstalled: boolean;
  };
  slowStatementsTop10: Array<{
    query: string;
    calls: string;
    totalMs: number;
    meanMs: number;
    maxMs: number;
  }>;
  alerts: string[];
}

let cachedDbHealth: { data: DatabaseHealthSnapshot; expiresAt: number } | null = null;
const DB_HEALTH_CACHE_MS = 10_000;

export async function getDatabaseHealthSnapshot(forceRefresh = false): Promise<DatabaseHealthSnapshot> {
  if (!forceRefresh && cachedDbHealth && Date.now() < cachedDbHealth.expiresAt) {
    return { ...cachedDbHealth.data, cached: true };
  }

  const normalizedUrl = getNormalizedDatabaseUrl(undefined, 'primary');
  const limitMatch = normalizedUrl.match(/[?&]connection_limit=(\d+)/);
  const timeoutMatch = normalizedUrl.match(/[?&]pool_timeout=(\d+)/);

  const [
    connRows,
    statRows,
    sizeRows,
    settingRows,
    topTableRows,
    indexSummaryRows,
    extRows,
  ] = await Promise.all([
    prisma.$queryRawUnsafe<Array<{
      total: number; active: number; idle: number; idle_in_tx: number; waiting: number;
    }>>(`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE state = 'active')::int AS active,
             count(*) FILTER (WHERE state = 'idle')::int AS idle,
             count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS idle_in_tx,
             count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS waiting
      FROM pg_stat_activity
      WHERE datname = current_database()
    `),
    prisma.$queryRawUnsafe<Array<{
      commits: string; rollbacks: string; cache_hit_pct: number;
      deadlocks: string; conflicts: string; temp_files: string; temp_size: string;
    }>>(`
      SELECT xact_commit::text AS commits,
             xact_rollback::text AS rollbacks,
             CASE WHEN (blks_read + blks_hit) > 0
                  THEN round(100.0 * blks_hit / (blks_read + blks_hit), 2)::float8
                  ELSE 100 END AS cache_hit_pct,
             deadlocks::text AS deadlocks,
             conflicts::text AS conflicts,
             temp_files::text AS temp_files,
             pg_size_pretty(temp_bytes) AS temp_size
      FROM pg_stat_database
      WHERE datname = current_database()
    `),
    prisma.$queryRawUnsafe<Array<{ db_size: string; db_bytes: string }>>(`
      SELECT pg_size_pretty(pg_database_size(current_database())) AS db_size,
             pg_database_size(current_database())::text AS db_bytes
    `),
    prisma.$queryRawUnsafe<Array<{ name: string; setting: string }>>(`
      SELECT name, setting FROM pg_settings
      WHERE name IN (
        'max_connections','superuser_reserved_connections','wal_level','archive_mode',
        'max_wal_size','statement_timeout','lock_timeout','idle_in_transaction_session_timeout'
      )
    `),
    prisma.$queryRawUnsafe<Array<{
      table_name: string; total_size: string; live_rows: string; dead_rows: string;
      dead_pct: number; seq_scan: string; idx_scan: string;
    }>>(`
      SELECT relname AS table_name,
             pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
             n_live_tup::text AS live_rows,
             n_dead_tup::text AS dead_rows,
             CASE WHEN (n_live_tup + n_dead_tup) > 0
                  THEN round(100.0 * n_dead_tup / (n_live_tup + n_dead_tup), 2)::float8
                  ELSE 0 END AS dead_pct,
             seq_scan::text AS seq_scan,
             idx_scan::text AS idx_scan
      FROM pg_stat_user_tables
      ORDER BY pg_total_relation_size(relid) DESC
      LIMIT 15
    `),
    prisma.$queryRawUnsafe<Array<{
      total_indexes: number; invalid_indexes: number; unused_non_unique: number;
    }>>(`
      SELECT
        (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public') AS total_indexes,
        (SELECT count(*)::int FROM pg_index WHERE NOT indisvalid OR NOT indisready) AS invalid_indexes,
        (SELECT count(*)::int FROM pg_stat_user_indexes s
         JOIN pg_index i ON i.indexrelid = s.indexrelid
         WHERE s.idx_scan = 0 AND NOT i.indisprimary AND NOT i.indisunique) AS unused_non_unique
    `),
    prisma.$queryRawUnsafe<Array<{ extname: string }>>(`
      SELECT extname FROM pg_extension WHERE extname = 'pg_stat_statements'
    `),
  ]);

  const settings = new Map(settingRows.map((r) => [r.name, r.setting]));
  const maxConnections = parseInt(settings.get('max_connections') || '100', 10);
  const reservedConnections = parseInt(settings.get('superuser_reserved_connections') || '3', 10);
  const usableConnections = Math.max(1, maxConnections - reservedConnections);
  const conn = connRows[0] || { total: 0, active: 0, idle: 0, idle_in_tx: 0, waiting: 0 };
  const utilPct = Math.round((conn.total / usableConnections) * 10000) / 100;

  const stat = statRows[0] || {
    commits: '0', rollbacks: '0', cache_hit_pct: 100,
    deadlocks: '0', conflicts: '0', temp_files: '0', temp_size: '0 bytes',
  };
  const commitsNum = Number(stat.commits || 0);
  const rollbacksNum = Number(stat.rollbacks || 0);
  const rollbackRatePct = (commitsNum + rollbacksNum) > 0
    ? Math.round((rollbacksNum / (commitsNum + rollbacksNum)) * 10000) / 100
    : 0;

  const hasPgStatStatements = extRows.length > 0;
  let slowStatementsTop10: DatabaseHealthSnapshot['slowStatementsTop10'] = [];
  if (hasPgStatStatements) {
    try {
      const rows = await prisma.$queryRawUnsafe<Array<{
        query: string; calls: string; total_ms: number; mean_ms: number; max_ms: number;
      }>>(`
        SELECT left(regexp_replace(query, '\\s+', ' ', 'g'), 160) AS query,
               calls::text AS calls,
               round(total_exec_time::numeric, 2)::float8 AS total_ms,
               round(mean_exec_time::numeric, 2)::float8 AS mean_ms,
               round(max_exec_time::numeric, 2)::float8 AS max_ms
        FROM pg_stat_statements
        ORDER BY total_exec_time DESC
        LIMIT 10
      `);
      slowStatementsTop10 = rows.map((r) => ({
        query: r.query,
        calls: r.calls,
        totalMs: r.total_ms,
        meanMs: r.mean_ms,
        maxMs: r.max_ms,
      }));
    } catch {
      slowStatementsTop10 = [];
    }
  }

  const alerts: string[] = [];
  if (utilPct >= 85) alerts.push(`HIGH_CONNECTION_UTILIZATION:${utilPct}%`);
  if (conn.waiting > 0) alerts.push(`LOCK_WAITERS_DETECTED:${conn.waiting}`);
  if (conn.idle_in_tx >= 3) alerts.push(`IDLE_IN_TRANSACTION_HIGH:${conn.idle_in_tx}`);
  if (stat.cache_hit_pct < 98) alerts.push(`LOW_BUFFER_CACHE_HIT:${stat.cache_hit_pct}%`);
  if (indexSummaryRows[0]?.invalid_indexes > 0) alerts.push(`INVALID_INDEXES:${indexSummaryRows[0].invalid_indexes}`);
  if ((settings.get('archive_mode') || 'off') === 'off') alerts.push('PG_ARCHIVE_MODE_OFF');
  if ((settings.get('statement_timeout') || '0') === '0') alerts.push('STATEMENT_TIMEOUT_UNSET');
  if (!hasPgStatStatements) alerts.push('PG_STAT_STATEMENTS_MISSING');

  const status: DatabaseHealthSnapshot['status'] =
    utilPct >= 90 || indexSummaryRows[0]?.invalid_indexes > 0
      ? 'degraded'
      : alerts.some((a) => !a.startsWith('PG_'))
        ? 'warning'
        : 'healthy';

  const snapshot: DatabaseHealthSnapshot = {
    status,
    collectedAt: new Date().toISOString(),
    cached: false,
    readReplicaConfigured: Boolean(process.env.DATABASE_READ_REPLICA_URL?.trim()),
    poolConfig: {
      connectionLimit: limitMatch ? limitMatch[1] : null,
      poolTimeoutSec: timeoutMatch ? timeoutMatch[1] : null,
    },
    connections: {
      maxConnections,
      reservedConnections,
      usableConnections,
      totalBackends: conn.total,
      active: conn.active,
      idle: conn.idle,
      idleInTransaction: conn.idle_in_tx,
      waitingOnLocks: conn.waiting,
      utilizationPercent: utilPct,
    },
    activity: {
      commits: stat.commits,
      rollbacks: stat.rollbacks,
      rollbackRatePercent: rollbackRatePct,
      cacheHitPercent: stat.cache_hit_pct,
      deadlocks: stat.deadlocks,
      conflicts: stat.conflicts,
      tempFiles: stat.temp_files,
      tempSize: stat.temp_size,
    },
    storage: {
      databaseSize: sizeRows[0]?.db_size || 'unknown',
      databaseBytes: sizeRows[0]?.db_bytes || '0',
      topTables: topTableRows.map((t) => ({
        table: t.table_name,
        totalSize: t.total_size,
        liveRows: t.live_rows,
        deadRows: t.dead_rows,
        deadPercent: t.dead_pct,
        seqScan: t.seq_scan,
        idxScan: t.idx_scan,
      })),
    },
    indexes: {
      totalIndexes: indexSummaryRows[0]?.total_indexes || 0,
      invalidIndexes: indexSummaryRows[0]?.invalid_indexes || 0,
      unusedNonUniqueCount: indexSummaryRows[0]?.unused_non_unique || 0,
    },
    backupAndWal: {
      walLevel: settings.get('wal_level') || 'unknown',
      archiveMode: settings.get('archive_mode') || 'unknown',
      maxWalSize: settings.get('max_wal_size') || 'unknown',
      statementTimeoutMs: settings.get('statement_timeout') || '0',
      lockTimeoutMs: settings.get('lock_timeout') || '0',
      idleInTxTimeoutMs: settings.get('idle_in_transaction_session_timeout') || '0',
      pgStatStatementsInstalled: hasPgStatStatements,
    },
    slowStatementsTop10,
    alerts,
  };

  cachedDbHealth = { data: snapshot, expiresAt: Date.now() + DB_HEALTH_CACHE_MS };
  return snapshot;
}

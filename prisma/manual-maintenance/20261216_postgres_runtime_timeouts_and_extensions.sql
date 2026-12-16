-- MANUAL DBA SCRIPT: PostgreSQL runtime safety timeouts & slow-query observability
-- Note: On managed Render Postgres, some settings require dashboard/super-user privileges.

-- Enable pg_stat_statements for full query fingerprint telemetry (requires shared_preload_libraries on some hosts)
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- Recommended role-level timeouts (safe on managed PostgreSQL without restarting cluster):
-- Replace <app_db_user> with the actual application role name.
-- ALTER ROLE "<app_db_user>" SET statement_timeout = '15000ms';
-- ALTER ROLE "<app_db_user>" SET lock_timeout = '5000ms';
-- ALTER ROLE "<app_db_user>" SET idle_in_transaction_session_timeout = '30000ms';
-- ALTER ROLE "<app_db_user>" SET log_min_duration_statement = '500ms';

-- Read-only diagnostic: Check active connections, lock waiters, and oldest idle-in-tx
SELECT pid, state, wait_event_type, wait_event, now() - query_start AS duration, left(query, 120) AS query
FROM pg_stat_activity
WHERE datname = current_database()
ORDER BY query_start ASC NULLS LAST;

-- Read-only diagnostic: Check table bloat / dead tuple ratio
SELECT relname, n_live_tup, n_dead_tup, round(100.0 * n_dead_tup / NULLIF(n_live_tup + n_dead_tup, 0), 2) AS dead_pct, last_autovacuum, last_autoanalyze
FROM pg_stat_user_tables
ORDER BY n_dead_tup DESC
LIMIT 25;

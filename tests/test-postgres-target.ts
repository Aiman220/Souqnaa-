import type { PrismaClient } from '@prisma/client';

type ApprovedTarget = {
  port: string;
  database: string;
  username: string;
};

const APPROVED_TARGETS: ApprovedTarget[] = [
  { port: '55439', database: 'souqnaa_phase2_test', username: 'souqnaa_phase2_runner' },
  { port: '54333', database: 'souqnaa_test', username: 'souqnaa_test_runner' },
  { port: '55440', database: 'souqnaa_phase4_5_test', username: 'souqnaa_phase4_5_runner' },
  { port: '55441', database: 'souqnaa_phase4_6_test', username: 'souqnaa_phase4_6_runner' },
  { port: '55442', database: 'souqnaa_phase4_7_test', username: 'souqnaa_phase4_7_runner' },
  { port: '55449', database: 'souqnaa_phase4_9_test', username: 'souqnaa_phase4_9_runner' },
];

/** Validate a target without connecting to it. Never derives a target from DATABASE_URL. */
export function validateIsolatedPostgresUrl(value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('NOT EXECUTED: SOUQNA_PG_TEST_URL is not a valid PostgreSQL URL.');
  }

  const database = parsed.pathname.slice(1);
  const username = decodeURIComponent(parsed.username);
  const approved = APPROVED_TARGETS.some((target) =>
    target.port === parsed.port && target.database === database && target.username === username
  );
  const allowedQuery = [...parsed.searchParams.entries()].every(([key, queryValue]) =>
    (key === 'schema' && queryValue === 'public') ||
    (key === 'connection_limit' && /^\d+$/.test(queryValue)) ||
    (key === 'pool_timeout' && /^\d+$/.test(queryValue)) ||
    (key === 'connect_timeout' && /^\d+$/.test(queryValue))
  );

  if (
    !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    parsed.hostname !== '127.0.0.1' ||
    parsed.port === '' ||
    parsed.password === '' ||
    !approved ||
    !allowedQuery ||
    parsed.hash !== '' ||
    /render\.com|production|prod/i.test(`${parsed.hostname}/${database}/${username}`)
  ) {
    throw new Error('NOT EXECUTED: database target rejected; use an approved disposable PostgreSQL test database on 127.0.0.1.');
  }

  return parsed;
}

export function requireIsolatedPostgresUrl(value: string | undefined): URL {
  if (!value) {
    throw new Error('NOT EXECUTED: set SOUQNA_PG_TEST_URL to an approved disposable local PostgreSQL test instance; DATABASE_URL fallback is forbidden.');
  }
  return validateIsolatedPostgresUrl(value);
}

// An absent URL is permitted while importing unit-test modules. The first
// database assertion fails closed before issuing any query. A supplied URL is
// validated and installed before test imports construct their Prisma clients.
const configuredTestUrl = process.env.SOUQNA_PG_TEST_URL;
const parsedConfiguredUrl = configuredTestUrl
  ? validateIsolatedPostgresUrl(configuredTestUrl)
  : undefined;
if (configuredTestUrl && parsedConfiguredUrl) {
  process.env.DATABASE_URL = configuredTestUrl;
}

export const ISOLATED_TEST_DATABASE_URL = configuredTestUrl;

export async function assertIsolatedPostgresTarget(client: PrismaClient): Promise<void> {
  const validatedUrl = requireIsolatedPostgresUrl(configuredTestUrl);
  if (!parsedConfiguredUrl || validatedUrl.href !== parsedConfiguredUrl.href) {
    throw new Error('NOT EXECUTED: test target changed after validation.');
  }

  const expected = APPROVED_TARGETS.find((target) =>
    target.port === parsedConfiguredUrl.port &&
    target.database === parsedConfiguredUrl.pathname.slice(1) &&
    target.username === decodeURIComponent(parsedConfiguredUrl.username)
  );
  if (!expected) {
    throw new Error('NOT EXECUTED: test target is not in the approved local target registry.');
  }

  const rows = await client.$queryRaw<Array<{
    database_name: string;
    database_user: string;
    database_owner: string;
    server_address: string | null;
    server_port: number;
    server_version_num: string;
  }>>`
    SELECT current_database() AS database_name,
           current_user AS database_user,
           pg_get_userbyid(datdba) AS database_owner,
           host(inet_server_addr()) AS server_address,
           inet_server_port() AS server_port,
           current_setting('server_version_num') AS server_version_num
      FROM pg_database
     WHERE datname = current_database()
  `;
  const target = rows[0];
  const valid =
    target &&
    target.database_name === expected.database &&
    target.database_user === expected.username &&
    target.database_owner === expected.username &&
    target.server_address === '127.0.0.1' &&
    Number(target.server_port) === Number(expected.port) &&
    Number(target.server_version_num) >= 170000;

  if (!valid) {
    // Deliberately omit connection strings and credentials from diagnostics.
    throw new Error('NOT EXECUTED: connected server identity does not match the dedicated local PostgreSQL 17 test instance.');
  }
}

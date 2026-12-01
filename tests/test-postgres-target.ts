import { PrismaClient } from '@prisma/client';

const configuredTestUrl = process.env.SOUQNA_PG_TEST_URL;
if (!configuredTestUrl) {
  throw new Error('NOT EXECUTED: set SOUQNA_PG_TEST_URL to the dedicated local PostgreSQL test instance; there is no DATABASE_URL fallback.');
}

let parsed: URL;
try {
  parsed = new URL(configuredTestUrl);
} catch {
  throw new Error('NOT EXECUTED: SOUQNA_PG_TEST_URL is not a valid PostgreSQL URL.');
}

const database = parsed.pathname.replace(/^\//, '');
const username = decodeURIComponent(parsed.username);
const isPhase2Test =
  parsed.port === '55439' &&
  database === 'souqnaa_phase2_test' &&
  username === 'souqnaa_phase2_runner' &&
  Boolean(parsed.password);

const isLocalClusterTest =
  parsed.port === '54333' &&
  database === 'souqnaa_test' &&
  username === 'souqnaa_test_runner' &&
  Boolean(parsed.password);
const isPhase45Test =
  parsed.port === '55440' &&
  database === 'souqnaa_phase4_5_test' &&
  username === 'souqnaa_phase4_5_runner' &&
  Boolean(parsed.password);
const isPhase46Test =
  parsed.port === '55441' &&
  database === 'souqnaa_phase4_6_test' &&
  username === 'souqnaa_phase4_6_runner' &&
  Boolean(parsed.password);
const isPhase47Test =
  parsed.port === '55442' &&
  database === 'souqnaa_phase4_7_test' &&
  username === 'souqnaa_phase4_7_runner' &&
  Boolean(parsed.password);

if (
  !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
  parsed.hostname !== '127.0.0.1' ||
  !(isPhase2Test || isLocalClusterTest || isPhase45Test || isPhase46Test || isPhase47Test) ||
  /render\.com|production|prod/i.test(`${parsed.hostname}/${database}/${username}`)
) {
  throw new Error('NOT EXECUTED: database target rejected; require dedicated local PostgreSQL test instance on 127.0.0.1.');
}

// Force the explicit test URL before the application Prisma client can read
// config or dotenv state. Never copy DATABASE_URL into the test connection.
process.env.DATABASE_URL = configuredTestUrl;

export const ISOLATED_TEST_DATABASE_URL = configuredTestUrl;

export async function assertIsolatedPostgresTarget(client: PrismaClient): Promise<void> {
  const rows = await client.$queryRaw<Array<{
    database_name: string;
    database_user: string;
    server_address: string | null;
    server_port: number;
    server_version_num: string;
  }>>`
    SELECT current_database() AS database_name,
           current_user AS database_user,
           host(inet_server_addr()) AS server_address,
           inet_server_port() AS server_port,
           current_setting('server_version_num') AS server_version_num
  `;
  const target = rows[0];
  const validPhase2 =
    target &&
    target.database_name === 'souqnaa_phase2_test' &&
    target.database_user === 'souqnaa_phase2_runner' &&
    target.server_address === '127.0.0.1' &&
    target.server_port === 55439;

  const validLocalCluster =
    target &&
    target.database_name === 'souqnaa_test' &&
    target.database_user === 'souqnaa_test_runner' &&
    target.server_address === '127.0.0.1' &&
    target.server_port === 54333;

  const validPhase45 =
    target &&
    target.database_name === 'souqnaa_phase4_5_test' &&
    target.database_user === 'souqnaa_phase4_5_runner' &&
    target.server_address === '127.0.0.1' &&
    target.server_port === 55440;

  const validPhase46 =
    target &&
    target.database_name === 'souqnaa_phase4_6_test' &&
    target.database_user === 'souqnaa_phase4_6_runner' &&
    target.server_address === '127.0.0.1' &&
    target.server_port === 55441;

  const validPhase47 =
    target &&
    target.database_name === 'souqnaa_phase4_7_test' &&
    target.database_user === 'souqnaa_phase4_7_runner' &&
    target.server_address === '127.0.0.1' &&
    target.server_port === 55442;

  if (!target || !(validPhase2 || validLocalCluster || validPhase45 || validPhase46 || validPhase47) || Number(target.server_version_num) < 170000) {
    throw new Error(`NOT EXECUTED: connected PostgreSQL target does not match the dedicated local test instance (${JSON.stringify(target)}).`);
  }
}

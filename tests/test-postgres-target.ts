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
if (
  !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
  parsed.hostname !== '127.0.0.1' ||
  parsed.port !== '55439' ||
  database !== 'souqnaa_phase2_test' ||
  username !== 'souqnaa_phase2_runner' ||
  !parsed.password ||
  /render\.com|production|prod/i.test(`${parsed.hostname}/${database}/${username}`)
) {
  throw new Error('NOT EXECUTED: database target rejected; require 127.0.0.1:55439/souqnaa_phase2_test and the dedicated souqnaa_phase2_runner credentials.');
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
  if (
    !target ||
    target.database_name !== 'souqnaa_phase2_test' ||
    target.database_user !== 'souqnaa_phase2_runner' ||
    target.server_address !== '127.0.0.1' ||
    target.server_port !== 55439 ||
    Number(target.server_version_num) < 170000
  ) {
    throw new Error(`NOT EXECUTED: connected PostgreSQL target does not match the dedicated local test instance (${JSON.stringify(target)}).`);
  }
}

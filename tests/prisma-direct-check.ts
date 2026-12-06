import { assertIsolatedPostgresTarget, ISOLATED_TEST_DATABASE_URL } from './test-postgres-target';
import { PrismaClient } from '@prisma/client';

async function main() {
  const prisma = new PrismaClient({
    datasources: {
      db: { url: ISOLATED_TEST_DATABASE_URL },
    },
    log: ['info', 'warn', 'error'],
  });

  try {
    await assertIsolatedPostgresTarget(prisma);
    const result: any[] = await prisma.$queryRawUnsafe(`
      SELECT 
        current_database() AS database_name,
        current_user AS user_name,
        inet_server_addr()::text AS server_address,
        inet_server_port() AS server_port,
        version() AS pg_version
    `);

    console.log('--- DIRECT PRISMA CONNECTIVITY SUCCESS ---');
    console.log('Database Name   :', result[0].database_name);
    console.log('Connected User  :', result[0].user_name);
    console.log('Server Address  :', result[0].server_address);
    console.log('Server Port     :', result[0].server_port);
    console.log('PostgreSQL Ver  :', result[0].pg_version);
    console.log('------------------------------------------');
  } catch (err) {
    console.error('Direct Prisma connectivity failed:', err);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main();

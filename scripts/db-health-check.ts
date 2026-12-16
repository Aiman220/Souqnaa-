import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

import { prisma, getDatabaseHealthSnapshot } from '../src/database/prisma';
import { redis } from '../src/database/redis';

/**
 * Read-only PostgreSQL + Redis production health & monitoring CLI.
 * Safe to run against production: executes only catalog/stat SELECT queries.
 */
async function main() {
  const [db, redisTcp, redisRest] = await Promise.all([
    getDatabaseHealthSnapshot(true),
    redis.ping(),
    redis.pingRest(),
  ]);

  const report = {
    checkedAt: new Date().toISOString(),
    database: db,
    redis: {
      tcp: redisTcp,
      rest: redisRest,
      cacheMetrics: redis.getCacheMetrics(),
    },
  };

  console.log(JSON.stringify(report, null, 2));

  const exitCode = db.status === 'degraded' ? 2 : 0;
  await redis.disconnect().catch(() => {});
  await prisma.$disconnect().catch(() => {});
  process.exit(exitCode);
}

main().catch(async (err) => {
  console.error('[db-health-check] FAILED:', err?.message || err);
  await redis.disconnect().catch(() => {});
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});

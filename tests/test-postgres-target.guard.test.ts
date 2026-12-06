import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import { assertIsolatedPostgresTarget, requireIsolatedPostgresUrl, validateIsolatedPostgresUrl } from './test-postgres-target';

const valid = 'postgresql://souqnaa_phase4_9_runner:test-secret@127.0.0.1:55449/souqnaa_phase4_9_test?schema=public';
assert.equal(validateIsolatedPostgresUrl(valid).port, '55449');
assert.throws(() => requireIsolatedPostgresUrl(undefined), /DATABASE_URL fallback is forbidden/);

assert.throws(
  () => validateIsolatedPostgresUrl('postgresql://runner:secret@render.example.com:55449/souqnaa_phase4_9_test'),
  /database target rejected/
);
assert.throws(
  () => validateIsolatedPostgresUrl('postgresql://runner:secret@127.0.0.1:5432/production'),
  /database target rejected/
);
assert.throws(
  () => validateIsolatedPostgresUrl('postgresql://souqnaa_phase4_9_runner@127.0.0.1:55449/souqnaa_phase4_9_test'),
  /database target rejected/
);
assert.throws(
  () => validateIsolatedPostgresUrl(`${valid}&host=render.example.com`),
  /database target rejected/
);

async function verifyMissingTargetFailsBeforeQuery(): Promise<void> {
  if (process.env.SOUQNA_PG_TEST_URL) return;
  let queryCount = 0;
  const fakeClient = {
    $queryRaw: async () => {
      queryCount++;
      return [];
    },
  } as unknown as PrismaClient;
  await assert.rejects(
    assertIsolatedPostgresTarget(fakeClient),
    /DATABASE_URL fallback is forbidden/
  );
  assert.equal(queryCount, 0);
}

verifyMissingTargetFailsBeforeQuery().then(() => {
  console.log('Fail-closed PostgreSQL test target checks passed (8 assertions); no connection attempted.');
}).catch((error) => {
  console.error(error);
  process.exit(1);
});

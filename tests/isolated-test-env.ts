// Imported first by isolated backend integration tests so ESM import hoisting
// executes these test-environment overrides before src/config reads dotenv.
process.env.NODE_ENV = 'test';
process.env.SOUQNA_ALLOW_INSECURE_DEFAULTS = 'true';
process.env.JWT_SECRET = 'isolated-verification-test-jwt-secret-32chars';
process.env.JWT_REFRESH_SECRET = 'isolated-verification-test-refresh-secret-32chars';
process.env.REDIS_URL = '';
process.env.UPSTASH_REDIS_URL = '';
process.env.REDIS_HOST = '127.0.0.1';
process.env.REDIS_PORT = '63999';
process.env.REDIS_PASSWORD = '';
process.env.REDIS_TOKEN = '';
process.env.UPSTASH_REDIS_TOKEN = '';
process.env.REDIS_TLS = 'false';
process.env.S3_ACCESS_KEY_ID = '';
process.env.S3_SECRET_ACCESS_KEY = '';
process.env.S3_ENDPOINT = '';
if (!process.env.SOUQNA_PG_TEST_URL) {
  process.env.DATABASE_URL = 'postgresql://isolated_test:isolated_test@127.0.0.1:59999/souqnaa_unit_test_disabled?schema=public';
}
process.env.OTP_ALLOW_OFFLINE_DB_TESTS = 'true';

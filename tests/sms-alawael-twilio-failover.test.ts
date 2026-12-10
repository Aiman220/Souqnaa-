import './isolated-test-env';
import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import express from 'express';

// Safety check: Guarantee zero production DB or Redis targets during test execution
const dbUrl = process.env.DATABASE_URL || '';
const redisHost = process.env.REDIS_HOST || '';
const redisUrl = process.env.REDIS_URL || process.env.UPSTASH_REDIS_URL || '';
if (/render\.com|upstash\.io|production/i.test(`${dbUrl}|${redisHost}|${redisUrl}`)) {
  throw new Error('SAFETY ABORT: Refusing to execute SMS/OTP tests with production DB or Redis environment values.');
}

import { resolveSmsConfig } from '../src/config';
import { redis } from '../src/database/redis';
import { prisma } from '../src/database/prisma';
import { AlawaelSmsProvider } from '../src/modules/notifications/providers/alawael-sms.provider';
import { TwilioSmsProvider } from '../src/modules/notifications/providers/twilio-sms.provider';
import { SmsProviderFactory } from '../src/modules/notifications/providers/sms-provider.factory';
import { SmsFailoverService, smsFailoverService } from '../src/modules/notifications/services/sms-failover.service';
import { smsTrackingService } from '../src/modules/notifications/services/sms-tracking.service';
import { smsNotificationProvider } from '../src/modules/notifications/providers/sms.provider';
import { classifyYemenPrefixHint, detectYemenCarrier } from '../src/modules/notifications/providers/sms-adapter.types';
import { otpService } from '../src/modules/auth/otp.service';
import { authRoutes } from '../src/modules/auth/auth.routes';
import { notificationRoutes } from '../src/modules/notifications/notification.routes';
import { errorHandler } from '../src/middleware/error.middleware';

function mockJsonResponse(status: number, body: any, headers: Record<string, string> = {}): Response {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n: string) => map.get(n.toLowerCase()) ?? null } as any,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

const SMS_TEST_ENV_KEYS = [
  'SMS_PROVIDER',
  'SMS_PROVIDER_MODE',
  'SMS_OTP_ONLY',
  'SMS_TWILIO_ENABLED',
  'SMS_FAILOVER_ENABLED',
  'SMS_SANDBOX',
  'SMS_SENDER_ID',
  'SMS_SIMULATE_TEST_NUMBERS',
  'ALAWAEL_API_URL',
  'ALAWAEL_STATUS_URL',
  'ALAWAEL_HTTP_METHOD',
  'ALAWAEL_REQUEST_FORMAT',
  'ALAWAEL_AUTH_MODE',
  'ALAWAEL_ORG_NAME',
  'ALAWAEL_USERNAME',
  'ALAWAEL_PASSWORD',
  'ALAWAEL_API_KEY',
  'ALAWAEL_API_KEY_HEADER',
  'ALAWAEL_SENDER_ID',
  'ALAWAEL_WEBHOOK_SECRET',
  'ALAWAEL_WEBHOOK_SIGNATURE_HEADER',
  'ALAWAEL_FIELD_ORG',
  'ALAWAEL_FIELD_USER',
  'ALAWAEL_FIELD_PASS',
  'ALAWAEL_FIELD_SENDER',
  'ALAWAEL_FIELD_TO',
  'ALAWAEL_FIELD_MESSAGE',
  'ALAWAEL_FIELD_CORRELATION',
  'ALAWAEL_FIELD_DLR_URL',
  'ALAWAEL_RESPONSE_MESSAGE_ID_PATH',
  'ALAWAEL_RESPONSE_STATUS_PATH',
  'ALAWAEL_RESPONSE_ERROR_CODE_PATH',
  'ALAWAEL_RESPONSE_ERROR_MESSAGE_PATH',
  'ALAWAEL_RESPONSE_SUCCESS_VALUES',
  'ALAWAEL_TIMEOUT_MS',
  'ALAWAEL_MAX_RETRIES',
  'ALAWAEL_MAX_SEND_RATE',
  'ALAWAEL_COST_PER_SMS_USD',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_FROM_NUMBER',
  'TWILIO_MESSAGING_SERVICE_SID',
  'TWILIO_API_BASE_URL',
  'TWILIO_STATUS_CALLBACK_URL',
  'TWILIO_WEBHOOK_AUTH_TOKEN',
  'TWILIO_VALIDITY_PERIOD_SECONDS',
  'TWILIO_TIMEOUT_MS',
  'TWILIO_MAX_RETRIES',
  'TWILIO_MAX_SEND_RATE',
  'TWILIO_YEMEN_COST_PER_SEGMENT_USD',
  'OTP_EXPIRY_SECONDS',
  'OTP_COOLDOWN_SECONDS',
  'OTP_MAX_ATTEMPTS',
  'OTP_HASH_SECRET',
  'OTP_RATE_LIMIT_PHONE_WINDOW_SECONDS',
  'OTP_RATE_LIMIT_PHONE_MAX',
  'OTP_RATE_LIMIT_IP_WINDOW_SECONDS',
  'OTP_RATE_LIMIT_IP_MAX',
  'OTP_TEST_STATIC_CODE',
];

function resetEnv(overrides: Record<string, string | undefined> = {}): void {
  for (const k of SMS_TEST_ENV_KEYS) {
    delete process.env[k];
  }

  // Test defaults (explicitly uses test placeholders/URLs, never real credentials or live endpoints)
  process.env.SMS_OTP_ONLY = 'true';
  process.env.SMS_SANDBOX = 'false';
  process.env.SMS_SIMULATE_TEST_NUMBERS = 'false';
  process.env.ALAWAEL_API_URL = 'https://alawael.mock.invalid/send';
  process.env.ALAWAEL_STATUS_URL = 'https://alawael.mock.invalid/status';
  process.env.ALAWAEL_HTTP_METHOD = 'POST';
  process.env.ALAWAEL_REQUEST_FORMAT = 'json';
  process.env.ALAWAEL_AUTH_MODE = 'body_fields';
  process.env.ALAWAEL_ORG_NAME = 'test_org';
  process.env.ALAWAEL_USERNAME = 'test_alawael_user';
  process.env.ALAWAEL_PASSWORD = 'test_alawael_pass_value';
  process.env.ALAWAEL_SENDER_ID = 'TEST_SENDER';
  process.env.ALAWAEL_FIELD_ORG = 'orgName';
  process.env.ALAWAEL_FIELD_USER = 'userName';
  process.env.ALAWAEL_FIELD_PASS = 'password';
  process.env.ALAWAEL_FIELD_SENDER = 'sender';
  process.env.ALAWAEL_FIELD_TO = 'mobile';
  process.env.ALAWAEL_FIELD_MESSAGE = 'message';
  process.env.ALAWAEL_RESPONSE_MESSAGE_ID_PATH = 'data.messageId';
  process.env.ALAWAEL_RESPONSE_STATUS_PATH = 'status';
  process.env.ALAWAEL_RESPONSE_ERROR_CODE_PATH = 'errorCode';
  process.env.ALAWAEL_RESPONSE_ERROR_MESSAGE_PATH = 'errorMessage';
  process.env.ALAWAEL_RESPONSE_SUCCESS_VALUES = 'accepted,queued,sent';
  process.env.ALAWAEL_MAX_RETRIES = '1';
  process.env.ALAWAEL_COST_PER_SMS_USD = '0.015';
  process.env.ALAWAEL_WEBHOOK_SECRET = 'test_alawael_webhook_hmac_secret';

  process.env.TWILIO_ACCOUNT_SID = 'AC00000000000000000000000000000000';
  process.env.TWILIO_AUTH_TOKEN = 'test_twilio_auth_token_value';
  process.env.TWILIO_FROM_NUMBER = '+15005550006';
  process.env.TWILIO_STATUS_CALLBACK_URL = 'https://api.souqnaa.test/api/v1/notifications/webhooks/sms/twilio';
  process.env.TWILIO_MAX_RETRIES = '1';
  process.env.TWILIO_YEMEN_COST_PER_SEGMENT_USD = '0.2929';

  process.env.OTP_EXPIRY_SECONDS = '300';
  process.env.OTP_COOLDOWN_SECONDS = '60';
  process.env.OTP_MAX_ATTEMPTS = '5';
  process.env.OTP_HASH_SECRET = 'test_otp_hmac_secret_32_characters_min';
  process.env.OTP_RATE_LIMIT_PHONE_WINDOW_SECONDS = '3600';
  process.env.OTP_RATE_LIMIT_PHONE_MAX = '10';
  process.env.OTP_RATE_LIMIT_IP_WINDOW_SECONDS = '900';
  process.env.OTP_RATE_LIMIT_IP_MAX = '30';

  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }

  smsTrackingService.resetInMemoryStateForTests();
}

async function runSmsFailoverSuite() {
  console.log('==================================================================');
  console.log('SOUQNAA — Alawael Primary + Twilio Fallback SMS OTP Test Suite');
  console.log('==================================================================\n');

  let passed = 0;
  const testCase = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  };

  // Patch Prisma methods cleanly so no real DB connections or errors occur offline
  (prisma as any).otpChallenge = {
    create: async () => ({ id: 'mock' }),
    updateMany: async () => ({ count: 1 }),
    findFirst: async () => null,
  };
  (prisma as any).smsDeliveryLog = {
    upsert: async () => ({ id: 'mock' }),
    findUnique: async () => null,
    findFirst: async () => null,
    findMany: async () => [],
  };
  (prisma as any).user = {
    updateMany: async () => ({ count: 1 }),
    findUnique: async () => null,
  };

  try {
    // -------------------------------------------------------------------------
    // 1. Default Configuration & Strict Non-Invention Guard
    // -------------------------------------------------------------------------
    console.log('--- 1. Configuration Authority & Strict Alawael Default ---');
    await testCase('Alawael is default primary and Twilio is disabled unless explicitly enabled', () => {
      resetEnv();
      const cfg = resolveSmsConfig();
      assert.strictEqual(cfg.primaryProvider, 'ALAWAEL');
      assert.strictEqual(cfg.twilioEnabled, false);
      assert.strictEqual(cfg.failoverEnabled, false);
      assert.strictEqual(cfg.fallbackProvider, null);
      assert.strictEqual(cfg.otpOnly, true);
      assert.strictEqual(cfg.otp.expirySeconds, 300);
      assert.strictEqual(cfg.otp.cooldownSeconds, 60);
      assert.strictEqual(cfg.otp.maxAttempts, 5);

      const factory = new SmsProviderFactory();
      assert.strictEqual(factory.getPrimaryProvider().providerId, 'ALAWAEL');
      assert.strictEqual(factory.getFallbackProvider(), null);
      assert.strictEqual(new TwilioSmsProvider().isConfigured(), false);
    });

    await testCase('AlawaelSmsProvider fails closed when documented endpoint/field schema is missing', async () => {
      resetEnv({
        ALAWAEL_API_URL: undefined,
        ALAWAEL_REQUEST_FORMAT: undefined,
        ALAWAEL_FIELD_TO: undefined,
      });
      const adapter = new AlawaelSmsProvider();
      assert.strictEqual(adapter.isConfigured(), false);
      const res = await adapter.sendOtp({
        to: '+967771234567',
        toNoPlus: '967771234567',
        toNational: '771234567',
        body: 'Test OTP 654321',
        purpose: 'OTP',
        idempotencyKey: 'unconfigured_alawael_1',
        carrier: 'YEMEN_MOBILE',
        otpCode: '654321',
      });
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.classification?.code, 'PROVIDER_NOT_CONFIGURED');
    });

    // -------------------------------------------------------------------------
    // 2. Alawael Successful Delivery
    // -------------------------------------------------------------------------
    console.log('\n--- 2. Alawael Successful Delivery ---');
    await testCase('Alawael successful delivery uses configured schema and never calls Twilio', async () => {
      resetEnv({ SMS_TWILIO_ENABLED: 'true', SMS_FAILOVER_ENABLED: 'true' });

      const alawaelCalls: any[] = [];
      const twilioCalls: any[] = [];

      const alawael = new AlawaelSmsProvider({
        fetchFn: (async (url: string, init: RequestInit) => {
          alawaelCalls.push({ url, body: JSON.parse(String(init.body || '{}')) });
          return mockJsonResponse(200, {
            status: 'accepted',
            data: { messageId: 'alw_msg_1001' },
          });
        }) as any,
      });

      const twilio = new TwilioSmsProvider({
        fetchFn: (async () => {
          twilioCalls.push(true);
          return mockJsonResponse(201, { sid: 'SM_SHOULD_NOT_BE_CALLED' });
        }) as any,
      });

      const factory = new SmsProviderFactory({ ALAWAEL: alawael, TWILIO: twilio });
      const svc = new SmsFailoverService(factory);

      const res = await svc.sendOtp({
        phone: '+967771234567',
        otpCode: '482910',
        challengeId: 'ch_alw_ok_1',
        locale: 'ar',
      });

      assert.strictEqual(res.success, true);
      assert.strictEqual(res.provider, 'SMS_ALAWAEL');
      assert.strictEqual(res.selectedProvider, 'ALAWAEL');
      assert.strictEqual(res.messageId, 'alw_msg_1001');
      assert.strictEqual(res.failoverAttempted, false);
      assert.strictEqual(res.carrier, 'UNKNOWN');
      assert.strictEqual(alawaelCalls.length, 1);
      assert.strictEqual(twilioCalls.length, 0);
      assert.strictEqual(alawaelCalls[0].body.mobile, '967771234567');
      assert.strictEqual(alawaelCalls[0].body.sender, 'TEST_SENDER');
    });

    // -------------------------------------------------------------------------
    // 3. Alawael API Outage & Twilio Fallback
    // -------------------------------------------------------------------------
    console.log('\n--- 3. Alawael API Outage & Twilio Explicit Enablement Gate ---');
    await testCase('Alawael API outage does NOT call Twilio when SMS_TWILIO_ENABLED is false', async () => {
      resetEnv({ SMS_TWILIO_ENABLED: 'false', SMS_FAILOVER_ENABLED: 'true', ALAWAEL_MAX_RETRIES: '0' });

      const twilioCalls: number[] = [];
      const alawael = new AlawaelSmsProvider({
        fetchFn: (async () => {
          const err: any = new Error('connect ECONNREFUSED');
          err.code = 'ECONNREFUSED';
          throw err;
        }) as any,
      });
      const twilio = new TwilioSmsProvider({
        fetchFn: (async () => {
          twilioCalls.push(1);
          return mockJsonResponse(201, { sid: 'SM_DISABLED' });
        }) as any,
      });

      const svc = new SmsFailoverService(new SmsProviderFactory({ ALAWAEL: alawael, TWILIO: twilio }));
      const res = await svc.sendOtp({
        phone: '+967711234567',
        otpCode: '112233',
        challengeId: 'ch_outage_no_twilio',
      });

      assert.strictEqual(res.success, false);
      assert.strictEqual(res.failoverAttempted, false);
      assert.strictEqual(twilioCalls.length, 0);
    });

    await testCase('Alawael API outage triggers controlled Twilio fallback preserving same OTP challenge', async () => {
      resetEnv({ SMS_TWILIO_ENABLED: 'true', SMS_FAILOVER_ENABLED: 'true', ALAWAEL_MAX_RETRIES: '1' });

      let alawaelCount = 0;
      const twilioBodies: URLSearchParams[] = [];

      const alawael = new AlawaelSmsProvider({
        fetchFn: (async () => {
          alawaelCount++;
          return mockJsonResponse(503, { errorMessage: 'Upstream gateway unavailable' });
        }) as any,
      });

      const twilio = new TwilioSmsProvider({
        fetchFn: (async (url: string, init: RequestInit) => {
          assert(url.includes('/Accounts/AC00000000000000000000000000000000/Messages.json'));
          const params = new URLSearchParams(String(init.body || ''));
          twilioBodies.push(params);
          return mockJsonResponse(201, {
            sid: 'SM1234567890abcdef1234567890abcd',
            status: 'queued',
            num_segments: '1',
            price: null,
            price_unit: 'USD',
          });
        }) as any,
      });

      const svc = new SmsFailoverService(new SmsProviderFactory({ ALAWAEL: alawael, TWILIO: twilio }));
      const res = await svc.sendOtp({
        phone: '+967733456789',
        otpCode: '774411',
        challengeId: 'ch_same_challenge_01',
        locale: 'en',
      });

      assert.strictEqual(res.success, true);
      assert.strictEqual(res.provider, 'SMS_TWILIO');
      assert.strictEqual(res.selectedProvider, 'TWILIO');
      assert.strictEqual(res.failoverAttempted, true);
      assert.strictEqual(res.failoverFrom, 'ALAWAEL');
      assert.strictEqual(res.challengeId, 'ch_same_challenge_01');
      assert.strictEqual(res.messageId, 'SM1234567890abcdef1234567890abcd');
      // Controlled retries: primary attempted maxRetries + 1 = 2 times (no uncontrolled loop)
      assert.strictEqual(alawaelCount, 2);
      assert.strictEqual(twilioBodies.length, 1);
      assert.strictEqual(twilioBodies[0].get('To'), '+967733456789');
      assert.strictEqual(twilioBodies[0].get('ValidityPeriod'), '300');
      assert(twilioBodies[0].get('Body')?.includes('774411'), 'Twilio fallback must send the exact same OTP code');
    });

    // -------------------------------------------------------------------------
    // 4. Alawael Explicit Rejection
    // -------------------------------------------------------------------------
    console.log('\n--- 4. Alawael Explicit Rejection ---');
    await testCase('Confirmed Alawael rejection (402 / rejected JSON) fails over immediately without primary retry loop', async () => {
      resetEnv({ SMS_TWILIO_ENABLED: 'true', SMS_FAILOVER_ENABLED: 'true', ALAWAEL_MAX_RETRIES: '2' });

      let alawaelCount = 0;
      const alawael = new AlawaelSmsProvider({
        fetchFn: (async () => {
          alawaelCount++;
          return mockJsonResponse(200, {
            status: 'rejected',
            errorCode: 'ERR_INSUFFICIENT_CREDIT',
            errorMessage: 'Insufficient Alawael account balance',
          });
        }) as any,
      });

      const twilio = new TwilioSmsProvider({
        fetchFn: (async () =>
          mockJsonResponse(201, {
            sid: 'SM_AFTER_REJECT_01',
            status: 'queued',
            num_segments: '1',
          })) as any,
      });

      const svc = new SmsFailoverService(new SmsProviderFactory({ ALAWAEL: alawael, TWILIO: twilio }));
      const res = await svc.sendOtp({
        phone: '+967700112233',
        otpCode: '998877',
        challengeId: 'ch_rejected_01',
      });

      assert.strictEqual(alawaelCount, 1, 'Confirmed rejection must NOT retry same provider');
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.selectedProvider, 'TWILIO');
      assert.strictEqual(res.failoverAttempted, true);
      assert.strictEqual(res.failoverReason, 'PROVIDER_REJECTED');
    });

    // -------------------------------------------------------------------------
    // 5. Unknown Delivery State (No Immediate Failover) & Definitive Failure Failover
    // -------------------------------------------------------------------------
    console.log('\n--- 5. Unknown / Pending Status Hold & Definitive Delivery Failure ---');
    await testCase('Unknown/Timeout or Pending Alawael status does NOT immediately fail over to Twilio', async () => {
      resetEnv({ SMS_TWILIO_ENABLED: 'true', SMS_FAILOVER_ENABLED: 'true' });

      const twilioCalls: number[] = [];
      const alawael = new AlawaelSmsProvider({
        fetchFn: (async () => {
          const err: any = new Error('The operation timed out');
          err.name = 'TimeoutError';
          throw err;
        }) as any,
      });
      const twilio = new TwilioSmsProvider({
        fetchFn: (async () => {
          twilioCalls.push(1);
          return mockJsonResponse(201, { sid: 'SM_SHOULD_NOT_RUN' });
        }) as any,
      });

      const svc = new SmsFailoverService(new SmsProviderFactory({ ALAWAEL: alawael, TWILIO: twilio }));
      const res = await svc.sendOtp({
        phone: '+967771234567',
        otpCode: '334455',
        challengeId: 'ch_unknown_timeout_01',
      });

      assert.strictEqual(res.success, false);
      assert.strictEqual(res.unknownStatus, true);
      assert.strictEqual(res.deliveryState, 'UNKNOWN');
      assert.strictEqual(res.failoverAttempted, false);
      assert.strictEqual(twilioCalls.length, 0);

      // Re-invoking with the same idempotencyKey while UNKNOWN also blocks duplicate send & fallback
      const retryWhileUnknown = await svc.sendOtp({
        phone: '+967771234567',
        otpCode: '334455',
        challengeId: 'ch_unknown_timeout_01',
      });
      assert.strictEqual(retryWhileUnknown.deduplicated, true);
      assert.strictEqual(retryWhileUnknown.failoverAttempted, false);
      assert.strictEqual(twilioCalls.length, 0);
    });

    await testCase('Pending Alawael delivery fails over ONLY after definitive delivery failure is confirmed', async () => {
      resetEnv({ SMS_TWILIO_ENABLED: 'true', SMS_FAILOVER_ENABLED: 'true' });

      let statusQueryResponse: any = { status: 'pending' };
      const twilioPayloads: string[] = [];

      const alawael = new AlawaelSmsProvider({
        fetchFn: (async (url: string) => {
          if (url.includes('/status')) {
            return mockJsonResponse(200, statusQueryResponse);
          }
          // Initial send accepted as pending (or unknown/pending)
          return mockJsonResponse(200, {
            status: 'pending',
            data: { messageId: 'alw_pending_900' },
          });
        }) as any,
      });

      const twilio = new TwilioSmsProvider({
        fetchFn: (async (_url: string, init: RequestInit) => {
          twilioPayloads.push(String(init.body || ''));
          return mockJsonResponse(201, {
            sid: 'SM_DEFINITIVE_FAIL_FB',
            status: 'queued',
            num_segments: '1',
          });
        }) as any,
      });

      const svc = new SmsFailoverService(new SmsProviderFactory({ ALAWAEL: alawael, TWILIO: twilio }));
      const initial = await svc.sendOtp({
        phone: '+967781234567',
        otpCode: '556677',
        challengeId: 'ch_dlr_fail_01',
        idempotencyKey: 'idemp_dlr_fail_01',
      });

      assert.strictEqual(initial.unknownStatus, true);
      assert.strictEqual(initial.deliveryState, 'PENDING');
      assert.strictEqual(twilioPayloads.length, 0);

      // First reconcile while still pending -> STILL blocked
      const stillPending = await svc.reconcileAndFailoverIfConfirmedFailure({
        idempotencyKey: 'idemp_dlr_fail_01',
        phone: '+967781234567',
        otpCode: '556677',
        challengeId: 'ch_dlr_fail_01',
      });
      assert.strictEqual(stillPending.failoverAttempted, false);
      assert.strictEqual(twilioPayloads.length, 0);

      // Now Alawael status query confirms definitive delivery failure
      statusQueryResponse = { status: 'failed' };
      const afterDefinitiveFailure = await svc.reconcileAndFailoverIfConfirmedFailure({
        idempotencyKey: 'idemp_dlr_fail_01',
        phone: '+967781234567',
        otpCode: '556677',
        challengeId: 'ch_dlr_fail_01',
      });
      assert.strictEqual(afterDefinitiveFailure.success, true);
      assert.strictEqual(afterDefinitiveFailure.failoverAttempted, true);
      assert.strictEqual(afterDefinitiveFailure.selectedProvider, 'TWILIO');
      assert.strictEqual(afterDefinitiveFailure.challengeId, 'ch_dlr_fail_01');
      assert.strictEqual(twilioPayloads.length, 1);
      assert(new URLSearchParams(twilioPayloads[0]).get('Body')?.includes('556677'));
    });

    // -------------------------------------------------------------------------
    // 6. Duplicate Request Prevention & OTP-Only Policy
    // -------------------------------------------------------------------------
    console.log('\n--- 6. Duplicate Request Prevention & OTP-Only Enforcement ---');
    await testCase('Duplicate idempotencyKey prevents duplicate SMS sends', async () => {
      resetEnv();
      let sendCount = 0;
      const alawael = new AlawaelSmsProvider({
        fetchFn: (async () => {
          sendCount++;
          return mockJsonResponse(200, { status: 'accepted', data: { messageId: 'alw_dedup_1' } });
        }) as any,
      });

      const svc = new SmsFailoverService(new SmsProviderFactory({ ALAWAEL: alawael }));
      const first = await svc.sendOtp({
        phone: '+967771234567',
        otpCode: '123987',
        idempotencyKey: 'same_idemp_key_007',
      });
      const second = await svc.sendOtp({
        phone: '+967771234567',
        otpCode: '123987',
        idempotencyKey: 'same_idemp_key_007',
      });

      assert.strictEqual(sendCount, 1);
      assert.strictEqual(first.success, true);
      assert.strictEqual(second.success, true);
      assert.strictEqual(second.deduplicated, true);
      assert.strictEqual(second.messageId, 'alw_dedup_1');
    });

    await testCase('OTP-only policy rejects non-OTP marketing SMS', async () => {
      resetEnv({ SMS_OTP_ONLY: 'true' });
      const res = await smsNotificationProvider.send({
        recipientPhone: '+967771234567',
        recipientId: 'usr_1',
        content: { titleAr: 'عرض', titleEn: 'Promo', bodyAr: 'خصم', bodyEn: 'Discount' },
        metadata: { useCase: 'MARKETING' },
      });
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.errorCode, 'OTP_ONLY_POLICY_VIOLATION');
      assert.strictEqual(res.permanentError, true);
    });

    // -------------------------------------------------------------------------
    // 7. Provider Callback Signature Validation (Twilio & Alawael)
    // -------------------------------------------------------------------------
    console.log('\n--- 7. Provider Webhook Signature Validation ---');
    await testCase('Twilio StatusCallback validates X-Twilio-Signature, rejects tampering, and updates delivery metrics', async () => {
      resetEnv({ SMS_TWILIO_ENABLED: 'true', SMS_FAILOVER_ENABLED: 'true', ALAWAEL_MAX_RETRIES: '0' });

      const alawael = new AlawaelSmsProvider({
        fetchFn: (async () => mockJsonResponse(503, { message: 'Outage' })) as any,
      });
      const twilio = new TwilioSmsProvider({
        fetchFn: (async () =>
          mockJsonResponse(201, {
            sid: 'SM99887766554433221100aabbccddeeff',
            status: 'queued',
            num_segments: '1',
          })) as any,
      });

      const svc = new SmsFailoverService(new SmsProviderFactory({ ALAWAEL: alawael, TWILIO: twilio }));
      const sent = await svc.sendOtp({
        phone: '+967711234567',
        otpCode: '654987',
        challengeId: 'ch_webhook_tw_1',
        verifiedCarrier: 'SABAFON',
        carrierAttributionSource: 'MNP_VERIFIED',
      });
      assert.strictEqual(sent.success, true);

      const callbackUrl = 'https://api.souqnaa.test/api/v1/notifications/webhooks/sms/twilio';
      const callbackParams = {
        AccountSid: 'AC00000000000000000000000000000000',
        MessageSid: 'SM99887766554433221100aabbccddeeff',
        MessageStatus: 'delivered',
        To: '+967711234567',
        From: '+15005550006',
      };

      const invalidSigRes = await smsTrackingService.processTwilioWebhook({
        url: callbackUrl,
        rawBody: new URLSearchParams(callbackParams).toString(),
        headers: { 'x-twilio-signature': 'invalid_sig==' },
        bodyParams: callbackParams,
      });
      assert.strictEqual(invalidSigRes.accepted, false);
      assert.strictEqual(invalidSigRes.eventType, 'SIGNATURE_INVALID');

      const validSig = twilio.computeWebhookSignature(
        callbackUrl,
        callbackParams,
        'test_twilio_auth_token_value'
      );
      const validRes = await smsTrackingService.processTwilioWebhook({
        url: callbackUrl,
        rawBody: new URLSearchParams(callbackParams).toString(),
        headers: { 'x-twilio-signature': validSig },
        bodyParams: callbackParams,
      });
      assert.strictEqual(validRes.accepted, true);
      assert.strictEqual(validRes.deliveryState, 'DELIVERED');

      const dedupRes = await smsTrackingService.processTwilioWebhook({
        url: callbackUrl,
        rawBody: new URLSearchParams(callbackParams).toString(),
        headers: { 'x-twilio-signature': validSig },
        bodyParams: callbackParams,
      });
      assert.strictEqual(dedupRes.accepted, true);
      assert.strictEqual(dedupRes.deduplicated, true);

      const metrics = smsTrackingService.getMetricsSnapshot();
      assert.strictEqual(metrics.providers.TWILIO.deliveredCount, 1);
      assert.strictEqual(metrics.carriers.SABAFON.deliveredCount, 1);
    });

    await testCase('Alawael DLR webhook validates HMAC-SHA256 signature and rejects invalid signatures', async () => {
      resetEnv();
      const payload = { messageId: 'alw_dlr_001', status: 'delivered' };
      const rawBody = JSON.stringify(payload);
      const sig = crypto
        .createHmac('sha256', 'test_alawael_webhook_hmac_secret')
        .update(rawBody)
        .digest('hex');

      const badRes = await smsTrackingService.processAlawaelWebhook({
        rawBody,
        headers: { 'x-alawael-signature': 'bad_hex_signature' },
        payload,
      });
      assert.strictEqual(badRes.accepted, false);
      assert.strictEqual(badRes.eventType, 'SIGNATURE_INVALID');

      const goodRes = await smsTrackingService.processAlawaelWebhook({
        rawBody,
        headers: { 'x-alawael-signature': sig },
        payload,
      });
      assert.strictEqual(goodRes.accepted, true);
      assert.strictEqual(goodRes.deliveryState, 'DELIVERED');
    });

    // -------------------------------------------------------------------------
    // 8. Security: Hashed OTP, 5-Min Expiry, 5 Attempts, 60s Cooldown, Per-Phone/IP Rate Limits, Log Redaction
    // -------------------------------------------------------------------------
    console.log('\n--- 8. OTP Security (Hashing, 5-Min Expiry, 5 Attempts, Cooldown, Rate Limits, No Log Leaks) ---');
    await testCase('OTP is hashed (never plaintext), 6 digits, expires in 5 min, 5 wrong attempts lock, cooldown & rate limits enforce', async () => {
      resetEnv({
        OTP_TEST_STATIC_CODE: '246810',
        OTP_EXPIRY_SECONDS: '300',
        OTP_COOLDOWN_SECONDS: '60',
        OTP_MAX_ATTEMPTS: '5',
        OTP_RATE_LIMIT_PHONE_MAX: '2',
        OTP_RATE_LIMIT_IP_MAX: '3',
      });

      const alawael = new AlawaelSmsProvider({
        fetchFn: (async () => mockJsonResponse(200, { status: 'accepted', data: { messageId: 'alw_sec_1' } })) as any,
      });
      smsFailoverService.setFactory(new SmsProviderFactory({ ALAWAEL: alawael }));

      const phone = '+967779991112';
      await redis.del(`otp:verification:${phone}`);
      await redis.del(`otp_cooldown:verification:${phone}`);
      await redis.del(`otp_attempts:verification:${phone}`);

      const loggedLines: string[] = [];
      const origLog = console.log;
      console.log = (...args: any[]) => {
        loggedLines.push(args.map((a) => String(a)).join(' '));
      };
      try {
        const issued = await otpService.generateAndSendOtp({
          target: phone,
          type: 'verification',
          locale: 'ar',
          requestIp: '203.0.113.42',
        });
        assert.strictEqual(issued.sent, true);
        assert.strictEqual(issued.expiresInSeconds, 300);
        assert.strictEqual(issued.cooldownSeconds, 60);
      } finally {
        console.log = origLog;
      }

      // Ensure OTP code & secrets never appeared in console logs
      for (const line of loggedLines) {
        assert(!line.includes('246810'), 'Plaintext OTP leaked in logs!');
        assert(!line.includes('test_alawael_pass_value'), 'Alawael password leaked in logs!');
        assert(!line.includes('test_twilio_auth_token_value'), 'Twilio auth token leaked in logs!');
      }

      // Ensure Redis stores salted hash, never plaintext OTP
      const rawStored = await redis.get(`otp:verification:${phone}`);
      assert(rawStored && !rawStored.includes('246810'), 'Redis must never store plaintext OTP!');
      const parsedStored = JSON.parse(rawStored!);
      assert(parsedStored.otpHash && parsedStored.otpSalt);

      // 60-second resend cooldown check
      let cooldownErr: any = null;
      try {
        await otpService.generateAndSendOtp({
          target: phone,
          type: 'verification',
          locale: 'ar',
          requestIp: '203.0.113.42',
        });
      } catch (e) {
        cooldownErr = e;
      }
      assert.strictEqual(cooldownErr?.statusCode, 429);
      assert.strictEqual(cooldownErr?.code, 'OTP_COOLDOWN_ACTIVE');

      // 5 verification attempts: 4 wrong attempts then 5th locks out
      for (let attempt = 1; attempt <= 4; attempt++) {
        let err: any = null;
        try {
          await otpService.verifyOtp(phone, '000000', 'verification', 'en');
        } catch (e) {
          err = e;
        }
        assert.strictEqual(err?.statusCode, 400);
        assert.strictEqual(err?.code, 'INVALID_OTP');
      }
      let fifthErr: any = null;
      try {
        await otpService.verifyOtp(phone, '000000', 'verification', 'en');
      } catch (e) {
        fifthErr = e;
      }
      assert.strictEqual(fifthErr?.statusCode, 429);
      assert.strictEqual(fifthErr?.code, 'OTP_ATTEMPTS_EXCEEDED');

      // Even the right code fails after 5 attempts
      let postLockErr: any = null;
      try {
        await otpService.verifyOtp(phone, '246810', 'verification', 'en');
      } catch (e) {
        postLockErr = e;
      }
      assert.strictEqual(postLockErr?.statusCode, 429);

      // Simulate 5-min expiration
      await redis.del(`otp_cooldown:verification:${phone}`);
      await redis.del(`otp_attempts:verification:${phone}`);
      await otpService.generateAndSendOtp({
        target: phone,
        type: 'verification',
        locale: 'en',
        requestIp: '203.0.113.42',
      });
      const currentStored = await redis.getJson<any>(`otp:verification:${phone}`);
      currentStored.expiresAt = Date.now() - 1000;
      await redis.setJson(`otp:verification:${phone}`, currentStored, 60);

      let expiredErr: any = null;
      try {
        await otpService.verifyOtp(phone, '246810', 'verification', 'en');
      } catch (e) {
        expiredErr = e;
      }
      assert.strictEqual(expiredErr?.statusCode, 400);
      assert.strictEqual(expiredErr?.code, 'OTP_EXPIRED_OR_INVALID');

      // Per-phone rate limit hit on 3rd request (max=2)
      await redis.del(`otp_cooldown:verification:${phone}`);
      let phoneRlErr: any = null;
      try {
        await otpService.generateAndSendOtp({
          target: phone,
          type: 'verification',
          locale: 'en',
          requestIp: '203.0.113.42',
        });
      } catch (e) {
        phoneRlErr = e;
      }
      assert.strictEqual(phoneRlErr?.statusCode, 429);
      assert.strictEqual(phoneRlErr?.code, 'OTP_PHONE_RATE_LIMITED');

      // Per-IP rate limit hit on 4th request across distinct phones (max=3)
      const ipTest = '198.51.100.77';
      for (const p of ['+967779990001', '+967779990002', '+967779990003']) {
        await redis.del(`otp_cooldown:verification:${p}`);
        await otpService.generateAndSendOtp({
          target: p,
          type: 'verification',
          locale: 'en',
          requestIp: ipTest,
        });
      }
      let ipRlErr: any = null;
      try {
        await otpService.generateAndSendOtp({
          target: '+967779990004',
          type: 'verification',
          locale: 'en',
          requestIp: ipTest,
        });
      } catch (e) {
        ipRlErr = e;
      }
      assert.strictEqual(ipRlErr?.statusCode, 429);
      assert.strictEqual(ipRlErr?.code, 'OTP_IP_RATE_LIMITED');
    });

    // -------------------------------------------------------------------------
    // 9. All Four Yemeni Mobile Networks & Monitoring Metrics
    // -------------------------------------------------------------------------
    console.log('\n--- 9. All Four Yemeni Mobile Networks & Monitoring Metrics ---');
    await testCase('Dispatches and tracks carrier metrics across Yemen Mobile, SabaFon, YOU, and Y Telecom', async () => {
      resetEnv();
      const alawael = new AlawaelSmsProvider({
        fetchFn: (async () =>
          mockJsonResponse(200, {
            status: 'accepted',
            data: { messageId: `alw_${crypto.randomBytes(4).toString('hex')}` },
          })) as any,
      });
      const svc = new SmsFailoverService(new SmsProviderFactory({ ALAWAEL: alawael }));

      const networks: Array<{
        input: string;
        verifiedCarrier: 'YEMEN_MOBILE' | 'SABAFON' | 'YOU' | 'Y_TELECOM';
      }> = [
        { input: '0771234567', verifiedCarrier: 'YEMEN_MOBILE' },
        { input: '781234567', verifiedCarrier: 'YEMEN_MOBILE' },
        { input: '00967711234567', verifiedCarrier: 'SABAFON' },
        { input: '967733456789', verifiedCarrier: 'YOU' },
        { input: '+967700112233', verifiedCarrier: 'Y_TELECOM' },
      ];

      // When verified network attribution is unavailable, never guess carrier from prefix:
      assert.strictEqual(detectYemenCarrier('0771234567'), 'UNKNOWN');
      const unverifiedRes = await svc.sendOtp({
        phone: '0771234567',
        otpCode: '135790',
        challengeId: `ch_net_unknown_${crypto.randomBytes(3).toString('hex')}`,
      });
      assert.strictEqual(unverifiedRes.success, true);
      assert.strictEqual(unverifiedRes.carrier, 'UNKNOWN');
      assert.strictEqual(unverifiedRes.carrierAttributionSource, 'UNKNOWN');

      // When actual network attribution IS verified via DLR/MNP, track all 4 Yemen carriers accurately:
      for (const net of networks) {
        assert.strictEqual(classifyYemenPrefixHint(net.input), net.verifiedCarrier);
        const res = await svc.sendOtp({
          phone: net.input,
          otpCode: '135790',
          challengeId: `ch_net_${net.verifiedCarrier}_${crypto.randomBytes(3).toString('hex')}`,
          verifiedCarrier: net.verifiedCarrier,
          carrierAttributionSource: 'MNP_VERIFIED',
        });
        assert.strictEqual(res.success, true);
        assert.strictEqual(res.carrier, net.verifiedCarrier);
        assert.strictEqual(res.carrierAttributionSource, 'MNP_VERIFIED');
      }

      const snapshot = smsTrackingService.getMetricsSnapshot();
      assert.strictEqual(snapshot.carriers.UNKNOWN.acceptedCount, 1);
      assert.strictEqual(snapshot.carriers.YEMEN_MOBILE.acceptedCount, 2);
      assert.strictEqual(snapshot.carriers.SABAFON.acceptedCount, 1);
      assert.strictEqual(snapshot.carriers.YOU.acceptedCount, 1);
      assert.strictEqual(snapshot.carriers.Y_TELECOM.acceptedCount, 1);
      assert.strictEqual(snapshot.providers.ALAWAEL.acceptedCount, 6);
      assert.strictEqual(snapshot.providers.ALAWAEL.acceptanceRatePct, 100);
      assert(snapshot.counters.totalCostUsd > 0);
    });

    // -------------------------------------------------------------------------
    // 10. HTTP Route Integration Test (Auth OTP + Twilio/Alawael Webhook Routes)
    // -------------------------------------------------------------------------
    console.log('\n--- 10. Express HTTP Integration Test (OTP Send/Verify & Webhook Signature Routes) ---');
    await testCase('HTTP /auth/otp/send, /auth/otp/verify, and signed /notifications/webhooks/sms/* routes work end-to-end', async () => {
      resetEnv({
        OTP_TEST_STATIC_CODE: '864209',
        OTP_RATE_LIMIT_PHONE_MAX: '5',
        OTP_RATE_LIMIT_IP_MAX: '20',
      });

      const alawael = new AlawaelSmsProvider({
        fetchFn: (async () =>
          mockJsonResponse(200, { status: 'accepted', data: { messageId: 'alw_http_int_1' } })) as any,
      });
      const twilio = new TwilioSmsProvider();
      smsFailoverService.setFactory(new SmsProviderFactory({ ALAWAEL: alawael, TWILIO: twilio }));

      const app = express();
      app.use(express.json({
        verify: (req: any, _res, buf) => {
          req.rawBody = buf;
        },
      }));
      app.use(express.urlencoded({ extended: false }));
      app.use('/api/v1/auth', authRoutes);
      app.use('/api/v1/notifications', notificationRoutes);
      app.use(errorHandler);

      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address() as any;
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      try {
        const targetPhone = '+967739876543';
        await redis.del(`otp:verification:${targetPhone}`);
        await redis.del(`otp_cooldown:verification:${targetPhone}`);

        const sendRes = await fetch(`${baseUrl}/api/v1/auth/otp/send`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: targetPhone, type: 'verification' }),
        });
        const sendJson: any = await sendRes.json();
        assert.strictEqual(sendRes.status, 200);
        assert.strictEqual(sendJson.success, true);
        assert.strictEqual(sendJson.data.sent, true);
        assert.strictEqual(sendJson.data.expiresInSeconds, 300);

        const verifyRes = await fetch(`${baseUrl}/api/v1/auth/otp/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: targetPhone, code: '864209', type: 'verification' }),
        });
        const verifyJson: any = await verifyRes.json();
        assert.strictEqual(verifyRes.status, 200);
        assert.strictEqual(verifyJson.data.verified, true);

        // Twilio webhook HTTP rejection on forged signature
        const twParams = {
          MessageSid: 'SM_HTTP_01',
          MessageStatus: 'delivered',
          AccountSid: 'AC00000000000000000000000000000000',
        };
        const badTwRes = await fetch(`${baseUrl}/api/v1/notifications/webhooks/sms/twilio`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Twilio-Signature': 'forged_sig',
          },
          body: new URLSearchParams(twParams).toString(),
        });
        assert.strictEqual(badTwRes.status, 403);

        // Twilio webhook HTTP acceptance on valid signature
        const expectedTwUrl = `http://127.0.0.1:${addr.port}/api/v1/notifications/webhooks/sms/twilio`;
        const validTwSig = twilio.computeWebhookSignature(
          expectedTwUrl,
          twParams,
          'test_twilio_auth_token_value'
        );
        const goodTwRes = await fetch(`${baseUrl}/api/v1/notifications/webhooks/sms/twilio`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Twilio-Signature': validTwSig,
          },
          body: new URLSearchParams(twParams).toString(),
        });
        assert.strictEqual(goodTwRes.status, 200);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    console.log('\n==================================================================');
    console.log(`ALL ${passed} SMS & OTP FAILOVER TEST CASES PASSED SUCCESSFULLY!`);
    console.log('==================================================================\n');
    process.exit(0);
  } catch (err) {
    console.error('\nTEST SUITE FAILED:', err);
    process.exit(1);
  }
}

runSmsFailoverSuite();

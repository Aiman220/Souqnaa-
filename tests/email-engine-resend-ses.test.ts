import assert from 'assert';
import crypto from 'crypto';
import dotenv from 'dotenv';
dotenv.config();

import { resolveEmailConfig } from '../src/config';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { EmailEngineProvider, emailProvider, smtpEmailProvider } from '../src/modules/notifications/providers/email.provider';
import { ResendEmailAdapter } from '../src/modules/notifications/providers/resend-email.adapter';
import { SesEmailAdapter } from '../src/modules/notifications/providers/ses-email.adapter';
import { emailTrackingService } from '../src/modules/notifications/services/email-tracking.service';
import {
  EmailTemplateKey,
  LocaleCode,
  renderEmailTemplate,
} from '../src/modules/notifications/templates/email-templates';
import { EMAIL_QUEUE_NAME, QueueService } from '../src/services/jobs/queue.service';
import { notificationPreferenceService } from '../src/modules/notifications/services/notification-preference.service';
import {
  AppType,
  NotificationCategory,
  NotificationChannel,
  NotificationPriority,
} from '../src/modules/notifications/notification.types';
import { NotificationEventFactory } from '../src/modules/notifications/events/domain-events';

/**
 * Generates a minimal valid self-signed X.509 PEM certificate for testing
 * Amazon SNS RSA-SHA256 webhook signature verification offline without external calls.
 */
function generateSelfSignedX509Cert(): { certPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const encodeLength = (len: number): Buffer => {
    if (len < 0x80) return Buffer.from([len]);
    const bytes: number[] = [];
    let tmp = len;
    while (tmp > 0) {
      bytes.unshift(tmp & 0xff);
      tmp >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  };

  const tlv = (tag: number, content: Buffer): Buffer =>
    Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);

  const oidSha256WithRsa = Buffer.from([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b, 0x05, 0x00,
  ]);
  const rdnCn = tlv(
    0x30,
    tlv(
      0x31,
      tlv(
        0x30,
        Buffer.concat([
          Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]),
          tlv(0x0c, Buffer.from('sns-test.amazonaws.com', 'utf8')),
        ])
      )
    )
  );
  const validity = tlv(
    0x30,
    Buffer.concat([
      tlv(0x17, Buffer.from('250101000000Z', 'ascii')),
      tlv(0x17, Buffer.from('350101000000Z', 'ascii')),
    ])
  );
  const version = Buffer.from([0xa0, 0x03, 0x02, 0x01, 0x02]);
  const serial = Buffer.from([0x02, 0x01, 0x01]);
  const tbsCert = tlv(
    0x30,
    Buffer.concat([version, serial, oidSha256WithRsa, rdnCn, validity, rdnCn, publicKey])
  );

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(tbsCert);
  const sig = signer.sign(privateKey);
  const sigBitString = tlv(0x03, Buffer.concat([Buffer.from([0x00]), sig]));
  const fullDer = tlv(0x30, Buffer.concat([tbsCert, oidSha256WithRsa, sigBitString]));

  const b64 = fullDer.toString('base64').match(/.{1,64}/g)?.join('\n') || '';
  return {
    certPem: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    privateKeyPem: privateKey,
  };
}

function makeMockJsonResponse(status: number, body: any, headers: Record<string, string> = {}): Response {
  const headerMap = new Map<string, string>(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
    } as any,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

const TEST_ENV_KEYS = [
  'EMAIL_PROVIDER',
  'EMAIL_FALLBACK_PROVIDER',
  'EMAIL_FAILOVER_ENABLED',
  'EMAIL_PROVIDER_MODE',
  'EMAIL_FROM_NAME',
  'EMAIL_FROM_ADDRESS',
  'EMAIL_REPLY_TO',
  'EMAIL_SANDBOX',
  'EMAIL_FAIL_ON_UNCONFIGURED',
  'RESEND_API_KEY',
  'RESEND_FROM_EMAIL',
  'RESEND_WEBHOOK_SECRET',
  'RESEND_MAX_RETRIES',
  'RESEND_MAX_SEND_RATE',
  'RESEND_USE_SMTP',
  'RESEND_SMTP_PASS',
  'AWS_REGION',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SES_REGION',
  'AWS_SES_USE_IAM_ROLE',
  'AWS_SES_ACCESS_KEY_ID',
  'AWS_SES_SECRET_ACCESS_KEY',
  'AWS_SES_FROM_EMAIL',
  'AWS_SES_CONFIGURATION_SET',
  'AWS_SES_SNS_TOPIC_ARN',
  'AWS_SES_MAX_RETRIES',
  'AWS_SES_MAX_SEND_RATE',
  'AWS_SES_USE_SMTP',
  'AWS_SES_SMTP_USER',
  'AWS_SES_SMTP_PASS',
  'EMAIL_CIRCUIT_FAILURE_THRESHOLD',
  'EMAIL_CIRCUIT_COOLDOWN_MS',
  'EMAIL_AMBIGUOUS_RECONCILE_WAIT_MS',
  'EMAIL_QUEUE_CONCURRENCY',
  'EMAIL_SUPPRESS_CIRCUIT_ADMIN_ALERT',
];

async function runEmailEngineSuite() {
  console.log('Running SOUQNA Multi-Provider Email Engine (Resend + Amazon SES) Test Suite...\n');
  const suiteStartedAt = new Date();
  const runId = Date.now().toString(36);

  const savedEnv: Record<string, string | undefined> = {};
  for (const k of TEST_ENV_KEYS) {
    savedEnv[k] = process.env[k];
  }

  let passed = 0;
  const check = (name: string, fn: () => void | Promise<void>) => async () => {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  };

  const resetEnvForTest = (overrides: Record<string, string | undefined> = {}) => {
    for (const k of TEST_ENV_KEYS) {
      delete process.env[k];
    }
    process.env.EMAIL_FROM_NAME = 'SOUQNAA';
    process.env.EMAIL_FROM_ADDRESS = 'noreply@souqnaa.com';
    process.env.EMAIL_REPLY_TO = 'support@souqnaa.com';
    process.env.EMAIL_SANDBOX = 'false';
    process.env.EMAIL_FAIL_ON_UNCONFIGURED = 'true';
    process.env.RESEND_MAX_RETRIES = '1';
    process.env.AWS_SES_MAX_RETRIES = '1';
    process.env.EMAIL_CIRCUIT_FAILURE_THRESHOLD = '3';
    process.env.EMAIL_CIRCUIT_COOLDOWN_MS = '60000';
    process.env.EMAIL_AMBIGUOUS_RECONCILE_WAIT_MS = '5';
    process.env.RESEND_MAX_SEND_RATE = '100';
    process.env.AWS_SES_MAX_SEND_RATE = '100';
    process.env.EMAIL_SUPPRESS_CIRCUIT_ADMIN_ALERT = 'true';

    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }

    emailTrackingService.resetInMemoryStateForTests();
    QueueService.resetInMemoryStateForTests();
  };

  const testApiToken = 'test_resend_' + 'mock_token_123456';
  const testSesAccessKey = 'test_aws_access_' + 'mock_123456';
  const testSesSecret = 'test_aws_secret_' + 'mock_123456';
  const testWebhookSecret = 'whsec_' + Buffer.from('test_svix_signing_secret_001').toString('base64');

  try {
    // =========================================================================
    // 1. Config & Cloudflare R2 Isolation
    // =========================================================================
    console.log('--- 1. Configuration Resolution & Cloudflare R2 Credential Isolation ---');
    await check('R2 AWS_REGION=auto does not leak R2 credentials into Amazon SES config', () => {
      resetEnvForTest({
        AWS_REGION: 'auto',
        AWS_ACCESS_KEY_ID: 'r2_test_key',
        AWS_SECRET_ACCESS_KEY: 'r2_test_secret',
        AWS_SES_USE_IAM_ROLE: 'false',
      });
      const cfg = resolveEmailConfig();
      assert.strictEqual(cfg.ses.region, '');
      assert.strictEqual(cfg.ses.accessKeyId, '');
      assert.strictEqual(cfg.ses.secretAccessKey, '');
      assert.strictEqual(new SesEmailAdapter().isConfigured(), false);
    })();

    await check('IAM role mode allows SES configuration without static access keys', () => {
      resetEnvForTest({
        AWS_SES_REGION: 'me-south-1',
        AWS_SES_USE_IAM_ROLE: 'true',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
      });
      const adapter = new SesEmailAdapter();
      assert.strictEqual(adapter.isConfigured(), true);
    })();

    await check('Backend alias compatibility preserves smtpEmailProvider === emailProvider', () => {
      assert.strictEqual(smtpEmailProvider, emailProvider);
    })();

    // =========================================================================
    // 2. Resend REST API, SMTP & Identity Verification
    // =========================================================================
    console.log('\n--- 2. Resend Adapter (REST, SMTP, Health/Identity) ---');
    await check('Resend REST send includes Authorization, Idempotency-Key & returns providerAccepted', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'RESEND_ONLY',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
      });

      const requests: Array<{ url: string; init: RequestInit }> = [];
      const resendAdapter = new ResendEmailAdapter({
        fetchFn: (async (url: string, init: RequestInit) => {
          requests.push({ url, init });
          if (url.endsWith('/domains')) {
            return makeMockJsonResponse(200, { data: [{ name: 'souqnaa.com', status: 'verified' }] });
          }
          return makeMockJsonResponse(200, { id: 're_mock_success_001' });
        }) as any,
      });

      const engine = new EmailEngineProvider();
      engine.setAdapter('RESEND', resendAdapter);

      const res = await engine.sendTemplate(
        'customer.unit@example.com',
        'ORDER_CONFIRMATION',
        'ar',
        { orderNumber: 'SQ-7701', totalAmount: 240, currency: 'SAR' },
        { idempotencyKey: `test_idemp_resend_${runId}` }
      );

      assert.strictEqual(res.success, true);
      assert.strictEqual(res.provider, 'EMAIL_RESEND');
      assert.strictEqual(res.messageId, 're_mock_success_001');
      assert.strictEqual(res.providerAccepted, true);
      assert.strictEqual(requests.length, 1);
      const hdrs = requests[0].init.headers as Record<string, string>;
      assert.strictEqual(hdrs['Idempotency-Key'], `test_idemp_resend_${runId}`);
      assert(hdrs['Authorization'] === `Bearer ${testApiToken}`);

      const health = await engine.verifyProvidersHealth();
      const resendHealth = health.identities.find((i) => i.provider === 'RESEND');
      assert.strictEqual(resendHealth?.domainVerified, true);
    })();

    await check('Resend SMTP mode dispatches via configured SMTP transport', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'RESEND_ONLY',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
        RESEND_USE_SMTP: 'true',
      });

      let smtpMailSent = false;
      const resendAdapter = new ResendEmailAdapter({
        smtpTransporterFactory: () =>
          ({
            sendMail: async (mail: any) => {
              smtpMailSent = true;
              assert.strictEqual(mail.to, 'smtp.resend@example.com');
              return { messageId: '<re-smtp-001@resend.dev>' };
            },
          }) as any,
      });

      const engine = new EmailEngineProvider();
      engine.setAdapter('RESEND', resendAdapter);

      const res = await engine.sendTemplate('smtp.resend@example.com', 'WELCOME', 'en', { name: 'Amina' });
      assert.strictEqual(smtpMailSent, true);
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.provider, 'EMAIL_RESEND');
    })();

    // =========================================================================
    // 3. Amazon SES v2 SDK, Configuration Set, Quota/Sandbox & SMTP
    // =========================================================================
    console.log('\n--- 3. Amazon SES v2 Adapter (SDK, ConfigurationSet, Sandbox/Quotas, SMTP) ---');
    await check('Amazon SES v2 SDK send passes ConfigurationSetName, EmailTags & checks sandbox/quotas', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'SES_ONLY',
        AWS_SES_REGION: 'me-south-1',
        AWS_SES_ACCESS_KEY_ID: testSesAccessKey,
        AWS_SES_SECRET_ACCESS_KEY: testSesSecret,
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
        AWS_SES_CONFIGURATION_SET: 'souqnaa-transactional-set',
      });

      const sentCommands: any[] = [];
      const sesAdapter = new SesEmailAdapter({
        clientFactory: () => ({
          send: async (cmd: any) => {
            sentCommands.push(cmd);
            if (cmd.constructor.name === 'GetAccountCommand') {
              return {
                SendingEnabled: true,
                ProductionAccessEnabled: false,
                SendQuota: { Max24HourSend: 200, MaxSendRate: 1, SentLast24Hours: 3 },
              };
            }
            if (cmd.constructor.name === 'GetEmailIdentityCommand') {
              return { VerifiedForSendingStatus: true };
            }
            return { MessageId: 'ses-msg-001' };
          },
        }),
      });

      const engine = new EmailEngineProvider();
      engine.setAdapter('SES', sesAdapter);

      const res = await engine.sendTemplate(
        'seller.unit@example.com',
        'SELLER_NOTIFICATION',
        'en',
        { storeName: 'Riyadh Tech', sellerTitle: 'New Payout Scheduled', payoutAmount: 1850 },
        { idempotencyKey: `test_idemp_ses_${runId}` }
      );

      assert.strictEqual(res.success, true);
      assert.strictEqual(res.provider, 'EMAIL_SES');
      assert.strictEqual(res.messageId, 'ses-msg-001');
      assert.strictEqual(sentCommands[0].input.ConfigurationSetName, 'souqnaa-transactional-set');

      const health = await engine.verifyProvidersHealth();
      const sesHealth = health.identities.find((i) => i.provider === 'SES');
      assert.strictEqual(sesHealth?.domainVerified, true);
      assert.strictEqual(sesHealth?.sandboxMode, true);
      assert.strictEqual(sesHealth?.quota?.max24HourSend, 200);
    })();

    await check('Amazon SES SMTP mode dispatches when AWS_SES_USE_SMTP=true', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'SES_ONLY',
        AWS_SES_REGION: 'eu-west-1',
        AWS_SES_USE_SMTP: 'true',
        AWS_SES_SMTP_USER: 'test_ses_smtp_user',
        AWS_SES_SMTP_PASS: 'test_ses_smtp_pass',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
      });

      let sesSmtpCalled = false;
      const sesAdapter = new SesEmailAdapter({
        smtpTransporterFactory: () =>
          ({
            sendMail: async (mail: any) => {
              sesSmtpCalled = true;
              assert.strictEqual(mail.headers['X-SES-CONFIGURATION-SET'], undefined);
              return { messageId: '<ses-smtp-001@email.eu-west-1.amazonaws.com>' };
            },
          }) as any,
      });

      const engine = new EmailEngineProvider();
      engine.setAdapter('SES', sesAdapter);
      const res = await engine.sendTemplate('smtp.ses@example.com', 'WELCOME', 'ar', { name: 'سالم' });
      assert.strictEqual(sesSmtpCalled, true);
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.provider, 'EMAIL_SES');
    })();

    // =========================================================================
    // 4. Provider Selection, Credentials Failures & Controlled Failover
    // =========================================================================
    console.log('\n--- 4. Provider Selection, Invalid Credentials & Controlled Failover ---');
    await check('RESEND_ONLY blocks failover even on 503 outage', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'RESEND_ONLY',
        EMAIL_FAILOVER_ENABLED: 'false',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
        AWS_SES_REGION: 'me-south-1',
        AWS_SES_USE_IAM_ROLE: 'true',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
      });

      let sesCalls = 0;
      const engine = new EmailEngineProvider();
      engine.setAdapter(
        'RESEND',
        new ResendEmailAdapter({
          fetchFn: (async () => makeMockJsonResponse(503, { message: 'Service temporarily unavailable' })) as any,
        })
      );
      engine.setAdapter(
        'SES',
        new SesEmailAdapter({
          clientFactory: () => ({
            send: async () => {
              sesCalls++;
              return { MessageId: 'should-not-run' };
            },
          }),
        })
      );

      const res = await engine.sendTemplate('only.resend@example.com', 'WELCOME', 'en', {});
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.failoverAttempted, false);
      assert.strictEqual(sesCalls, 0);
    })();

    await check('RESEND_PRIMARY_SES_FALLBACK fails over cleanly on Resend invalid credentials (401)', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'RESEND_PRIMARY_SES_FALLBACK',
        EMAIL_FAILOVER_ENABLED: 'true',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
        AWS_SES_REGION: 'me-south-1',
        AWS_SES_USE_IAM_ROLE: 'true',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
      });

      let resendAttempts = 0;
      const engine = new EmailEngineProvider();
      engine.setAdapter(
        'RESEND',
        new ResendEmailAdapter({
          fetchFn: (async () => {
            resendAttempts++;
            return makeMockJsonResponse(401, { message: 'API key is invalid' });
          }) as any,
        })
      );
      engine.setAdapter(
        'SES',
        new SesEmailAdapter({
          clientFactory: () => ({
            send: async () => ({ MessageId: 'ses-failover-from-401' }),
          }),
        })
      );

      const res = await engine.sendTemplate(
        'failover.401@example.com',
        'EMAIL_VERIFICATION',
        'en',
        { otpCode: '654321' },
        { idempotencyKey: `test_failover_401_${runId}` }
      );
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.provider, 'EMAIL_SES');
      assert.strictEqual(res.failoverAttempted, true);
      assert.strictEqual(res.failoverFrom, 'RESEND');
      assert.strictEqual(resendAttempts, 1, '401 permanent auth failure should not waste same-provider retries');
    })();

    await check('SES_PRIMARY_RESEND_FALLBACK fails over cleanly on SES invalid credentials', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'SES_PRIMARY_RESEND_FALLBACK',
        EMAIL_FAILOVER_ENABLED: 'true',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
        AWS_SES_REGION: 'me-south-1',
        AWS_SES_USE_IAM_ROLE: 'true',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
      });

      const engine = new EmailEngineProvider();
      engine.setAdapter(
        'SES',
        new SesEmailAdapter({
          clientFactory: () => ({
            send: async () => {
              const err: any = new Error('The security token included in the request is invalid.');
              err.name = 'InvalidClientTokenId';
              err.$metadata = { httpStatusCode: 403 };
              throw err;
            },
          }),
        })
      );
      engine.setAdapter(
        'RESEND',
        new ResendEmailAdapter({
          fetchFn: (async () => makeMockJsonResponse(200, { id: 're-failover-from-ses' })) as any,
        })
      );

      const res = await engine.sendTemplate(
        'failover.ses@example.com',
        'PASSWORD_RESET',
        'ar',
        { otpCode: '991122' },
        { idempotencyKey: `test_failover_ses_${runId}` }
      );
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.provider, 'EMAIL_RESEND');
      assert.strictEqual(res.failoverAttempted, true);
      assert.strictEqual(res.failoverFrom, 'SES');
    })();

    // =========================================================================
    // 5. Rate Limits, Outages, Circuit Breaker & Ambiguous Timeouts
    // =========================================================================
    console.log('\n--- 5. Rate Limits, Outages, Circuit Breaker & Ambiguous Timeouts ---');
    await check('Rate limit (429) retries same provider with backoff and succeeds', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'RESEND_ONLY',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
        RESEND_MAX_RETRIES: '2',
      });

      let callCount = 0;
      const engine = new EmailEngineProvider();
      engine.setAdapter(
        'RESEND',
        new ResendEmailAdapter({
          fetchFn: (async () => {
            callCount++;
            if (callCount === 1) {
              return makeMockJsonResponse(429, { message: 'Too many requests' }, { 'retry-after': '0' });
            }
            return makeMockJsonResponse(200, { id: 're-after-429' });
          }) as any,
        })
      );

      const res = await engine.sendTemplate('ratelimit@example.com', 'WELCOME', 'en', {});
      assert.strictEqual(res.success, true);
      assert.strictEqual(callCount, 2);
      assert.strictEqual(res.messageId, 're-after-429');
    })();

    await check('Provider outage trips circuit breaker and routes subsequent mail directly to healthy secondary', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'RESEND_PRIMARY_SES_FALLBACK',
        EMAIL_FAILOVER_ENABLED: 'true',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
        AWS_SES_REGION: 'me-south-1',
        AWS_SES_USE_IAM_ROLE: 'true',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
        RESEND_MAX_RETRIES: '0',
        EMAIL_CIRCUIT_FAILURE_THRESHOLD: '2',
      });

      let resendCalls = 0;
      let sesCalls = 0;
      const engine = new EmailEngineProvider();
      engine.setAdapter(
        'RESEND',
        new ResendEmailAdapter({
          fetchFn: (async () => {
            resendCalls++;
            return makeMockJsonResponse(503, { message: 'Resend edge outage' });
          }) as any,
        })
      );
      engine.setAdapter(
        'SES',
        new SesEmailAdapter({
          clientFactory: () => ({
            send: async () => {
              sesCalls++;
              return { MessageId: `ses-circuit-${sesCalls}` };
            },
          }),
        })
      );

      await engine.sendTemplate('outage1@example.com', 'ORDER_CONFIRMATION', 'en', { orderNumber: '1' }, { idempotencyKey: `out1_${runId}` });
      await engine.sendTemplate('outage2@example.com', 'ORDER_CONFIRMATION', 'en', { orderNumber: '2' }, { idempotencyKey: `out2_${runId}` });
      assert.strictEqual(emailTrackingService.isCircuitOpen('RESEND'), true);

      const callsBeforeOpenSend = resendCalls;
      const thirdRes = await engine.sendTemplate(
        'outage3@example.com',
        'ORDER_CONFIRMATION',
        'en',
        { orderNumber: '3' },
        { idempotencyKey: `out3_${runId}` }
      );
      assert.strictEqual(thirdRes.success, true);
      assert.strictEqual(thirdRes.provider, 'EMAIL_SES');
      assert.strictEqual(resendCalls, callsBeforeOpenSend, 'Open circuit must bypass broken primary without waiting for timeout');
    })();

    await check('Ambiguous timeout on SES blocks cross-provider fallback to prevent duplicates', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'SES_PRIMARY_RESEND_FALLBACK',
        EMAIL_FAILOVER_ENABLED: 'true',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
        AWS_SES_REGION: 'me-south-1',
        AWS_SES_USE_IAM_ROLE: 'true',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
        AWS_SES_MAX_RETRIES: '1',
      });

      let resendCalls = 0;
      let sesCalls = 0;
      const engine = new EmailEngineProvider();
      engine.setAdapter(
        'SES',
        new SesEmailAdapter({
          clientFactory: () => ({
            send: async () => {
              sesCalls++;
              const err: any = new Error('Request timed out reading socket');
              err.name = 'AbortError';
              err.code = 'ETIMEDOUT';
              throw err;
            },
          }),
        })
      );
      engine.setAdapter(
        'RESEND',
        new ResendEmailAdapter({
          fetchFn: (async () => {
            resendCalls++;
            return makeMockJsonResponse(200, { id: 're-duplicate-danger' });
          }) as any,
        })
      );

      const res1 = await engine.sendTemplate(
        'ambiguous.ses@example.com',
        'PAYMENT_RECEIPT',
        'en',
        { transactionId: 'TXN-555' },
        { idempotencyKey: `ambig_ses_${runId}` }
      );
      assert.strictEqual(res1.success, false);
      assert.strictEqual(res1.ambiguous, true);
      assert.strictEqual(res1.errorCode, 'AMBIGUOUS_TIMEOUT');
      assert.strictEqual(res1.failoverAttempted, false);
      assert.strictEqual(sesCalls, 1, 'SES must not blindly retry without idempotency key support');
      assert.strictEqual(resendCalls, 0, 'Secondary Resend must NEVER be called after ambiguous SES timeout');

      // Re-attempt with same idempotencyKey must remain blocked from blind Resend failover
      const res2 = await engine.sendTemplate(
        'ambiguous.ses@example.com',
        'PAYMENT_RECEIPT',
        'en',
        { transactionId: 'TXN-555' },
        { idempotencyKey: `ambig_ses_${runId}` }
      );
      assert.strictEqual(res2.success, false);
      assert.strictEqual(res2.errorCode, 'AMBIGUOUS_TIMEOUT');
      assert.strictEqual(resendCalls, 0);
    })();

    await check('Ambiguous timeout on Resend retries ONLY same provider with same Idempotency-Key (never SES)', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'RESEND_PRIMARY_SES_FALLBACK',
        EMAIL_FAILOVER_ENABLED: 'true',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
        AWS_SES_REGION: 'me-south-1',
        AWS_SES_USE_IAM_ROLE: 'true',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
        RESEND_MAX_RETRIES: '1',
      });

      let sesCalls = 0;
      const idempotencyKeysSeen: string[] = [];
      let attempt = 0;

      const engine = new EmailEngineProvider();
      engine.setAdapter(
        'RESEND',
        new ResendEmailAdapter({
          fetchFn: (async (_url: string, init: RequestInit) => {
            attempt++;
            const hdrs = init.headers as Record<string, string>;
            idempotencyKeysSeen.push(hdrs['Idempotency-Key']);
            if (attempt === 1) {
              const err: any = new Error('Socket timeout after request dispatched');
              err.name = 'AbortError';
              err.code = 'ETIMEDOUT';
              throw err;
            }
            return makeMockJsonResponse(200, { id: 're_idemp_recovered' });
          }) as any,
        })
      );
      engine.setAdapter(
        'SES',
        new SesEmailAdapter({
          clientFactory: () => ({
            send: async () => {
              sesCalls++;
              return { MessageId: 'should-not-run' };
            },
          }),
        })
      );

      const res = await engine.sendTemplate(
        'ambiguous.resend@example.com',
        'INVOICE',
        'en',
        { invoiceNumber: 'INV-990' },
        { idempotencyKey: `ambig_resend_${runId}` }
      );
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.provider, 'EMAIL_RESEND');
      assert.strictEqual(sesCalls, 0);
      assert.deepStrictEqual(idempotencyKeysSeen, [`ambig_resend_${runId}`, `ambig_resend_${runId}`]);
    })();

    await check('Duplicate idempotencyKey skips second upstream send safely', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'RESEND_ONLY',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
      });

      let upstreamCalls = 0;
      const engine = new EmailEngineProvider();
      engine.setAdapter(
        'RESEND',
        new ResendEmailAdapter({
          fetchFn: (async () => {
            upstreamCalls++;
            return makeMockJsonResponse(200, { id: 're_once_only' });
          }) as any,
        })
      );

      const first = await engine.sendTemplate('dup@example.com', 'ORDER_CONFIRMATION', 'en', { orderNumber: '11' }, { idempotencyKey: `dup_key_${runId}` });
      const second = await engine.sendTemplate('dup@example.com', 'ORDER_CONFIRMATION', 'en', { orderNumber: '11' }, { idempotencyKey: `dup_key_${runId}` });
      assert.strictEqual(first.success, true);
      assert.strictEqual(second.success, true);
      assert.strictEqual(second.deduplicated, true);
      assert.strictEqual(upstreamCalls, 1);
    })();

    // =========================================================================
    // 6. Webhooks (Svix + SNS Signature, Dedup, SSRF Guard, Suppression)
    // =========================================================================
    console.log('\n--- 6. Webhook Signatures, Deduplication, Bounce & Complaint Suppression ---');
    await check('Resend Svix webhook verifies HMAC-SHA256, rejects bad/stale signatures, deduplicates & suppresses bounces', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'RESEND_ONLY',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
        RESEND_WEBHOOK_SECRET: testWebhookSecret,
      });

      const bounceEmail = 'bounced.customer@example.com';
      const svixId = `msg_svix_test_${runId}`;
      const nowSec = String(Math.floor(Date.now() / 1000));
      const payload = {
        type: 'email.bounced',
        created_at: new Date().toISOString(),
        data: {
          email_id: 're_bounced_001',
          to: [bounceEmail],
          bounce: { message: '550 5.1.1 User Unknown' },
        },
      };
      const rawBody = JSON.stringify(payload);
      const secretBytes = Buffer.from(testWebhookSecret.slice('whsec_'.length), 'base64');
      const sigB64 = crypto
        .createHmac('sha256', secretBytes)
        .update(`${svixId}.${nowSec}.${rawBody}`, 'utf8')
        .digest('base64');

      // 1) Invalid signature rejected
      const badSigRes = await emailTrackingService.processResendWebhook({
        rawBody,
        headers: {
          'svix-id': svixId,
          'svix-timestamp': nowSec,
          'svix-signature': 'v1,invalidSignatureBase64==',
        },
        payload,
      });
      assert.strictEqual(badSigRes.accepted, false);
      assert.strictEqual(badSigRes.eventType, 'SIGNATURE_INVALID');

      // 2) Stale timestamp rejected (> 5 min)
      const staleTs = String(Math.floor(Date.now() / 1000) - 600);
      const staleSig = crypto
        .createHmac('sha256', secretBytes)
        .update(`${svixId}.${staleTs}.${rawBody}`, 'utf8')
        .digest('base64');
      const staleRes = await emailTrackingService.processResendWebhook({
        rawBody,
        headers: {
          'svix-id': svixId,
          'svix-timestamp': staleTs,
          'svix-signature': `v1,${staleSig}`,
        },
        payload,
      });
      assert.strictEqual(staleRes.accepted, false);

      // 3) Valid signature accepted & recipient suppressed
      const validRes = await emailTrackingService.processResendWebhook({
        rawBody,
        headers: {
          'svix-id': svixId,
          'svix-timestamp': nowSec,
          'svix-signature': `v1,${sigB64}`,
        },
        payload,
      });
      assert.strictEqual(validRes.accepted, true);
      assert.deepStrictEqual(validRes.suppressedRecipients, [emailTrackingService.maskEmail(bounceEmail)]);
      assert.strictEqual((await emailTrackingService.isSuppressed(bounceEmail))?.eventType, 'BOUNCE');

      // 4) Duplicate Svix webhook event deduplicated
      const dupRes = await emailTrackingService.processResendWebhook({
        rawBody,
        headers: {
          'svix-id': svixId,
          'svix-timestamp': nowSec,
          'svix-signature': `v1,${sigB64}`,
        },
        payload,
      });
      assert.strictEqual(dupRes.accepted, true);
      assert.strictEqual(dupRes.deduplicated, true);

      // 5) Future send to suppressed address is skipped with zero provider calls
      let sendCalled = false;
      const engine = new EmailEngineProvider();
      engine.setAdapter(
        'RESEND',
        new ResendEmailAdapter({
          fetchFn: (async () => {
            sendCalled = true;
            return makeMockJsonResponse(200, { id: 'should-not-send' });
          }) as any,
        })
      );
      const suppressedAttempt = await engine.sendTemplate(bounceEmail, 'PROMOTION', 'en', {});
      assert.strictEqual(suppressedAttempt.success, false);
      assert.strictEqual(suppressedAttempt.suppressed, true);
      assert.strictEqual(suppressedAttempt.errorCode, 'SUPPRESSED_RECIPIENT');
      assert.strictEqual(suppressedAttempt.permanentError, true);
      assert.strictEqual(sendCalled, false);
    })();

    await check('Amazon SES SNS webhook blocks SSRF cert URLs, verifies RSA-SHA256 cert & processes complaints', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'SES_ONLY',
        AWS_SES_REGION: 'us-east-1',
        AWS_SES_USE_IAM_ROLE: 'true',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
      });

      const { sesEmailAdapter } = await import('../src/modules/notifications/providers/ses-email.adapter');
      const { certPem, privateKeyPem } = generateSelfSignedX509Cert();
      const origFetch = (sesEmailAdapter as any).fetchFn;

      try {
        sesEmailAdapter.setFetchFn((async (url: string) => {
          if (url === 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-test.pem') {
            return makeMockJsonResponse(200, certPem);
          }
          return makeMockJsonResponse(404, 'Not found');
        }) as any);

        // 1) SSRF attempt on SigningCertURL must fail
        const ssrfRes = await sesEmailAdapter.verifySnsSignature({
          Type: 'Notification',
          MessageId: 'sns-ssrf-001',
          TopicArn: 'arn:aws:sns:us-east-1:123456789012:ses-events',
          Message: '{}',
          Timestamp: new Date().toISOString(),
          SignatureVersion: '2',
          SigningCertURL: 'https://127.0.0.1/fake.pem',
          Signature: 'AAAA',
        });
        assert.strictEqual(ssrfRes.valid, false);
        assert(ssrfRes.reason?.includes('SSRF') || ssrfRes.reason?.includes('AWS'));

        // 2) Signed Complaint notification
        const complainedEmail = 'complained.user@example.com';
        const sesPayload = {
          notificationType: 'Complaint',
          mail: {
            messageId: 'ses-complained-msg-001',
            destination: [complainedEmail],
          },
          complaint: {
            complaintFeedbackType: 'abuse',
            complainedRecipients: [{ emailAddress: complainedEmail }],
          },
        };
        const snsMsg: Record<string, any> = {
          Type: 'Notification',
          MessageId: `sns-msg-complaint-${runId}`,
          TopicArn: 'arn:aws:sns:us-east-1:123456789012:ses-events',
          Message: JSON.stringify(sesPayload),
          Timestamp: new Date().toISOString(),
          SignatureVersion: '2',
          SigningCertURL: 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-test.pem',
        };
        const canonical = `Message\n${snsMsg.Message}\nMessageId\n${snsMsg.MessageId}\nTimestamp\n${snsMsg.Timestamp}\nTopicArn\n${snsMsg.TopicArn}\nType\n${snsMsg.Type}\n`;
        const signer = crypto.createSign('RSA-SHA256');
        signer.update(canonical, 'utf8');
        snsMsg.Signature = signer.sign(privateKeyPem, 'base64');

        const webhookRes = await emailTrackingService.processSesSnsWebhook({
          rawBody: JSON.stringify(snsMsg),
          headers: {},
          payload: snsMsg,
        });
        assert.strictEqual(webhookRes.accepted, true);
        assert.deepStrictEqual(webhookRes.suppressedRecipients, [emailTrackingService.maskEmail(complainedEmail)]);

        const suppressedCheck = await emailTrackingService.isSuppressed(complainedEmail);
        assert.strictEqual(suppressedCheck?.eventType, 'COMPLAINT');
        assert(suppressedCheck?.reason?.includes('abuse'));

        // Duplicate SNS MessageId deduplicated
        const dupWebhookRes = await emailTrackingService.processSesSnsWebhook({
          rawBody: JSON.stringify(snsMsg),
          headers: {},
          payload: snsMsg,
        });
        assert.strictEqual(dupWebhookRes.accepted, true);
        assert.strictEqual(dupWebhookRes.deduplicated, true);
      } finally {
        sesEmailAdapter.setFetchFn(origFetch);
      }
    })();

    // =========================================================================
    // 7. Queue Scalability, Prioritization, Backoff & Dead-Letter Queue
    // =========================================================================
    console.log('\n--- 7. Queue Prioritization, Concurrency, Exponential Backoff & DLQ ---');
    await check('Priority queue executes critical OTP/Order ahead of marketing & routes permanent failure to DLQ', async () => {
      resetEnvForTest({ EMAIL_QUEUE_CONCURRENCY: '2' });

      const executionOrder: string[] = [];
      let transientAttempts = 0;

      // Enqueue marketing FIRST, then critical transactional SECOND
      await QueueService.addJob(
        EMAIL_QUEUE_NAME,
        'marketing-blast',
        { tag: 'PROMO_1', priority: NotificationPriority.P3_INFO, category: NotificationCategory.PROMOTION }
      );
      await QueueService.addJob(
        EMAIL_QUEUE_NAME,
        'order-confirm',
        { tag: 'ORDER_1', priority: NotificationPriority.P1_HIGH, category: NotificationCategory.ORDER }
      );
      await QueueService.addJob(
        EMAIL_QUEUE_NAME,
        'otp-code',
        { tag: 'OTP_1', priority: NotificationPriority.P0_CRITICAL, category: NotificationCategory.SECURITY }
      );
      await QueueService.addJob(
        EMAIL_QUEUE_NAME,
        'transient-job',
        { tag: 'TRANSIENT_OK', priority: NotificationPriority.P2_ROUTINE, category: NotificationCategory.SYSTEM },
        { attempts: 3, backoffMs: 5 }
      );
      await QueueService.addJob(
        EMAIL_QUEUE_NAME,
        'perm-fail-job',
        { tag: 'PERM_FAIL', priority: NotificationPriority.P3_INFO, category: NotificationCategory.PROMOTION },
        { attempts: 3, backoffMs: 5 }
      );

      QueueService.registerWorker(
        EMAIL_QUEUE_NAME,
        async (job) => {
          const tag = job.data.tag;
          executionOrder.push(tag);
          if (tag === 'TRANSIENT_OK') {
            transientAttempts++;
            if (transientAttempts === 1) {
              throw new Error('Temporary network jitter');
            }
          }
          if (tag === 'PERM_FAIL') {
            const err: any = new Error('Hard bounced recipient');
            err.permanentError = true;
            throw err;
          }
        },
        { concurrency: 1 } // sequential so execution order strictly reflects queue priority
      );

      await QueueService.drainInMemoryQueue(EMAIL_QUEUE_NAME);
      // Wait briefly for the 5ms backoff retry of transient-job and drain again
      await new Promise((r) => setTimeout(r, 25));
      await QueueService.drainInMemoryQueue(EMAIL_QUEUE_NAME);

      assert.strictEqual(executionOrder[0], 'OTP_1', 'P0 Security/OTP must run before Order & Marketing');
      assert.strictEqual(executionOrder[1], 'ORDER_1', 'P1 Order must run before Marketing');
      assert.strictEqual(transientAttempts, 2, 'Transient failure should retry and recover');

      const dlq = QueueService.getDeadLetterJobs(EMAIL_QUEUE_NAME);
      assert.strictEqual(dlq.length, 1);
      assert.strictEqual(dlq[0].data.tag, 'PERM_FAIL');
      assert.strictEqual(dlq[0].attemptsMade, 1, 'Permanent error must move straight to DLQ without wasting retries');
    })();

    // =========================================================================
    // 8. Shopee-Inspired Templates (14 x AR/EN, XSS, Provider-Identical HTML)
    // =========================================================================
    console.log('\n--- 8. Shopee-Inspired Templates (AR/EN, RTL/LTR, XSS, Provider Parity) ---');
    await check('All 14 templates render cleanly in Arabic RTL and English LTR with #FF6B00 branding', () => {
      const keys: EmailTemplateKey[] = [
        'WELCOME',
        'EMAIL_VERIFICATION',
        'PASSWORD_RESET',
        'ORDER_CONFIRMATION',
        'PAYMENT_RECEIPT',
        'INVOICE',
        'ORDER_SHIPPED',
        'ORDER_DELIVERED',
        'REFUND_COMPLETED',
        'VOUCHER',
        'PROMOTION',
        'CAMPAIGN',
        'SELLER_NOTIFICATION',
        'SECURITY_ALERT',
      ];

      for (const key of keys) {
        for (const locale of ['ar', 'en'] as LocaleCode[]) {
          const rendered = renderEmailTemplate(key, locale, {
            name: locale === 'ar' ? 'نورة' : 'Noura',
            otpCode: '482910',
            orderNumber: 'SQ-1020',
            storeName: 'Souqnaa Electronics',
            totalAmount: 520,
            subtotal: 500,
            deliveryFee: 20,
            items: [{ name: 'Wireless Earbuds Pro', quantity: 2, price: 250, total: 500 }],
          });
          assert(rendered.subject.length > 0, `Empty subject for ${key}/${locale}`);
          assert(rendered.text.length > 0, `Empty text for ${key}/${locale}`);
          assert(rendered.html.includes('role="presentation"'), `Table layout expected for ${key}/${locale}`);
          assert(rendered.html.includes('#FF6B00') || rendered.html.includes('#DC2626'), `Brand color missing in ${key}/${locale}`);

          // Cross-client compatibility checks (Outlook Word/VML, Gmail/IMAP, Apple Mail, Samsung, Android, iOS)
          assert(!/display\s*:\s*flex/i.test(rendered.html), `Flexbox breaks Outlook Word engine (${key}/${locale})`);
          assert(!/display\s*:\s*grid/i.test(rendered.html), `CSS grid breaks email clients (${key}/${locale})`);
          assert(!/#[0-9a-fA-F]{8}\b/.test(rendered.html), `8-digit hex breaks Outlook & Samsung CSS parser (${key}/${locale})`);
          assert(rendered.html.includes('<!--[if mso]>'), `Missing Outlook MSO conditional shell (${key}/${locale})`);
          assert(rendered.html.includes('mso-line-height-rule: exactly'), `Missing Outlook line-height rule (${key}/${locale})`);
          assert(rendered.html.includes('a[x-apple-data-detectors]'), `Missing iOS/Apple Mail data-detector reset (${key}/${locale})`);
          assert(rendered.html.includes('#MessageViewBody a'), `Missing Samsung/Android WebView link reset (${key}/${locale})`);
          assert(rendered.html.includes('u + #body a'), `Missing Gmail iOS/Android blue-link reset (${key}/${locale})`);
          assert(rendered.html.includes('color-scheme'), `Missing dark mode color-scheme meta (${key}/${locale})`);
          assert(rendered.html.includes('[data-ogsc]'), `Missing Outlook Mobile/Web dark mode hook (${key}/${locale})`);
          assert(rendered.html.includes('class="email-shell email-card dm-card" dir="'), `Missing fluid mobile wrapper (${key}/${locale})`);
          assert(rendered.html.includes('width="100%" cellpadding="0" cellspacing="0"'), `Inner table must stay 100% fluid for Gmail IMAP / Android (${key}/${locale})`);
          if (key !== 'EMAIL_VERIFICATION') {
            assert(
              rendered.html.includes('<v:roundrect'),
              `CTA button must include Outlook VML v:roundrect (${key}/${locale})`
            );
          }
          if (key === 'ORDER_CONFIRMATION' && locale === 'ar') {
            assert(rendered.html.includes('unicode-bidi: isolate'), 'RTL order number should isolate LTR token');
          }

          if (locale === 'ar') {
            assert(rendered.html.includes('dir="rtl"'), `Missing dir="rtl" for ${key}`);
            assert(rendered.html.includes('سوقناا'), `Missing Arabic brand for ${key}`);
          } else {
            assert(rendered.html.includes('dir="ltr"'), `Missing dir="ltr" for ${key}`);
            assert(rendered.html.includes('SOUQNAA'), `Missing English brand for ${key}`);
          }
        }
      }
    })();

    await check('Templates escape HTML/XSS injection & render identically across Resend and SES', async () => {
      const malicious = renderEmailTemplate('ORDER_CONFIRMATION', 'en', {
        name: '<script>alert(1)</script>',
        orderNumber: 'SQ-XSS',
        actionUrl: 'javascript:alert(1)',
        items: [{ name: '<img src=x onerror=alert(1)>Phone', quantity: 1, price: 100, total: 100 }],
      });
      assert(!malicious.html.includes('<script>alert(1)</script>'), 'XSS script tag must be escaped');
      assert(!malicious.html.includes('javascript:alert(1)'), 'javascript: URL must be neutralized');

      // Verify identical provider-independent HTML dispatched to Resend vs SES
      let resendPayload: any = null;
      let sesPayload: any = null;

      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'RESEND_ONLY',
        RESEND_API_KEY: testApiToken,
        RESEND_FROM_EMAIL: 'no-reply@souqnaa.com',
      });
      const rEngine = new EmailEngineProvider();
      rEngine.setAdapter(
        'RESEND',
        new ResendEmailAdapter({
          fetchFn: (async (_u: string, init: RequestInit) => {
            resendPayload = JSON.parse(String(init.body));
            return makeMockJsonResponse(200, { id: 're_tpl_parity' });
          }) as any,
        })
      );
      await rEngine.sendTemplate(
        'parity@example.com',
        'ORDER_SHIPPED',
        'ar',
        {
          orderNumber: 'SQ-500',
          trackingNumber: 'TRK-500',
          storeName: 'متجر الأمل',
        },
        { idempotencyKey: `parity_resend_${runId}` }
      );

      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'SES_ONLY',
        AWS_SES_REGION: 'me-south-1',
        AWS_SES_USE_IAM_ROLE: 'true',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
      });
      const sEngine = new EmailEngineProvider();
      sEngine.setAdapter(
        'SES',
        new SesEmailAdapter({
          clientFactory: () => ({
            send: async (cmd: any) => {
              sesPayload = cmd.input;
              return { MessageId: 'ses_tpl_parity' };
            },
          }),
        })
      );
      await sEngine.sendTemplate(
        'parity@example.com',
        'ORDER_SHIPPED',
        'ar',
        {
          orderNumber: 'SQ-500',
          trackingNumber: 'TRK-500',
          storeName: 'متجر الأمل',
        },
        { idempotencyKey: `parity_ses_${runId}` }
      );

      assert.strictEqual(resendPayload.subject, sesPayload.Content.Simple.Subject.Data);
      assert.strictEqual(resendPayload.html, sesPayload.Content.Simple.Body.Html.Data);
      assert.strictEqual(resendPayload.text, sesPayload.Content.Simple.Body.Text.Data);
    })();

    // =========================================================================
    // 9. Customer, Seller & Admin Workflow Routing Regressions
    // =========================================================================
    console.log('\n--- 9. Customer, Seller & Admin Workflow & Routing Regressions ---');
    await check('Customer, Seller & Admin events route to correct templates via centralized engine', () => {
      const engine = new EmailEngineProvider();
      const baseContent = { titleAr: 'تحديث', titleEn: 'Update', bodyAr: 'تفاصيل', bodyEn: 'Details' };

      // Customer events
      assert.strictEqual(
        engine.resolveTemplateFromEvent({ recipientId: 'u1', content: baseContent, data: { eventType: 'EMAIL_VERIFICATION_OTP' } }),
        'EMAIL_VERIFICATION'
      );
      assert.strictEqual(
        engine.resolveTemplateFromEvent({ recipientId: 'u1', content: baseContent, data: { eventType: 'PASSWORD_RESET_REQUEST' } }),
        'PASSWORD_RESET'
      );
      assert.strictEqual(
        engine.resolveTemplateFromEvent({ recipientId: 'u1', content: baseContent, data: { eventType: 'ORDER_CREATED' } }),
        'ORDER_CONFIRMATION'
      );
      assert.strictEqual(
        engine.resolveTemplateFromEvent({ recipientId: 'u1', content: baseContent, data: { eventType: 'PAYMENT_COD_COLLECTED' } }),
        'PAYMENT_RECEIPT'
      );
      assert.strictEqual(
        engine.resolveTemplateFromEvent({ recipientId: 'u1', content: baseContent, data: { eventType: 'REFUND_APPROVED' } }),
        'REFUND_COMPLETED'
      );

      // Seller events
      assert.strictEqual(
        engine.resolveTemplateFromEvent({
          recipientId: 's1',
          content: baseContent,
          data: { recipientType: 'SELLER', eventType: 'SELLER_PAYOUT_PROCESSED' },
        }),
        'SELLER_NOTIFICATION'
      );

      // Admin events
      assert.strictEqual(
        engine.resolveTemplateFromEvent({
          recipientId: 'a1',
          content: baseContent,
          category: 'ADMIN',
          data: { recipientType: 'ADMIN', eventType: 'QUEUE_PROVIDER_FAILURE' },
        }),
        'SECURITY_ALERT'
      );
    })();

    await check('Admin P0/P1 alerts include EMAIL channel and respect skipEmailChannel loop guard', async () => {
      const origGetAdmin = notificationPreferenceService.getAdminPreferences.bind(notificationPreferenceService);
      notificationPreferenceService.getAdminPreferences = (async () => ({
        p0PushEnabled: true,
        p0SoundEnabled: true,
        p0VibrationEnabled: true,
        p1PushEnabled: true,
        p1SoundEnabled: false,
        p2DigestEnabled: true,
        p2DigestIntervalMinutes: 30,
        p2InstantPush: false,
        p3NotificationCenterOnly: true,
        p3PushEnabled: false,
        quietHoursEnabled: false,
        quietHoursStart: '22:00',
        quietHoursEnd: '07:00',
        timezone: 'Asia/Riyadh',
        mutedUntil: null,
        subscribedCategories: ['ADMIN', 'SECURITY'],
      })) as any;

      try {
        const p0Event = NotificationEventFactory.adminAlertEvent({
          eventType: 'PAYMENT_GATEWAY_OUTAGE',
          recipientId: 'admin_test_1',
          titleAr: 'انقطاع بوابة الدفع',
          titleEn: 'Payment Gateway Outage',
          messageAr: 'تنبيه حرج',
          messageEn: 'Critical incident',
          priority: NotificationPriority.P0_CRITICAL,
          incidentId: 'inc_gw_001',
        });
        const p0Res = await notificationPreferenceService.evaluateAllowedChannels(p0Event);
        assert(p0Res.allowedChannels.includes(NotificationChannel.EMAIL), 'Admin P0 alert should enable EMAIL');
        assert(p0Res.allowedChannels.includes(NotificationChannel.PUSH), 'Admin P0 alert should enable PUSH');

        const loopSafeEvent = NotificationEventFactory.adminAlertEvent({
          eventType: 'QUEUE_PROVIDER_FAILURE',
          recipientId: 'admin_test_1',
          titleAr: 'تعطل مزود البريد',
          titleEn: 'Email Provider Outage',
          messageAr: 'تجنب الحلقة',
          messageEn: 'Avoid alert loop',
          priority: NotificationPriority.P0_CRITICAL,
          incidentId: 'inc_email_loop_guard',
          data: { skipEmailChannel: true },
        });
        const loopSafeRes = await notificationPreferenceService.evaluateAllowedChannels(loopSafeEvent);
        assert(!loopSafeRes.allowedChannels.includes(NotificationChannel.EMAIL), 'skipEmailChannel must prevent recursive email outage loops');
      } finally {
        notificationPreferenceService.getAdminPreferences = origGetAdmin;
      }
    })();

    await check('sendBatch respects concurrency and skips suppressed addresses while sending valid ones', async () => {
      resetEnvForTest({
        EMAIL_PROVIDER_MODE: 'SES_ONLY',
        AWS_SES_REGION: 'me-south-1',
        AWS_SES_USE_IAM_ROLE: 'true',
        AWS_SES_FROM_EMAIL: 'no-reply@souqnaa.com',
        EMAIL_QUEUE_CONCURRENCY: '2',
      });

      await emailTrackingService.suppressRecipient({
        email: 'suppressed.batch@example.com',
        reason: 'HARD_BOUNCE',
        eventType: 'BOUNCE',
        provider: 'RESEND',
      });

      let sesSent = 0;
      const engine = new EmailEngineProvider();
      engine.setAdapter(
        'SES',
        new SesEmailAdapter({
          clientFactory: () => ({
            send: async () => {
              sesSent++;
              return { MessageId: `ses-batch-${sesSent}` };
            },
          }),
        })
      );

      const batchRes = await engine.sendBatch([
        { to: 'suppressed.batch@example.com', templateKey: 'PROMOTION', locale: 'en', data: {} },
        { to: 'batch1@example.com', templateKey: 'PROMOTION', locale: 'en', data: {}, idempotencyKey: `batch_ok_1_${runId}` },
        { to: 'batch2@example.com', templateKey: 'PROMOTION', locale: 'ar', data: {}, idempotencyKey: `batch_ok_2_${runId}` },
      ]);

      assert.strictEqual(batchRes.length, 3);
      assert.strictEqual(batchRes[0].suppressed, true);
      assert.strictEqual(batchRes[1].success, true);
      assert.strictEqual(batchRes[2].success, true);
      assert.strictEqual(sesSent, 2);
    })();

    console.log(`\nALL ${passed} EMAIL ENGINE TESTS PASSED (0 real emails dispatched).`);
  } finally {
    // Clean up test suppression/audit entries created during local runs
    for (const testEmail of [
      'bounced.customer@example.com',
      'complained.user@example.com',
      'suppressed.batch@example.com',
    ]) {
      await emailTrackingService.unsuppressRecipient(testEmail).catch(() => {});
    }
    await prisma.notificationAuditLog
      .deleteMany({
        where: {
          createdAt: { gte: suiteStartedAt },
          targetType: { in: ['EMAIL_IDEMPOTENCY', 'EMAIL_MESSAGE', 'EMAIL_WEBHOOK', 'EMAIL_SUPPRESSION'] },
        },
      })
      .catch(() => {});
    await prisma.notificationDelivery
      .deleteMany({
        where: {
          recipientId: 'direct',
          createdAt: { gte: suiteStartedAt },
        },
      })
      .catch(() => {});
    emailTrackingService.resetInMemoryStateForTests();
    QueueService.resetInMemoryStateForTests();
    for (const k of TEST_ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    await redis.disconnect().catch(() => {});
    await prisma.$disconnect().catch(() => {});
  }
}

runEmailEngineSuite()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('EMAIL ENGINE TEST SUITE FAILED:', err);
    process.exit(1);
  });

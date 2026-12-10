import './isolated-test-env';

import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import { createApp } from '../src/app';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { JwtUtil } from '../src/utils/jwt.util';
import { resolveSmsConfig } from '../src/config';
import { SystemRole, SYSTEM_ROLE_PERMISSIONS } from '../src/modules/admin/admin-rbac.service';
import { smsTrackingService } from '../src/modules/notifications/services/sms-tracking.service';
import { smsFailoverService, SmsFailoverService } from '../src/modules/notifications/services/sms-failover.service';
import { adminSmsManagementService } from '../src/modules/notifications/services/admin-sms-management.service';
import { SmsProviderFactory } from '../src/modules/notifications/providers/sms-provider.factory';
import { AlawaelSmsProvider } from '../src/modules/notifications/providers/alawael-sms.provider';
import { TwilioSmsProvider } from '../src/modules/notifications/providers/twilio-sms.provider';
import { otpService } from '../src/modules/auth/otp.service';

// In-memory mock Prisma backing store so tests NEVER touch any external/production DB
interface MockLogRow {
  id: string;
  challengeId: string | null;
  idempotencyKey: string;
  correlationId: string | null;
  recipientMasked: string;
  recipientHash: string;
  appSource: string;
  carrier: string;
  carrierAttributionSource: string;
  purpose: string;
  primaryProvider: string;
  selectedProvider: string;
  providerMessageId: string | null;
  providerAttemptNumber: number;
  failoverTriggered: boolean;
  failoverFrom: string | null;
  failoverReason: string | null;
  providerAccepted: boolean | null;
  deliveryState: string;
  rawProviderStatus: string | null;
  errorCode: string | null;
  errorCategory: string;
  errorMessage: string | null;
  latencyMs: number | null;
  costAmount: number | null;
  costCurrency: string | null;
  segments: number;
  webhookSignatureValid: boolean | null;
  lastWebhookAt: Date | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  failedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const mockLogs: MockLogRow[] = [];
const mockRevisions: any[] = [];
const mockIncidents: any[] = [];
const mockAuditLogs: any[] = [];
const mockSettings = new Map<string, any>();

const ROLE_BY_USER_ID: Record<string, SystemRole> = {
  'admin-super-1': SystemRole.SUPER_ADMIN,
  'admin-tech-1': SystemRole.TECHNICAL_ADMIN,
  'admin-fin-1': SystemRole.FINANCE_ADMIN,
  'admin-sup-1': SystemRole.SUPPORT_ADMIN,
  'admin-seller-1': SystemRole.SELLER_ORDER_ADMIN,
};

function installMockPrisma() {
  const p = prisma as any;

  p.user = {
    findUnique: async ({ where }: any) => {
      if (where?.id && ROLE_BY_USER_ID[where.id]) {
        return { id: where.id, role: 'ADMIN', isActive: true, email: `${where.id}@souqnaa.test` };
      }
      if (where?.id === 'customer-1') {
        return { id: 'customer-1', role: 'CUSTOMER', isActive: true, email: 'cust@souqnaa.test' };
      }
      return null;
    },
    updateMany: async () => ({ count: 0 }),
  };

  p.role = {
    findUnique: async ({ where }: any) => (where?.name ? { id: `role_${where.name}`, name: where.name } : null),
  };

  p.userRole = {
    findMany: async ({ where }: any) => {
      const roleName = ROLE_BY_USER_ID[where?.userId];
      if (!roleName) return [];
      const perms = SYSTEM_ROLE_PERMISSIONS[roleName] || [];
      return [
        {
          role: {
            name: roleName,
            permissions: perms.map((action) => ({ permission: { action } })),
          },
        },
      ];
    },
    findUnique: async () => null,
  };

  p.otpChallenge = {
    updateMany: async () => ({ count: 0 }),
    create: async ({ data }: any) => ({ ...data, createdAt: new Date(), updatedAt: new Date() }),
    findFirst: async () => null,
  };

  p.smsDeliveryLog = {
    upsert: async ({ where, update, create }: any) => {
      const idx = mockLogs.findIndex((r) => r.idempotencyKey === where.idempotencyKey);
      const now = new Date();
      if (idx >= 0) {
        const cur = mockLogs[idx];
        const merged = { ...cur };
        for (const [k, v] of Object.entries(update || {})) {
          if (v !== undefined) (merged as any)[k] = v;
        }
        merged.updatedAt = now;
        mockLogs[idx] = merged;
        return merged;
      }
      const created: MockLogRow = {
        id: crypto.randomUUID(),
        challengeId: create.challengeId ?? null,
        idempotencyKey: create.idempotencyKey,
        correlationId: create.correlationId ?? null,
        recipientMasked: create.recipientMasked,
        recipientHash: create.recipientHash,
        appSource: create.appSource || 'CUSTOMER',
        carrier: create.carrier || 'UNKNOWN',
        carrierAttributionSource: create.carrierAttributionSource || 'UNKNOWN',
        purpose: create.purpose || 'OTP',
        primaryProvider: create.primaryProvider || 'ALAWAEL',
        selectedProvider: create.selectedProvider,
        providerMessageId: create.providerMessageId ?? null,
        providerAttemptNumber: create.providerAttemptNumber || 1,
        failoverTriggered: Boolean(create.failoverTriggered),
        failoverFrom: create.failoverFrom ?? null,
        failoverReason: create.failoverReason ?? null,
        providerAccepted: create.providerAccepted ?? null,
        deliveryState: create.deliveryState || 'PENDING',
        rawProviderStatus: create.rawProviderStatus ?? null,
        errorCode: create.errorCode ?? null,
        errorCategory: create.errorCategory || 'NONE',
        errorMessage: create.errorMessage ?? null,
        latencyMs: create.latencyMs ?? null,
        costAmount: create.costAmount !== undefined ? create.costAmount : null,
        costCurrency: create.costCurrency || 'USD',
        segments: create.segments || 1,
        webhookSignatureValid: null,
        lastWebhookAt: null,
        sentAt: create.sentAt ?? null,
        deliveredAt: create.deliveredAt ?? null,
        failedAt: create.failedAt ?? null,
        createdAt: now,
        updatedAt: now,
      };
      mockLogs.unshift(created);
      return created;
    },
    findUnique: async ({ where }: any) =>
      mockLogs.find((r) => r.idempotencyKey === where.idempotencyKey) || null,
    findFirst: async ({ where }: any) => {
      if (where?.OR) {
        return (
          mockLogs.find((r) =>
            where.OR.some(
              (c: any) =>
                (c.id && r.id === c.id) ||
                (c.idempotencyKey && r.idempotencyKey === c.idempotencyKey) ||
                (c.providerMessageId && r.providerMessageId === c.providerMessageId)
            )
          ) || null
        );
      }
      return (
        mockLogs.find(
          (r) =>
            (!where?.selectedProvider || r.selectedProvider === where.selectedProvider) &&
            (!where?.providerMessageId || r.providerMessageId === where.providerMessageId)
        ) || null
      );
    },
    count: async ({ where }: any) => filterMockLogs(where).length,
    findMany: async ({ where, skip = 0, take = 50 }: any) =>
      filterMockLogs(where).slice(skip, skip + take),
  };

  p.smsEngineConfigRevision = {
    findMany: async () => [...mockRevisions].sort((a, b) => b.version - a.version),
    findFirst: async ({ where }: any) =>
      [...mockRevisions]
        .sort((a, b) => b.version - a.version)
        .find((r) => !where?.state || r.state === where.state) || null,
    updateMany: async ({ where, data }: any) => {
      for (const r of mockRevisions) {
        if (!where?.state || r.state === where.state) {
          Object.assign(r, data, { updatedAt: new Date() });
        }
      }
      return { count: mockRevisions.length };
    },
    update: async ({ where, data }: any) => {
      const idx = mockRevisions.findIndex((r) => r.id === where.id);
      Object.assign(mockRevisions[idx], data, { updatedAt: new Date() });
      return mockRevisions[idx];
    },
    create: async ({ data }: any) => {
      const now = new Date();
      const row = {
        id: crypto.randomUUID(),
        rolledBackFromVersion: null,
        validationErrors: null,
        publishedBy: null,
        publishedAt: null,
        effectiveAt: null,
        ...data,
        createdAt: now,
        updatedAt: now,
      };
      mockRevisions.push(row);
      return row;
    },
  };

  p.smsAlertIncident = {
    findMany: async ({ where }: any) =>
      mockIncidents.filter((i) => !where?.status || i.status === where.status),
    findFirst: async ({ where }: any) =>
      mockIncidents.find(
        (i) =>
          (!where?.ruleCode || i.ruleCode === where.ruleCode) &&
          (!where?.status?.in || where.status.in.includes(i.status))
      ) || null,
    create: async ({ data }: any) => {
      const now = new Date();
      const row = {
        id: crypto.randomUUID(),
        acknowledgedBy: null,
        acknowledgedAt: null,
        acknowledgeNote: null,
        resolvedBy: null,
        resolvedAt: null,
        resolutionNote: null,
        ...data,
        createdAt: now,
        updatedAt: now,
      };
      mockIncidents.unshift(row);
      return row;
    },
    update: async ({ where, data }: any) => {
      const idx = mockIncidents.findIndex((i) => i.id === where.id);
      if (idx < 0) throw new Error('Incident not found');
      Object.assign(mockIncidents[idx], data, { updatedAt: new Date() });
      return mockIncidents[idx];
    },
  };

  p.systemSetting = {
    findUnique: async ({ where }: any) => mockSettings.get(where.key) || null,
    upsert: async ({ where, create, update }: any) => {
      const existing = mockSettings.get(where.key);
      const next = existing ? { ...existing, ...update, updatedAt: new Date() } : { ...create, updatedAt: new Date() };
      mockSettings.set(where.key, next);
      return next;
    },
  };

  p.notificationAuditLog = {
    create: async ({ data }: any) => {
      const row = { id: crypto.randomUUID(), ...data, createdAt: new Date() };
      mockAuditLogs.unshift(row);
      return row;
    },
    count: async ({ where }: any) => filterMockAudits(where).length,
    findMany: async ({ where, skip = 0, take = 50 }: any) =>
      filterMockAudits(where).slice(skip, skip + take),
  };

  p.auditLog = {
    create: async ({ data }: any) => ({ id: crypto.randomUUID(), ...data, createdAt: new Date() }),
  };
}

function filterMockAudits(where: any) {
  return mockAuditLogs.filter((a) => {
    if (!where?.action) return true;
    if (typeof where.action === 'string') return a.action === where.action;
    if (where.action.startsWith) return String(a.action).startsWith(where.action.startsWith);
    return true;
  });
}

function filterMockLogs(where: any): MockLogRow[] {
  return mockLogs.filter((r) => {
    if (where?.createdAt?.gte && r.createdAt < where.createdAt.gte) return false;
    if (where?.createdAt?.lte && r.createdAt > where.createdAt.lte) return false;
    if (where?.selectedProvider && r.selectedProvider !== where.selectedProvider) return false;
    if (where?.deliveryState && r.deliveryState !== where.deliveryState) return false;
    if (where?.appSource && r.appSource !== where.appSource) return false;
    if (where?.purpose && r.purpose !== where.purpose) return false;
    if (where?.carrier && r.carrier !== where.carrier) return false;
    if (where?.errorCategory && r.errorCategory !== where.errorCategory) return false;
    if (where?.failoverTriggered === true && !r.failoverTriggered) return false;
    if (where?.OR) {
      const matched = where.OR.some((cond: any) => {
        if (cond.recipientMasked?.contains) {
          return r.recipientMasked.toLowerCase().includes(cond.recipientMasked.contains.toLowerCase());
        }
        if (cond.providerMessageId?.contains) {
          return String(r.providerMessageId || '').toLowerCase().includes(cond.providerMessageId.contains.toLowerCase());
        }
        if (cond.idempotencyKey?.contains) {
          return r.idempotencyKey.toLowerCase().includes(cond.idempotencyKey.contains.toLowerCase());
        }
        if (cond.challengeId?.contains) {
          return String(r.challengeId || '').toLowerCase().includes(cond.challengeId.contains.toLowerCase());
        }
        if (cond.errorCategory?.contains) {
          return r.errorCategory.toLowerCase().includes(cond.errorCategory.contains.toLowerCase());
        }
        return false;
      });
      if (!matched) return false;
    }
    return true;
  });
}

async function runTests() {
  console.log('==================================================================');
  console.log('SOUQNAA — Admin SMS Engine Management & RBAC Integration Suite');
  console.log('==================================================================');

  installMockPrisma();

  // Configure safe test environment (zero live SMS, zero prod secrets)
  process.env.NODE_ENV = 'test';
  process.env.OTP_ALLOW_OFFLINE_DB_TESTS = 'true';
  process.env.SMS_OTP_ONLY = 'true';
  process.env.SMS_PROVIDER = 'ALAWAEL';
  process.env.SMS_PROVIDER_MODE = 'ALAWAEL_PRIMARY_TWILIO_FALLBACK';
  process.env.SMS_SANDBOX = 'false';
  process.env.SMS_SIMULATE_TEST_NUMBERS = 'false';
  process.env.SMS_ALAWAEL_ENABLED = 'true';
  process.env.SMS_TWILIO_ENABLED = 'true';
  process.env.SMS_FAILOVER_ENABLED = 'true';
  process.env.ALAWAEL_API_URL = 'https://alawael.mock.test/api/send';
  process.env.ALAWAEL_REQUEST_FORMAT = 'json';
  process.env.ALAWAEL_AUTH_MODE = 'api_key_header';
  process.env.ALAWAEL_API_KEY = 'alw_secret_test_key_should_never_leak';
  process.env.ALAWAEL_SENDER_ID = 'SOUQNAA_SENDER';
  process.env.ALAWAEL_FIELD_TO = 'mobile';
  process.env.ALAWAEL_FIELD_MESSAGE = 'message';
  process.env.ALAWAEL_FIELD_SENDER = 'sender';
  process.env.ALAWAEL_RESPONSE_MESSAGE_ID_PATH = 'data.messageId';
  process.env.ALAWAEL_RESPONSE_STATUS_PATH = 'status';
  process.env.ALAWAEL_RESPONSE_SUCCESS_VALUES = 'accepted,ok,sent';
  process.env.ALAWAEL_WEBHOOK_SECRET = 'alw_webhook_hmac_secret';
  process.env.TWILIO_ACCOUNT_SID = 'AC00000000000000000000000000000001';
  process.env.TWILIO_AUTH_TOKEN = 'twl_secret_auth_token_should_never_leak';
  process.env.TWILIO_FROM_NUMBER = '+15005550006';

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}/api/v1/notifications/admin/sms`;

  const makeToken = async (userId: string, role: 'ADMIN' | 'CUSTOMER' = 'ADMIN') => {
    const tokens = JwtUtil.generateTokens({ userId, email: `${userId}@souqnaa.test`, role });
    await redis.setAuthoritative(`active_session:${userId}`, tokens.sessionId, 3600);
    return tokens.accessToken;
  };

  const superToken = await makeToken('admin-super-1');
  const techToken = await makeToken('admin-tech-1');
  const finToken = await makeToken('admin-fin-1');
  const supToken = await makeToken('admin-sup-1');
  const sellerAdminToken = await makeToken('admin-seller-1');
  const nonAdminToken = await makeToken('customer-1', 'CUSTOMER');

  async function reqJson(method: string, path: string, token?: string, body?: any) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: any = {};
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, text };
  }

  let passed = 0;
  async function check(name: string, fn: () => Promise<void> | void) {
    await fn();
    console.log(`  PASS: ${name}`);
    passed++;
  }

  try {
    smsTrackingService.resetInMemoryStateForTests();
    adminSmsManagementService.resetInMemoryStateForTests();

    // -----------------------------------------------------------------------
    // 1. Seed realistic multi-provider & multi-app deliveries (plus fallback)
    // -----------------------------------------------------------------------
    const mockRes = (status: number, body: any) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(body),
        json: async () => body,
      }) as any;

    const alawaelAdapter = new AlawaelSmsProvider({
      fetchFn: (async () => mockRes(200, { status: 'accepted', data: { messageId: 'alw_101' } })) as any,
    });
    const twilioAdapter = new TwilioSmsProvider({
      fetchFn: (async () =>
        mockRes(201, { sid: 'SM_FB_202', status: 'queued', price: '-0.2929', price_unit: 'USD', num_segments: '1' })) as any,
    });

    await check('Delivers OTP without guessing carrier from prefix (records UNKNOWN when MNP/DLR unavailable)', async () => {
      const factory = new SmsProviderFactory({ ALAWAEL: alawaelAdapter, TWILIO: twilioAdapter });
      const svc = new SmsFailoverService(factory);
      const res = await svc.sendOtp({
        phone: '+967771234567',
        otpCode: '654321',
        challengeId: 'ch_admin_test_1',
        appSource: 'CUSTOMER',
      });
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.messageId, 'alw_101');
      assert.strictEqual(res.carrier, 'UNKNOWN');
      assert.strictEqual(res.carrierAttributionSource, 'UNKNOWN');
    });

    await check('Outage failover preserves same OTP challenge & duplicate prevention blocks re-send', async () => {
      const outageAlawael = new AlawaelSmsProvider({
        fetchFn: (async () => mockRes(503, { message: 'Service Unavailable' })) as any,
      });
      const factory = new SmsProviderFactory({ ALAWAEL: outageAlawael, TWILIO: twilioAdapter });
      const svc = new SmsFailoverService(factory);
      const res = await svc.sendOtp({
        phone: '+967733456789',
        otpCode: '112233',
        challengeId: 'ch_failover_same',
        appSource: 'SELLER',
        verifiedCarrier: 'YOU',
        carrierAttributionSource: 'MNP_VERIFIED',
      });
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.failoverAttempted, true);
      assert.strictEqual(res.selectedProvider, 'TWILIO');
      assert.strictEqual(res.challengeId, 'ch_failover_same');
      assert.strictEqual(res.carrier, 'YOU');

      // Duplicate request blocked via idempotency
      const dup = await svc.sendOtp({
        phone: '+967733456789',
        otpCode: '112233',
        challengeId: 'ch_failover_same',
      });
      assert.strictEqual(dup.deduplicated, true);
      assert.strictEqual(dup.messageId, 'SM_FB_202');
    });

    await check('Delivery callbacks update delivery state and verified DLR carrier attribution', async () => {
      const secret = 'alw_webhook_hmac_secret';
      const payload = {
        messageId: 'alw_101',
        status: 'delivered',
        carrier: 'YEMEN_MOBILE',
      };
      const raw = JSON.stringify(payload);
      const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
      const wh = await smsTrackingService.processAlawaelWebhook({
        rawBody: raw,
        headers: { 'x-alawael-signature': sig },
        payload,
        secret,
      });
      assert.strictEqual(wh.accepted, true);
      assert.strictEqual(wh.deliveryState, 'DELIVERED');
      const updated = mockLogs.find((r) => r.providerMessageId === 'alw_101');
      assert.strictEqual(updated?.carrier, 'YEMEN_MOBILE');
      assert.strictEqual(updated?.carrierAttributionSource, 'PROVIDER_DLR');
    });

    // -----------------------------------------------------------------------
    // 2. RBAC Enforcement Across All Roles
    // -----------------------------------------------------------------------
    await check('RBAC strictly isolates SUPER_ADMIN, TECHNICAL_ADMIN, FINANCE_ADMIN, SUPPORT_ADMIN & denies others', async () => {
      // Customer denied (403)
      const custRes = await reqJson('GET', '/api/v1/notifications/admin/sms/overview', nonAdminToken);
      assert.strictEqual(custRes.status, 403);

      // SELLER_ORDER_ADMIN has zero SMS permissions -> 403 on everything
      const sellerOv = await reqJson('GET', '/api/v1/notifications/admin/sms/overview', sellerAdminToken);
      assert.strictEqual(sellerOv.status, 403);
      const sellerLogs = await reqJson('GET', '/api/v1/notifications/admin/sms/logs', sellerAdminToken);
      assert.strictEqual(sellerLogs.status, 403);

      // SUPPORT_ADMIN: allowed logs, DENIED cost, failover, config publish
      const supLogs = await reqJson('GET', '/api/v1/notifications/admin/sms/logs', supToken);
      assert.strictEqual(supLogs.status, 200);
      const supCost = await reqJson('GET', '/api/v1/notifications/admin/sms/cost', supToken);
      assert.strictEqual(supCost.status, 403);
      const supPublish = await reqJson('POST', '/api/v1/notifications/admin/sms/config/publish', supToken, {
        confirmChange: true,
        config: { primaryProvider: 'TWILIO' },
      });
      assert.strictEqual(supPublish.status, 403);

      // FINANCE_ADMIN: allowed cost & cost export, DENIED failover & OTP config & logs
      const finCost = await reqJson('GET', '/api/v1/notifications/admin/sms/cost', finToken);
      assert.strictEqual(finCost.status, 200);
      const finExport = await reqJson('GET', '/api/v1/notifications/admin/sms/cost/export?format=csv&envelope=json', finToken);
      assert.strictEqual(finExport.status, 200);
      assert(String(finExport.json.data.csv).includes('timestamp,maskedPhone'));
      const finLogs = await reqJson('GET', '/api/v1/notifications/admin/sms/logs', finToken);
      assert.strictEqual(finLogs.status, 403);
      const finFailover = await reqJson('GET', '/api/v1/notifications/admin/sms/failover', finToken);
      assert.strictEqual(finFailover.status, 403);

      // TECHNICAL_ADMIN: allowed providers/failover/logs/alerts, DENIED cost & pricing config changes
      const techProv = await reqJson('GET', '/api/v1/notifications/admin/sms/providers', techToken);
      assert.strictEqual(techProv.status, 200);
      const techCostExport = await reqJson('GET', '/api/v1/notifications/admin/sms/cost/export', techToken);
      assert.strictEqual(techCostExport.status, 403);
      const techPricingMut = await reqJson('POST', '/api/v1/notifications/admin/sms/config/publish', techToken, {
        confirmChange: true,
        config: {
          pricing: { alawaelUnitCostPerSegment: 99, alawaelCurrency: 'YER' },
        },
      });
      assert.strictEqual(techPricingMut.status, 403);
    });

    // -----------------------------------------------------------------------
    // 3. No Secret / OTP / Hash Leakage in Providers & Delivery Logs
    // -----------------------------------------------------------------------
    await check('Providers panel & masked logs NEVER expose raw secrets, tokens, OTPs, or hashes', async () => {
      const provRes = await reqJson('GET', '/api/v1/notifications/admin/sms/providers', superToken);
      assert.strictEqual(provRes.status, 200);
      assert(!provRes.text.includes('alw_secret_test_key_should_never_leak'), 'Alawael secret must not appear');
      assert(!provRes.text.includes('twl_secret_auth_token_should_never_leak'), 'Twilio auth token must not appear');

      const logsRes = await reqJson('GET', '/api/v1/notifications/admin/sms/logs?page=1&limit=1', superToken);
      assert.strictEqual(logsRes.status, 200);
      assert.strictEqual(logsRes.json.data.items.length, 1);
      assert.strictEqual(logsRes.json.data.pagination.total, 2);
      const item = logsRes.json.data.items[0];
      assert(!item.maskedPhone.includes('+967771234567'), 'Phone must be masked');
      assert(!('otpHash' in item) && !('otpSalt' in item) && !('code' in item), 'OTP hash/salt/code stripped');
    });

    await check('Pagination & filtering on delivery logs work cleanly by appSource and provider', async () => {
      const sellerLogs = await reqJson('GET', '/api/v1/notifications/admin/sms/logs?appSource=SELLER&provider=TWILIO&fallbackOnly=true', superToken);
      assert.strictEqual(sellerLogs.status, 200);
      assert.strictEqual(sellerLogs.json.data.items.length, 1);
      assert.strictEqual(sellerLogs.json.data.items[0].appSource, 'SELLER');
      assert.strictEqual(sellerLogs.json.data.items[0].fallbackTriggered, true);
    });

    // -----------------------------------------------------------------------
    // 4. Draft -> Validation -> Publish -> Live Effect -> Rollback
    // -----------------------------------------------------------------------
    await check('Remote config enforces confirmation, validation, publish & rollback lifecycle', async () => {
      // Reject without confirmChange=true
      const unconfirmed = await reqJson('POST', '/api/v1/notifications/admin/sms/config/publish', techToken, {
        config: { primaryProvider: 'TWILIO' },
      });
      assert.strictEqual(unconfirmed.status, 400);
      assert(unconfirmed.text.includes('CONFIRMATION_REQUIRED'), `Expected CONFIRMATION_REQUIRED in response: ${unconfirmed.text}`);

      // Reject invalid OTP length (e.g., 2 digits)
      const invalidPub = await reqJson('POST', '/api/v1/notifications/admin/sms/config/publish', superToken, {
        confirmChange: true,
        config: { otp: { codeLength: 2 } },
      });
      assert.strictEqual(invalidPub.status, 400);

      // Save draft v2 then publish v2 switching primary to TWILIO + daily limit=2
      const draftRes = await reqJson('POST', '/api/v1/notifications/admin/sms/config/draft', superToken, {
        changeSummary: 'Test draft pricing + limits',
        config: {
          primaryProvider: 'TWILIO',
          fallbackProvider: 'ALAWAEL',
          failoverEnabled: true,
          otp: { dailySendingLimit: 2, expirySeconds: 240 },
          pricing: {
            alawaelUnitCostPerSegment: 15,
            alawaelCurrency: 'YER',
            twilioUnitCostPerSegment: 0.25,
            twilioCurrency: 'USD',
            dailySpendingThreshold: 0.1,
            monthlySpendingThreshold: 1,
            thresholdCurrency: 'USD',
          },
        },
      });
      assert.strictEqual(draftRes.status, 200);
      assert.strictEqual(draftRes.json.data.state, 'DRAFT');

      const pubRes = await reqJson('POST', '/api/v1/notifications/admin/sms/config/publish', superToken, {
        confirmChange: true,
        changeSummary: 'Publish v2 TWILIO primary + explicit YER/USD pricing',
      });
      assert.strictEqual(pubRes.status, 200);
      assert.strictEqual(pubRes.json.data.state, 'PUBLISHED');
      assert.strictEqual(resolveSmsConfig().primaryProvider, 'TWILIO');
      assert.strictEqual(resolveSmsConfig().pricing.alawaelCurrency, 'YER');

      // Verify explicit currency aggregation & NO USD-to-YER FX assumption
      const costRes = await reqJson('GET', '/api/v1/notifications/admin/sms/cost', finToken);
      assert.strictEqual(costRes.status, 200);
      assert.strictEqual(costRes.json.data.monthly.thresholdReached, false); // USD spend (0.2929) < monthly threshold (1 USD)
      assert.strictEqual(costRes.json.data.daily.thresholdReached, true); // daily spend 0.2929 USD >= daily threshold 0.1 USD

      // Publish v3 then rollback to v2
      await reqJson('POST', '/api/v1/notifications/admin/sms/config/publish', superToken, {
        confirmChange: true,
        changeSummary: 'Switch back to ALAWAEL v3',
        config: {
          primaryProvider: 'ALAWAEL',
          fallbackProvider: 'TWILIO',
          failoverEnabled: false,
        },
      });
      assert.strictEqual(resolveSmsConfig().primaryProvider, 'ALAWAEL');

      const rbRes = await reqJson('POST', '/api/v1/notifications/admin/sms/config/rollback', superToken, {
        confirmChange: true,
        targetVersion: pubRes.json.data.version,
        reason: 'Revert to v2',
      });
      assert.strictEqual(rbRes.status, 200);
      assert.strictEqual(rbRes.json.data.rolledBackFromVersion, pubRes.json.data.version);
      assert.strictEqual(resolveSmsConfig().primaryProvider, 'TWILIO');
    });

    await check('OTP daily limit from published config is enforced backend-side', async () => {
      // Publish limit=1
      const pubLimitRes = await reqJson('POST', '/api/v1/notifications/admin/sms/config/publish', superToken, {
        confirmChange: true,
        config: {
          primaryProvider: 'ALAWAEL',
          fallbackProvider: 'TWILIO',
          otp: { dailySendingLimit: 1, perPhoneMaxRequests: 10, cooldownSeconds: 15 },
        },
      });
      assert.strictEqual(pubLimitRes.status, 200);
      process.env.SMS_SANDBOX = 'true';
      const first = await otpService.generateAndSendOtp({
        target: '+967770000001',
        type: 'verification',
        requestIp: '10.0.0.1',
      });
      assert.strictEqual(first.sent, true);

      let rateErr: any = null;
      try {
        await otpService.generateAndSendOtp({
          target: '+967770000002',
          type: 'verification',
          requestIp: '10.0.0.2',
        });
      } catch (e) {
        rateErr = e;
      }
      assert.strictEqual(rateErr?.code, 'OTP_DAILY_LIMIT_EXCEEDED');
      process.env.SMS_SANDBOX = 'false';
    });

    // -----------------------------------------------------------------------
    // 5. Network Analytics & Alerts Evaluation / Ack / Resolve & Audit Logs
    // -----------------------------------------------------------------------
    await check('Network analytics displays UNKNOWN alongside verified Yemen networks without prefix guessing', async () => {
      const netRes = await reqJson('GET', '/api/v1/notifications/admin/sms/networks', techToken);
      assert.strictEqual(netRes.status, 200);
      const nets = netRes.json.data.networks as any[];
      const yemenMobile = nets.find((n) => n.carrier === 'YEMEN_MOBILE');
      const youNet = nets.find((n) => n.carrier === 'YOU');
      const unknownNet = nets.find((n) => n.carrier === 'UNKNOWN');
      assert(yemenMobile && youNet && unknownNet);
      assert(yemenMobile.delivered >= 1);
      assert(youNet.sent >= 1);
    });

    await check('Alerts evaluate threshold breaches and support acknowledge & resolve with audit logging', async () => {
      const evalRes = await reqJson('POST', '/api/v1/notifications/admin/sms/alerts/evaluate', techToken, {});
      assert.strictEqual(evalRes.status, 200);
      const alerts = evalRes.json.data.alerts as any[];
      assert(alerts.length >= 1, 'Spending threshold alert should be triggered');
      const alertId = alerts[0].id;

      const ack = await reqJson('POST', `/api/v1/notifications/admin/sms/alerts/${alertId}/acknowledge`, techToken, {
        confirmChange: true,
        note: 'Investigating budget threshold',
      });
      assert.strictEqual(ack.status, 200);
      assert.strictEqual(ack.json.data.status, 'ACKNOWLEDGED');

      const res = await reqJson('POST', `/api/v1/notifications/admin/sms/alerts/${alertId}/resolve`, superToken, {
        confirmChange: true,
        note: 'Reviewed and cleared',
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.data.status, 'RESOLVED');

      const audit = await reqJson('GET', '/api/v1/notifications/admin/sms/audit-logs', superToken);
      assert.strictEqual(audit.status, 200);
      assert(audit.json.data.items.some((a: any) => a.action === 'SMS_ALERT_RESOLVED'));
      assert(audit.json.data.items.some((a: any) => a.action === 'SMS_CONFIG_ROLLED_BACK'));
    });

    console.log(`\nALL ADMIN SMS ENGINE MANAGEMENT TESTS PASSED (${passed}/${passed})!`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runTests().catch((err) => {
  console.error('\nADMIN SMS MANAGEMENT TEST FAILED:', err);
  process.exit(1);
});

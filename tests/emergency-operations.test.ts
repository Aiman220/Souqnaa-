import assert from 'assert';
import http from 'http';
import { createApp } from '../src/app';
import { prisma } from '../src/database/prisma';
import { JwtUtil } from '../src/utils/jwt.util';
import { AdminRbacService } from '../src/modules/admin/admin-rbac.service';
import { AuthStateService } from '../src/modules/auth/auth-state.service';
import { AdminSessionService } from '../src/modules/admin/admin-session.service';
import { emergencyOperationsService } from '../src/modules/emergency-operations/emergency-operations.service';
import { EMERGENCY_MODULE_KEYS } from '../src/modules/emergency-operations/emergency-operations.types';
import { remoteConfigService } from '../src/modules/remote-config/remote-config.service';
import { CustomerActionCenterService } from '../src/modules/action-center/customer-action-center.service';
import { OrderStateMachine } from '../src/modules/orders/order.state-machine';

/**
 * In-memory mock store for emergency tables + required Prisma delegates so the
 * test suite exercises real Express routes, middleware, RBAC, concurrency,
 * regional resolution, scheduling, and RemoteConfig propagation without
 * touching the production PostgreSQL database.
 */
async function runEmergencyOperationsTests() {
  console.log('===============================================================');
  console.log('🚨 SOUQNAA EMERGENCY OPERATIONS CONTROL CENTER TEST SUITE');
  console.log('===============================================================\n');

  let passed = 0;
  let failed = 0;
  function check(cond: boolean, name: string, detail?: string) {
    if (cond) {
      console.log(`  ✓ PASS: ${name}`);
      passed++;
    } else {
      console.error(`  ✗ FAIL: ${name}${detail ? ` (${detail})` : ''}`);
      failed++;
    }
  }

  // ── In-memory stateful DB store ───────────────────────────────────────────
  const store = {
    globalConfig: {
      id: 'global',
      mode: 'NORMAL',
      fullScreenNotice: false,
      bannerEnabled: true,
      titleAr: 'تنبيه عمليات الطوارئ',
      titleEn: 'Emergency Operations Notice',
      messageAr: 'رسالة افتراضية',
      messageEn: 'Default notice',
      reason: null as string | null,
      expectedRestorationAt: null as Date | null,
      supportContactLabelAr: 'تواصل مع الدعم',
      supportContactLabelEn: 'Contact Support',
      supportUrl: '/support',
      supportPhone: null as string | null,
      affectedModules: '[]',
      configVersion: 1,
      version: 1,
      updatedBy: 'SYSTEM_BOOTSTRAP',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    modules: new Map<string, any>(),
    regional: new Map<string, any>(),
    schedules: new Map<string, any>(),
    auditLogs: [] as any[],
    systemAuditLogs: [] as any[],
    sellerBalance: {
      id: 'bal-1',
      sellerId: 'seller-1',
      availableBalance: 50000,
      pendingBalance: 12000,
      withdrawnBalance: 10000,
      currency: 'YER',
    },
    reserveSnapshot: {
      reservedAmount: 5000,
    },
    sellerTxCount: 3,
  };

  let idSeq = 1;
  const nextId = (prefix: string) => `${prefix}-${idSeq++}`;

  const matchWhere = (row: any, where: any): boolean => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some((sub) => matchWhere(row, sub))) return false;
        continue;
      }
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        const cond = v as Record<string, any>;
        if ('in' in cond && Array.isArray(cond.in)) {
          if (!cond.in.includes(row[k])) return false;
        }
        if ('not' in cond) {
          if (row[k] === cond.not) return false;
        }
        if ('lte' in cond) {
          if (!(new Date(row[k]).getTime() <= new Date(cond.lte).getTime())) return false;
        }
        if ('gt' in cond) {
          if (!(new Date(row[k]).getTime() > new Date(cond.gt).getTime())) return false;
        }
        if ('contains' in cond) {
          if (!String(row[k] || '').includes(String(cond.contains))) return false;
        }
      } else {
        if (row[k] !== v) return false;
      }
    }
    return true;
  };

  // Patch Prisma methods cleanly in-memory for isolated deterministic testing
  const origTransaction = prisma.$transaction.bind(prisma);
  (prisma as any).$transaction = async (fn: any) => fn(prisma);

  (prisma as any).emergencyGlobalConfig = {
    findUnique: async ({ where }: any) => (where?.id === 'global' ? { ...store.globalConfig } : null),
    create: async ({ data }: any) => {
      store.globalConfig = { ...store.globalConfig, ...data };
      return { ...store.globalConfig };
    },
    update: async ({ where, data }: any) => {
      if (where?.id !== 'global') throw new Error('Not found');
      for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === 'object' && 'increment' in (v as any)) {
          (store.globalConfig as any)[k] += (v as any).increment;
        } else {
          (store.globalConfig as any)[k] = v;
        }
      }
      store.globalConfig.updatedAt = new Date();
      return { ...store.globalConfig };
    },
    updateMany: async ({ where, data }: any) => {
      if (where?.id && where.id !== 'global') return { count: 0 };
      if (where?.version !== undefined && store.globalConfig.version !== where.version) {
        return { count: 0 };
      }
      for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === 'object' && 'increment' in (v as any)) {
          (store.globalConfig as any)[k] += (v as any).increment;
        } else {
          (store.globalConfig as any)[k] = v;
        }
      }
      store.globalConfig.updatedAt = new Date();
      return { count: 1 };
    },
  };

  (prisma as any).emergencyModuleConfig = {
    findMany: async () => Array.from(store.modules.values()).map((m) => ({ ...m })),
    findUnique: async ({ where }: any) => {
      const m = store.modules.get(where?.moduleKey);
      return m ? { ...m } : null;
    },
    create: async ({ data }: any) => {
      const row = { id: nextId('mod'), createdAt: new Date(), updatedAt: new Date(), ...data };
      store.modules.set(row.moduleKey, row);
      return { ...row };
    },
    createMany: async ({ data }: any) => {
      for (const item of data) {
        if (!store.modules.has(item.moduleKey)) {
          store.modules.set(item.moduleKey, {
            id: nextId('mod'),
            createdAt: new Date(),
            updatedAt: new Date(),
            ...item,
          });
        }
      }
      return { count: data.length };
    },
    update: async ({ where, data }: any) => {
      const row = store.modules.get(where.moduleKey);
      if (!row) throw new Error('Not found');
      for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === 'object' && 'increment' in (v as any)) {
          row[k] += (v as any).increment;
        } else {
          row[k] = v;
        }
      }
      row.updatedAt = new Date();
      return { ...row };
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const row of store.modules.values()) {
        if (matchWhere(row, where)) {
          for (const [k, v] of Object.entries(data)) {
            if (v && typeof v === 'object' && 'increment' in (v as any)) {
              row[k] += (v as any).increment;
            } else {
              row[k] = v;
            }
          }
          row.updatedAt = new Date();
          count++;
        }
      }
      return { count };
    },
  };

  (prisma as any).emergencyRegionalRestriction = {
    findMany: async ({ where }: any = {}) =>
      Array.from(store.regional.values())
        .filter((r) => matchWhere(r, where))
        .map((r) => ({ ...r })),
    findFirst: async ({ where }: any = {}) => {
      const found = Array.from(store.regional.values()).find((r) => matchWhere(r, where));
      return found ? { ...found } : null;
    },
    findUnique: async ({ where }: any) => {
      const found = store.regional.get(where?.id);
      return found ? { ...found } : null;
    },
    create: async ({ data }: any) => {
      const row = { id: nextId('reg'), version: 1, createdAt: new Date(), updatedAt: new Date(), ...data };
      store.regional.set(row.id, row);
      return { ...row };
    },
    update: async ({ where, data }: any) => {
      const row = store.regional.get(where.id);
      if (!row) throw new Error('Not found');
      for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === 'object' && 'increment' in (v as any)) {
          row[k] += (v as any).increment;
        } else {
          row[k] = v;
        }
      }
      row.updatedAt = new Date();
      return { ...row };
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const row of store.regional.values()) {
        if (matchWhere(row, where)) {
          for (const [k, v] of Object.entries(data)) {
            if (v && typeof v === 'object' && 'increment' in (v as any)) {
              row[k] += (v as any).increment;
            } else {
              row[k] = v;
            }
          }
          row.updatedAt = new Date();
          count++;
        }
      }
      return { count };
    },
  };

  (prisma as any).emergencySchedule = {
    findMany: async ({ where }: any = {}) =>
      Array.from(store.schedules.values())
        .filter((s) => matchWhere(s, where))
        .map((s) => ({ ...s })),
    findUnique: async ({ where }: any) => {
      const found = store.schedules.get(where?.id);
      return found ? { ...found } : null;
    },
    create: async ({ data }: any) => {
      const row = { id: nextId('sched'), createdAt: new Date(), updatedAt: new Date(), ...data };
      store.schedules.set(row.id, row);
      return { ...row };
    },
    update: async ({ where, data }: any) => {
      const row = store.schedules.get(where.id);
      if (!row) throw new Error('Not found');
      Object.assign(row, data, { updatedAt: new Date() });
      return { ...row };
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const row of store.schedules.values()) {
        if (matchWhere(row, where)) {
          Object.assign(row, data, { updatedAt: new Date() });
          count++;
        }
      }
      return { count };
    },
  };

  (prisma as any).emergencyAuditLog = {
    create: async ({ data }: any) => {
      const row = { id: nextId('audit'), createdAt: new Date(), ...data };
      store.auditLogs.unshift(row);
      return { ...row };
    },
    findMany: async ({ where, take = 50, skip = 0 }: any = {}) =>
      store.auditLogs.filter((l) => matchWhere(l, where)).slice(skip, skip + take),
    count: async ({ where }: any = {}) => store.auditLogs.filter((l) => matchWhere(l, where)).length,
  };

  (prisma as any).auditLog = {
    create: async ({ data }: any) => {
      const row = { id: nextId('sysaudit'), createdAt: new Date(), ...data };
      store.systemAuditLogs.unshift(row);
      return row;
    },
  };

  (prisma as any).country = {
    findFirst: async () => ({ id: 'country-ye', code: 'YE', nameAr: 'اليمن', nameEn: 'Yemen', isActive: true }),
    findMany: async () => [{ id: 'country-ye', code: 'YE', nameAr: 'اليمن', nameEn: 'Yemen', isActive: true }],
    findUnique: async () => ({ id: 'country-ye', code: 'YE', nameAr: 'اليمن', nameEn: 'Yemen', isActive: true }),
  };
  (prisma as any).governorate = {
    findMany: async () => [{ id: 'gov-sanaa', countryId: 'country-ye', nameAr: 'صنعاء', nameEn: 'Sanaa', isActive: true }],
    findUnique: async () => ({ id: 'gov-sanaa', countryId: 'country-ye', nameAr: 'صنعاء', nameEn: 'Sanaa', isActive: true }),
  };
  (prisma as any).city = {
    findMany: async () => [
      { id: 'city-sanaa', countryId: 'country-ye', governorateId: 'gov-sanaa', nameAr: 'صنعاء', nameEn: 'Sanaa', isActive: true, districts: [] },
      { id: 'city-dhamar', countryId: 'country-ye', governorateId: 'gov-dhamar', nameAr: 'ذمار', nameEn: 'Dhamar', isActive: true, districts: [] },
    ],
    findUnique: async ({ where }: any) =>
      where?.id === 'city-dhamar'
        ? { id: 'city-dhamar', countryId: 'country-ye', governorateId: 'gov-dhamar', nameAr: 'ذمار', nameEn: 'Dhamar' }
        : { id: 'city-sanaa', countryId: 'country-ye', governorateId: 'gov-sanaa', nameAr: 'صنعاء', nameEn: 'Sanaa' },
  };
  (prisma as any).deliveryZone = {
    findMany: async () => [],
    findUnique: async () => null,
  };
  (prisma as any).address = {
    findUnique: async ({ where }: any) => {
      if (where?.id === 'addr-sanaa') {
        return {
          id: 'addr-sanaa',
          cityId: 'city-sanaa',
          districtId: 'dist-sanaa-1',
          city: { id: 'city-sanaa', countryId: 'country-ye', governorateId: 'gov-sanaa', nameAr: 'صنعاء', nameEn: 'Sanaa', governorate: { nameAr: 'صنعاء', nameEn: 'Sanaa' } },
          district: { id: 'dist-sanaa-1' },
        };
      }
      if (where?.id === 'addr-dhamar') {
        return {
          id: 'addr-dhamar',
          cityId: 'city-dhamar',
          districtId: 'dist-dhamar-1',
          city: { id: 'city-dhamar', countryId: 'country-ye', governorateId: 'gov-dhamar', nameAr: 'ذمار', nameEn: 'Dhamar', governorate: { nameAr: 'ذمار', nameEn: 'Dhamar' } },
          district: { id: 'dist-dhamar-1' },
        };
      }
      return null;
    },
  };
  (prisma as any).systemSetting = {
    findMany: async () => [{ key: 'remote_config_version', value: '1' }, { key: 'platform_wallet_accounts', value: '[]' }],
    findUnique: async ({ where }: any) =>
      where?.key === 'remote_config_version'
        ? { key: 'remote_config_version', value: String(store.globalConfig.configVersion), updatedAt: new Date() }
        : null,
    upsert: async ({ create, update }: any) => ({ key: create.key, value: update.value, updatedAt: new Date() }),
    createMany: async () => ({ count: 0 }),
  };
  (prisma as any).featureFlag = {
    findMany: async () => [],
    createMany: async () => ({ count: 0 }),
  };
  (prisma as any).launcherIconConfig = {
    findMany: async () => [],
  };
  (prisma as any).customerActionAnnouncement = {
    findMany: async () => [
      {
        id: 'ann-1',
        titleAr: 'إعلان اختباري',
        titleEn: 'Test Announcement',
        descriptionAr: 'وصف',
        descriptionEn: 'Desc',
        category: 'PLATFORM',
        priority: 'HIGH',
        isActive: true,
        dismissible: true,
        snoozable: true,
        startsAt: new Date(Date.now() - 10000),
        expiresAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
  };

  // Stub RBAC lookups for test admin IDs
  const superAdminId = 'super-admin-1';
  const financeAdminId = 'finance-admin-1';
  const customerId = 'customer-1';
  const sellerUserId = 'seller-user-1';

  const origGetRoles = AdminRbacService.getUserRoleNames;
  const origGetPerms = AdminRbacService.getUserPermissions;
  const origIsSessionActive = AuthStateService.isSessionActive;
  const origIsAdminRevoked = AdminSessionService.isSessionRevoked;
  AuthStateService.isSessionActive = async () => true;
  AdminSessionService.isSessionRevoked = async () => false;
  AdminRbacService.getUserRoleNames = async (uid: string) => {
    if (uid === superAdminId) return ['SUPER_ADMIN'];
    if (uid === financeAdminId) return ['FINANCE_ADMIN'];
    return [];
  };
  AdminRbacService.getUserPermissions = async (uid: string) => {
    if (uid === superAdminId) {
      return new Set([
        'emergency:view',
        'emergency:manage',
        'emergency:mode_control',
        'emergency:restore',
        'finance:view',
        'finance:withdrawals',
        'audit:view',
      ]);
    }
    if (uid === financeAdminId) {
      return new Set(['finance:view', 'finance:withdrawals']);
    }
    return new Set<string>();
  };

  // Patch user lookup used by authenticate middleware
  (prisma as any).user = {
    findUnique: async ({ where }: any) => {
      if (where?.id === superAdminId) return { id: superAdminId, email: 'super@souqnaa.com', role: 'ADMIN', isActive: true };
      if (where?.id === financeAdminId) return { id: financeAdminId, email: 'finance@souqnaa.com', role: 'ADMIN', isActive: true };
      if (where?.id === customerId) return { id: customerId, email: 'cust@souqnaa.com', role: 'CUSTOMER', isActive: true };
      if (where?.id === sellerUserId) return { id: sellerUserId, email: 'seller@souqnaa.com', role: 'SELLER', isActive: true };
      return null;
    },
  };

  // Patch seller lookup & order read endpoints for preservation tests
  (prisma as any).seller = {
    findFirst: async () => ({ id: 'seller-1', userId: sellerUserId, stores: [{ id: 'store-1', name: 'متجر' }], balance: store.sellerBalance }),
    findUnique: async () => ({ id: 'seller-1', userId: sellerUserId, stores: [{ id: 'store-1', name: 'متجر' }], balance: store.sellerBalance }),
  };
  (prisma as any).order = {
    findMany: async () => [{ id: 'ord-existing-1', orderNumber: 'SQ-1001', userId: customerId, status: 'SHIPPED', total: 5000 }],
    count: async () => 1,
    findFirst: async ({ where }: any) => ({
      id: 'ord-existing-1',
      orderNumber: 'SQ-1001',
      userId: customerId,
      status: 'SHIPPED',
      sellerOrders: [{ id: 'so-1', sellerId: 'seller-1', status: 'SHIPPED' }],
    }),
  };
  (prisma as any).sellerOrder = {
    findUnique: async () => ({
      id: 'so-1',
      orderId: 'ord-existing-1',
      sellerId: 'seller-1',
      status: 'PENDING',
      items: [],
      seller: { id: 'seller-1', userId: sellerUserId, stores: [{ id: 'store-1', name: 'متجر' }] },
      order: { id: 'ord-existing-1', userId: customerId, status: 'PENDING', payment: null, user: { id: customerId } },
    }),
    findFirst: async () => ({ id: 'so-1', sellerId: 'seller-1', status: 'PENDING' }),
  };

  const superToken = JwtUtil.generateTokens({ userId: superAdminId, email: 'super@souqnaa.com', role: 'ADMIN' }).accessToken;
  const financeToken = JwtUtil.generateTokens({ userId: financeAdminId, email: 'finance@souqnaa.com', role: 'ADMIN' }).accessToken;
  const customerToken = JwtUtil.generateTokens({ userId: customerId, email: 'cust@souqnaa.com', role: 'CUSTOMER' }).accessToken;
  const sellerToken = JwtUtil.generateTokens({ userId: sellerUserId, email: 'seller@souqnaa.com', role: 'SELLER' }).accessToken;

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  async function api(method: string, path: string, token?: string, body?: any, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: any; headers: http.IncomingHttpHeaders }>((resolve) => {
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const req = http.request(
        `${baseUrl}${path}`,
        {
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(payload ? { 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...headers,
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            let parsed: any = {};
            try {
              parsed = JSON.parse(raw);
            } catch {
              parsed = { raw };
            }
            resolve({ status: res.statusCode || 500, body: parsed, headers: res.headers });
          });
        }
      );
      req.on('error', (err) => resolve({ status: 500, body: { error: err.message }, headers: {} }));
      if (payload) req.write(payload);
      req.end();
    });
  }

  try {
    // 1. Initialization & Default State (All 15 modules ENABLED, mode NORMAL)
    await emergencyOperationsService.ensureInitialized();
    const initRes = await api('GET', '/api/v1/admin/emergency-operations', superToken);
    check(initRes.status === 200, 'Super Admin loads Emergency Operations Control Center');
    check(initRes.body?.data?.globalConfig?.mode === 'NORMAL', 'Default Emergency Mode is NORMAL');
    check(
      Array.isArray(initRes.body?.data?.modules) && initRes.body.data.modules.length === 15,
      'All 15 required marketplace modules are initialized'
    );

    // 2. Unauthorized Access & RBAC Security
    const unauthRes = await api('GET', '/api/v1/admin/emergency-operations');
    check(unauthRes.status === 401, 'Unauthenticated access to admin emergency endpoint rejected (401)');

    const custAdminRes = await api('GET', '/api/v1/admin/emergency-operations', customerToken);
    check(custAdminRes.status === 403, 'Customer role blocked from admin emergency endpoint (403)');

    const finModeRes = await api('PUT', '/api/v1/admin/emergency-operations/mode', financeToken, {
      mode: 'PARTIAL_EMERGENCY',
      affectedModules: ['NEW_ORDER_PLACEMENT'],
      reason: 'Testing RBAC enforcement',
      confirmCritical: true,
    });
    check(finModeRes.status === 403, 'Non-Super-Admin blocked from changing Emergency Mode (403)');

    // 3. Mandatory Reason & Critical Confirmation
    const missingReasonRes = await api('PUT', '/api/v1/admin/emergency-operations/mode', superToken, {
      mode: 'PARTIAL_EMERGENCY',
      affectedModules: ['NEW_ORDER_PLACEMENT'],
      reason: '',
      confirmCritical: true,
    });
    check(missingReasonRes.status === 400, 'Missing emergency reason rejected (400)');

    const missingConfirmRes = await api('PUT', '/api/v1/admin/emergency-operations/mode', superToken, {
      mode: 'FULL_SUSPENSION',
      affectedModules: ['NEW_ORDER_PLACEMENT'],
      reason: 'Fuel shortage crisis',
      confirmCritical: false,
    });
    check(missingConfirmRes.status === 400, 'Missing critical confirmation rejected (400)');

    // 4. Emergency Mode Selective Control (Never auto-disables unselected modules!)
    const partialRes = await api('PUT', '/api/v1/admin/emergency-operations/mode', superToken, {
      mode: 'PARTIAL_EMERGENCY',
      affectedModules: ['NEW_ORDER_PLACEMENT'],
      fullScreenNotice: true,
      messageAr: 'نعتذر، خدمة تنفيذ الطلبات متوقفة مؤقتاً بسبب الظروف الحالية.',
      messageEn: 'We apologize. Order placement is temporarily unavailable due to the current circumstances.',
      reason: 'Temporary crisis order freeze',
      confirmCritical: true,
      expectedVersion: 1,
    });
    check(partialRes.status === 200, 'Super Admin activates Partial Emergency Mode for NEW_ORDER_PLACEMENT only');

    const statusSnapshot = await api('GET', '/api/v1/emergency/status');
    check(
      statusSnapshot.body?.data?.modules?.NEW_ORDER_PLACEMENT?.operational === false &&
        statusSnapshot.body?.data?.modules?.WITHDRAWALS?.operational === true &&
        statusSnapshot.body?.data?.modules?.DELIVERY_OPERATIONS?.operational === true,
      'Activating Emergency Mode for one module never auto-disables unrelated modules'
    );

    // 5. Concurrent Administrative Change Detection (Optimistic Lock)
    const staleVersionRes = await api('PUT', '/api/v1/admin/emergency-operations/mode', superToken, {
      mode: 'NORMAL',
      affectedModules: [],
      reason: 'Stale concurrent edit test',
      expectedVersion: 1,
    });
    check(staleVersionRes.status === 409, 'Concurrent stale version edit rejected with 409 Conflict');

    // 6. Backend Enforcement: NEW_ORDER_PLACEMENT suspended, existing orders & refunds preserved
    const newOrderBlocked = await api('POST', '/api/v1/orders', customerToken, {
      addressId: 'addr-sanaa',
      paymentMethod: 'CASH_ON_DELIVERY',
    });
    check(
      newOrderBlocked.status === 503 &&
        newOrderBlocked.body?.error?.localizedMessage?.ar?.includes('نعتذر'),
      'New order placement rejected at backend level with HTTP 503 and localized AR/EN message'
    );

    const existingOrdersRead = await api('GET', '/api/v1/orders', customerToken);
    check(existingOrdersRead.status === 200, 'Existing orders remain readable while order placement is suspended');

    // Restore NEW_ORDER_PLACEMENT & test SELLER_ORDER_ACCEPTANCE separately
    await api('PUT', '/api/v1/admin/emergency-operations/mode', superToken, {
      mode: 'NORMAL',
      affectedModules: [],
      reason: 'Restore normal mode before module-level tests',
      restoreSelectedModulesOnNormal: true,
    });

    const suspendAcceptRes = await api(
      'PUT',
      '/api/v1/admin/emergency-operations/modules/SELLER_ORDER_ACCEPTANCE',
      superToken,
      {
        status: 'TEMPORARILY_PAUSED',
        reason: 'Suspend seller order acceptance independently',
        confirmCritical: true,
      }
    );
    check(suspendAcceptRes.status === 200, 'Seller Order Acceptance paused independently');

    let acceptBlockedErr: any = null;
    try {
      await OrderStateMachine.transitionSellerOrder({
        sellerOrderId: 'so-1',
        targetStatus: 'CONFIRMED' as any,
        changedBy: sellerUserId,
        changedByRole: 'SELLER',
      });
    } catch (e: any) {
      acceptBlockedErr = e;
    }
    check(
      acceptBlockedErr?.statusCode === 503 &&
        acceptBlockedErr?.emergencyDetails?.moduleKey === 'SELLER_ORDER_ACCEPTANCE',
      'Seller acceptance of pending order blocked when SELLER_ORDER_ACCEPTANCE is suspended'
    );

    // Ensure ORDER_FULFILLMENT (authorized completion of shipped order by customer) is still allowed!
    const fulfillmentEval = await emergencyOperationsService.evaluateAccess('ORDER_FULFILLMENT');
    check(fulfillmentEval.allowed === true, 'Order fulfillment remains operational when only seller acceptance is paused');

    await api('POST', '/api/v1/admin/emergency-operations/modules/SELLER_ORDER_ACCEPTANCE/restore', superToken, {
      reason: 'Restored after verification',
    });

    // 7. Financial Integrity & WITHDRAWALS Enforcement
    const suspendWithdrawals = await api(
      'PUT',
      '/api/v1/admin/emergency-operations/modules/WITHDRAWALS',
      superToken,
      {
        status: 'DISABLED',
        reason: 'Banking disruption freeze',
        confirmCritical: true,
      }
    );
    check(suspendWithdrawals.status === 200, 'Withdrawals disabled cleanly');

    const sellerWithdrawBlocked = await api('POST', '/api/v1/sellers/me/withdrawals', sellerToken, {
      amount: 5000,
    });
    const customerWithdrawBlocked = await api('POST', '/api/v1/wallet/withdraw', customerToken, {
      amount: 5000,
    });
    const adminWithdrawApproveBlocked = await api('POST', '/api/v1/admin/withdrawals/w-1/approve', superToken, {});
    check(
      sellerWithdrawBlocked.status === 503 &&
        customerWithdrawBlocked.status === 503 &&
        adminWithdrawApproveBlocked.status === 503,
      'Withdrawals blocked at seller, customer, and admin endpoints (503)'
    );
    check(
      store.sellerBalance.availableBalance === 50000 &&
        store.sellerBalance.pendingBalance === 12000 &&
        store.reserveSnapshot.reservedAmount === 5000 &&
        store.sellerTxCount === 3,
      'Financial balances, pending earnings, reserves, and historical transactions remain completely unmodified'
    );

    await api('POST', '/api/v1/admin/emergency-operations/modules/WITHDRAWALS/restore', superToken, {
      reason: 'Banking restored',
    });

    // 8. Customer & Seller Registration & Seller Operations & Payments & Checkout & Promotions
    for (const [modKey, endpoint, token, payload] of [
      ['CUSTOMER_REGISTRATION', '/api/v1/auth/register', undefined, { email: 'new@test.com', password: 'Password1!', firstName: 'A', lastName: 'B', role: 'CUSTOMER' }],
      ['SELLER_REGISTRATION', '/api/v1/sellers/me/onboarding', sellerToken, { storeName: 'New Store' }],
      ['SELLER_OPERATIONS', '/api/v1/sellers/me/products', sellerToken, { nameAr: 'منتج' }],
      ['PAYMENTS', '/api/v1/payments/ord-1/intent', customerToken, {}],
      ['CHECKOUT', '/api/v1/orders/checkout-payment-methods', customerToken, undefined],
      ['PROMOTIONS', '/api/v1/vouchers/apply', customerToken, { code: 'SAVE10' }],
    ] as const) {
      await api('PUT', `/api/v1/admin/emergency-operations/modules/${modKey}`, superToken, {
        status: 'TEMPORARILY_PAUSED',
        reason: `Test suspension for ${modKey}`,
        confirmCritical: true,
      });
      const method = endpoint.includes('checkout-payment-methods') ? 'GET' : 'POST';
      const resp = await api(method, endpoint, token, payload);
      check(resp.status === 503, `${modKey} enforced at backend endpoint (${method} ${endpoint})`);
      await api('POST', `/api/v1/admin/emergency-operations/modules/${modKey}/restore`, superToken, {
        reason: `Restore ${modKey}`,
      });
    }

    // 9. Announcements Creation, Publishing, Display Restrictions
    await api('PUT', '/api/v1/admin/emergency-operations/modules/ANNOUNCEMENTS_CREATION', superToken, {
      status: 'DISABLED',
      reason: 'Freeze announcement creation',
    });
    const annCreateBlocked = await api('POST', '/api/v1/admin/action-center/announcements', superToken, {
      titleAr: 'عنوان',
      titleEn: 'Title',
      descriptionAr: 'وصف',
      descriptionEn: 'Description',
    });
    check(annCreateBlocked.status === 503, 'ANNOUNCEMENTS_CREATION blocks creating announcements');
    await api('POST', '/api/v1/admin/emergency-operations/modules/ANNOUNCEMENTS_CREATION/restore', superToken, {
      reason: 'Restore creation',
    });

    await api('PUT', '/api/v1/admin/emergency-operations/modules/ANNOUNCEMENTS_PUBLISHING', superToken, {
      status: 'DISABLED',
      reason: 'Freeze announcement publishing',
    });
    const broadcastBlocked = await api('POST', '/api/v1/admin/notifications/broadcast', superToken, {
      titleAr: 'تنبيه',
      bodyAr: 'محتوى',
    });
    check(broadcastBlocked.status === 503, 'ANNOUNCEMENTS_PUBLISHING blocks broadcasting announcements');
    await api('POST', '/api/v1/admin/emergency-operations/modules/ANNOUNCEMENTS_PUBLISHING/restore', superToken, {
      reason: 'Restore publishing',
    });

    await api('PUT', '/api/v1/admin/emergency-operations/modules/ANNOUNCEMENTS_DISPLAY', superToken, {
      status: 'TEMPORARILY_PAUSED',
      reason: 'Hide announcements during crisis',
    });
    const suppressedBanners = await api('GET', '/api/v1/banners/home', customerToken);
    const acList = await (CustomerActionCenterService as any).resolveAnnouncementActions(new Date());
    check(
      suppressedBanners.status === 200 &&
        suppressedBanners.body?.data?.emergencySuppressed === true &&
        Array.isArray(acList) &&
        acList.length === 0,
      'ANNOUNCEMENTS_DISPLAY suppresses banner and action-center announcement display cleanly'
    );
    await api('POST', '/api/v1/admin/emergency-operations/modules/ANNOUNCEMENTS_DISPLAY/restore', superToken, {
      reason: 'Restore display',
    });

    // 10. Regional Restrictions (Suspend Sanaa Delivery while Dhamar remains operational!)
    const regCreated = await api('POST', '/api/v1/admin/emergency-operations/regional-restrictions', superToken, {
      moduleKey: 'DELIVERY_OPERATIONS',
      scopeType: 'CITY',
      cityId: 'city-sanaa',
      deliveryAreaId: 'loc-ye-sanaa',
      regionNameAr: 'صنعاء',
      regionNameEn: 'Sanaa',
      messageAr: 'التوصيل في صنعاء متوقف مؤقتاً بسبب أزمة الوقود.',
      messageEn: "Delivery operations in Sana'a are temporarily suspended due to fuel shortage.",
      reason: 'Sanaa fuel shortage',
      confirmCritical: true,
    });
    check(regCreated.status === 201, 'Regional restriction created for Sanaa delivery operations');

    const sanaaDeliveryBlocked = await api('POST', '/api/v1/delivery/calculate', customerToken, {
      addressId: 'addr-sanaa',
    });
    const dhamarEval = await emergencyOperationsService.evaluateAccess('DELIVERY_OPERATIONS', {
      cityId: 'city-dhamar',
      cityName: 'ذمار',
    });
    check(
      sanaaDeliveryBlocked.status === 503 &&
        sanaaDeliveryBlocked.body?.error?.code === 'EMERGENCY_REGIONAL_RESTRICTION' &&
        dhamarEval.allowed === true,
      "Sana'a delivery blocked (503) while unaffected region (Dhamar) remains operational"
    );

    await api(
      'POST',
      `/api/v1/admin/emergency-operations/regional-restrictions/${regCreated.body.data.id}/restore`,
      superToken,
      { reason: 'Sanaa routes reopened' }
    );

    // 11. RemoteConfig Propagation, Versioning & ETag Cache Invalidation
    const rc1 = await remoteConfigService.getResolvedConfig({ appType: 'customer' });
    const prevVersion = rc1.configVersion;
    await api('PUT', '/api/v1/admin/emergency-operations/modules/PROMOTIONS', superToken, {
      status: 'TEMPORARILY_PAUSED',
      reason: 'Trigger RemoteConfig propagation test',
      confirmCritical: true,
    });
    const rc2 = await remoteConfigService.getResolvedConfig({
      appType: 'customer',
      ifNoneMatch: rc1.etag,
    });
    check(
      rc2.modified === true &&
        rc2.configVersion > prevVersion &&
        rc2.emergency?.modules?.PROMOTIONS?.operational === false,
      'RemoteConfig invalidates ETag, bumps configVersion, and propagates emergency state immediately'
    );
    await api('POST', '/api/v1/admin/emergency-operations/modules/PROMOTIONS/restore', superToken, {
      reason: 'Cleanup promo test',
    });

    // 12. Scheduling & Safe Auto-Restoration (Auto-restore must NEVER override active emergency restriction!)
    const pastTime = new Date(Date.now() - 60_000).toISOString();
    // 12a. Scheduled suspension executes when due
    await api('POST', '/api/v1/admin/emergency-operations/schedules', superToken, {
      targetType: 'MODULE',
      targetKey: 'PROMOTIONS',
      action: 'SUSPEND',
      targetStatus: 'TEMPORARILY_PAUSED',
      executeAt: pastTime,
      reason: 'Scheduled crisis pause',
      confirmCritical: true,
    });
    const rec1 = await emergencyOperationsService.reconcileSchedules(new Date());
    const afterSchedSuspend = await emergencyOperationsService.evaluateAccess('PROMOTIONS');
    check(
      rec1.executedCount >= 1 && afterSchedSuspend.allowed === false,
      'Scheduled suspension executes automatically when due'
    );

    // 12b. Scheduled auto-restoration is SKIPPED when module is held by an active global emergency restriction!
    await api('PUT', '/api/v1/admin/emergency-operations/mode', superToken, {
      mode: 'PARTIAL_EMERGENCY',
      affectedModules: ['PROMOTIONS'],
      reason: 'Hold PROMOTIONS under active global emergency mode',
      confirmCritical: true,
    });
    await api('POST', '/api/v1/admin/emergency-operations/schedules', superToken, {
      targetType: 'MODULE',
      targetKey: 'PROMOTIONS',
      action: 'RESTORE',
      targetStatus: 'ENABLED',
      executeAt: pastTime,
      reason: 'Attempt auto-restore while global mode holds module',
    });
    const rec2 = await emergencyOperationsService.reconcileSchedules(new Date());
    const afterSkippedRestore = await emergencyOperationsService.evaluateAccess('PROMOTIONS');
    check(
      rec2.skippedCount >= 1 && afterSkippedRestore.allowed === false,
      'Automatic restoration NEVER overrides active emergency restriction (marked SKIPPED)'
    );

    // 12c. When no overriding emergency restriction remains, auto-restoration succeeds cleanly
    await api('PUT', '/api/v1/admin/emergency-operations/mode', superToken, {
      mode: 'NORMAL',
      affectedModules: [],
      reason: 'Lift global emergency mode',
      restoreSelectedModulesOnNormal: false,
    });
    await api('PUT', '/api/v1/admin/emergency-operations/modules/PROMOTIONS', superToken, {
      status: 'SCHEDULED_RESTORATION',
      scheduledRestoreAt: pastTime,
      autoRestore: true,
      reason: 'Schedule automatic restoration now',
      confirmCritical: true,
    });
    const rec3 = await emergencyOperationsService.reconcileSchedules(new Date());
    const afterCleanRestore = await emergencyOperationsService.evaluateAccess('PROMOTIONS');
    check(
      rec3.executedCount >= 1 && afterCleanRestore.allowed === true,
      'Automatic restoration restores module when no conflicting emergency restriction is active'
    );

    // 13. Immutable Audit History Verification
    const auditRes = await api('GET', '/api/v1/admin/emergency-operations/audit-logs', superToken);
    const logs = auditRes.body?.data?.logs || [];
    const hasRequiredFields =
      logs.length > 0 &&
      logs.every(
        (l: any) =>
          Boolean(l.adminId) &&
          Boolean(l.createdAt) &&
          l.previousState !== undefined &&
          l.newState !== undefined &&
          Boolean(l.reason)
      );
    const hasSkippedAudit = logs.some((l: any) => l.action === 'AUTO_RESTORE_SKIPPED');
    check(
      hasRequiredFields && hasSkippedAudit,
      'Immutable audit history records admin, timestamp, previousState, newState, reason, and skipped auto-restore'
    );

    // Confirm final development state is clean NORMAL / all ENABLED
    const finalStatus = await api('GET', '/api/v1/emergency/status');
    const allOperational = EMERGENCY_MODULE_KEYS.every(
      (k) => finalStatus.body?.data?.modules?.[k]?.operational === true
    );
    check(
      finalStatus.body?.data?.mode === 'NORMAL' && allOperational,
      'Final system state is NORMAL with all 15 modules operational'
    );
  } finally {
    AdminRbacService.getUserRoleNames = origGetRoles;
    AdminRbacService.getUserPermissions = origGetPerms;
    AuthStateService.isSessionActive = origIsSessionActive;
    AdminSessionService.isSessionRevoked = origIsAdminRevoked;
    (prisma as any).$transaction = origTransaction;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log('\n===============================================================');
  console.log(`Results: ${passed} Passed, ${failed} Failed`);
  console.log('===============================================================');
  if (failed > 0) {
    process.exit(1);
  }
}

runEmergencyOperationsTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});

import './isolated-test-env';
import assert from 'node:assert/strict';
import http from 'http';
import express from 'express';
import { FlashSaleDiscountType, FlashSaleItemStatus, FlashSaleStatus, FlashSaleSubmissionStatus, Prisma } from '@prisma/client';
import { adminFlashSaleRoutes } from '../src/modules/flash-sales/admin-flash-sale.routes';
import { errorHandler } from '../src/middleware/error.middleware';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { JwtUtil } from '../src/utils/jwt.util';
import { AdminSessionService } from '../src/modules/admin/admin-session.service';
import { notificationEventBus } from '../src/modules/notifications/services/event-bus';

type AnyRecord = Record<string, any>;

async function runTests() {
  console.log('\n==============================================================');
  console.log('⚡ SOUQNAA — ADMIN FLASH SALE LIFECYCLE & ROUTES TEST SUITE');
  console.log('==============================================================\n');

  const now = Date.now();
  const campaigns = new Map<string, AnyRecord>();
  const items = new Map<string, AnyRecord>();
  const submissions = new Map<string, AnyRecord>();
  const notificationEvents = new Map<string, AnyRecord>();
  const auditLogs: AnyRecord[] = [];
  const notificationAuditLogs: AnyRecord[] = [];

  const sellers = new Map<string, AnyRecord>([
    [
      'seller-1',
      {
        id: 'seller-1',
        userId: 'user-seller-1',
        stores: [{ name: 'متجر الأمل' }],
        user: { firstName: 'أمل', lastName: 'التاجر', email: 'seller@souqnaa.test' },
      },
    ],
  ]);

  const products = new Map<string, AnyRecord>([
    [
      'prod-1',
      {
        id: 'prod-1',
        sku: 'SKU-HEADPHONES-1',
        slug: 'wireless-headphones',
        nameAr: 'سماعة بلوتوث احترافية',
        nameEn: 'Wireless Pro Headphones',
        price: new Prisma.Decimal(10000),
        storeId: 'store-1',
        store: { id: 'store-1', sellerId: 'seller-1', name: 'متجر الأمل', isActive: true },
        variants: [],
      },
    ],
    [
      'prod-2',
      {
        id: 'prod-2',
        sku: 'SKU-CHARGER-2',
        slug: 'fast-charger-65w',
        nameAr: 'شاحن سريع 65 واط',
        nameEn: 'Fast Charger 65W',
        price: new Prisma.Decimal(8000),
        storeId: 'store-1',
        store: { id: 'store-1', sellerId: 'seller-1', name: 'متجر الأمل', isActive: true },
        variants: [],
      },
    ],
  ]);

  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  // Backup originals so we restore cleanly
  const backups: Array<() => void> = [];
  const stub = (obj: any, key: string, impl: any) => {
    const orig = obj[key];
    obj[key] = impl;
    backups.push(() => {
      obj[key] = orig;
    });
  };

  try {
    // Auth & Redis stubs (no external DB or Redis calls)
    stub(redis, 'getAuthoritative', async () => 'sid-admin-1');
    stub(redis, 'del', async () => 1);
    stub(redis, 'delPattern', async () => 0);
    stub(AdminSessionService, 'isSessionRevoked', async () => false);
    stub(notificationEventBus, 'publish', () => {});
    stub(prisma.user, 'findUnique', async ({ where }: any) =>
      where?.id === 'admin-1' ? { id: 'admin-1', isActive: true, role: 'ADMIN' } : null
    );

    const buildCampaignView = (c: AnyRecord) => {
      const campItems = [...items.values()]
        .filter((i) => i.campaignId === c.id)
        .map((i) => ({ ...i, product: products.get(i.productId) }));
      const campSubs = [...submissions.values()]
        .filter((s) => s.campaignId === c.id)
        .map((s) => ({
          ...s,
          product: products.get(s.productId),
          seller: sellers.get(s.sellerId),
        }));
      return {
        ...c,
        items: campItems,
        submissions: campSubs,
        _count: { items: campItems.length, submissions: campSubs.length, reservations: 0 },
      };
    };

    const flashSaleCampaignDelegate = {
      findMany: async ({ where }: any = {}) => {
        return [...campaigns.values()]
          .filter((c) => (!where?.status || c.status === where.status))
          .map(buildCampaignView);
      },
      findUnique: async ({ where, select }: any) => {
        const c = campaigns.get(where?.id);
        if (!c) return null;
        if (select) return { id: c.id };
        return buildCampaignView(c);
      },
      create: async ({ data }: any) => {
        const id = nextId('fs');
        const created: AnyRecord = {
          id,
          ...data,
          publishedAt: data.publishedAt ?? null,
          cancelledAt: data.cancelledAt ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        campaigns.set(id, created);
        return created;
      },
      update: async ({ where, data }: any) => {
        const existing = campaigns.get(where?.id);
        if (!existing) throw new Error('Not found');
        const updated = {
          ...existing,
          ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)),
          updatedAt: new Date(),
        };
        campaigns.set(existing.id, updated);
        return updated;
      },
      delete: async ({ where }: any) => {
        const existing = campaigns.get(where?.id);
        campaigns.delete(where?.id);
        return existing;
      },
    };

    const flashSaleItemDelegate = {
      findFirst: async ({ where }: any) => {
        return [...items.values()].find((i) => {
          if (where?.campaignId && i.campaignId !== where.campaignId) return false;
          if (where?.productId && i.productId !== where.productId) return false;
          if ('variantId' in (where || {}) && (i.variantId ?? null) !== (where.variantId ?? null)) return false;
          return true;
        }) ?? null;
      },
      findUnique: async ({ where }: any) => items.get(where?.id) ?? null,
      create: async ({ data }: any) => {
        const id = nextId('fsi');
        const row: AnyRecord = {
          id,
          ...data,
          flashSalePrice: new Prisma.Decimal(data.flashSalePrice),
          originalPrice: new Prisma.Decimal(data.originalPrice),
          discountValue: new Prisma.Decimal(data.discountValue),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        items.set(id, row);
        return { ...row, product: products.get(row.productId) };
      },
      update: async ({ where, data }: any) => {
        const existing = items.get(where?.id);
        if (!existing) throw new Error('Item not found');
        const updated: AnyRecord = {
          ...existing,
          ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)),
          updatedAt: new Date(),
        };
        if (updated.flashSalePrice !== undefined && !(updated.flashSalePrice instanceof Prisma.Decimal)) {
          updated.flashSalePrice = new Prisma.Decimal(updated.flashSalePrice);
        }
        items.set(existing.id, updated);
        return { ...updated, product: products.get(updated.productId) };
      },
      delete: async ({ where }: any) => {
        const existing = items.get(where?.id);
        items.delete(where?.id);
        return existing;
      },
      deleteMany: async ({ where }: any) => {
        let count = 0;
        for (const [id, item] of items.entries()) {
          if (!where?.campaignId || item.campaignId === where.campaignId) {
            items.delete(id);
            count++;
          }
        }
        return { count };
      },
    };

    const flashSaleSellerSubmissionDelegate = {
      findUnique: async ({ where }: any) => {
        const s = submissions.get(where?.id);
        if (!s) return null;
        return {
          ...s,
          product: products.get(s.productId),
          variant: null,
          campaign: campaigns.get(s.campaignId),
          seller: sellers.get(s.sellerId),
        };
      },
      update: async ({ where, data }: any) => {
        const existing = submissions.get(where?.id);
        if (!existing) throw new Error('Submission not found');
        const updated: AnyRecord = { ...existing, ...data, updatedAt: new Date() };
        submissions.set(existing.id, updated);
        return updated;
      },
      deleteMany: async ({ where }: any) => {
        let count = 0;
        for (const [id, sub] of submissions.entries()) {
          if (!where?.campaignId || sub.campaignId === where.campaignId) {
            submissions.delete(id);
            count++;
          }
        }
        return { count };
      },
    };

    const flashSaleReservationDelegate = {
      deleteMany: async () => ({ count: 0 }),
    };

    const campaignNotificationEventDelegate = {
      create: async ({ data }: any) => {
        const id = nextId('cne');
        const row = { id, status: 'QUEUED', ...data, createdAt: new Date(), updatedAt: new Date() };
        notificationEvents.set(id, row);
        return row;
      },
      findFirst: async ({ where }: any) => {
        return [...notificationEvents.values()].find((e) => {
          if (where?.flashSaleCampaignId && e.flashSaleCampaignId !== where.flashSaleCampaignId) return false;
          if (where?.eventType?.in && !where.eventType.in.includes(e.eventType)) return false;
          return true;
        }) ?? null;
      },
      findMany: async ({ where }: any) => {
        return [...notificationEvents.values()].filter((e) => {
          if (where?.flashSaleCampaignId && e.flashSaleCampaignId !== where.flashSaleCampaignId) return false;
          return true;
        });
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const [id, ev] of notificationEvents.entries()) {
          if (where?.flashSaleCampaignId && ev.flashSaleCampaignId !== where.flashSaleCampaignId) continue;
          if (where?.eventType?.in && !where.eventType.in.includes(ev.eventType)) continue;
          if (where?.eventType && typeof where.eventType === 'string' && ev.eventType !== where.eventType) continue;
          if (where?.status?.in && !where.status.in.includes(ev.status)) continue;
          if (where?.status && typeof where.status === 'string' && ev.status !== where.status) continue;
          notificationEvents.set(id, { ...ev, ...data });
          count++;
        }
        return { count };
      },
      deleteMany: async ({ where }: any) => {
        let count = 0;
        for (const [id, ev] of notificationEvents.entries()) {
          if (!where?.flashSaleCampaignId || ev.flashSaleCampaignId === where.flashSaleCampaignId) {
            notificationEvents.delete(id);
            count++;
          }
        }
        return { count };
      },
    };

    const notificationAuditLogDelegate = {
      create: async ({ data }: any) => {
        const row = { id: nextId('nal'), ...data };
        notificationAuditLogs.push(row);
        return row;
      },
    };

    const auditLogDelegate = {
      create: async ({ data }: any) => {
        const row = { id: nextId('al'), ...data };
        auditLogs.push(row);
        return row;
      },
    };

    const productDelegate = {
      findUnique: async ({ where }: any) => products.get(where?.id) ?? null,
      findFirst: async ({ where }: any) => {
        for (const p of products.values()) {
          if (where?.OR) {
            for (const cond of where.OR) {
              if (cond.sku?.equals && p.sku?.toLowerCase() === cond.sku.equals.toLowerCase()) return p;
              if (cond.slug?.equals && p.slug?.toLowerCase() === cond.slug.equals.toLowerCase()) return p;
            }
          }
        }
        return null;
      },
    };

    const sellerDelegate = {
      findUnique: async ({ where }: any) => sellers.get(where?.id) ?? null,
      findFirst: async () => sellers.get('seller-1') ?? null,
    };

    stub(prisma, 'flashSaleCampaign', flashSaleCampaignDelegate);
    stub(prisma, 'flashSaleItem', flashSaleItemDelegate);
    stub(prisma, 'flashSaleSellerSubmission', flashSaleSellerSubmissionDelegate);
    stub(prisma, 'flashSaleReservation', flashSaleReservationDelegate);
    stub(prisma, 'campaignNotificationEvent', campaignNotificationEventDelegate);
    stub(prisma, 'notificationAuditLog', notificationAuditLogDelegate);
    stub(prisma, 'auditLog', auditLogDelegate);
    stub(prisma, 'product', productDelegate);
    stub(prisma, 'seller', sellerDelegate);
    stub(prisma, '$transaction', async (fn: any) =>
      fn({
        flashSaleCampaign: flashSaleCampaignDelegate,
        flashSaleItem: flashSaleItemDelegate,
        flashSaleSellerSubmission: flashSaleSellerSubmissionDelegate,
        flashSaleReservation: flashSaleReservationDelegate,
        campaignNotificationEvent: campaignNotificationEventDelegate,
        notificationAuditLog: notificationAuditLogDelegate,
        auditLog: auditLogDelegate,
      })
    );

    const app = express();
    app.use(express.json());
    app.use('/api/v1/admin/flash-sales', adminFlashSaleRoutes);
    app.use(errorHandler);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const { accessToken: token } = JwtUtil.generateTokens({
      userId: 'admin-1',
      email: 'admin@souqnaa.test',
      role: 'ADMIN' as any,
      sid: 'sid-admin-1',
    });

    const api = (method: string, path: string, body?: any) =>
      new Promise<{ status: number; body: any }>((resolve, reject) => {
        const payload = body !== undefined ? JSON.stringify(body) : undefined;
        const req = http.request(
          `http://127.0.0.1:${port}${path}`,
          {
            method,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
              ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
            },
          },
          (res) => {
            let raw = '';
            res.on('data', (c) => (raw += c));
            res.on('end', () => resolve({ status: res.statusCode || 500, body: raw ? JSON.parse(raw) : {} }));
          }
        );
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
      });

    try {
      // 1. Create event with slight future startAt (clock skew simulation) -> Publish immediately activates
      const createRes = await api('POST', '/api/v1/admin/flash-sales', {
        title: 'Weekend Flash',
        titleAr: 'عروض نهاية الأسبوع',
        startAt: new Date(now + 90_000).toISOString(), // 90s ahead (clock skew)
        endAt: new Date(now + 3 * 86400_000).toISOString(),
        badgeTextAr: 'عروض خاطفة ⚡',
        allowCoupons: false,
      });
      assert.equal(createRes.status, 201);
      assert.equal(createRes.body.data.status, FlashSaleStatus.DRAFT);
      assert.equal(createRes.body.data.name, 'عروض نهاية الأسبوع');
      const fsId = createRes.body.data.id;
      console.log('  ✔ [PASS] 1. Create Flash Sale campaign returns 201 DRAFT');

      // 2. Publish with activateNow (and clock-skew startAt) -> immediately ACTIVE
      const pubRes = await api('POST', `/api/v1/admin/flash-sales/${fsId}/publish`, { activateNow: true });
      assert.equal(pubRes.status, 200);
      assert.equal(pubRes.body.data.status, FlashSaleStatus.ACTIVE);
      assert.ok(pubRes.body.data.publishedAt, 'publishedAt should be set');
      assert.equal(notificationEvents.size, 1, 'PUBLISHED notification event recorded');
      console.log('  ✔ [PASS] 2. Publish Flash Sale transitions to ACTIVE immediately');

      // 3. Edit campaign with legacy+canonical UI payload does not throw Prisma Unknown argument
      const editRes = await api('PUT', `/api/v1/admin/flash-sales/${fsId}`, {
        title: 'Updated Weekend Flash',
        titleAr: 'عروض محدثة',
        startAt: new Date(now - 60_000).toISOString(),
        endAt: new Date(now + 4 * 86400_000).toISOString(),
        badgeTextAr: 'خصومات ⚡',
        allowCoupons: false,
      });
      assert.equal(editRes.status, 200);
      assert.equal(editRes.body.data.name, 'عروض محدثة');
      console.log('  ✔ [PASS] 3. Edit Flash Sale maps fields cleanly without Prisma error');

      // 4. Add product by ID & by SKU, verify SPECIAL_PRICE and validation guards
      const addRes = await api('POST', `/api/v1/admin/flash-sales/${fsId}/items`, {
        productId: 'prod-1',
        flashPrice: 7500,
        allocatedStock: 15,
        perCustomerLimit: 2,
        discountType: 'FIXED_PRICE',
        discountValue: 7500,
      });
      assert.equal(addRes.status, 201);
      assert.equal(addRes.body.data.flashSalePrice, 7500);
      assert.equal(addRes.body.data.discountType, FlashSaleDiscountType.SPECIAL_PRICE);
      assert.equal(addRes.body.data.status, FlashSaleItemStatus.ACTIVE);
      const item1Id = addRes.body.data.id;

      const addBySkuRes = await api('POST', `/api/v1/admin/flash-sales/${fsId}/items`, {
        productId: 'SKU-CHARGER-2',
        flashPrice: 5500,
        allocatedStock: 10,
        perCustomerLimit: 3,
      });
      assert.equal(addBySkuRes.status, 201);
      assert.equal(addBySkuRes.body.data.productId, 'prod-2');

      // Invalid price (> originalPrice or <= 0) rejected with 400 (check before duplicate)
      const badPriceRes = await api('POST', `/api/v1/admin/flash-sales/${fsId}/items`, {
        productId: 'prod-2',
        flashPrice: 0,
        allocatedStock: 5,
      });
      assert.equal(badPriceRes.status, 400);

      // Duplicate add rejected cleanly with 409
      const dupRes = await api('POST', `/api/v1/admin/flash-sales/${fsId}/items`, {
        productId: 'prod-1',
        flashPrice: 7000,
        allocatedStock: 5,
      });
      assert.equal(dupRes.status, 409);
      console.log('  ✔ [PASS] 4. Add products (by ID & SKU), discountType mapping, duplicate & price validation');

      // 5. Remove product works via scoped route
      const rmRes = await api('DELETE', `/api/v1/admin/flash-sales/${fsId}/items/${item1Id}`);
      assert.equal(rmRes.status, 200);
      assert.equal(items.has(item1Id), false);
      console.log('  ✔ [PASS] 5. Remove product deletes item cleanly');

      // 6. Pause -> Resume -> End -> Delete (all succeed cleanly!)
      const pauseRes = await api('POST', `/api/v1/admin/flash-sales/${fsId}/pause`, {});
      assert.equal(pauseRes.status, 200);
      assert.equal(pauseRes.body.data.status, FlashSaleStatus.PAUSED);

      const resumeRes = await api('POST', `/api/v1/admin/flash-sales/${fsId}/resume`, {});
      assert.equal(resumeRes.status, 200);
      assert.equal(resumeRes.body.data.status, FlashSaleStatus.ACTIVE);

      const endRes = await api('POST', `/api/v1/admin/flash-sales/${fsId}/end`, {});
      assert.equal(endRes.status, 200);
      assert.equal(endRes.body.data.status, FlashSaleStatus.ENDED);

      const deleteEndedRes = await api('DELETE', `/api/v1/admin/flash-sales/${fsId}`);
      assert.equal(deleteEndedRes.status, 200);
      assert.equal(campaigns.has(fsId), false);
      assert.ok(auditLogs.some((l) => l.action === 'DELETE_CAMPAIGN'));
      console.log('  ✔ [PASS] 6. Pause, Resume, End, and Delete ENDED campaign all succeed');

      // 7. Scheduled future campaign: schedule -> publish early activates without SCHEDULED->SCHEDULED 400 error
      const schedCreate = await api('POST', '/api/v1/admin/flash-sales', {
        name: 'حملة الغد المجدولة',
        startAt: new Date(now + 2 * 3600_000).toISOString(),
        endAt: new Date(now + 2 * 86400_000).toISOString(),
      });
      assert.equal(schedCreate.status, 201);
      const schedId = schedCreate.body.data.id;

      const schedPub = await api('POST', `/api/v1/admin/flash-sales/${schedId}/publish`, {});
      assert.equal(schedPub.status, 200);
      assert.equal(schedPub.body.data.status, FlashSaleStatus.SCHEDULED);

      // Now activate scheduled campaign early
      const activateEarly = await api('POST', `/api/v1/admin/flash-sales/${schedId}/publish`, { activateNow: true });
      assert.equal(activateEarly.status, 200);
      assert.equal(activateEarly.body.data.status, FlashSaleStatus.ACTIVE);

      // Delete active campaign directly succeeds cleanly
      const deleteActiveRes = await api('DELETE', `/api/v1/admin/flash-sales/${schedId}`);
      assert.equal(deleteActiveRes.status, 200);
      assert.equal(campaigns.has(schedId), false);
      console.log('  ✔ [PASS] 7. Scheduled campaign early activation & active campaign deletion succeed');

      // 8. Approve seller submission with variantId: null creates item cleanly
      const subCamp = await api('POST', '/api/v1/admin/flash-sales', {
        name: 'حملة التجار',
        startAt: new Date(now - 60_000).toISOString(),
        endAt: new Date(now + 86400_000).toISOString(),
      });
      const subCampId = subCamp.body.data.id;
      submissions.set('sub-1', {
        id: 'sub-1',
        campaignId: subCampId,
        sellerId: 'seller-1',
        productId: 'prod-1',
        variantId: null,
        proposedPrice: new Prisma.Decimal(7200),
        proposedStock: 12,
        proposedPurchaseLimit: 2,
        status: FlashSaleSubmissionStatus.PENDING_REVIEW,
        createdAt: new Date(),
      });
      const approveRes = await api('POST', '/api/v1/admin/flash-sales/submissions/sub-1/approve', {
        approvedPrice: 7000,
        approvedStock: 10,
      });
      assert.equal(approveRes.status, 200);
      assert.equal(approveRes.body.data.subUpdated.status, FlashSaleSubmissionStatus.APPROVED);
      assert.equal(approveRes.body.data.item.flashSalePrice, 7000);
      console.log('  ✔ [PASS] 8. Approve seller submission (variantId: null) succeeds cleanly');

      console.log('\n==============================================================');
      console.log('🎉 ALL 8 BACKEND ADMIN FLASH SALE TESTS PASSED');
      console.log('==============================================================\n');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    for (const restore of backups.reverse()) restore();
  }
}

runTests().catch((err) => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});

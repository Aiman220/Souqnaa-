import assert from 'assert';
import express from 'express';
import http from 'http';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { categoryRoutes, isOtherCategoryRecord } from '../src/modules/categories/category.routes';
import { errorHandler } from '../src/middleware/error.middleware';
import { AdminSessionService } from '../src/modules/admin/admin-session.service';
import { JwtUtil } from '../src/utils/jwt.util';
import { UserRoleType } from '@prisma/client';

async function runTests() {
  console.log('============================================================');
  console.log('CATEGORY "OTHER" SUBMISSIONS & PROMOTION TEST SUITE');
  console.log('============================================================');

  // 1. Unit tests for isOtherCategoryRecord
  assert.strictEqual(isOtherCategoryRecord({ slug: 'other', nameEn: 'Misc', nameAr: 'متنوع' }), true);
  assert.strictEqual(isOtherCategoryRecord({ slug: 'other-electronics', nameEn: 'Other', nameAr: 'أخرى' }), true);
  assert.strictEqual(isOtherCategoryRecord({ slug: 'home-other', nameEn: 'Custom', nameAr: 'مخصص' }), true);
  assert.strictEqual(isOtherCategoryRecord({ slug: 'misc', nameEn: ' Other ', nameAr: 'مخصص' }), true);
  assert.strictEqual(isOtherCategoryRecord({ slug: 'misc', nameEn: 'Misc', nameAr: 'اخرى' }), true);
  assert.strictEqual(isOtherCategoryRecord({ slug: 'misc', nameEn: 'Misc', nameAr: 'أخرى' }), true);
  assert.strictEqual(isOtherCategoryRecord({ slug: 'smartphones', nameEn: 'Smartphones', nameAr: 'هواتف ذكية' }), false);
  assert.strictEqual(isOtherCategoryRecord(null), false);
  console.log('  ✓ isOtherCategoryRecord matches all "Other" variants accurately');

  // 2. Integration tests against real Express router with in-memory Prisma stub
  const categories = new Map<string, any>([
    [
      'cat-elec',
      { id: 'cat-elec', nameAr: 'إلكترونيات', nameEn: 'Electronics', slug: 'electronics', parentId: null, isActive: true },
    ],
    [
      'cat-home',
      { id: 'cat-home', nameAr: 'المنزل', nameEn: 'Home', slug: 'home', parentId: null, isActive: true },
    ],
    [
      'cat-other-elec',
      {
        id: 'cat-other-elec',
        nameAr: 'أخرى',
        nameEn: 'Other',
        slug: 'other-electronics',
        parentId: 'cat-elec',
        isActive: true,
      },
    ],
    [
      'cat-phones',
      {
        id: 'cat-phones',
        nameAr: 'هواتف',
        nameEn: 'Phones',
        slug: 'phones',
        parentId: 'cat-elec',
        isActive: true,
      },
    ],
    [
      'cat-other-home',
      {
        id: 'cat-other-home',
        nameAr: 'أخرى',
        nameEn: 'Other',
        slug: 'other-home',
        parentId: 'cat-home',
        isActive: true,
      },
    ],
  ]);

  const products: any[] = [
    {
      id: 'prod-1',
      nameAr: 'أواني فخارية يمنية',
      nameEn: 'Yemeni Clay Pots',
      otherProductType: 'أواني فخارية',
      categoryId: 'cat-other-elec',
      store: { id: 'store-1', name: 'متجر التراث' },
      createdAt: new Date('2026-12-10T10:00:00Z'),
    },
    {
      id: 'prod-2',
      nameAr: 'ابريق فخار يدوي',
      nameEn: 'Handmade Clay Jug',
      otherProductType: '  أواني فخارية  ',
      categoryId: 'cat-other-elec',
      store: { id: 'store-2', name: 'متجر صنعاء' },
      createdAt: new Date('2026-12-11T10:00:00Z'),
    },
    {
      id: 'prod-3',
      nameAr: 'منتج بنوع فارغ',
      nameEn: 'Blank type',
      otherProductType: '   ',
      categoryId: 'cat-other-elec',
      store: { id: 'store-2', name: 'متجر صنعاء' },
      createdAt: new Date('2026-12-11T11:00:00Z'),
    },
    {
      id: 'prod-4',
      nameAr: 'غطاء هاتف مخصص',
      nameEn: 'Custom Phone Case',
      otherProductType: 'أغطية فاخرة',
      categoryId: 'cat-other-elec',
      store: { id: 'store-1', name: 'متجر التراث' },
      createdAt: new Date('2026-12-12T10:00:00Z'),
    },
    {
      id: 'prod-5',
      nameAr: 'زهرية أخرى',
      nameEn: 'Other Vase',
      otherProductType: 'أواني فخارية',
      categoryId: 'cat-other-home',
      store: { id: 'store-3', name: 'متجر المنزل' },
      createdAt: new Date('2026-12-12T12:00:00Z'),
    },
  ];

  const attachCategory = (catId: string) => {
    const cat = categories.get(catId);
    if (!cat) return null;
    const parent = cat.parentId ? categories.get(cat.parentId) || null : null;
    return { ...cat, parent };
  };

  let createdCounter = 1;
  const origCatFindUnique = prisma.category.findUnique.bind(prisma.category);
  const origCatCreate = prisma.category.create.bind(prisma.category);
  const origProdFindMany = prisma.product.findMany.bind(prisma.product);
  const origProdUpdateMany = prisma.product.updateMany.bind(prisma.product);
  const origUserFindUnique = prisma.user.findUnique.bind(prisma.user);
  const origTransaction = prisma.$transaction.bind(prisma);
  const origGetAuthoritative = redis.getAuthoritative.bind(redis);
  const origIsSessionRevoked = AdminSessionService.isSessionRevoked.bind(AdminSessionService);

  const txStub = {
    category: {
      create: async ({ data }: any) => {
        const record = { id: `cat-new-${createdCounter++}`, ...data };
        categories.set(record.id, record);
        return record;
      },
    },
    product: {
      findMany: async ({ where }: any) => filterProducts(where),
      updateMany: async ({ where, data }: any) => updateProducts(where, data),
    },
  };

  function filterProducts(where: any) {
    return products
      .filter((p) => {
        if (where?.otherProductType?.not === null && p.otherProductType === null) return false;
        if (where?.OR) {
          const cat = attachCategory(p.categoryId);
          const matchesOr = where.OR.some((clause: any) => {
            if (clause.categoryId && p.categoryId === clause.categoryId) return true;
            if (clause.category?.parentId && cat?.parentId === clause.category.parentId) return true;
            return false;
          });
          if (!matchesOr) return false;
        }
        return true;
      })
      .map((p) => ({
        ...p,
        category: attachCategory(p.categoryId),
      }));
  }

  function updateProducts(where: any, data: any) {
    const ids = new Set<string>(where?.id?.in || []);
    let count = 0;
    for (const p of products) {
      if (ids.has(p.id)) {
        if (data.categoryId !== undefined) p.categoryId = data.categoryId;
        if (Object.prototype.hasOwnProperty.call(data, 'otherProductType')) {
          p.otherProductType = data.otherProductType;
        }
        count++;
      }
    }
    return { count };
  }

  (prisma.category as any).findUnique = async ({ where }: any) => {
    if (where?.id) return categories.get(where.id) || null;
    if (where?.slug) {
      for (const c of categories.values()) {
        if (c.slug === where.slug) return c;
      }
      return null;
    }
    return null;
  };
  (prisma.category as any).create = txStub.category.create;
  (prisma.product as any).findMany = async ({ where }: any) => filterProducts(where);
  (prisma.product as any).updateMany = async ({ where, data }: any) => updateProducts(where, data);
  (prisma.user as any).findUnique = async ({ where }: any) => {
    if (where?.id === 'admin-1') {
      return { id: 'admin-1', isActive: true, role: UserRoleType.ADMIN };
    }
    return null;
  };
  (prisma as any).$transaction = async (fn: any) => fn(txStub);

  const tokens = JwtUtil.generateTokens({
    userId: 'admin-1',
    email: 'admin@souqnaa.test',
    role: UserRoleType.ADMIN,
  });
  (redis as any).getAuthoritative = async () => tokens.sessionId;
  (AdminSessionService as any).isSessionRevoked = async () => false;

  const app = express();
  app.use(express.json());
  app.use('/api/v1/categories', categoryRoutes);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1/categories`;
  const adminToken = tokens.accessToken;

  const apiFetch = async (method: string, path: string, body?: any): Promise<{ status: number; json: any }> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json: any = await res.json();
    return { status: res.status, json };
  };

  try {
    // A. GET /admin/other-submissions
    const listRes = await apiFetch('GET', '/admin/other-submissions');
    assert.strictEqual(listRes.status, 200);
    assert.strictEqual(listRes.json.data.totalSubmissions, 4, 'Blank whitespace type must be filtered out');
    const grouped = listRes.json.data.groupedSubmissions;
    assert.strictEqual(grouped.length, 3, 'Should group into 3 (parent, type) buckets');

    const elecClay = grouped.find(
      (g: any) => g.parentCategoryId === 'cat-elec' && g.otherProductType === 'أواني فخارية'
    );
    assert.ok(elecClay, 'Grouped entry must include parentCategoryId and trimmed otherProductType');
    assert.strictEqual(elecClay.parentCategoryNameAr, 'إلكترونيات');
    assert.strictEqual(elecClay.parentCategoryNameEn, 'Electronics');
    assert.strictEqual(elecClay.count, 2, 'Whitespace-padded duplicates must merge into same group');
    assert.strictEqual(elecClay.sampleProducts.length, 2);
    assert.strictEqual(elecClay.products.length, 2);
    console.log('  ✓ GET /admin/other-submissions filters blanks, merges whitespace duplicates, returns UI & legacy fields');

    // B. POST /admin/promote-other with Arabic nameEn (auto-slug) and parentCategoryId alias -> promoted as subcategory under home
    const promoteRes = await apiFetch('POST', '/admin/promote-other', {
      parentCategoryId: 'cat-home',
      sourceParentId: 'cat-elec',
      otherProductType: 'أواني فخارية',
      nameAr: 'أواني فخارية',
      nameEn: 'أواني فخارية',
    });
    assert.strictEqual(promoteRes.status, 201);
    assert.strictEqual(promoteRes.json.data.migratedProductsCount, 2);
    assert.ok(
      /^subcat-[a-z0-9]+$/.test(promoteRes.json.data.newSubcategory.slug),
      `Expected safe ASCII auto-slug, got ${promoteRes.json.data.newSubcategory.slug}`
    );
    assert.strictEqual(promoteRes.json.data.newSubcategory.parentId, 'cat-home');
    assert.strictEqual(products.find((p) => p.id === 'prod-1').otherProductType, null);
    assert.strictEqual(products.find((p) => p.id === 'prod-2').otherProductType, null);
    assert.strictEqual(products.find((p) => p.id === 'prod-5').otherProductType, 'أواني فخارية', 'Other parent bucket must stay untouched');
    console.log('  ✓ POST /admin/promote-other creates safe ASCII slug, supports sourceParentId, clears otherProductType, scopes by parent');

    // C. POST /admin/promote-other promoting to root category (parentId: null) with explicit slug
    const promoteRootRes = await apiFetch('POST', '/admin/promote-other', {
      parentId: null,
      sourceParentId: 'cat-home',
      otherProductType: 'أواني فخارية',
      nameAr: 'خزفيات منزلية',
      nameEn: 'Home Ceramics',
      slug: 'home-ceramics',
    });
    assert.strictEqual(promoteRootRes.status, 201);
    assert.strictEqual(promoteRootRes.json.data.newSubcategory.parentId, null);
    assert.strictEqual(promoteRootRes.json.data.newSubcategory.slug, 'home-ceramics');
    assert.strictEqual(promoteRootRes.json.data.migratedProductsCount, 1);
    assert.strictEqual(products.find((p) => p.id === 'prod-5').otherProductType, null);
    console.log('  ✓ POST /admin/promote-other supports promoting directly to a root category (parentId: null)');

    // D. Duplicate explicit slug returns 400
    const dupSlugRes = await apiFetch('POST', '/admin/promote-other', {
      parentId: 'cat-elec',
      otherProductType: 'أغطية فاخرة',
      nameAr: 'أغطية فاخرة',
      nameEn: 'Luxury Cases',
      slug: 'home-ceramics',
    });
    assert.strictEqual(dupSlugRes.status, 400);
    console.log('  ✓ POST /admin/promote-other rejects duplicate explicit slug with 400');

    // E. POST /admin/reclassify-other clears otherProductType when moving to an official subcategory
    const reclassifyRes = await apiFetch('POST', '/admin/reclassify-other', {
      parentId: 'cat-elec',
      otherProductType: 'أغطية فاخرة',
      targetCategoryId: 'cat-phones',
    });
    assert.strictEqual(reclassifyRes.status, 200);
    assert.strictEqual(reclassifyRes.json.data.migratedProductsCount, 1);
    const prod4 = products.find((p) => p.id === 'prod-4');
    assert.strictEqual(prod4.categoryId, 'cat-phones');
    assert.strictEqual(prod4.otherProductType, null);
    console.log('  ✓ POST /admin/reclassify-other migrates product and clears otherProductType');

    // F. Confirm pending queue is now empty!
    const afterRes = await apiFetch('GET', '/admin/other-submissions');
    assert.strictEqual(afterRes.status, 200);
    assert.strictEqual(afterRes.json.data.totalSubmissions, 0);
    assert.strictEqual(afterRes.json.data.groupedSubmissions.length, 0);
    console.log('  ✓ Pending queue is empty after promoting and reclassifying all submissions');

    console.log('============================================================');
    console.log('ALL BACKEND TESTS PASSED (7/7).');
    console.log('============================================================');
  } finally {
    server.close();
    (prisma.category as any).findUnique = origCatFindUnique;
    (prisma.category as any).create = origCatCreate;
    (prisma.product as any).findMany = origProdFindMany;
    (prisma.product as any).updateMany = origProdUpdateMany;
    (prisma.user as any).findUnique = origUserFindUnique;
    (prisma as any).$transaction = origTransaction;
    (redis as any).getAuthoritative = origGetAuthoritative;
    (AdminSessionService as any).isSessionRevoked = origIsSessionRevoked;
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});

import './isolated-test-env';
import assert from 'node:assert/strict';
import http from 'http';
import express from 'express';
import { FlashSaleItemStatus, FlashSaleStatus, FlashSaleSubmissionStatus, Prisma } from '@prisma/client';
import { sellerFlashSaleRoutes } from '../src/modules/flash-sales/seller-flash-sale.routes';
import { flashSaleService } from '../src/modules/flash-sales/flash-sale.service';
import { errorHandler } from '../src/middleware/error.middleware';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { JwtUtil } from '../src/utils/jwt.util';
import { campaignNotificationService } from '../src/modules/promotions/services/campaign-notification.service';

async function runTests() {
  console.log('\n==============================================================');
  console.log('⚡ SOUQNAA — SELLER FLASH SALE COUNTS & ANALYTICS TEST SUITE');
  console.log('==============================================================\n');

  const backups: Array<() => void> = [];
  const stub = (obj: any, key: string, impl: any) => {
    const orig = obj[key];
    obj[key] = impl;
    backups.push(() => {
      obj[key] = orig;
    });
  };

  let capturedListInclude: any = null;
  let capturedDetailInclude: any = null;

  try {
    const now = Date.now();
    const campaign = {
      id: 'camp-1',
      name: 'تخفيضات الجمعة',
      slug: 'friday-deals',
      status: FlashSaleStatus.ACTIVE,
      startAt: new Date(now - 60_000),
      endAt: new Date(now + 3_600_000),
      sellerNotificationTargeting: null,
      notificationEvents: [],
    };

    const itemsData = [
      {
        id: 'item-active-1',
        campaignId: 'camp-1',
        sellerId: 'seller-1',
        productId: 'prod-1',
        status: FlashSaleItemStatus.ACTIVE,
        allocatedStock: 10,
        reservedStock: 2,
        soldStock: 5,
        remainingStock: 3,
        flashSalePrice: new Prisma.Decimal(5000),
        campaign: { id: 'camp-1', name: campaign.name, status: campaign.status, startAt: campaign.startAt, endAt: campaign.endAt },
        product: { id: 'prod-1', nameAr: 'سماعة لاسلكية' },
      },
      {
        id: 'item-soldout-2',
        campaignId: 'camp-1',
        sellerId: 'seller-1',
        productId: 'prod-2',
        status: FlashSaleItemStatus.SOLD_OUT,
        allocatedStock: 5,
        reservedStock: 1,
        soldStock: 4,
        remainingStock: 0,
        flashSalePrice: new Prisma.Decimal(10000),
        campaign: { id: 'camp-1', name: campaign.name, status: campaign.status, startAt: campaign.startAt, endAt: campaign.endAt },
        product: { id: 'prod-2', nameAr: 'شاحن سريع' },
      },
      {
        id: 'item-rejected-3',
        campaignId: 'camp-1',
        sellerId: 'seller-1',
        productId: 'prod-3',
        status: FlashSaleItemStatus.REJECTED,
        allocatedStock: 100,
        reservedStock: 50,
        soldStock: 20,
        remainingStock: 30,
        flashSalePrice: new Prisma.Decimal(1000),
        campaign: { id: 'camp-1', name: campaign.name, status: campaign.status, startAt: campaign.startAt, endAt: campaign.endAt },
        product: { id: 'prod-3', nameAr: 'منتج مرفوض' },
      },
      {
        id: 'item-pending-4',
        campaignId: 'camp-1',
        sellerId: 'seller-1',
        productId: 'prod-4',
        status: FlashSaleItemStatus.PENDING,
        allocatedStock: 20,
        reservedStock: 5,
        soldStock: 0,
        remainingStock: 15,
        flashSalePrice: new Prisma.Decimal(2000),
        campaign: { id: 'camp-1', name: campaign.name, status: campaign.status, startAt: campaign.startAt, endAt: campaign.endAt },
        product: { id: 'prod-4', nameAr: 'منتج معلق' },
      },
    ];

    const submissionsData = [
      { id: 'sub-1', campaignId: 'camp-1', sellerId: 'seller-1', status: FlashSaleSubmissionStatus.APPROVED },
      { id: 'sub-2', campaignId: 'camp-1', sellerId: 'seller-1', status: FlashSaleSubmissionStatus.PENDING_REVIEW },
      { id: 'sub-3', campaignId: 'camp-1', sellerId: 'seller-1', status: FlashSaleSubmissionStatus.REJECTED },
    ];

    stub(redis, 'getAuthoritative', async () => 'sid-seller-1');
    stub(prisma.user, 'findUnique', async ({ where }: any) =>
      where?.id === 'user-seller-1'
        ? { id: 'user-seller-1', isActive: true, role: 'SELLER' }
        : null
    );
    stub(prisma.seller, 'findUnique', async ({ where }: any) =>
      where?.userId === 'user-seller-1' ? { id: 'seller-1' } : null
    );
    stub(campaignNotificationService, 'isSellerEligibleForTargeting', async () => true);
    stub(prisma.campaignNotificationRecipient, 'findFirst', async () => null);
    stub(prisma.flashSaleCampaign, 'findMany', async (args: any) => {
      capturedListInclude = args?.include;
      return [
        {
          ...campaign,
          submissions: submissionsData.filter((s) => s.sellerId === 'seller-1'),
          _count: { items: 2, submissions: 3 },
        },
      ];
    });
    stub(prisma.flashSaleCampaign, 'findUnique', async (args: any) => {
      capturedDetailInclude = args?.include;
      if (args?.where?.id !== 'camp-1') return null;
      return {
        ...campaign,
        submissions: submissionsData.filter((s) => s.sellerId === 'seller-1'),
        _count: { items: 2, submissions: 3 },
      };
    });
    stub(prisma.flashSaleItem, 'findMany', async () => itemsData);
    stub(prisma.flashSaleSellerSubmission, 'findMany', async () => submissionsData);

    const app = express();
    app.use(express.json());
    app.use('/api/v1/seller/flash-sales', sellerFlashSaleRoutes);
    app.use(errorHandler);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as any).port;
    const baseUrl = `http://127.0.0.1:${port}/api/v1/seller/flash-sales`;
    const { accessToken } = JwtUtil.generateTokens({
      userId: 'user-seller-1',
      email: 'seller@souqnaa.test',
      role: 'SELLER',
      sid: 'sid-seller-1',
    });

    const getJson = async (path: string) => {
      const res = await fetch(`${baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const body = (await res.json()) as any;
      return { status: res.status, body };
    };

    try {
      // 1. GET /api/v1/seller/flash-sales selects filtered _count.items & _count.submissions
      const listRes = await getJson('');
      assert.equal(listRes.status, 200);
      assert.equal(listRes.body.data.campaigns.length, 1);
      assert.equal(listRes.body.data.campaigns[0]._count.items, 2);
      assert.equal(listRes.body.data.campaigns[0]._count.submissions, 3);
      assert.equal(listRes.body.data.campaigns[0].items, undefined);
      assert.deepEqual(
        capturedListInclude._count.select.items.where.status.notIn,
        [FlashSaleItemStatus.PENDING, FlashSaleItemStatus.REJECTED]
      );
      assert.deepEqual(capturedListInclude._count.select.submissions.where, {
        sellerId: 'seller-1',
      });
      console.log('✓ 1. GET /seller/flash-sales returns filtered approved items & seller submissions _count');

      // 2. GET /api/v1/seller/flash-sales/:id includes the same _count block
      const detailRes = await getJson('/camp-1');
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.body.data._count.items, 2);
      assert.equal(detailRes.body.data._count.submissions, 3);
      assert.deepEqual(
        capturedDetailInclude._count.select.items.where.status.notIn,
        [FlashSaleItemStatus.PENDING, FlashSaleItemStatus.REJECTED]
      );
      assert.deepEqual(capturedDetailInclude._count.select.submissions.where, {
        sellerId: 'seller-1',
      });
      console.log('✓ 2. GET /seller/flash-sales/:id returns filtered approved items & seller submissions _count');

      // 3. getSellerAnalytics excludes PENDING/REJECTED items and returns canonical + compatible fields
      const directAnalytics = await flashSaleService.getSellerAnalytics('seller-1');
      assert.equal(directAnalytics.totalSubmissions, 3);
      assert.equal(directAnalytics.approvedProducts, 2);
      assert.equal(directAnalytics.activeItemsCount, 1);
      assert.equal(directAnalytics.totalAllocatedStock, 15);
      assert.equal(directAnalytics.totalReservedStock, 3);
      assert.equal(directAnalytics.totalReservations, 3);
      assert.equal(directAnalytics.totalSoldUnits, 9);
      assert.equal(directAnalytics.totalUnitsSold, 9);
      assert.equal(directAnalytics.totalRevenue, 65000);
      assert.equal(directAnalytics.sellThroughRate, 60);
      assert.equal(directAnalytics.campaigns.length, 2);
      assert.equal(directAnalytics.campaigns[0].allocatedStock, 10);
      assert.equal(directAnalytics.campaigns[0].reservedStock, 2);
      console.log('✓ 3. getSellerAnalytics computes accurate approved/active/sold/reserved/revenue/sellThrough metrics');

      // 4. GET /api/v1/seller/flash-sales/analytics returns the exact payload
      const analyticsRes = await getJson('/analytics');
      assert.equal(analyticsRes.status, 200);
      assert.equal(analyticsRes.body.data.approvedProducts, 2);
      assert.equal(analyticsRes.body.data.activeItemsCount, 1);
      assert.equal(analyticsRes.body.data.totalSoldUnits, 9);
      assert.equal(analyticsRes.body.data.totalUnitsSold, 9);
      assert.equal(analyticsRes.body.data.totalReservedStock, 3);
      assert.equal(analyticsRes.body.data.totalReservations, 3);
      assert.equal(analyticsRes.body.data.totalRevenue, 65000);
      assert.equal(analyticsRes.body.data.sellThroughRate, 60);
      console.log('✓ 4. GET /seller/flash-sales/analytics returns consistent seller analytics contract');

      console.log('\n✅ All 4 seller flash sale count/analytics assertions passed.\n');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    for (const restore of backups.reverse()) restore();
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});

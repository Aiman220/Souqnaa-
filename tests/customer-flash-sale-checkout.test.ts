import './isolated-test-env';
import assert from 'node:assert/strict';
import http from 'http';
import express from 'express';
import { FlashSaleItemStatus, FlashSaleReservationStatus, FlashSaleStatus, Prisma } from '@prisma/client';
import { customerFlashSaleRoutes } from '../src/modules/flash-sales/flash-sale.routes';
import { flashSaleService } from '../src/modules/flash-sales/flash-sale.service';
import { cartRoutes } from '../src/modules/cart/cart.routes';
import { errorHandler } from '../src/middleware/error.middleware';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { JwtUtil } from '../src/utils/jwt.util';
import { RemoteConfigService } from '../src/modules/remote-config/remote-config.service';
import { CartAbandonmentJob } from '../src/services/jobs/cart-abandonment.job';

type AnyRecord = Record<string, any>;

async function runTests() {
  console.log('\n==============================================================');
  console.log('⚡ SOUQNAA — CUSTOMER FLASH SALE BOOKING & DISCOUNT TEST SUITE');
  console.log('==============================================================\n');

  const backups: Array<() => void> = [];
  const stub = (obj: any, key: string, impl: any) => {
    const orig = obj[key];
    obj[key] = impl;
    backups.push(() => {
      obj[key] = orig;
    });
  };

  let capturedActiveInclude: any = null;
  let atomicCalls = 0;

  try {
    const now = Date.now();
    const campaign: AnyRecord = {
      id: 'camp-1',
      name: 'فلاش سيل المساء',
      status: FlashSaleStatus.ACTIVE,
      startAt: new Date(now - 60_000),
      endAt: new Date(now + 3_600_000),
    };

    const flashItem: AnyRecord = {
      id: 'fs-item-1',
      campaignId: 'camp-1',
      productId: 'prod-1',
      variantId: null,
      originalPrice: new Prisma.Decimal(10000),
      flashSalePrice: new Prisma.Decimal(6500),
      allocatedStock: 2,
      reservedStock: 1, // occupied by expired stale hold initially for stale-flush test
      soldStock: 0,
      remainingStock: 1,
      perCustomerLimit: 1,
      status: FlashSaleItemStatus.ACTIVE,
      campaign,
      product: {
        id: 'prod-1',
        storeId: 'store-1',
        nameAr: 'سماعة ألعاب',
        nameEn: 'Gaming Headset',
        price: new Prisma.Decimal(10000),
        images: [{ url: 'https://example.com/h.jpg', isPrimary: false }],
        store: { id: 'store-1', sellerId: 'seller-1', name: 'متجر الألعاب', cashOnDeliveryEnabled: true },
        inventory: { quantity: 0, reserved: 0 },
      },
      variant: null,
    };

    const reservations = new Map<string, AnyRecord>();
    const cartItems: AnyRecord[] = [];
    let seq = 1;
    let convertOnlyMode = false;

    stub(redis, 'getAuthoritative', async () => 'sid-cust-1');
    stub(RemoteConfigService.getInstance(), 'isFeatureActive', async () => false);
    stub(CartAbandonmentJob, 'onCartUpdated', async () => {});

    stub(prisma.user, 'findUnique', async ({ where }: any) =>
      where?.id === 'cust-1' ? { id: 'cust-1', isActive: true, role: 'CUSTOMER' } : null
    );
    stub(prisma.flashSaleCampaign, 'findMany', async (args: any) => {
      capturedActiveInclude = args?.include;
      return [{ ...campaign, items: [flashItem] }];
    });
    stub(prisma.flashSaleItem, 'findUnique', async ({ where }: any) =>
      where?.id === flashItem.id ? { ...flashItem } : null
    );
    stub(prisma.flashSaleItem, 'findFirst', async () => ({ ...flashItem }));
    stub(prisma.flashSaleItem, 'update', async ({ data }: any) => {
      Object.assign(flashItem, data);
      return { ...flashItem };
    });

    stub(prisma.flashSaleReservation, 'findUnique', async ({ where }: any) => {
      if (where?.id) {
        const found = reservations.get(where.id);
        return found ? { ...found, flashSaleItem: { ...flashItem } } : null;
      }
      if (where?.idempotencyKey) {
        const found = [...reservations.values()].find((r) => r.idempotencyKey === where.idempotencyKey);
        return found ?? null;
      }
      return null;
    });
    stub(prisma.flashSaleReservation, 'findFirst', async ({ where }: any) => {
      const current = new Date();
      return (
        [...reservations.values()].find((r) => {
          if (where?.flashSaleItemId && r.flashSaleItemId !== where.flashSaleItemId) return false;
          if (where?.customerId && r.customerId !== where.customerId) return false;
          if (where?.status && r.status !== where.status) return false;
          if (where?.expiresAt?.gt && !(r.expiresAt > where.expiresAt.gt)) return false;
          if (where?.expiresAt?.lt && !(r.expiresAt < where.expiresAt.lt)) return false;
          return r.expiresAt > current || Boolean(where?.expiresAt?.lt);
        }) ?? null
      );
    });
    stub(prisma.flashSaleReservation, 'findMany', async ({ where }: any) => {
      return [...reservations.values()].filter((r) => {
        if (where?.flashSaleItemId && r.flashSaleItemId !== where.flashSaleItemId) return false;
        if (where?.status && r.status !== where.status) return false;
        if (where?.expiresAt?.lt && !(r.expiresAt < where.expiresAt.lt)) return false;
        return true;
      });
    });
    stub(prisma.flashSaleReservation, 'aggregate', async ({ where }: any) => {
      const sum = [...reservations.values()]
        .filter((r) => {
          if (where?.flashSaleItemId && r.flashSaleItemId !== where.flashSaleItemId) return false;
          if (where?.customerId && r.customerId !== where.customerId) return false;
          if (where?.status && r.status !== where.status) return false;
          if (where?.expiresAt?.gt && !(r.expiresAt > where.expiresAt.gt)) return false;
          return true;
        })
        .reduce((acc, r) => acc + r.quantity, 0);
      return { _sum: { quantity: sum } };
    });
    stub(prisma.flashSaleReservation, 'create', async ({ data }: any) => {
      const id = `res-${seq++}`;
      const row = { id, ...data, createdAt: new Date(), updatedAt: new Date() };
      reservations.set(id, row);
      return row;
    });
    stub(prisma.flashSaleReservation, 'update', async ({ where, data }: any) => {
      const existing = reservations.get(where.id);
      const updated = { ...existing, ...data, updatedAt: new Date() };
      reservations.set(where.id, updated);
      return updated;
    });

    stub(prisma, '$queryRaw', async () => {
      atomicCalls++;
      if (convertOnlyMode) return [];
      const available = flashItem.allocatedStock - flashItem.reservedStock - flashItem.soldStock;
      if (available < 1 || flashItem.status !== FlashSaleItemStatus.ACTIVE) {
        return [];
      }
      flashItem.reservedStock += 1;
      flashItem.remainingStock = flashItem.allocatedStock - flashItem.reservedStock - flashItem.soldStock;
      return [
        {
          id: flashItem.id,
          allocatedStock: flashItem.allocatedStock,
          reservedStock: flashItem.reservedStock,
          soldStock: flashItem.soldStock,
          remainingStock: flashItem.remainingStock,
        },
      ];
    });

    stub(prisma, '$transaction', async (fn: any) => {
      const tx = {
        flashSaleReservation: prisma.flashSaleReservation,
        $executeRaw: async () => {
          // Simulate releasing expired reservation back into available pool
          flashItem.reservedStock = Math.max(0, flashItem.reservedStock - 1);
          flashItem.remainingStock = flashItem.allocatedStock - flashItem.reservedStock - flashItem.soldStock;
          if (flashItem.status === FlashSaleItemStatus.SOLD_OUT) {
            flashItem.status = FlashSaleItemStatus.ACTIVE;
          }
          return 1;
        },
      };
      return await fn(tx);
    });

    stub(prisma.product, 'findUnique', async () => ({
      id: 'prod-1',
      price: new Prisma.Decimal(10000),
      storeId: 'store-1',
      isActive: true,
      inventory: { quantity: 0, reserved: 0 }, // zero regular inventory, only flash sale stock!
      variants: [],
    }));
    stub(prisma.cart, 'upsert', async () => ({ id: 'cart-1' }));
    stub(prisma.cartItem, 'findFirst', async () => null);
    stub(prisma.cartItem, 'create', async ({ data }: any) => {
      const row = { id: `ci-${seq++}`, ...data };
      cartItems.push(row);
      return row;
    });
    stub(prisma.cartItem, 'aggregate', async () => ({
      _sum: { quantity: cartItems.reduce((s, it) => s + it.quantity, 0) },
    }));

    // 1. Seed a stale expired hold occupying all remaining stock
    flashItem.allocatedStock = 1;
    flashItem.reservedStock = 1;
    flashItem.remainingStock = 0;
    reservations.set('res-expired', {
      id: 'res-expired',
      flashSaleItemId: flashItem.id,
      campaignId: campaign.id,
      customerId: 'other-cust',
      quantity: 1,
      unitPrice: new Prisma.Decimal(6500),
      totalAmount: new Prisma.Decimal(6500),
      status: FlashSaleReservationStatus.RESERVED,
      expiresAt: new Date(Date.now() - 60_000),
    });

    const app = express();
    app.use(express.json());
    app.use('/api/v1/flash-sales', customerFlashSaleRoutes);
    app.use('/api/v1/cart', cartRoutes);
    app.use(errorHandler);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as any).port;
    const { accessToken } = JwtUtil.generateTokens({
      userId: 'cust-1',
      email: 'cust@souqnaa.test',
      role: 'CUSTOMER',
      sid: 'sid-cust-1',
    });

    try {
      // Test 1: GET /api/v1/flash-sales/active exposes complete store/seller/variant/image includes
      const activeRes = await fetch(`http://127.0.0.1:${port}/api/v1/flash-sales/active`);
      assert.equal(activeRes.status, 200);
      assert.equal(capturedActiveInclude.items.include.variant, true);
      assert.equal(capturedActiveInclude.items.include.product.include.store.select.sellerId, true);
      assert.equal(capturedActiveInclude.items.include.product.include.store.select.cashOnDeliveryEnabled, true);
      assert.ok(Array.isArray(capturedActiveInclude.items.include.product.include.images.orderBy));
      console.log('✓ 1. GET /flash-sales/active includes sellerId, COD flag, variant, and ordered images');

      // Test 2: reserveStock flushes expired ghost hold and succeeds atomically
      const reserveRes1 = await fetch(`http://127.0.0.1:${port}/api/v1/flash-sales/items/${flashItem.id}/reserve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ quantity: 1, idempotencyKey: 'key-1' }),
      });
      const reserveBody1 = (await reserveRes1.json()) as any;
      assert.equal(reserveRes1.status, 200);
      assert.equal(reserveBody1.data.unitPrice, 6500);
      assert.equal(reservations.get('res-expired')?.status, FlashSaleReservationStatus.EXPIRED);
      assert.ok(atomicCalls >= 2, 'should retry atomic reserve after releasing expired hold');
      console.log('✓ 2. reserveStock releases expired hold and books item at discounted price');

      // Test 3: Re-clicking reserve with a new idempotencyKey reuses the customer's active hold instead of throwing limit error
      const reserveRes2 = await fetch(`http://127.0.0.1:${port}/api/v1/flash-sales/items/${flashItem.id}/reserve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ quantity: 1, idempotencyKey: 'key-2' }),
      });
      const reserveBody2 = (await reserveRes2.json()) as any;
      assert.equal(reserveRes2.status, 200);
      assert.equal(reserveBody2.data.id, reserveBody1.data.id);
      console.log('✓ 3. Re-tapping reserve reuses active customer hold (no false limit error)');

      // Test 4: Cart add allows valid flash sale reservation even if regular inventory.quantity === 0
      const cartRes = await fetch(`http://127.0.0.1:${port}/api/v1/cart/items`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          productId: 'prod-1',
          quantity: 1,
          isFlashSale: true,
          flashSaleItemId: flashItem.id,
          flashSaleReservationId: reserveBody1.data.id,
        }),
      });
      const cartBody = (await cartRes.json()) as any;
      assert.equal(cartRes.status, 200);
      assert.equal(cartBody.data.item.isFlashSale, true);
      assert.equal(cartBody.data.item.flashSaleUnitPrice, 6500);
      console.log('✓ 4. POST /cart/items accepts flash sale reservation with zero regular inventory');

      // Test 5: Already-CONVERTED reservation reaching perCustomerLimit still rejects cleanly
      reservations.set(reserveBody1.data.id, {
        ...reservations.get(reserveBody1.data.id),
        status: FlashSaleReservationStatus.CONVERTED,
      });
      convertOnlyMode = true;
      await assert.rejects(
        () =>
          flashSaleService.reserveStock({
            flashSaleItemId: flashItem.id,
            customerId: 'cust-1',
            quantity: 1,
            idempotencyKey: 'key-3',
          }),
        (err: any) => err?.code === 'FLASH_SALE_CUSTOMER_LIMIT_REACHED'
      );
      console.log('✓ 5. Already-converted purchase still enforces perCustomerLimit');

      console.log('\n✅ All 5 customer flash sale booking/discount assertions passed.\n');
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

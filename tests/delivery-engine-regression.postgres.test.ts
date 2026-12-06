/**
 * SOUQNA — Comprehensive Delivery Engine Regression Suite (Isolated PostgreSQL + Real Express Routes)
 *
 * Exercises actual Express route handlers (`createApp()`), Prisma, Redis cache wrapper,
 * HeavyDeliveryService, DeliveryFeeService, DeliveryQuoteService, GuestService, and Order creation
 * against the isolated local PostgreSQL test database (`assertIsolatedPostgresTarget`).
 */

if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = 'test';
}
import { assertIsolatedPostgresTarget } from './test-postgres-target';
import http from 'http';
import crypto from 'crypto';
import assert from 'node:assert/strict';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { createApp } from '../src/app';
import { JwtUtil } from '../src/utils/jwt.util';
import { heavyDeliveryService } from '../src/services/delivery/heavy-delivery.service';
import { deliveryFeeService } from '../src/services/delivery/delivery-fee.service';
import { deliveryServiceabilityService } from '../src/services/delivery/delivery-serviceability.service';
import { RemoteConfigService } from '../src/modules/remote-config/remote-config.service';

async function httpJson(
  baseUrl: string,
  method: string,
  path: string,
  body?: any,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function run(): Promise<void> {
  await assertIsolatedPostgresTarget(prisma);

  const suffix = crypto.randomUUID().slice(0, 8);
  const runTag = `dlv_reg_${suffix}`;
  const phoneDigits = `${Math.floor(100000000 + Math.random() * 899999999)}`;

  const createdOrderIds: string[] = [];
  const createdProductIds: string[] = [];
  const createdStoreIds: string[] = [];
  const createdSellerIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdAddressIds: string[] = [];
  let createdZoneIds: string[] = [];
  let createdSlotIds: string[] = [];
  let createdVehicleIds: string[] = [];
  let createdRouteId: string | null = null;
  let originalSettings: any = null;
  let originalFlags: Array<{ key: string; enabled: boolean }> = [];

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addressInfo = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addressInfo.port}`;

  try {
    console.log('================================================================');
    console.log('SOUQNAA — DELIVERY ENGINE END-TO-END REGRESSION (ISOLATED PG)');
    console.log('================================================================');

    // Capture existing deliverySettings & delivery feature flags so we can restore safely
    originalSettings = await prisma.deliverySettings.findFirst();
    const deliveryFlagKeys = ['standard_delivery', 'scheduled_delivery', 'express_delivery'];
    originalFlags = await prisma.featureFlag.findMany({
      where: { key: { in: deliveryFlagKeys } },
      select: { key: true, enabled: true },
    });
    for (const key of deliveryFlagKeys) {
      await prisma.featureFlag.upsert({
        where: { key },
        update: { enabled: true },
        create: { key, enabled: true, displayNameAr: key, displayNameEn: key },
      });
    }
    RemoteConfigService.getInstance().invalidateCache();

    // Ensure baseline delivery configuration exists in souqnaa_test
    if (!originalSettings) {
      await prisma.deliverySettings.create({
        data: {
          multiVendorPolicy: 'PER_SELLER',
          expressEnabled: true,
          expressFeeFixed: 500,
          schedulingEnabled: true,
          schedulingAdvanceDays: 7,
          maxDeliveryRadiusKm: 60,
          freeDeliveryThreshold: null,
          currency: 'YER',
        },
      });
    } else {
      await prisma.deliverySettings.update({
        where: { id: originalSettings.id },
        data: {
          expressEnabled: true,
          expressFeeFixed: 500,
          schedulingEnabled: true,
          maxDeliveryRadiusKm: 60,
          multiVendorPolicy: 'PER_SELLER',
        },
      });
    }

    for (const m of [
      { code: 'standard', nameAr: 'توصيل عادي', nameEn: 'Standard', isActive: true },
      { code: 'scheduled', nameAr: 'توصيل مجدول', nameEn: 'Scheduled', isActive: true },
      { code: 'express', nameAr: 'توصيل سريع', nameEn: 'Express', isActive: true },
      { code: 'intercity_transport', nameAr: 'نقل بين المحافظات', nameEn: 'Intercity', isActive: true },
      { code: 'heavy_transport', nameAr: 'نقل ثقيل', nameEn: 'Heavy Transport', isActive: true },
    ]) {
      await prisma.deliveryMethod.upsert({
        where: { code: m.code },
        update: { isActive: true },
        create: { code: m.code, nameAr: m.nameAr, nameEn: m.nameEn, isActive: m.isActive },
      });
    }

    const existingZones = await prisma.deliveryZonePricing.findMany({ where: { isActive: true } });
    if (existingZones.length === 0) {
      const z1 = await prisma.deliveryZonePricing.create({
        data: {
          name: `${runTag}_zone_near`,
          nameAr: 'منطقة اختبار قريبة (0-10 كم)',
          minDistanceKm: 0,
          maxDistanceKm: 10,
          baseFee: 600,
          extraFeePerKm: 0,
          currency: 'YER',
          isActive: true,
          priority: 1,
        },
      });
      const z2 = await prisma.deliveryZonePricing.create({
        data: {
          name: `${runTag}_zone_far`,
          nameAr: 'منطقة اختبار بعيدة (10-60 كم)',
          minDistanceKm: 10,
          maxDistanceKm: 60,
          baseFee: 1400,
          extraFeePerKm: 50,
          currency: 'YER',
          isActive: true,
          priority: 2,
        },
      });
      createdZoneIds.push(z1.id, z2.id);
    }

    let testZone = await prisma.deliveryZonePricing.findFirst({
      where: { isActive: true, minDistanceKm: { lte: 3 } },
      orderBy: { priority: 'asc' },
    });
    assert(Boolean(testZone), 'Test pricing zone available');

    // Time slot with deterministic 200 YER surcharge
    let peakSlot = await prisma.deliveryTimeSlot.findFirst({
      where: { isActive: true, slotFee: { gt: 0 } },
    });
    if (!peakSlot) {
      peakSlot = await prisma.deliveryTimeSlot.create({
        data: {
          nameAr: `${runTag} ذروة مسائية`,
          nameEn: `${runTag} Peak Slot`,
          startTime: '00:00',
          endTime: '23:59',
          slotFee: 200,
          maxOrdersPerDay: 100,
          isActive: true,
          priority: 1,
          rules: {
            create: [{ dayOfWeek: null, minAdvanceHours: 0, isActive: true }],
          },
        },
      });
      createdSlotIds.push(peakSlot.id);
    }

    // Active inter-gov route loc-ye-sanaa -> loc-ye-taiz-al-hawban
    const routeKey = 'loc-ye-sanaa:loc-ye-taiz-al-hawban';
    const existingRoute = await prisma.interGovernorateRoute.findUnique({ where: { routeKey } });
    if (!existingRoute) {
      const r = await prisma.interGovernorateRoute.create({
        data: {
          originAreaId: 'loc-ye-sanaa',
          destinationAreaId: 'loc-ye-taiz-al-hawban',
          originGovernorate: 'صنعاء',
          destinationGovernorate: 'تعز',
          originCityName: 'صنعاء',
          destinationCityName: 'تعز – الحوبان',
          routeKey,
          nameAr: 'صنعاء — تعز (الحوبان)',
          nameEn: 'Sanaa — Taiz (Al Hawban)',
          direction: 'BIDIRECTIONAL',
          isActive: true,
          pricingMode: 'FIXED',
          baseFee: 2500,
          ratePerKm: 12,
          roadDistanceKm: 260,
          minDeliveryFee: 2000,
          maxDeliveryFee: 20000,
          includedWeightKg: 5,
          extraWeightRatePerKg: 150,
          volumetricDivisor: 5000,
          oversizedMaxDimensionCm: 100,
          oversizedMaxWeightKg: 30,
          oversizedSurcharge: 1000,
          expressSupported: true,
          expressSurcharge: 1200,
          estimatedHoursMin: 24,
          estimatedHoursMax: 48,
        },
      });
      createdRouteId = r.id;
    } else if (!existingRoute.isActive) {
      await prisma.interGovernorateRoute.update({
        where: { id: existingRoute.id },
        data: { isActive: true },
      });
    }

    // Ensure SMALL_VEHICLE exists in HeavyVehicleClass for admin vehicle update check
    let smallVehicle = await prisma.heavyVehicleClass.findUnique({ where: { code: 'SMALL_VEHICLE' } });
    if (!smallVehicle) {
      smallVehicle = await prisma.heavyVehicleClass.create({
        data: {
          code: 'SMALL_VEHICLE',
          nameAr: 'مركبة صغيرة / فان',
          nameEn: 'Small Delivery Vehicle',
          maxWeightKg: 500,
          maxVolumeCbm: 2.5,
          maxLengthCm: 180,
          maxWidthCm: 130,
          maxHeightCm: 120,
          baseFee: 3000,
          ratePerKm: 200,
          interGovernorateHireRate: 28000,
          loadingFee: 0,
          unloadingFee: 0,
          isActive: true,
          priority: 1,
        },
      });
      createdVehicleIds.push(smallVehicle.id);
    }

    // Create Country, Cities (Sanaa & Taiz), Users (admin, customer, sellerA, sellerB), Stores, Categories, Products, Addresses
    const country = await prisma.country.upsert({
      where: { code: 'YE' },
      update: {},
      create: { code: 'YE', nameAr: 'اليمن', nameEn: 'Yemen', currency: 'YER', phoneCode: '+967' },
    });
    const citySanaa = await prisma.city.upsert({
      where: { id: `${runTag}-sanaa` },
      update: {},
      create: { id: `${runTag}-sanaa`, countryId: country.id, nameAr: 'صنعاء', nameEn: 'Sanaa', latitude: 15.3694, longitude: 44.1910 },
    });
    const cityTaiz = await prisma.city.upsert({
      where: { id: `${runTag}-taiz` },
      update: {},
      create: { id: `${runTag}-taiz`, countryId: country.id, nameAr: 'تعز - الحوبان', nameEn: 'Taiz', latitude: 13.5795, longitude: 44.0209 },
    });

    const customerUserId = `${runTag}-cust`;
    const sellerAUserId = `${runTag}-selA-u`;
    const sellerBUserId = `${runTag}-selB-u`;
    const adminUserId = `${runTag}-adm`;
    createdUserIds.push(customerUserId, sellerAUserId, sellerBUserId, adminUserId);

    await prisma.user.createMany({
      data: [
        { id: customerUserId, email: `${customerUserId}@test.local`, phone: `+9677${phoneDigits.slice(0, 8)}`, passwordHash: 'x', firstName: 'Cust', lastName: 'Reg', role: 'CUSTOMER', isActive: true, isVerified: true },
        { id: sellerAUserId, email: `${sellerAUserId}@test.local`, phone: `+9677${String(Number(phoneDigits.slice(0, 8)) + 1)}`, passwordHash: 'x', firstName: 'SelA', lastName: 'Reg', role: 'SELLER', isActive: true, isVerified: true },
        { id: sellerBUserId, email: `${sellerBUserId}@test.local`, phone: `+9677${String(Number(phoneDigits.slice(0, 8)) + 2)}`, passwordHash: 'x', firstName: 'SelB', lastName: 'Reg', role: 'SELLER', isActive: true, isVerified: true },
        { id: adminUserId, email: `${adminUserId}@test.local`, phone: `+9677${String(Number(phoneDigits.slice(0, 8)) + 3)}`, passwordHash: 'x', firstName: 'Admin', lastName: 'Reg', role: 'ADMIN', isActive: true, isVerified: true },
      ],
    });

    const custTokens = JwtUtil.generateTokens({ userId: customerUserId, email: `${customerUserId}@test.local`, role: 'CUSTOMER' });
    const adminTokens = JwtUtil.generateTokens({ userId: adminUserId, email: `${adminUserId}@test.local`, role: 'ADMIN' });
    await redis.setAuthoritative(`active_session:${customerUserId}`, custTokens.sessionId, 3600);
    await redis.setAuthoritative(`active_session:${adminUserId}`, adminTokens.sessionId, 3600);

    const custHeaders = { Authorization: `Bearer ${custTokens.accessToken}` };
    const adminHeaders = { Authorization: `Bearer ${adminTokens.accessToken}` };

    const sellerAId = `${runTag}-selA`;
    const sellerBId = `${runTag}-selB`;
    createdSellerIds.push(sellerAId, sellerBId);
    await prisma.seller.createMany({
      data: [
        { id: sellerAId, userId: sellerAUserId, status: 'ACTIVE', commissionRate: 0.1 },
        { id: sellerBId, userId: sellerBUserId, status: 'ACTIVE', commissionRate: 0.1 },
      ],
    });
    await prisma.sellerBalance.createMany({
      data: [
        { sellerId: sellerAId, availableBalance: 0, pendingBalance: 0, outstandingCommission: 0, currency: 'YER' },
        { sellerId: sellerBId, availableBalance: 0, pendingBalance: 0, outstandingCommission: 0, currency: 'YER' },
      ],
    });
    await prisma.$executeRawUnsafe('CREATE SEQUENCE IF NOT EXISTS order_number_seq START 1000;');

    const storeAId = `${runTag}-storeA`;
    const storeBId = `${runTag}-storeB`;
    createdStoreIds.push(storeAId, storeBId);
    await prisma.store.createMany({
      data: [
        { id: storeAId, sellerId: sellerAId, name: 'متجر أ', slug: `${runTag}-storeA`, isActive: true, latitude: 15.3500, longitude: 44.2000, acceptsExpress: true, acceptsScheduled: true, isOpen: true },
        { id: storeBId, sellerId: sellerBId, name: 'متجر ب', slug: `${runTag}-storeB`, isActive: true, latitude: 15.3850, longitude: 44.2200, acceptsExpress: true, acceptsScheduled: true, isOpen: true },
      ],
    });

    const catMarble = await prisma.category.create({
      data: { nameAr: 'رخام وجرانيت', nameEn: 'Marble & Granite', slug: `${runTag}-marble-granite` },
    });
    const catTiles = await prisma.category.create({
      data: { nameAr: 'بلاط وسيراميك', nameEn: 'Tiles & Ceramics', slug: `${runTag}-tiles` },
    });

    const addrSanaa = await prisma.address.create({
      data: {
        userId: customerUserId,
        recipientName: 'عميل صنعاء',
        recipientPhone: '+967777000111',
        street: 'شارع الزبيري',
        cityId: citySanaa.id,
        latitude: 15.3620,
        longitude: 44.2020,
      },
    });
    const addrTaiz = await prisma.address.create({
      data: {
        userId: customerUserId,
        recipientName: 'عميل تعز',
        recipientPhone: '+967777000222',
        street: 'الحوبان الرئيسي',
        cityId: cityTaiz.id,
        latitude: 13.5795,
        longitude: 44.0209,
      },
    });
    createdAddressIds.push(addrSanaa.id, addrTaiz.id);

    const makeProd = async (data: any) => {
      const p = await prisma.product.create({
        data: {
          ...data,
          inventory: { create: { quantity: 200 } },
        },
      });
      createdProductIds.push(p.id);
      return p;
    };

    const prodMarblePiece = await makeProd({
      storeId: storeAId,
      categoryId: catMarble.id,
      nameAr: 'صحن رخام زينة',
      nameEn: 'Decorative Marble Tray',
      slug: `${runTag}-marble-piece`,
      price: 5000,
      weight: 1.5,
      lengthCm: 25,
      widthCm: 25,
      heightCm: 4,
      sellingUnit: 'PIECE',
      fulfillmentType: 'PHYSICAL',
    });

    const prodTileSample = await makeProd({
      storeId: storeAId,
      categoryId: catTiles.id,
      nameAr: 'عينة سيراميك للديكور',
      nameEn: 'Decorative Tile Sample',
      slug: `${runTag}-tile-sample`,
      price: 1000,
      weight: 0.4,
      lengthCm: 15,
      widthCm: 15,
      heightCm: 2,
      sellingUnit: 'PIECE',
      fulfillmentType: 'PHYSICAL',
    });

    const prodMarbleSlab = await makeProd({
      storeId: storeAId,
      categoryId: catMarble.id,
      nameAr: 'لوح رخام طبيعي إيطالي',
      nameEn: 'Natural Marble Slab',
      slug: `${runTag}-marble-slab`,
      price: 45000,
      weight: 220,
      lengthCm: 260,
      widthCm: 160,
      heightCm: 20,
      sellingUnit: 'SLAB',
      packagingType: 'SLAB_RACK_A_FRAME',
      unitDimensionsJson: JSON.stringify({ slabLengthCm: 260, slabWidthCm: 160, slabThicknessMm: 20, rackWeightKg: 75 }),
      fulfillmentType: 'PHYSICAL',
    });

    const prodTileBoxes = await makeProd({
      storeId: storeAId,
      categoryId: catTiles.id,
      nameAr: 'كرتون بلاط أرضيات',
      nameEn: 'Floor Tile Boxes',
      slug: `${runTag}-tile-boxes`,
      price: 6000,
      packageWeightKg: 25,
      sellingUnit: 'BOX',
      unitDimensionsJson: JSON.stringify({ sqmPerBox: 1.44, boxesPerPallet: 48, grossWeightKg: 25 }),
      fulfillmentType: 'PHYSICAL',
    });

    const prodMediumCargo = await makeProd({
      storeId: storeAId,
      categoryId: catTiles.id,
      nameAr: 'شاشة تلفزيون متوسطة 55 بوصة',
      nameEn: 'Medium 55-inch TV',
      slug: `${runTag}-medium-tv`,
      price: 90000,
      weight: 25,
      lengthCm: 95,
      widthCm: 20,
      heightCm: 65,
      sellingUnit: 'PIECE',
      fulfillmentType: 'PHYSICAL',
    });

    const prodStandardB = await makeProd({
      storeId: storeBId,
      categoryId: catTiles.id,
      nameAr: 'سماعة أذن لاسلكية',
      nameEn: 'Wireless Earbuds',
      slug: `${runTag}-std-b`,
      price: 8000,
      weight: 0.3,
      lengthCm: 12,
      widthCm: 10,
      heightCm: 5,
      sellingUnit: 'PIECE',
      fulfillmentType: 'PHYSICAL',
    });

    const prodDigital = await makeProd({
      storeId: storeAId,
      categoryId: catTiles.id,
      nameAr: 'بطاقة شحن رقمية 10 دولار',
      nameEn: 'Digital Gift Card $10',
      slug: `${runTag}-digital-card`,
      price: 5500,
      weight: 5,
      sellingUnit: 'PIECE',
      fulfillmentType: 'DIGITAL',
    });

    deliveryFeeService.clearCache();
    heavyDeliveryService.invalidateVehicleCache();

    // 1 & 2. Lightweight marble PIECE + decorative tile sample via /delivery/quote
    const qLightPieces = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      customerAddressId: addrSanaa.id,
      sellerOrders: [
        {
          sellerId: sellerAId,
          storeId: storeAId,
          items: [
            { productId: prodMarblePiece.id, quantity: 1 },
            { productId: prodTileSample.id, quantity: 1 },
          ],
        },
      ],
    }, custHeaders);
    assert.equal(qLightPieces.status, 200);
    assert.equal(qLightPieces.json.data.isHeavyDelivery, false, 'Lightweight marble/tile PIECE products are NOT heavy');
    assert.equal(qLightPieces.json.data.standardAvailable, true, 'Standard delivery preserved for lightweight pieces');
    assert.equal(qLightPieces.json.data.deliveryMode, 'STANDARD_PARCEL');

    // 3 & 4. Genuine marble slabs & tile pallets
    const qMarbleSlab = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      customerAddressId: addrSanaa.id,
      sellerOrders: [{ sellerId: sellerAId, storeId: storeAId, items: [{ productId: prodMarbleSlab.id, quantity: 2 }] }],
    }, custHeaders);
    assert.equal(qMarbleSlab.status, 200);
    assert.equal(qMarbleSlab.json.data.isHeavyDelivery, true, 'Genuine marble slabs trigger heavy freight');
    assert.equal(qMarbleSlab.json.data.cargoClassification, 'MARBLE_GRANITE');

    const qTilePallet = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      customerAddressId: addrSanaa.id,
      sellerOrders: [{ sellerId: sellerAId, storeId: storeAId, items: [{ productId: prodTileBoxes.id, quantity: 48 }] }],
    }, custHeaders);
    assert.equal(qTilePallet.status, 200);
    assert.equal(qTilePallet.json.data.isHeavyDelivery, true);
    assert.equal(qTilePallet.json.data.cargoClassification, 'TILES_PORCELAIN');
    assert.ok(qTilePallet.json.data.palletCount >= 1);

    // 5. MEDIUM cargo preserves standard, scheduled & express, and never gets marked heavy
    const qMedium = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      customerAddressId: addrSanaa.id,
      deliveryMethod: 'express',
      isExpress: true,
      deliveryScheduleType: 'EXPRESS',
      sellerOrders: [{ sellerId: sellerAId, storeId: storeAId, items: [{ productId: prodMediumCargo.id, quantity: 1 }] }],
    }, custHeaders);
    assert.equal(qMedium.status, 200);
    assert.equal(qMedium.json.data.isHeavyDelivery, false, 'MEDIUM SMALL_VEHICLE cargo is NOT classified as heavy');
    assert.equal(qMedium.json.data.deliveryMode, 'SMALL_VEHICLE_LOCAL');
    assert.equal(qMedium.json.data.standardAvailable, true);
    assert.equal(qMedium.json.data.scheduledAvailable, true);
    assert.equal(qMedium.json.data.expressAvailable, true);
    assert.ok(qMedium.json.data.sellerQuotes[0].expressFee >= 500, 'Express surcharge preserved for MEDIUM cargo');

    // 6. Standard + Heavy mixed shipment produces 2 independent sub-shipments with exact sum
    const qMixedHeavyStd = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      customerAddressId: addrSanaa.id,
      sellerOrders: [
        {
          sellerId: sellerAId,
          storeId: storeAId,
          items: [
            { productId: prodTileSample.id, quantity: 1 },
            { productId: prodTileBoxes.id, quantity: 20 },
          ],
        },
      ],
    }, custHeaders);
    assert.equal(qMixedHeavyStd.status, 200);
    assert.equal(qMixedHeavyStd.json.data.hasMixedShipments, true);
    assert.equal(qMixedHeavyStd.json.data.shipments.length, 2);
    assert.equal(
      qMixedHeavyStd.json.data.totalDeliveryFee,
      qMixedHeavyStd.json.data.standardShipmentFee + qMixedHeavyStd.json.data.heavyShipmentFee,
      'Mixed shipment fee equals standardShipmentFee + heavyShipmentFee without duplication',
    );

    // 7 & 8. Digital-only + Mixed digital (seller 0) & physical (seller 1) preserving scheduled slotFee
    const qDigital = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      sellerOrders: [{ sellerId: sellerAId, storeId: storeAId, items: [{ productId: prodDigital.id, quantity: 1 }] }],
    }, custHeaders);
    assert.equal(qDigital.status, 200);
    assert.equal(qDigital.json.data.totalDeliveryFee, 0);
    assert.equal(qDigital.json.data.isDigitalOnly, true);

    const qMixedDigPhysSlot = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      customerAddressId: addrSanaa.id,
      deliveryMethod: 'scheduled',
      deliveryScheduleType: 'SCHEDULED',
      deliveryDate: new Date().toISOString().slice(0, 10),
      deliveryTimeSlotId: peakSlot.id,
      sellerOrders: [
        { sellerId: sellerAId, storeId: storeAId, items: [{ productId: prodDigital.id, quantity: 1 }] },
        { sellerId: sellerBId, storeId: storeBId, items: [{ productId: prodStandardB.id, quantity: 1 }] },
      ],
    }, custHeaders);
    assert.equal(qMixedDigPhysSlot.status, 200);
    const digSellerQ = qMixedDigPhysSlot.json.data.sellerQuotes.find((s: any) => s.sellerId === sellerAId);
    const physSellerQ = qMixedDigPhysSlot.json.data.sellerQuotes.find((s: any) => s.sellerId === sellerBId);
    assert.equal(digSellerQ.deliveryFee, 0, 'Digital seller quote remains 0');
    assert.equal(physSellerQ.slotFee, Number(peakSlot.slotFee), 'Scheduled slotFee applied to first physical seller');

    // 9. BUY_NOW vs conflicting persistent cart isolation
    const cart = await prisma.cart.create({
      data: {
        userId: customerUserId,
        items: { create: [{ productId: prodDigital.id, quantity: 1 }] },
      },
    });
    // Persistent cart is DIGITAL ONLY, BUY_NOW item is PHYSICAL -> must NOT treat quote as digital-only!
    const qBuyNowPhysWithDigCart = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      customerAddressId: addrSanaa.id,
      buyNowItem: { productId: prodStandardB.id, quantity: 1 },
      sellerOrders: [{ sellerId: sellerBId, storeId: storeBId }],
    }, custHeaders);
    assert.equal(qBuyNowPhysWithDigCart.status, 200);
    assert.notEqual(qBuyNowPhysWithDigCart.json.data.isDigitalOnly, true, 'Digital persistent cart does not poison physical BUY_NOW quote');
    assert.ok(qBuyNowPhysWithDigCart.json.data.totalDeliveryFee > 0, 'Physical BUY_NOW calculates positive fee');

    // Switch persistent cart to PHYSICAL, BUY_NOW is DIGITAL -> BUY_NOW quote must be 0 even without address!
    await prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
    await prisma.cartItem.create({ data: { cartId: cart.id, productId: prodStandardB.id, quantity: 1 } });
    const qBuyNowDigWithPhysCart = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      buyNowItem: { productId: prodDigital.id, quantity: 1 },
      sellerOrders: [{ sellerId: sellerAId, storeId: storeAId }],
    }, custHeaders);
    assert.equal(qBuyNowDigWithPhysCart.status, 200);
    assert.equal(qBuyNowDigWithPhysCart.json.data.totalDeliveryFee, 0, 'Digital BUY_NOW returns 0 fee despite physical cart');
    assert.equal(qBuyNowDigWithPhysCart.json.data.isDigitalOnly, true);

    // Seed 3 historical delivered prepaid orders for test customer so real COD eligibility check passes cleanly
    for (let h = 1; h <= 3; h++) {
      const histOrd = await prisma.order.create({
        data: {
          orderNumber: `${runTag}-HIST-${h}`,
          userId: customerUserId,
          status: 'DELIVERED',
          subtotal: 5000,
          deliveryFee: 500,
          total: 5500,
          currency: 'YER',
          payment: {
            create: {
              method: 'WALLET',
              amount: 5500,
              status: 'PAID',
            },
          },
        },
      });
      createdOrderIds.push(histOrd.id);
    }

    // 10. Multi-seller orders under COMBINED and MAXIMUM_FEE + SellerOrder reconciliation
    await prisma.cartItem.create({ data: { cartId: cart.id, productId: prodMarblePiece.id, quantity: 1 } });
    for (const policy of ['COMBINED', 'MAXIMUM_FEE'] as const) {
      await httpJson(baseUrl, 'PUT', '/api/v1/admin/delivery/settings', {
        multiVendorPolicy: policy,
        expressEnabled: true,
        expressFeeFixed: 500,
        maxDeliveryRadiusKm: 60,
      }, adminHeaders);

      const qMulti = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
        customerAddressId: addrSanaa.id,
        sellerOrders: [
          { sellerId: sellerAId, storeId: storeAId, items: [{ productId: prodMarblePiece.id, quantity: 1 }] },
          { sellerId: sellerBId, storeId: storeBId, items: [{ productId: prodStandardB.id, quantity: 1 }] },
        ],
      }, custHeaders);
      assert.equal(qMulti.status, 200);

      const idemKey = `multi-${policy}-${suffix}`;
      const orderRes = await httpJson(baseUrl, 'POST', '/api/v1/orders', {
        addressId: addrSanaa.id,
        deliveryMethodCode: 'standard',
        paymentMethod: 'CASH_ON_DELIVERY',
        purchaseMode: 'CART_CHECKOUT',
        destinationAreaId: qMulti.json.data.destinationAreaId,
        expectedDeliveryFee: qMulti.json.data.totalDeliveryFee,
        expectedDestinationAreaId: qMulti.json.data.destinationAreaId,
        expectedDeliveryMethodCode: 'standard',
      }, { ...custHeaders, 'x-idempotency-key': idemKey });

      assert.equal(orderRes.status, 201, `Multi-seller order under ${policy} succeeded: ${JSON.stringify(orderRes.json)}`);
      const order = orderRes.json.data;
      createdOrderIds.push(order.id);
      const sellerOrdersDb = await prisma.sellerOrder.findMany({ where: { orderId: order.id } });
      const sumSellerDelivery = sellerOrdersDb.reduce((s, so) => s + Number(so.deliveryFee), 0);
      const sumSellerOrig = sellerOrdersDb.reduce((s, so) => s + Number(so.originalDeliveryFee ?? so.deliveryFee), 0);
      assert.equal(sumSellerDelivery, Number(order.deliveryFee), `${policy}: sum(SellerOrder.deliveryFee) === Order.deliveryFee`);
      assert.equal(sumSellerOrig, Number(order.originalShippingAmount), `${policy}: sum(SellerOrder.originalDeliveryFee) === Order.originalShippingAmount`);

      for (const so of sellerOrdersDb) {
        const snap = await prisma.deliveryQuoteSnapshot.findUnique({ where: { sellerOrderId: so.id } });
        assert.ok(snap, 'DeliveryQuoteSnapshot persisted');
        assert.equal(Number(snap!.deliveryFee), Number(so.deliveryFee), `${policy}: snapshot.deliveryFee === SellerOrder.deliveryFee`);
      }

      // Refill persistent cart for next iteration
      await prisma.cartItem.createMany({
        data: [
          { cartId: cart.id, productId: prodMarblePiece.id, quantity: 1 },
          { cartId: cart.id, productId: prodStandardB.id, quantity: 1 },
        ],
      });
    }

    // 11. Guest checkout routes through authoritative engine (digital=0 & inter-gov Taiz parity)
    const guestDig = await httpJson(baseUrl, 'POST', '/api/v1/guest/checkout/prepare', {
      guestSessionId: crypto.randomUUID(),
      items: [{ productId: prodDigital.id, quantity: 1 }],
      contact: { fullName: 'ضيف رقمي', phoneNumber: '777111222' },
      address: { governorate: 'صنعاء', city: 'صنعاء', street: 'شارع الستين', latitude: 15.362, longitude: 44.202 },
    });
    assert.equal(guestDig.status, 200);
    assert.equal(guestDig.json.data.financials.customerDeliveryCharge, 0, 'Guest digital order has 0 delivery charge');

    const guestTaiz = await httpJson(baseUrl, 'POST', '/api/v1/guest/checkout/prepare', {
      guestSessionId: crypto.randomUUID(),
      items: [{ productId: prodMarblePiece.id, quantity: 1 }],
      contact: { fullName: 'ضيف تعز', phoneNumber: '777111333' },
      address: { governorate: 'تعز', city: 'تعز - الحوبان', cityId: 'loc-ye-taiz-al-hawban', street: 'الحوبان', latitude: 13.5795, longitude: 44.0209 },
      destinationAreaId: 'loc-ye-taiz-al-hawban',
      deliveryMethodCode: 'intercity_transport',
    });
    assert.equal(guestTaiz.status, 200);
    assert.equal(guestTaiz.json.data.deliveryQuote?.isInterGovernorate, true, 'Guest checkout resolves inter-gov route authoritatively');
    assert.ok(guestTaiz.json.data.financials.calculatedDeliveryFee >= 2000, 'Guest inter-gov fee uses authoritative route tariff');

    // 12, 13 & 14. destinationAreaId parity, stale quote 409 guard & idempotency
    const qTaizBuyNow = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      customerAddressId: addrTaiz.id,
      destinationAreaId: 'loc-ye-taiz-al-hawban',
      deliveryMethod: 'intercity_transport',
      buyNowItem: { productId: prodMarblePiece.id, quantity: 1 },
      sellerOrders: [{ sellerId: sellerAId, storeId: storeAId }],
    }, custHeaders);
    assert.equal(qTaizBuyNow.status, 200);
    assert.equal(qTaizBuyNow.json.data.destinationAreaId, 'loc-ye-taiz-al-hawban');

    // Mismatched expectedDeliveryFee rejected with 409
    const staleOrderRes = await httpJson(baseUrl, 'POST', '/api/v1/orders', {
      addressId: addrTaiz.id,
      destinationAreaId: 'loc-ye-taiz-al-hawban',
      deliveryMethodCode: 'intercity_transport',
      paymentMethod: 'CASH_ON_DELIVERY',
      purchaseMode: 'BUY_NOW',
      buyNowItem: { productId: prodMarblePiece.id, quantity: 1 },
      expectedDeliveryFee: 100, // stale/wrong fee!
      expectedDestinationAreaId: 'loc-ye-taiz-al-hawban',
      expectedDeliveryMethodCode: 'intercity_transport',
    }, { ...custHeaders, 'x-idempotency-key': `stale-${suffix}` });
    assert.equal(staleOrderRes.status, 409, 'Stale quote rejected with 409 before order creation');

    // Matching quote + idempotency key creates single order, replay returns identical order
    const buyNowIdemKey = `buynow-idem-${suffix}`;
    const validBuyNowRes1 = await httpJson(baseUrl, 'POST', '/api/v1/orders', {
      addressId: addrTaiz.id,
      destinationAreaId: 'loc-ye-taiz-al-hawban',
      deliveryMethodCode: 'intercity_transport',
      paymentMethod: 'CASH_ON_DELIVERY',
      purchaseMode: 'BUY_NOW',
      buyNowItem: { productId: prodMarblePiece.id, quantity: 1 },
      expectedDeliveryFee: qTaizBuyNow.json.data.totalDeliveryFee,
      expectedDestinationAreaId: 'loc-ye-taiz-al-hawban',
      expectedDeliveryMethodCode: 'intercity_transport',
    }, { ...custHeaders, 'x-idempotency-key': buyNowIdemKey });
    assert.equal(validBuyNowRes1.status, 201);
    createdOrderIds.push(validBuyNowRes1.json.data.id);

    const validBuyNowRes2 = await httpJson(baseUrl, 'POST', '/api/v1/orders', {
      addressId: addrTaiz.id,
      destinationAreaId: 'loc-ye-taiz-al-hawban',
      deliveryMethodCode: 'intercity_transport',
      paymentMethod: 'CASH_ON_DELIVERY',
      purchaseMode: 'BUY_NOW',
      buyNowItem: { productId: prodMarblePiece.id, quantity: 1 },
      expectedDeliveryFee: qTaizBuyNow.json.data.totalDeliveryFee,
      expectedDestinationAreaId: 'loc-ye-taiz-al-hawban',
      expectedDeliveryMethodCode: 'intercity_transport',
    }, { ...custHeaders, 'x-idempotency-key': buyNowIdemKey });
    assert.equal(validBuyNowRes2.status, 200);
    assert.equal(validBuyNowRes2.json.data.id, validBuyNowRes1.json.data.id, 'Duplicate idempotent checkout returns existing order without duplicating');

    // 15 & 16. Admin tariff/route/vehicle update invalidates cache immediately without restart
    const quoteBeforeZoneEdit = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      customerAddressId: addrSanaa.id,
      buyNowItem: { productId: prodMarblePiece.id, quantity: 1 },
      sellerOrders: [{ sellerId: sellerAId, storeId: storeAId }],
    }, custHeaders);
    const feeBeforeZoneEdit = quoteBeforeZoneEdit.json.data.totalDeliveryFee;

    const origZoneBase = Number(testZone!.baseFee);
    await httpJson(baseUrl, 'PUT', `/api/v1/admin/delivery/pricing-zones/${testZone!.id}`, {
      baseFee: origZoneBase + 350,
    }, adminHeaders);

    const quoteAfterZoneEdit = await httpJson(baseUrl, 'POST', '/api/v1/delivery/quote', {
      customerAddressId: addrSanaa.id,
      buyNowItem: { productId: prodMarblePiece.id, quantity: 1 },
      sellerOrders: [{ sellerId: sellerAId, storeId: storeAId }],
    }, custHeaders);
    assert.equal(quoteAfterZoneEdit.json.data.totalDeliveryFee, feeBeforeZoneEdit + 350, 'Admin zone tariff update takes effect immediately without restart');

    // Restore zone baseFee
    await httpJson(baseUrl, 'PUT', `/api/v1/admin/delivery/pricing-zones/${testZone!.id}`, {
      baseFee: origZoneBase,
    }, adminHeaders);

    // Serviceability cache invalidation test
    await redis.setJson('souqna:delivery:serviceable_stores:testkey', [storeAId], 600);
    await redis.setJson('souqna:unrelated:key', { ok: true }, 600);
    await deliveryServiceabilityService.invalidateServiceabilityCache();
    const wipedServiceable = await redis.getJson('souqna:delivery:serviceable_stores:testkey');
    const keptUnrelated = await redis.getJson('souqna:unrelated:key');
    assert.equal(wipedServiceable, null, 'invalidateServiceabilityCache clears souqna:delivery:serviceable_stores:*');
    assert.deepEqual(keptUnrelated, { ok: true }, 'Unrelated caches are preserved');
    await redis.del('souqna:unrelated:key');

    console.log('\nPASS: All 16 isolated PostgreSQL & Express route delivery regression checks passed!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));

    // Clean up test rows in reverse dependency order inside isolated souqnaa_test
    try {
      if (originalSettings) {
        await prisma.deliverySettings.update({
          where: { id: originalSettings.id },
          data: { multiVendorPolicy: originalSettings.multiVendorPolicy },
        });
      }
      for (const f of originalFlags) {
        await prisma.featureFlag.updateMany({
          where: { key: f.key },
          data: { enabled: f.enabled },
        });
      }
      RemoteConfigService.getInstance().invalidateCache();
      if (createdOrderIds.length > 0) {
        await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
      }
      if (createdUserIds.length > 0) {
        await prisma.cart.deleteMany({ where: { userId: { in: createdUserIds } } });
      }
      if (createdAddressIds.length > 0) {
        await prisma.address.deleteMany({ where: { id: { in: createdAddressIds } } });
      }
      if (createdProductIds.length > 0) {
        await prisma.product.deleteMany({ where: { id: { in: createdProductIds } } });
      }
      if (createdStoreIds.length > 0) {
        await prisma.store.deleteMany({ where: { id: { in: createdStoreIds } } });
      }
      if (createdSellerIds.length > 0) {
        await prisma.seller.deleteMany({ where: { id: { in: createdSellerIds } } });
      }
      if (createdUserIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
      await prisma.category.deleteMany({ where: { slug: { startsWith: runTag } } });
      await prisma.city.deleteMany({ where: { id: { startsWith: runTag } } });
      if (createdSlotIds.length > 0) {
        await prisma.deliveryTimeSlot.deleteMany({ where: { id: { in: createdSlotIds } } });
      }
      if (createdZoneIds.length > 0) {
        await prisma.deliveryZonePricing.deleteMany({ where: { id: { in: createdZoneIds } } });
      }
      if (createdVehicleIds.length > 0) {
        await prisma.heavyVehicleClass.deleteMany({ where: { id: { in: createdVehicleIds } } });
      }
      if (createdRouteId) {
        await prisma.interGovernorateRoute.deleteMany({ where: { id: createdRouteId } });
      }
    } catch (cleanupErr) {
      console.warn('Test cleanup warning:', cleanupErr);
    }
    await prisma.$disconnect();
    await redis.disconnect().catch(() => {});
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Regression test failed:', err);
    process.exit(1);
  });

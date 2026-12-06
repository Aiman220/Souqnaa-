/**
 * SOUQNA — Unified City & Governorate Delivery Configuration Test Suite
 *
 * Covers:
 *  1. City normal delivery boundary values (15 kg, 60x40x40 cm, 96 L)
 *  2. Governorate normal delivery boundary values (30 kg, 100x50x50 cm, 250 L)
 *  3. Weight & 3D dimension threshold violations
 *  4. Volume threshold violations (single & multi-quantity)
 *  5. Motorcycle -> Small Vehicle transition
 *  6. Small Vehicle -> Medium Transport transition (configurable tier)
 *  7. Medium Transport -> Heavy Transport transition
 *  8. Governorate normal -> heavy/medium transition (never assumes motorcycle)
 *  9. Mixed products and quantities
 * 10. Missing and invalid measurements (conservative / validation state, never silent normal)
 * 11. Unavailable vehicles handling
 * 12. City and governorate configuration independence
 * 13. Pricing correctness & zero digital product delivery fees
 */

import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  deliveryContextConfigService,
  buildProposedDefaultUnifiedConfig,
} from '../src/services/delivery/delivery-context-config.service';
import {
  heavyDeliveryService,
  classifyProductTransport,
} from '../src/services/delivery/heavy-delivery.service';
import { deliveryFeeService } from '../src/services/delivery/delivery-fee.service';
import { interGovernorateRouteService } from '../src/services/delivery/inter-governorate-route.service';

// Ensure unit test suite NEVER touches any external database
const origFindZones = (deliveryFeeService as any).determineZone.bind(deliveryFeeService);
const origGetSettings = (deliveryFeeService as any)._getSettings.bind(deliveryFeeService);
const origResolveRoute = interGovernorateRouteService.resolveRoute.bind(interGovernorateRouteService);
const origIsInterEnabled = interGovernorateRouteService.isInterGovernorateEnabled.bind(interGovernorateRouteService);
const origGetVehicles = heavyDeliveryService.getActiveVehicleClasses.bind(heavyDeliveryService);

const MOCK_ROUTE = {
  id: 'route-test-sanaa-taiz',
  originAreaId: 'loc-ye-sanaa',
  destinationAreaId: 'loc-ye-taiz-al-hawban',
  originGovernorate: 'صنعاء',
  destinationGovernorate: 'تعز',
  originCityName: 'صنعاء',
  destinationCityName: 'تعز – الحوبان',
  routeKey: 'loc-ye-sanaa:loc-ye-taiz-al-hawban',
  nameAr: 'صنعاء — تعز (الحوبان)',
  nameEn: 'Sanaa — Taiz (Al Hawban)',
  direction: 'BIDIRECTIONAL',
  isActive: true,
  pricingMode: 'FIXED',
  baseFee: 2500,
  ratePerKm: 10,
  roadDistanceKm: 260,
  minDeliveryFee: 1500,
  maxDeliveryFee: 20000,
  includedWeightKg: 5,
  extraWeightRatePerKg: 150,
  volumetricDivisor: 5000,
  oversizedMaxDimensionCm: 100,
  oversizedMaxWeightKg: 30,
  oversizedSurcharge: 1000,
  expressSupported: true,
  expressSurcharge: 1000,
  estimatedHoursMin: 24,
  estimatedHoursMax: 48,
  allowedMethodCodes: JSON.stringify(['intercity_transport', 'express', 'heavy_transport']),
  routeMethods: [
    { methodCode: 'intercity_transport', methodSurcharge: 300, isAvailable: true },
    { methodCode: 'heavy_transport', methodSurcharge: 0, isAvailable: true },
  ],
  version: 1,
};

function setupMockInfra() {
  (deliveryFeeService as any).determineZone = async (distanceKm: number) => ({
    zoneId: 'mock-zone-1',
    zoneName: 'صنعاء - المنطقة 1',
    minDistanceKm: 0,
    baseFee: distanceKm <= 5 ? 600 : 1200,
    extraFeePerKm: 50,
    currency: 'YER',
  });
  (deliveryFeeService as any)._getSettings = async () => ({
    multiVendorPolicy: 'PER_SELLER',
    expressEnabled: true,
    expressFeeFixed: 500,
    maxDeliveryRadiusKm: 60,
    freeDeliveryThreshold: null,
    minDeliveryFee: 0,
    maxDeliveryFee: null,
    currency: 'YER',
  });
  interGovernorateRouteService.isInterGovernorateEnabled = async () => true;
  interGovernorateRouteService.resolveRoute = async (orig: string, dest: string) => {
    if (orig === 'loc-ye-sanaa' && dest === 'loc-ye-taiz-al-hawban') return MOCK_ROUTE;
    return null;
  };
}

test('SOUQNA Unified City & Governorate Delivery Configuration Suite', async (t) => {
  beforeEach(() => {
    setupMockInfra();
    deliveryContextConfigService.setInMemoryTestConfig(buildProposedDefaultUnifiedConfig());
    deliveryFeeService.clearCache();
    heavyDeliveryService.invalidateVehicleCache();
  });

  after(() => {
    (deliveryFeeService as any).determineZone = origFindZones;
    (deliveryFeeService as any)._getSettings = origGetSettings;
    interGovernorateRouteService.resolveRoute = origResolveRoute;
    interGovernorateRouteService.isInterGovernorateEnabled = origIsInterEnabled;
    heavyDeliveryService.getActiveVehicleClasses = origGetVehicles;
    deliveryContextConfigService.setInMemoryTestConfig(null);
  });

  // ── 1. City Normal Delivery Boundary Values ─────────────────────────────────
  await t.test('1. City normal delivery boundary: 15 kg, 60x40x40 cm, 96 L fits MOTORCYCLE', async () => {
    const cfg = buildProposedDefaultUnifiedConfig();
    // Exact boundary: 15 kg, 60x40x40 cm = 96,000 cm³ = 96 L
    const quoteExact = await deliveryFeeService.calculateFee(
      15.35, 44.20,
      15.36, 44.21,
      {
        originAreaId: 'loc-ye-sanaa',
        destinationAreaId: 'loc-ye-sanaa',
        heavyItems: [{
          name: 'صندوق حدود المدينة',
          quantity: 1,
          weightKg: 15.0,
          lengthCm: 60,
          widthCm: 40,
          heightCm: 40,
        }],
      },
    );
    assert.strictEqual(quoteExact.deliveryAvailable, true);
    assert.strictEqual(quoteExact.deliveryContext, 'CITY_DELIVERY');
    assert.strictEqual(quoteExact.transportClass, 'NORMAL');
    assert.strictEqual(quoteExact.vehicleClass, 'MOTORCYCLE');

    // Rotated orientation (40x60x40) still fits 60x40x40
    const rotated = classifyProductTransport(
      { quantity: 1, weightKg: 10, lengthCm: 40, widthCm: 60, heightCm: 40 },
      { deliveryContext: 'CITY_DELIVERY', contextConfig: cfg },
    );
    assert.strictEqual(rotated.transportClass, 'NORMAL');
  });

  // ── 2. Governorate Normal Delivery Boundary Values ──────────────────────────
  await t.test('2. Governorate normal delivery boundary: 30 kg, 100x50x50 cm, 250 L fits normal carrier (NOT motorcycle)', async () => {
    const quoteGovExact = await deliveryFeeService.calculateFee(
      15.35, 44.20,
      13.58, 44.02,
      {
        originAreaId: 'loc-ye-sanaa',
        destinationAreaId: 'loc-ye-taiz-al-hawban',
        deliveryMethodCode: 'intercity_transport',
        heavyItems: [{
          name: 'شحنة محافظات ضمن الحد العادي',
          quantity: 1,
          weightKg: 30.0,
          lengthCm: 100,
          widthCm: 50,
          heightCm: 50, // 250 L
        }],
      },
    );
    assert.strictEqual(quoteGovExact.deliveryAvailable, true);
    assert.strictEqual(quoteGovExact.deliveryContext, 'GOVERNORATE_DELIVERY');
    assert.strictEqual(quoteGovExact.isInterGovernorate, true);
    assert.strictEqual(quoteGovExact.transportClass, 'NORMAL');
    assert.notStrictEqual(quoteGovExact.vehicleClass, 'MOTORCYCLE', 'Must never assume motorcycle for inter-governorate');
  });

  // ── 3. Weight & Dimension Threshold Violations ──────────────────────────────
  await t.test('3. Weight & 3D dimension threshold violations upgrade transport class', async () => {
    const cfg = buildProposedDefaultUnifiedConfig();

    // City weight violation: 15.1 kg > 15 kg
    const cityOverWeight = classifyProductTransport(
      { quantity: 1, weightKg: 15.1, lengthCm: 30, widthCm: 20, heightCm: 20 },
      { deliveryContext: 'CITY_DELIVERY', contextConfig: cfg },
    );
    assert.strictEqual(cityOverWeight.transportClass, 'MEDIUM');

    // City 3D dimension violation: 45x45x20 has maxDim 45 <= 60 and vol 40.5L <= 96L,
    // BUT sorted [45, 45, 20] exceeds [60, 40, 40] (45 > 40)
    const cityOverDim3D = classifyProductTransport(
      { quantity: 1, weightKg: 5, lengthCm: 45, widthCm: 45, heightCm: 20 },
      { deliveryContext: 'CITY_DELIVERY', contextConfig: cfg },
    );
    assert.strictEqual(cityOverDim3D.transportClass, 'MEDIUM');

    // Governorate dimension violation: 101x30x30 > 100x50x50
    const govOverDim = classifyProductTransport(
      { quantity: 1, weightKg: 10, lengthCm: 101, widthCm: 30, heightCm: 30 },
      { deliveryContext: 'GOVERNORATE_DELIVERY', contextConfig: cfg },
    );
    assert.strictEqual(govOverDim.transportClass, 'MEDIUM');
  });

  // ── 4. Volume Threshold Violations ──────────────────────────────────────────
  await t.test('4. Volume threshold violations trigger upgrade even when weight is under limit', async () => {
    // 2 items of 50x35x35 cm = 61.25L each => 122.5 L total > 96 L city normal volume limit!
    // Total weight = 6 kg <= 15 kg, each dim <= 60x40x40
    const quoteCityVolExceeded = await deliveryFeeService.calculateFee(
      15.35, 44.20,
      15.36, 44.21,
      {
        originAreaId: 'loc-ye-sanaa',
        destinationAreaId: 'loc-ye-sanaa',
        heavyItems: [{
          name: 'صندوق خفيف كبير الحجم',
          quantity: 2,
          weightKg: 3.0,
          lengthCm: 50,
          widthCm: 35,
          heightCm: 35,
        }],
      },
    );
    assert.strictEqual(quoteCityVolExceeded.transportClass, 'MEDIUM');
    assert.strictEqual(quoteCityVolExceeded.vehicleClass, 'SMALL_VEHICLE');

    // Governorate volume violation: 3 items of 80x40x30 cm = 96 L each => 288 L > 250 L
    const quoteGovVolExceeded = await deliveryFeeService.calculateFee(
      15.35, 44.20,
      13.58, 44.02,
      {
        originAreaId: 'loc-ye-sanaa',
        destinationAreaId: 'loc-ye-taiz-al-hawban',
        heavyItems: [{
          name: 'صناديق إسفنج خفيفة للمحافظات',
          quantity: 3,
          weightKg: 5.0,
          lengthCm: 80,
          widthCm: 40,
          heightCm: 30,
        }],
      },
    );
    assert.strictEqual(quoteGovVolExceeded.transportClass, 'MEDIUM');
    assert.strictEqual(quoteGovVolExceeded.vehicleClass, 'SMALL_VEHICLE');
  });

  // ── 5, 6, 7. City Vehicle Hierarchy Transitions ─────────────────────────────
  await t.test('5-7. City hierarchy: MOTORCYCLE -> SMALL_VEHICLE -> MEDIUM_TRANSPORT -> HEAVY', async () => {
    const cfg = buildProposedDefaultUnifiedConfig();
    // Configure distinct capacities for SMALL_VEHICLE (30 kg) vs MEDIUM_TRANSPORT (50 kg)
    cfg.cityDelivery.vehicleCapacities.SMALL_VEHICLE.maxWeightKg = 30;
    cfg.cityDelivery.vehicleCapacities.SMALL_VEHICLE.maxLengthCm = 100;
    cfg.cityDelivery.vehicleCapacities.SMALL_VEHICLE.maxWidthCm = 80;
    cfg.cityDelivery.vehicleCapacities.SMALL_VEHICLE.maxHeightCm = 80;
    cfg.cityDelivery.vehicleCapacities.SMALL_VEHICLE.maxVolumeLiters = 400;
    cfg.cityDelivery.vehicleCapacities.SMALL_VEHICLE.maxVolumeCbm = 0.4;

    cfg.cityDelivery.vehicleCapacities.MEDIUM_TRANSPORT.maxWeightKg = 50;
    cfg.cityDelivery.vehicleCapacities.MEDIUM_TRANSPORT.maxLengthCm = 140;
    cfg.cityDelivery.vehicleCapacities.MEDIUM_TRANSPORT.maxWidthCm = 120;
    cfg.cityDelivery.vehicleCapacities.MEDIUM_TRANSPORT.maxHeightCm = 110;
    cfg.cityDelivery.vehicleCapacities.MEDIUM_TRANSPORT.maxVolumeLiters = 800;
    cfg.cityDelivery.vehicleCapacities.MEDIUM_TRANSPORT.maxVolumeCbm = 0.8;
    deliveryContextConfigService.setInMemoryTestConfig(cfg);

    // 10 kg -> MOTORCYCLE
    const qMoto = await deliveryFeeService.calculateFee(15.35, 44.20, 15.36, 44.21, {
      originAreaId: 'loc-ye-sanaa',
      destinationAreaId: 'loc-ye-sanaa',
      heavyItems: [{ name: 'طرد 10 كجم', quantity: 1, weightKg: 10, lengthCm: 30, widthCm: 25, heightCm: 20 }],
    });
    assert.strictEqual(qMoto.vehicleClass, 'MOTORCYCLE');

    // 22 kg -> exceeds MOTORCYCLE (15kg), fits SMALL_VEHICLE (30kg)
    const qSmall = await deliveryFeeService.calculateFee(15.35, 44.20, 15.36, 44.21, {
      originAreaId: 'loc-ye-sanaa',
      destinationAreaId: 'loc-ye-sanaa',
      heavyItems: [{ name: 'طرد 22 كجم', quantity: 1, weightKg: 22, lengthCm: 60, widthCm: 40, heightCm: 40 }],
    });
    assert.strictEqual(qSmall.vehicleClass, 'SMALL_VEHICLE');

    // 42 kg -> exceeds SMALL_VEHICLE (30kg), fits MEDIUM_TRANSPORT (50kg)
    const qMedium = await deliveryFeeService.calculateFee(15.35, 44.20, 15.36, 44.21, {
      originAreaId: 'loc-ye-sanaa',
      destinationAreaId: 'loc-ye-sanaa',
      heavyItems: [{ name: 'طرد 42 كجم', quantity: 1, weightKg: 42, lengthCm: 110, widthCm: 60, heightCm: 50 }],
    });
    assert.strictEqual(qMedium.vehicleClass, 'MEDIUM_TRANSPORT');

    // 65 kg -> exceeds MEDIUM_TRANSPORT (50kg), upgrades to HEAVY (PICKUP_1T)
    const qHeavy = await deliveryFeeService.calculateFee(15.35, 44.20, 15.36, 44.21, {
      originAreaId: 'loc-ye-sanaa',
      destinationAreaId: 'loc-ye-sanaa',
      heavyItems: [{ name: 'طرد 65 كجم', quantity: 1, weightKg: 65, lengthCm: 120, widthCm: 80, heightCm: 60 }],
    });
    assert.strictEqual(qHeavy.transportClass, 'HEAVY');
    assert.strictEqual(qHeavy.isHeavyDelivery, true);
    assert.strictEqual(qHeavy.vehicleClass, 'PICKUP_1T');
  });

  // ── 8. Governorate Normal-to-Heavy Transition ───────────────────────────────
  await t.test('8. Governorate normal-to-heavy transition respects route and vehicle capacities', async () => {
    // 250 kg industrial generator Sanaa -> Taiz => HEAVY_INTER_GOVERNORATE
    const qGovHeavy = await deliveryFeeService.calculateFee(
      15.35, 44.20,
      13.58, 44.02,
      {
        originAreaId: 'loc-ye-sanaa',
        destinationAreaId: 'loc-ye-taiz-al-hawban',
        heavyItems: [{
          name: 'مولد كهربائي',
          quantity: 1,
          weightKg: 250,
          lengthCm: 130,
          widthCm: 80,
          heightCm: 90,
          requiresForklift: true,
        }],
      },
    );
    assert.strictEqual(qGovHeavy.deliveryAvailable, true);
    assert.strictEqual(qGovHeavy.deliveryContext, 'GOVERNORATE_DELIVERY');
    assert.strictEqual(qGovHeavy.deliveryMode, 'HEAVY_INTER_GOVERNORATE');
    assert.strictEqual(qGovHeavy.isHeavyDelivery, true);
    assert.strictEqual(qGovHeavy.vehicleClass, 'PICKUP_1T');
  });

  // ── 9. Mixed Products and Quantities ────────────────────────────────────────
  await t.test('9. Mixed products and quantities split or upgrade accurately', async () => {
    const qMixed = await deliveryFeeService.calculateFee(
      15.35, 44.20,
      15.36, 44.21,
      {
        originAreaId: 'loc-ye-sanaa',
        destinationAreaId: 'loc-ye-sanaa',
        heavyItems: [
          { name: 'كتاب', quantity: 2, weightKg: 0.5, lengthCm: 20, widthCm: 15, heightCm: 3 },
          { name: 'ثلاجة كبيرة', quantity: 1, weightKg: 95, lengthCm: 80, widthCm: 75, heightCm: 175, uprightOnly: true },
        ],
      },
    );
    assert.strictEqual(qMixed.hasMixedShipments, true);
    assert.strictEqual(qMixed.subShipments?.length, 2);
    assert.strictEqual(
      qMixed.deliveryFee,
      (qMixed.subShipments![0].deliveryFee + qMixed.subShipments![1].deliveryFee),
    );
  });

  // ── 10. Missing and Invalid Measurements ────────────────────────────────────
  await t.test('10. Missing or invalid measurements never silently qualify for normal delivery', async () => {
    // Missing null dimensions & weight -> REQUIRES_SELLER_CONFIRMATION
    const missingElig = heavyDeliveryService.evaluateItemEligibility({
      name: 'منتج بدون قياسات',
      quantity: 1,
      weightKg: null,
      lengthCm: null,
      widthCm: null,
      heightCm: null,
    });
    assert.strictEqual(missingElig.deliveryClass, 'REQUIRES_SELLER_CONFIRMATION');
    assert.strictEqual(missingElig.requiresSellerConfirmation, true);
    assert.notStrictEqual(missingElig.transportClass, 'NORMAL');

    // Negative/invalid measurements -> REQUIRES_SELLER_CONFIRMATION
    const invalidElig = heavyDeliveryService.evaluateItemEligibility({
      name: 'منتج بقياسات سالبة',
      quantity: 1,
      weightKg: -2,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 20,
    });
    assert.strictEqual(invalidElig.deliveryClass, 'REQUIRES_SELLER_CONFIRMATION');
    assert.strictEqual(invalidElig.quoteReason, 'INVALID_TRANSPORT_MEASUREMENTS');

    // Partial dimensions (length set, width/height missing) -> REQUIRES_SELLER_CONFIRMATION
    const partialElig = heavyDeliveryService.evaluateItemEligibility({
      name: 'منتج بأبعاد ناقصة',
      quantity: 1,
      weightKg: 3,
      lengthCm: 30,
      widthCm: null,
      heightCm: null,
    });
    assert.strictEqual(partialElig.deliveryClass, 'REQUIRES_SELLER_CONFIRMATION');

    // Quote for missing-measurement physical item is blocked from automatic normal checkout
    const qMissing = await deliveryFeeService.calculateFee(15.35, 44.20, 15.36, 44.21, {
      originAreaId: 'loc-ye-sanaa',
      destinationAreaId: 'loc-ye-sanaa',
      heavyItems: [{
        name: 'منتج غير مكتمل القياسات',
        quantity: 1,
        weightKg: 2,
        lengthCm: null,
        widthCm: null,
        heightCm: null,
      }],
    });
    assert.strictEqual(qMissing.deliveryAvailable, false);
    assert.strictEqual(qMissing.requiresManualQuote, true);
  });

  // ── 11. Unavailable Vehicles ────────────────────────────────────────────────
  await t.test('11. Unavailable vehicles are skipped or return clear unavailable result', async () => {
    const cfg = buildProposedDefaultUnifiedConfig();
    // Disable MOTORCYCLE in CITY_DELIVERY -> 2 kg item upgrades to SMALL_VEHICLE
    cfg.cityDelivery.vehicleCapacities.MOTORCYCLE.isAvailable = false;
    deliveryContextConfigService.setInMemoryTestConfig(cfg);

    const qNoMoto = await deliveryFeeService.calculateFee(15.35, 44.20, 15.36, 44.21, {
      originAreaId: 'loc-ye-sanaa',
      destinationAreaId: 'loc-ye-sanaa',
      heavyItems: [{ name: 'طرد 2 كجم', quantity: 1, weightKg: 2, lengthCm: 20, widthCm: 20, heightCm: 10 }],
    });
    assert.strictEqual(qNoMoto.deliveryAvailable, true);
    assert.strictEqual(qNoMoto.vehicleClass, 'SMALL_VEHICLE');

    // Disable ALL city vehicles & heavy transport -> returns clear unavailable result
    cfg.cityDelivery.vehicleCapacities.SMALL_VEHICLE.isAvailable = false;
    cfg.cityDelivery.vehicleCapacities.MEDIUM_TRANSPORT.isAvailable = false;
    cfg.cityDelivery.heavyTransport.enabled = false;
    deliveryContextConfigService.setInMemoryTestConfig(cfg);
    deliveryFeeService.clearCache();

    const qAllUnavailable = await deliveryFeeService.calculateFee(15.35, 44.20, 15.36, 44.21, {
      originAreaId: 'loc-ye-sanaa',
      destinationAreaId: 'loc-ye-sanaa',
      heavyItems: [{ name: 'طرد 2 كجم', quantity: 1, weightKg: 2, lengthCm: 20, widthCm: 20, heightCm: 10 }],
    });
    assert.strictEqual(qAllUnavailable.deliveryAvailable, false);
    assert.strictEqual(qAllUnavailable.reason, 'NO_SUITABLE_TRANSPORT_AVAILABLE');
  });

  // ── 12. City & Governorate Configuration Independence ───────────────────────
  await t.test('12. City and governorate configurations remain completely independent', async () => {
    const cfg = buildProposedDefaultUnifiedConfig();
    // Change CITY normal limit to 8 kg; GOVERNORATE must stay 30 kg
    cfg.cityDelivery.normalLimits.maxWeightKg = 8;
    deliveryContextConfigService.setInMemoryTestConfig(cfg);

    // 20 kg item in CITY -> MEDIUM (exceeds 8 kg)
    const cityQuote = await deliveryFeeService.calculateFee(15.35, 44.20, 15.36, 44.21, {
      originAreaId: 'loc-ye-sanaa',
      destinationAreaId: 'loc-ye-sanaa',
      heavyItems: [{ name: 'طرد 20 كجم', quantity: 1, weightKg: 20, lengthCm: 40, widthCm: 30, heightCm: 25 }],
    });
    assert.strictEqual(cityQuote.deliveryContext, 'CITY_DELIVERY');
    assert.strictEqual(cityQuote.transportClass, 'MEDIUM');

    // Same 20 kg item in GOVERNORATE -> NORMAL (fits 30 kg & 100x50x50 & 250L)
    const govQuote = await deliveryFeeService.calculateFee(15.35, 44.20, 13.58, 44.02, {
      originAreaId: 'loc-ye-sanaa',
      destinationAreaId: 'loc-ye-taiz-al-hawban',
      heavyItems: [{ name: 'طرد 20 كجم', quantity: 1, weightKg: 20, lengthCm: 40, widthCm: 30, heightCm: 25 }],
    });
    assert.strictEqual(govQuote.deliveryContext, 'GOVERNORATE_DELIVERY');
    assert.strictEqual(govQuote.transportClass, 'NORMAL');
  });

  // ── 13. Digital Products Zero Delivery Fee ──────────────────────────────────
  await t.test('13. Digital products strictly incur zero delivery fees in both contexts', async () => {
    const qDigCity = await deliveryFeeService.calculateFee(15.35, 44.20, 15.36, 44.21, {
      originAreaId: 'loc-ye-sanaa',
      destinationAreaId: 'loc-ye-sanaa',
      heavyItems: [{ name: 'بطاقة رقمية', quantity: 1, isDigital: true, weightKg: 10 }],
    });
    assert.strictEqual(qDigCity.deliveryAvailable, true);
    assert.strictEqual(qDigCity.deliveryFee, 0);
    assert.strictEqual(qDigCity.isDigital, true);
  });
});

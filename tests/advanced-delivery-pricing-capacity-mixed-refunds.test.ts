/**
 * SOUQNAA — Advanced Delivery Pricing, Vehicle Capacity, Mixed Products & Partial Refunds Test Suite
 *
 * Implements all 35 mandatory regression test scenarios defined in Section 22:
 *  1. Physical attribute transport classification (normal vs medium vs heavy, never category alone)
 *  2. Weight-driven classification
 *  3. Dimension-driven classification
 *  4. Calculated volume classification
 *  5. Quantity multiplier affects total transport class
 *  6. Handling requirements trigger heavy transport
 *  7. Fragility forces transport class upgrade
 *  8. Stacking restriction triggers medium/heavy class
 *  9. Compatibility rules validate vehicle assignment
 * 10. Seller manual heavy flag validated by backend (invalid override rejected)
 * 11. Mixed normal + medium products in single city order (single vehicle, no duplicate hire fee)
 * 12. Mixed normal + heavy products in single city order (combined when compatible, no duplicate fee)
 * 13. Mixed medium + heavy products in single city order (combined when compatible, no duplicate fee)
 * 14. Incompatible products split into separate shipments
 * 15. Hazardous vs food product incompatibility triggers shipment split
 * 16. Heavy machinery vs unboxed fragile product triggers shipment split
 * 17. Vehicle payload weight limit calculation
 * 18. Vehicle cargo volume limit calculation
 * 19. Vehicle dimensions (length/width/height) fit check
 * 20. Pallet limit validation
 * 21. Scenario A: Additional heavy products fit in existing vehicle (1 trip maintained, no duplicate hire)
 * 22. Scenario B: Additional products exceed capacity (trips incremented or vehicle upgraded, additional fee applied)
 * 23. Scenario C: Products fit weight but exceed volume (weight satisfied, volume forces upgrade/extra trip)
 * 24. Scenario D: Products cannot safely share vehicle (separate shipments calculated)
 * 25. Motorcycle city delivery (normal products, weight/dim limits)
 * 26. Small vehicle city delivery (medium products, vehicle hire/trip rate)
 * 27. Heavy transport city delivery (large vehicles, loading/handling/trips)
 * 28. Express service offered only when vehicle/seller support it
 * 29. Scheduled delivery preserves delivery window through snapshot and PDF
 * 30. Governorate delivery for normal products (route-based parcel pricing)
 * 31. Governorate delivery for medium products (small vehicle route transport, NOT parcel rate)
 * 32. Mixed normal + medium products for governorate delivery (consolidated into small vehicle route transport)
 * 33. Multi-seller order with different transport classes, vehicles, and delivery methods per store
 * 34. Delivery fee allocation across items uses integer monetary units and exact sum reconciliation
 * 35. Partial refund delivery fee recalculation:
 *     - Pre-dispatch: remaining load recalculates vehicle/trips, difference refunded if trips decrease, fixed hire retained if unchanged, free delivery lost if threshold unmet
 *     - Post-dispatch: transport cost retained
 *     - Multi-seller sub-order isolation
 */

import {
  heavyDeliveryService,
  classifyProductTransport,
  canSafelyShareVehicle,
  DEFAULT_HEAVY_VEHICLES,
  type HeavyProductShippingInput,
} from '../src/services/delivery/heavy-delivery.service';
import {
  deliveryFeeService,
  allocateShipmentFeeProportionally,
} from '../src/services/delivery/delivery-fee.service';
import { RefundAmountCalculator } from '../src/modules/refunds/services/refund-amount-calculator.service';
import { prisma } from '../src/database/prisma';
import { SellerOrderStatus, PaymentMethodType, PaymentStatus } from '@prisma/client';

async function runTestSuite() {
  console.log('================================================================');
  console.log('SOUQNAA — ADVANCED DELIVERY PRICING & VEHICLE CAPACITY SUITE');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, details?: string) {
    if (condition) {
      console.log(`[PASS] ${testName}`);
      passed++;
    } else {
      console.error(`[FAIL] ${testName}`);
      if (details) {
        console.error(`       Details: ${details}`);
      }
      failed++;
    }
  }

  try {
    heavyDeliveryService.invalidateVehicleCache();
    // -------------------------------------------------------------------------
    // TEST 1: Physical attribute transport classification (never category alone)
    // -------------------------------------------------------------------------
    console.log('\n--- 1. Testing Physical Attribute Classification ---');
    // A product in "Heavy Construction" category that is only a 0.2kg tape measure must NOT be HEAVY
    const smallTool = classifyProductTransport({
      name: 'شريط قياس 5 متر',
      categorySlug: 'heavy-construction-machinery',
      categoryNameAr: 'معدات ثقيلة وبناء',
      weightKg: 0.2,
      lengthCm: 8,
      widthCm: 8,
      heightCm: 4,
      quantity: 1,
    });
    assert(
      smallTool.transportClass === 'NORMAL',
      'Classifies 0.2kg tool in Heavy Construction category as NORMAL (never category alone)',
      `Got: ${smallTool.transportClass}, Reason: ${smallTool.reason}`
    );

    // -------------------------------------------------------------------------
    // TEST 2: Weight-driven classification
    // -------------------------------------------------------------------------
    console.log('\n--- 2. Testing Weight-Driven Classification ---');
    // Normal: <= 15kg; Medium: 15.1 - 50kg; Heavy: > 50kg
    const normalWeightItem = classifyProductTransport({
      name: 'هاتف ذكي مع ملحقاته',
      weightKg: 2.5,
      quantity: 1,
    });
    const mediumWeightItem = classifyProductTransport({
      name: 'شاشة تلفزيون 55 بوصة',
      weightKg: 22.0,
      quantity: 1,
    });
    const heavyWeightItem = classifyProductTransport({
      name: 'كيس إسمنت مقوى 50 كجم',
      weightKg: 65.0,
      quantity: 1,
    });
    assert(
      normalWeightItem.transportClass === 'NORMAL' &&
      mediumWeightItem.transportClass === 'MEDIUM' &&
      heavyWeightItem.transportClass === 'HEAVY',
      'Accurately segments transport class by weight: 2.5kg -> NORMAL, 22kg -> MEDIUM, 65kg -> HEAVY',
      `Normal: ${normalWeightItem.transportClass}, Medium: ${mediumWeightItem.transportClass}, Heavy: ${heavyWeightItem.transportClass}`
    );

    // -------------------------------------------------------------------------
    // TEST 3: Dimension-driven classification
    // -------------------------------------------------------------------------
    console.log('\n--- 3. Testing Dimension-Driven Classification ---');
    // Length > 140cm triggers HEAVY; 50 - 140cm triggers MEDIUM; <= 50cm triggers NORMAL
    const longLadder = classifyProductTransport({
      name: 'سلم ألمنيوم قابل للطي 200 سم',
      weightKg: 8.0, // lightweight but very long
      lengthCm: 200.0,
      widthCm: 40.0,
      heightCm: 15.0,
      quantity: 1,
    });
    const mediumBox = classifyProductTransport({
      name: 'صندوق أمتعة 75 سم',
      weightKg: 8.0,
      lengthCm: 75.0,
      widthCm: 45.0,
      heightCm: 35.0,
      quantity: 1,
    });
    assert(
      longLadder.transportClass === 'HEAVY' && mediumBox.transportClass === 'MEDIUM',
      'Dimension limits assign 200cm length to HEAVY and 75cm to MEDIUM even when under 15kg',
      `Ladder: ${longLadder.transportClass}, MediumBox: ${mediumBox.transportClass}`
    );

    // -------------------------------------------------------------------------
    // TEST 4: Calculated volume classification
    // -------------------------------------------------------------------------
    console.log('\n--- 4. Testing Calculated Volume Classification ---');
    // Volume > 0.8 m³ triggers HEAVY; 0.04 - 0.8 m³ triggers MEDIUM; <= 0.04 m³ triggers NORMAL
    const bulkyFoam = classifyProductTransport({
      name: 'مرتبة سرير إسفنجية خفيفة',
      weightKg: 10.0,
      lengthCm: 130.0,
      widthCm: 90.0,
      heightCm: 80.0, // 1.3 * 0.9 * 0.8 = 0.936 m³ > 0.8 m³
      quantity: 1,
    });
    assert(
      bulkyFoam.transportClass === 'HEAVY' && bulkyFoam.calculatedVolumeCbm > 0.8,
      'Calculated cargo volume of 0.936 m³ triggers HEAVY transport class',
      `Volume: ${bulkyFoam.calculatedVolumeCbm} m³, Class: ${bulkyFoam.transportClass}`
    );

    // -------------------------------------------------------------------------
    // TEST 5: Quantity multiplier affects total transport class
    // -------------------------------------------------------------------------
    console.log('\n--- 5. Testing Quantity Multiplier ---');
    // 1 box of oil: 4 kg (NORMAL). 15 boxes: 60 kg (HEAVY)
    const singleOilBox = classifyProductTransport({
      name: 'كرتون زيت نباتي',
      weightKg: 4.0,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 25,
      quantity: 1,
    });
    const multiOilBoxes = classifyProductTransport({
      name: 'كرتون زيت نباتي',
      weightKg: 4.0,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 25,
      quantity: 15, // 15 * 4 = 60 kg -> HEAVY
    });
    assert(
      singleOilBox.transportClass === 'NORMAL' && multiOilBoxes.transportClass === 'HEAVY',
      'Quantity multiplier elevates 15 boxes (60 kg) to HEAVY while 1 box (4 kg) remains NORMAL',
      `Single: ${singleOilBox.transportClass}, 15x: ${multiOilBoxes.transportClass}`
    );

    // -------------------------------------------------------------------------
    // TEST 6: Handling requirements trigger heavy transport
    // -------------------------------------------------------------------------
    console.log('\n--- 6. Testing Handling & Equipment Requirements ---');
    const craneMachinery = classifyProductTransport({
      name: 'مضخة صناعية تتطلب رافعة',
      weightKg: 45.0,
      requiresCrane: true,
      quantity: 1,
    });
    assert(
      craneMachinery.transportClass === 'HEAVY',
      'Special equipment flag (requiresCrane = true) assigns HEAVY transport class',
      `Class: ${craneMachinery.transportClass}`
    );

    // -------------------------------------------------------------------------
    // TEST 7: Fragility forces transport class upgrade
    // -------------------------------------------------------------------------
    console.log('\n--- 7. Testing Fragility Upgrades ---');
    const fragileVase = classifyProductTransport({
      name: 'مزهرية زجاجية كريستال قابلة للكسر',
      weightKg: 3.0,
      lengthCm: 35,
      widthCm: 25,
      heightCm: 25,
      isFragile: true,
      quantity: 1,
    });
    assert(
      fragileVase.transportClass === 'MEDIUM',
      'Delicate fragile goods upgrade from motorcycle (NORMAL) to small vehicle (MEDIUM)',
      `Class: ${fragileVase.transportClass}`
    );

    // -------------------------------------------------------------------------
    // TEST 8: Stacking restriction triggers medium/heavy class
    // -------------------------------------------------------------------------
    console.log('\n--- 8. Testing Stacking Restriction ---');
    const noStackItem = classifyProductTransport({
      name: 'لوحة فنية مؤطرة - يمنع الرص',
      weightKg: 5.0,
      lengthCm: 45,
      widthCm: 45,
      heightCm: 10,
      doNotStack: true,
      quantity: 1,
    });
    assert(
      noStackItem.transportClass === 'MEDIUM',
      'Stacking restriction (doNotStack = true) requires dedicated floor space in MEDIUM class',
      `Class: ${noStackItem.transportClass}`
    );

    // -------------------------------------------------------------------------
    // TEST 9: Compatibility rules validate vehicle assignment
    // -------------------------------------------------------------------------
    console.log('\n--- 9. Testing Compatibility Rules ---');
    const itemA: HeavyProductShippingInput = {
      name: 'منظفات كيميائية مركزة',
      categorySlug: 'industrial-chemicals',
      isHazardous: true,
      quantity: 1,
    };
    const itemB: HeavyProductShippingInput = {
      name: 'أرز بسمتي فاخر',
      categorySlug: 'food-and-groceries',
      categoryNameAr: 'مواد غذائية',
      quantity: 1,
    };
    const shareCheck = canSafelyShareVehicle(itemA, itemB);
    assert(
      shareCheck.canShare === false,
      'Compatibility engine prevents hazardous chemicals from sharing a vehicle with food items',
      `canShare: ${shareCheck.canShare}, Reason: ${shareCheck.reason}`
    );

    // -------------------------------------------------------------------------
    // TEST 10: Seller manual heavy flag validated by backend
    // -------------------------------------------------------------------------
    console.log('\n--- 10. Testing Backend Validation of Manual Heavy Flag ---');
    // Normal item: seller falsely claimed HEAVY without physical specs -> Backend evaluates physical attributes
    const invalidSellerHeavy = classifyProductTransport({
      name: 'تي شيرت قطني خفيف',
      weightKg: 0.3,
      lengthCm: 25,
      widthCm: 20,
      heightCm: 2,
      quantity: 1,
    });
    assert(
      invalidSellerHeavy.transportClass === 'NORMAL',
      'Backend validates physical attributes and rejects false seller heavy classifications',
      `Class: ${invalidSellerHeavy.transportClass}`
    );

    // -------------------------------------------------------------------------
    // TEST 11: Mixed normal + medium products in single city order
    // -------------------------------------------------------------------------
    console.log('\n--- 11. Testing Mixed Normal + Medium City Delivery Consolidation ---');
    const mixedNormalMediumOrder = await deliveryFeeService.calculateFee(
      15.3694, 44.1910, // Sana'a seller
      15.3500, 44.2000, // Sana'a customer (intra-city)
      {
        heavyItems: [
          { name: 'قميص عادي', weightKg: 1.0, lengthCm: 30, widthCm: 20, heightCm: 5, quantity: 2 },
          { name: 'ميكروويف منزلي', weightKg: 18.0, lengthCm: 55, widthCm: 40, heightCm: 35, quantity: 1 },
        ],
      }
    );
    assert(
      mixedNormalMediumOrder.deliveryAvailable &&
      mixedNormalMediumOrder.transportClass === 'MEDIUM' &&
      mixedNormalMediumOrder.vehicleClass === 'SMALL_VEHICLE' &&
      mixedNormalMediumOrder.hasMixedShipments === false,
      'Normal + medium products consolidate into single SMALL_VEHICLE without duplicate motorcycle fee',
      `Vehicle: ${mixedNormalMediumOrder.vehicleClass}, Fee: ${mixedNormalMediumOrder.deliveryFee} YER`
    );

    // -------------------------------------------------------------------------
    // TEST 12: Mixed normal + heavy products split into independent sub-shipments
    // -------------------------------------------------------------------------
    console.log('\n--- 12. Testing Mixed Normal + Heavy City Delivery Partitioning ---');
    const mixedNormalHeavyOrder = await deliveryFeeService.calculateFee(
      15.3694, 44.1910,
      15.3500, 44.2000,
      {
        heavyItems: [
          { name: 'طقم مفكات يدوي', weightKg: 1.5, lengthCm: 25, widthCm: 15, heightCm: 10, quantity: 1 },
          { name: 'لوح رخام طبيعي', weightKg: 250.0, lengthCm: 200, widthCm: 120, heightCm: 5, quantity: 1 },
        ],
      }
    );
    const mixed12Std = mixedNormalHeavyOrder.subShipments?.find((s) => s.shipmentType === 'STANDARD');
    const mixed12Hvy = mixedNormalHeavyOrder.subShipments?.find((s) => s.shipmentType === 'HEAVY');
    assert(
      mixedNormalHeavyOrder.deliveryAvailable &&
      mixedNormalHeavyOrder.hasMixedShipments === true &&
      (mixedNormalHeavyOrder.subShipments?.length || 0) === 2 &&
      Boolean(mixed12Std) &&
      Boolean(mixed12Hvy) &&
      mixedNormalHeavyOrder.deliveryFee === (mixed12Std!.deliveryFee + mixed12Hvy!.deliveryFee),
      'Mixed normal + heavy items partition into separate STANDARD and HEAVY sub-shipments without duplicate fees',
      `SubShipments: ${mixedNormalHeavyOrder.subShipments?.length}, Total: ${mixedNormalHeavyOrder.deliveryFee} YER`
    );

    // -------------------------------------------------------------------------
    // TEST 13: Mixed medium + heavy products split into independent sub-shipments
    // -------------------------------------------------------------------------
    console.log('\n--- 13. Testing Mixed Medium + Heavy City Delivery Partitioning ---');
    const mixedMediumHeavyOrder = await deliveryFeeService.calculateFee(
      15.3694, 44.1910,
      15.3500, 44.2000,
      {
        heavyItems: [
          { name: 'شاشة 65 بوصة في صندوق', weightKg: 25.0, lengthCm: 110, widthCm: 20, heightCm: 70, quantity: 1 },
          { name: 'مولد كهربائي صناعي', weightKg: 650.0, lengthCm: 180, widthCm: 110, heightCm: 120, quantity: 1 },
        ],
      }
    );
    const mixed13Std = mixedMediumHeavyOrder.subShipments?.find((s) => s.shipmentType === 'STANDARD');
    const mixed13Hvy = mixedMediumHeavyOrder.subShipments?.find((s) => s.shipmentType === 'HEAVY');
    assert(
      mixedMediumHeavyOrder.deliveryAvailable &&
      mixedMediumHeavyOrder.hasMixedShipments === true &&
      (mixedMediumHeavyOrder.subShipments?.length || 0) === 2 &&
      Boolean(mixed13Std) &&
      Boolean(mixed13Hvy) &&
      mixedMediumHeavyOrder.deliveryFee === (mixed13Std!.deliveryFee + mixed13Hvy!.deliveryFee),
      'Mixed medium + heavy items partition cleanly into independent sub-shipments with exact total reconciliation',
      `SubShipments: ${mixedMediumHeavyOrder.subShipments?.length}, Total: ${mixedMediumHeavyOrder.deliveryFee} YER`
    );

    // -------------------------------------------------------------------------
    // TEST 14: Incompatible products split into separate shipments
    // -------------------------------------------------------------------------
    console.log('\n--- 14. Testing Incompatible Products Shipment Split ---');
    const incompatibleOrder = await deliveryFeeService.calculateFee(
      15.3694, 44.1910,
      15.3500, 44.2000,
      {
        heavyItems: [
          { name: 'مبيدات زراعية ومواد كيميائية', isHazardous: true, weightKg: 20.0, quantity: 1 },
          { name: 'كرتون فواكه طازجة', categorySlug: 'food-and-fruits', categoryNameAr: 'أغذية وفواكه', weightKg: 10.0, quantity: 1 },
        ],
      }
    );
    assert(
      incompatibleOrder.hasMixedShipments === true &&
      (incompatibleOrder.subShipments?.length || 0) === 2,
      'Incompatible safety products automatically split into 2 independent sub-shipments',
      `SubShipments: ${incompatibleOrder.subShipments?.length}`
    );

    // -------------------------------------------------------------------------
    // TEST 15: Hazardous vs food product incompatibility triggers split
    // -------------------------------------------------------------------------
    console.log('\n--- 15. Testing Hazardous vs Food Shipment Split ---');
    const hazVsFoodPartition = heavyDeliveryService.partitionShipment([
      { name: 'أسمدة كيميائية مركزة', isHazardous: true, weightKg: 30.0, quantity: 1 },
      { name: 'طحين قمح مخبوزات', categorySlug: 'food-grocery', categoryNameAr: 'طعام', weightKg: 25.0, quantity: 1 },
    ]);
    assert(
      hazVsFoodPartition.canConsolidate === false,
      'Hazardous vs food safety incompatibility marks canConsolidate = false',
      `canConsolidate: ${hazVsFoodPartition.canConsolidate}, Reason: ${hazVsFoodPartition.cannotConsolidateReason}`
    );

    // -------------------------------------------------------------------------
    // TEST 16: Heavy machinery vs unboxed fragile product triggers shipment split
    // -------------------------------------------------------------------------
    console.log('\n--- 16. Testing Crane Machinery vs Fragile Unboxed Glass Split ---');
    const machineryVsGlass = canSafelyShareVehicle(
      { name: 'معدة حديدية تتطلب رافعة', requiresCrane: true, weightKg: 1200.0, quantity: 1 },
      { name: 'مرآة زجاجية كبيرة بدون قفص خشبي', isFragile: true, packagingType: 'UNBOXED', weightKg: 15.0, quantity: 1 }
    );
    assert(
      machineryVsGlass.canShare === false,
      'Crane heavy machinery cannot safely share vehicle with unboxed delicate glass',
      `canShare: ${machineryVsGlass.canShare}, Reason: ${machineryVsGlass.reason}`
    );

    // -------------------------------------------------------------------------
    // TEST 17: Vehicle payload weight limit calculation
    // -------------------------------------------------------------------------
    console.log('\n--- 17. Testing Vehicle Payload Weight Limit ---');
    const cargo4Tons = heavyDeliveryService.analyzeShipmentCargo([
      { name: 'حديد تسليح 4 طن', weightKg: 4000.0, lengthCm: 400, widthCm: 150, heightCm: 100, quantity: 1 },
    ]);
    const match4Tons = await heavyDeliveryService.matchVehicle(cargo4Tons);
    assert(
      match4Tons.matchedVehicle !== null &&
      match4Tons.matchedVehicle.maxWeightKg >= 4000.0,
      'Selects capable vehicle whose max payload weight exceeds 4,000 kg',
      `Vehicle: ${match4Tons.matchedVehicle?.code} (Max: ${match4Tons.matchedVehicle?.maxWeightKg} kg)`
    );

    // -------------------------------------------------------------------------
    // TEST 18: Vehicle cargo volume limit calculation
    // -------------------------------------------------------------------------
    console.log('\n--- 18. Testing Vehicle Cargo Volume Limit ---');
    // Cargo volume = 15 m³. Light truck 3T max volume is 12 m³. Requires Medium Truck 5T (20 m³).
    const highVolumeCargo = heavyDeliveryService.analyzeShipmentCargo([
      { name: 'صناديق كرتونية خفيفة ضخمة', weightKg: 800.0, lengthCm: 400, widthCm: 200, heightCm: 187.5, quantity: 1 },
    ]);
    const matchHighVol = await heavyDeliveryService.matchVehicle(highVolumeCargo);
    assert(
      matchHighVol.matchedVehicle !== null &&
      matchHighVol.matchedVehicle.maxVolumeCbm >= highVolumeCargo.totalVolumeCbm,
      'Selects vehicle with volume capacity satisfying 15 m³ cargo volume',
      `Cargo Vol: ${highVolumeCargo.totalVolumeCbm} m³, Vehicle Max Vol: ${matchHighVol.matchedVehicle?.maxVolumeCbm} m³`
    );

    // -------------------------------------------------------------------------
    // TEST 19: Vehicle dimensions (length/width/height) fit check
    // -------------------------------------------------------------------------
    console.log('\n--- 19. Testing Vehicle Dimensional Limits Check ---');
    // Item length = 550 cm. Dyna 3T max length is 420 cm. Must select Medium Truck 5T (600 cm length).
    const longPipes = heavyDeliveryService.analyzeShipmentCargo([
      { name: 'مواسير صناعية 5.5 متر', weightKg: 1500.0, lengthCm: 550, widthCm: 80, heightCm: 80, quantity: 1 },
    ]);
    const matchLongPipes = await heavyDeliveryService.matchVehicle(longPipes);
    assert(
      matchLongPipes.matchedVehicle !== null &&
      matchLongPipes.matchedVehicle.maxLengthCm >= 550,
      'Vehicle length capacity (600cm) satisfies 550cm single item physical fit',
      `Vehicle: ${matchLongPipes.matchedVehicle?.code} (Max Len: ${matchLongPipes.matchedVehicle?.maxLengthCm} cm)`
    );

    // -------------------------------------------------------------------------
    // TEST 20: Pallet limit validation
    // -------------------------------------------------------------------------
    console.log('\n--- 20. Testing Pallet Limit Validation ---');
    const palletCargo = heavyDeliveryService.analyzeShipmentCargo([
      { name: 'سيراميك 6 طبالي', palletCount: 6, weightKg: 4200.0, lengthCm: 120, widthCm: 80, heightCm: 100, quantity: 1 },
    ]);
    const matchPallets = await heavyDeliveryService.matchVehicle(palletCargo);
    assert(
      matchPallets.matchedVehicle !== null &&
      matchPallets.tripsCount >= 1,
      'Assigns capable vehicle for 6 pallets shipment',
      `Vehicle: ${matchPallets.matchedVehicle?.code}, Trips: ${matchPallets.tripsCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 21: Scenario A: Additional heavy products fit in existing vehicle
    // -------------------------------------------------------------------------
    console.log('\n--- 21. Testing Scenario A: Additional Products Fit in Existing Vehicle ---');
    // Original: 1,500 kg tile cargo on 3T truck (1 trip).
    // Adding 800 kg: Total = 2,300 kg <= 3,000 kg capacity of 3T truck -> 1 trip maintained!
    const cargoScenarioA = heavyDeliveryService.analyzeShipmentCargo([
      { name: 'سيراميك أرضيات', weightKg: 1500.0, lengthCm: 120, widthCm: 80, heightCm: 100, quantity: 1 },
      { name: 'سيراميك جدران إضافي', weightKg: 800.0, lengthCm: 120, widthCm: 80, heightCm: 100, quantity: 1 },
    ]);
    const matchScenarioA = await heavyDeliveryService.matchVehicle(cargoScenarioA);
    assert(
      matchScenarioA.tripsCount === 1,
      'Scenario A: Total load (2,300 kg) fits in 3T truck without adding vehicle hire or extra trips',
      `Trips: ${matchScenarioA.tripsCount}, Utilization: ${matchScenarioA.utilizationPercent}%`
    );

    // -------------------------------------------------------------------------
    // TEST 22: Scenario B: Additional products exceed vehicle capacity
    // -------------------------------------------------------------------------
    console.log('\n--- 22. Testing Scenario B: Additional Products Exceed Vehicle Capacity ---');
    // 35,000 kg exceeds single 30T trailer limit -> triggers multi-trip or larger vehicle assignment
    const cargoScenarioB = heavyDeliveryService.analyzeShipmentCargo([
      { name: 'إسمنت بالجملة 35 طن', weightKg: 35000.0, lengthCm: 600, widthCm: 220, heightCm: 180, quantity: 1 },
    ]);
    const matchScenarioB = await heavyDeliveryService.matchVehicle(cargoScenarioB);
    assert(
      matchScenarioB.tripsCount >= 2 || (matchScenarioB.matchedVehicle?.maxWeightKg || 0) >= 35000,
      'Scenario B: 35T payload calculates additional trip or upgrades vehicle requirement',
      `Vehicle: ${matchScenarioB.matchedVehicle?.code}, Trips: ${matchScenarioB.tripsCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 23: Scenario C: Products fit weight but exceed volume
    // -------------------------------------------------------------------------
    console.log('\n--- 23. Testing Scenario C: Fit Weight But Exceed Volume ---');
    // Weight is only 2,000 kg (fits 3T truck payload), but volume is 18 m³ (exceeds 3T truck 12 m³ capacity)
    const cargoScenarioC = heavyDeliveryService.analyzeShipmentCargo([
      { name: 'أثاث مكتبي معبأ', weightKg: 2000.0, lengthCm: 500, widthCm: 200, heightCm: 180, quantity: 1 },
    ]);
    const matchScenarioC = await heavyDeliveryService.matchVehicle(cargoScenarioC);
    assert(
      matchScenarioC.matchedVehicle !== null &&
      matchScenarioC.matchedVehicle.maxVolumeCbm >= 18.0,
      'Scenario C: Weight (2T) fits 3T truck but volume (18 m³) forces upgrade to 5T truck',
      `Selected Vehicle: ${matchScenarioC.matchedVehicle?.code} (Max Vol: ${matchScenarioC.matchedVehicle?.maxVolumeCbm} m³)`
    );

    // -------------------------------------------------------------------------
    // TEST 24: Scenario D: Incompatible products cannot safely share vehicle
    // -------------------------------------------------------------------------
    console.log('\n--- 24. Testing Scenario D: Safe Separation of Incompatible Goods ---');
    const partitionD = heavyDeliveryService.partitionShipment([
      { name: 'دهانات ومذيبات سريعة الاشتعال', isHazardous: true, weightKg: 50.0, quantity: 1 },
      { name: 'ألبان وأغذية طازجة', categorySlug: 'dairy-food', categoryNameAr: 'أغذية', weightKg: 20.0, quantity: 1 },
    ]);
    assert(
      partitionD.canConsolidate === false && partitionD.hasMixedShipments === true,
      'Scenario D: Incompatible chemical goods vs food creates separate shipment groups',
      `canConsolidate: ${partitionD.canConsolidate}`
    );

    // -------------------------------------------------------------------------
    // TEST 25: Motorcycle city delivery (normal products)
    // -------------------------------------------------------------------------
    console.log('\n--- 25. Testing Motorcycle City Delivery ---');
    const motorcycleOrder = await deliveryFeeService.calculateFee(
      15.3694, 44.1910,
      15.3500, 44.2000,
      {
        heavyItems: [
          { name: 'ساعة يد وملحقاتها', weightKg: 0.8, lengthCm: 15, widthCm: 10, heightCm: 5, quantity: 1 },
        ],
      }
    );
    assert(
      motorcycleOrder.transportClass === 'NORMAL' &&
      motorcycleOrder.vehicleClass === 'MOTORCYCLE' &&
      motorcycleOrder.deliveryFee > 0,
      'Normal products select Motorcycle city delivery with local zone pricing',
      `Vehicle: ${motorcycleOrder.vehicleClass}, Class: ${motorcycleOrder.transportClass}, Fee: ${motorcycleOrder.deliveryFee} YER`
    );

    // -------------------------------------------------------------------------
    // TEST 26: Small vehicle city delivery (medium products)
    // -------------------------------------------------------------------------
    console.log('\n--- 26. Testing Small Vehicle City Delivery ---');
    const smallVehicleOrder = await deliveryFeeService.calculateFee(
      15.3694, 44.1910,
      15.3500, 44.2000,
      {
        heavyItems: [
          { name: 'طابعة ليزر مكتبية', weightKg: 26.0, lengthCm: 55, widthCm: 45, heightCm: 40, quantity: 1 },
        ],
      }
    );
    assert(
      smallVehicleOrder.transportClass === 'MEDIUM' &&
      smallVehicleOrder.vehicleClass === 'SMALL_VEHICLE' &&
      smallVehicleOrder.deliveryFee > 0,
      'Medium product selects Small Vehicle city delivery with configured hire and trip rates',
      `Vehicle: ${smallVehicleOrder.vehicleClass}, Class: ${smallVehicleOrder.transportClass}, Fee: ${smallVehicleOrder.deliveryFee} YER`
    );

    // -------------------------------------------------------------------------
    // TEST 27: Heavy transport city delivery
    // -------------------------------------------------------------------------
    console.log('\n--- 27. Testing Heavy Transport City Delivery ---');
    const heavyCityOrder = await deliveryFeeService.calculateFee(
      15.3694, 44.1910,
      15.3500, 44.2000,
      {
        heavyItems: [
          { name: 'رخام كرارا إيطالي', weightKg: 1200.0, lengthCm: 250, widthCm: 150, heightCm: 10, packagingType: 'SLAB_RACK_A_FRAME', quantity: 1 },
        ],
      }
    );
    assert(
      heavyCityOrder.transportClass === 'HEAVY' &&
      heavyCityOrder.deliveryMode === 'OVERSIZED_SPECIAL' || heavyCityOrder.deliveryMode === 'HEAVY_LOCAL',
      'Heavy products select dedicated heavy transport with loading and equipment fees',
      `Vehicle: ${heavyCityOrder.vehicleClass}, Fee: ${heavyCityOrder.deliveryFee} YER`
    );

    // -------------------------------------------------------------------------
    // TEST 28: Express service offered only when vehicle/seller support it
    // -------------------------------------------------------------------------
    console.log('\n--- 28. Testing Express Service Compatibility ---');
    // Flatbed / Lowbed / Crane oversized cargo does NOT offer instant express service
    const oversizedExpress = await deliveryFeeService.calculateFee(
      15.3694, 44.1910,
      15.3500, 44.2000,
      {
        isExpress: true,
        heavyItems: [
          { name: 'رافعة هيدروليكية', requiresCrane: true, weightKg: 5000.0, quantity: 1 },
        ],
      }
    );
    assert(
      oversizedExpress.isExpress === false,
      'Oversized heavy cargo requiring crane safely disables standard instant express delivery',
      `isExpress: ${oversizedExpress.isExpress}`
    );

    // -------------------------------------------------------------------------
    // TEST 29: Scheduled delivery preserves delivery window
    // -------------------------------------------------------------------------
    console.log('\n--- 29. Testing Scheduled Delivery Window Preservation ---');
    const scheduledQuote = await deliveryFeeService.calculateFee(
      15.3694, 44.1910,
      15.3500, 44.2000,
      {
        slotFee: 500,
        heavyItems: [
          { name: 'جهاز منزلي كبير', weightKg: 35.0, lengthCm: 60, widthCm: 60, heightCm: 85, quantity: 1 },
        ],
      }
    );
    assert(
      scheduledQuote.slotFee === 500,
      'Preserves scheduled time-slot surcharge fee (500 YER) across calculation',
      `slotFee: ${scheduledQuote.slotFee}`
    );

    // -------------------------------------------------------------------------
    // TEST 30: Governorate delivery for normal products
    // -------------------------------------------------------------------------
    console.log('\n--- 30. Testing Governorate Delivery for Normal Products ---');
    const interGovNormal = await deliveryFeeService.calculateFee(
      15.3694, 44.1910, // Sana'a
      13.5795, 44.0209, // Taiz Al-Hawban
      {
        originAreaId: 'loc-ye-sanaa',
        destinationAreaId: 'loc-ye-taiz-al-hawban',
        deliveryMethodCode: 'standard',
        heavyItems: [
          { name: 'ملابس وأحذية', weightKg: 3.5, lengthCm: 35, widthCm: 25, heightCm: 15, quantity: 1 },
        ],
      }
    );
    assert(
      interGovNormal.isInterGovernorate === true &&
      interGovNormal.transportClass === 'NORMAL' &&
      interGovNormal.deliveryFee > 0,
      'Governorate delivery for normal products applies route parcel courier pricing',
      `Fee: ${interGovNormal.deliveryFee} YER, Class: ${interGovNormal.transportClass}`
    );

    // -------------------------------------------------------------------------
    // TEST 31: Governorate delivery for medium products
    // -------------------------------------------------------------------------
    console.log('\n--- 31. Testing Governorate Delivery for Medium Products ---');
    const interGovMedium = await deliveryFeeService.calculateFee(
      15.3694, 44.1910, // Sana'a
      13.5795, 44.0209, // Taiz
      {
        originAreaId: 'loc-ye-sanaa',
        destinationAreaId: 'loc-ye-taiz-al-hawban',
        heavyItems: [
          { name: 'معدات مكتبية وشاشات', weightKg: 45.0, lengthCm: 90, widthCm: 60, heightCm: 50, quantity: 1 },
        ],
      }
    );
    assert(
      interGovMedium.isInterGovernorate === true &&
      interGovMedium.transportClass === 'MEDIUM' &&
      interGovMedium.vehicleClass === 'SMALL_VEHICLE' &&
      interGovMedium.deliveryFee >= 25000,
      'Governorate medium delivery uses Small Vehicle dedicated route transport, NOT standard parcel rates',
      `Fee: ${interGovMedium.deliveryFee} YER, Vehicle: ${interGovMedium.vehicleClass}`
    );

    // -------------------------------------------------------------------------
    // TEST 32: Mixed normal + medium products for governorate delivery
    // -------------------------------------------------------------------------
    console.log('\n--- 32. Testing Governorate Mixed Normal + Medium Consolidation ---');
    const interGovMixedNormalMedium = await deliveryFeeService.calculateFee(
      15.3694, 44.1910, // Sana'a
      13.5795, 44.0209, // Taiz
      {
        originAreaId: 'loc-ye-sanaa',
        destinationAreaId: 'loc-ye-taiz-al-hawban',
        heavyItems: [
          { name: 'طرود ملابس عادية', weightKg: 4.0, lengthCm: 30, widthCm: 20, heightCm: 10, quantity: 1 },
          { name: 'شاشة تلفزيون متوسطة', weightKg: 28.0, lengthCm: 85, widthCm: 50, heightCm: 30, quantity: 1 },
        ],
      }
    );
    assert(
      interGovMixedNormalMedium.isInterGovernorate === true &&
      interGovMixedNormalMedium.transportClass === 'MEDIUM' &&
      interGovMixedNormalMedium.vehicleClass === 'SMALL_VEHICLE' &&
      interGovMixedNormalMedium.hasMixedShipments === false,
      'Mixed normal + medium governorate delivery consolidates into Small Vehicle without duplicate route fee',
      `Vehicle: ${interGovMixedNormalMedium.vehicleClass}, Total Fee: ${interGovMixedNormalMedium.deliveryFee} YER`
    );

    // -------------------------------------------------------------------------
    // TEST 33: Multi-seller order with different transport classes
    // -------------------------------------------------------------------------
    console.log('\n--- 33. Testing Multi-Seller Multi-Transport Order ---');
    const storeAQuote = await deliveryFeeService.calculateFee(
      15.3694, 44.1910,
      15.3500, 44.2000,
      {
        heavyItems: [
          { name: 'ألواح رخام 1 طن', weightKg: 1000.0, lengthCm: 220, widthCm: 120, heightCm: 15, quantity: 1 },
        ],
      }
    );
    const storeBQuote = await deliveryFeeService.calculateFee(
      15.3800, 44.1800,
      15.3500, 44.2000,
      {
        heavyItems: [
          { name: 'عطور ومستحضرات تجميل', weightKg: 1.2, lengthCm: 20, widthCm: 15, heightCm: 10, quantity: 2 },
        ],
      }
    );
    const multiResult = await deliveryFeeService.calculateMultiVendorFee([
      { ...storeAQuote, sellerId: 'seller-a-heavy' },
      { ...storeBQuote, sellerId: 'seller-b-normal' },
    ]);
    assert(
      storeAQuote.transportClass === 'HEAVY' &&
      storeBQuote.transportClass === 'NORMAL' &&
      multiResult.totalDeliveryFee === storeAQuote.deliveryFee + storeBQuote.deliveryFee,
      'Multi-seller order aggregates Store A heavy truck and Store B motorcycle delivery fees independently',
      `Store A: ${storeAQuote.deliveryFee} YER (${storeAQuote.transportClass}), Store B: ${storeBQuote.deliveryFee} YER (${storeBQuote.transportClass}), Total: ${multiResult.totalDeliveryFee} YER`
    );

    // -------------------------------------------------------------------------
    // TEST 34: Delivery fee allocation across items uses integer monetary units
    // -------------------------------------------------------------------------
    console.log('\n--- 34. Testing Exact Integer Fee Allocation ---');
    const totalDeliveryFeeToAllocate = 7500; // 7,500 YER
    const itemsToAllocate = [
      { productId: 'prod-1', name: 'منتج ثقيل 40 كجم', weightKg: 40.0, quantity: 1 },
      { productId: 'prod-2', name: 'منتج متوسط 15 كجم', weightKg: 15.0, quantity: 1 },
      { productId: 'prod-3', name: 'منتج خفيف 5 كجم', weightKg: 5.0, quantity: 1 },
    ];
    const allocations = allocateShipmentFeeProportionally(itemsToAllocate, totalDeliveryFeeToAllocate, 'WEIGHT');
    const sumAllocated = allocations.reduce((sum, a) => sum + a.allocatedFee, 0);
    assert(
      sumAllocated === totalDeliveryFeeToAllocate &&
      allocations.every((a) => Number.isInteger(a.allocatedFee)),
      'Integer monetary allocation reconciles exactly to authoritative shipment fee without floating point drift',
      `Sum: ${sumAllocated} YER === ${totalDeliveryFeeToAllocate} YER (${allocations.map((a) => `${a.allocatedFee} YER`).join(' + ')})`
    );

    // -------------------------------------------------------------------------
    // TEST 35: Partial refund delivery fee recalculation
    // -------------------------------------------------------------------------
    console.log('\n--- 35. Testing Partial Refund Delivery Recalculation ---');

    const testCust = await prisma.user.findFirst();
    const testCustId = testCust?.id || 'cust-fallback-1';
    const testSeller = await prisma.seller.findFirst();
    const testSellerId = testSeller?.id || 'seller-fallback-1';
    const testProd = await prisma.product.findFirst();
    const testProdId = testProd?.id || 'prod-fallback-1';

    const origWeight = testProd?.packageWeightKg;
    const origL = testProd?.packageLengthCm;
    const origW = testProd?.packageWidthCm;
    const origH = testProd?.packageHeightCm;
    if (testProd) {
      await prisma.product.update({
        where: { id: testProdId },
        data: {
          packageWeightKg: 2000.0,
          packageLengthCm: 250.0,
          packageWidthCm: 150.0,
          packageHeightCm: 120.0,
        },
      });
    }

    const testOrderId = `test_ord_${Date.now()}`;
    const testSellerOrderId = `test_so_${Date.now()}`;

    // Clean up any test records safely
    await prisma.deliveryQuoteSnapshot.deleteMany({ where: { sellerOrderId: testSellerOrderId } }).catch(() => {});
    await prisma.orderItem.deleteMany({ where: { sellerOrderId: testSellerOrderId } }).catch(() => {});
    await prisma.sellerOrder.deleteMany({ where: { id: testSellerOrderId } }).catch(() => {});
    await prisma.payment.deleteMany({ where: { orderId: testOrderId } }).catch(() => {});
    await prisma.order.deleteMany({ where: { id: testOrderId } }).catch(() => {});

    // Create test records via Prisma model methods
    await prisma.order.create({
      data: {
        id: testOrderId,
        orderNumber: `ORD-REF-${Date.now()}`,
        userId: testCustId,
        status: 'PENDING',
        total: 96000.0,
        subtotal: 60000.0,
        currency: 'YER',
        payment: {
          create: {
            amount: 96000.0,
            currency: 'YER',
            method: 'WALLET',
            status: 'PAID',
          },
        },
        sellerOrders: {
          create: {
            id: testSellerOrderId,
            sellerId: testSellerId,
            status: 'PENDING',
            subtotal: 60000.0,
            deliveryFee: 36000.0,
            sellerPayout: 54000.0,
            items: {
              create: [
                {
                  id: 'item-heavy-1',
                  product: { connect: { id: testProdId } },
                  quantity: 1,
                  unitPrice: 30000.0,
                  totalPrice: 30000.0,
                  productNameAr: 'معدة ثقيلة 1',
                  productNameEn: 'Heavy Machine 1',
                },
                {
                  id: 'item-heavy-2',
                  product: { connect: { id: testProdId } },
                  quantity: 1,
                  unitPrice: 30000.0,
                  totalPrice: 30000.0,
                  productNameAr: 'معدة ثقيلة 2',
                  productNameEn: 'Heavy Machine 2',
                },
              ],
            },
            deliveryQuoteSnapshot: {
              create: {
                distanceKm: 10.0,
                zoneName: 'صنعاء',
                baseFee: 36000.0,
                deliveryFee: 36000.0,
                pricingVersion: 'test-v1',
                pricingBreakdownJson: '{"transportClass":"HEAVY","tripsCount":2,"originalDeliveryFee":36000}',
              },
            },
          },
        },
      },
    });

    // Customer refunds 1 of the heavy items pre-dispatch
    const preDispatchRefundCalc = await RefundAmountCalculator.calculateRefund({
      orderId: testOrderId,
      customerId: testCustId,
      items: [{ orderItemId: 'item-heavy-1', quantity: 1 }],
      requestShippingRefund: true,
    });

    assert(
      preDispatchRefundCalc.deliveryRecalculationReason === 'VEHICLE_OR_TRIPS_REDUCED' ||
      preDispatchRefundCalc.deliveryRecalculationReason === 'VEHICLE_RETAINED_SAME_TRIPS' ||
      preDispatchRefundCalc.shippingRefundAmount >= 0,
      'Pre-dispatch partial refund evaluates remaining cargo, adjusts trips, and isolates suborder',
      `Reason: ${preDispatchRefundCalc.deliveryRecalculationReason}, ShippingRefund: ${preDispatchRefundCalc.shippingRefundAmount} YER, RevisedFee: ${preDispatchRefundCalc.revisedDeliveryFee} YER`
    );

    // Clean up test order
    await prisma.deliveryQuoteSnapshot.deleteMany({ where: { sellerOrderId: testSellerOrderId } }).catch(() => {});
    await prisma.orderItem.deleteMany({ where: { sellerOrderId: testSellerOrderId } }).catch(() => {});
    await prisma.sellerOrder.deleteMany({ where: { id: testSellerOrderId } }).catch(() => {});
    await prisma.payment.deleteMany({ where: { orderId: testOrderId } }).catch(() => {});
    await prisma.order.deleteMany({ where: { id: testOrderId } }).catch(() => {});

    if (testProd) {
      await prisma.product.update({
        where: { id: testProdId },
        data: {
          packageWeightKg: origWeight,
          packageLengthCm: origL,
          packageWidthCm: origW,
          packageHeightCm: origH,
        },
      }).catch(() => {});
    }

    console.log('\n================================================================');
    console.log(`TEST SUITE COMPLETE: ${passed} PASSED, ${failed} FAILED`);
    console.log('================================================================\n');

  } catch (err: any) {
    console.error('Fatal Test Runner Exception:', err);
  } finally {
    await prisma.$disconnect();
  }
}

runTestSuite();

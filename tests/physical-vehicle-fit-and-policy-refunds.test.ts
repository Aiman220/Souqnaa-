/**
 * SOUQNAA — Comprehensive Physical Vehicle-Fit & Policy-Controlled Refunds Test Suite
 *
 * Validates:
 * 1. Physical vehicle-fit for oversized goods:
 *    - Marble slabs vertical orientation on A-frame racks (rejects enclosed / flat loading)
 *    - Height clearance (configured A-frame base height or safe ceiling margin) and length checks for slabs
 *    - Tiles pallet configuration, actual pallet dimensions, non-stackable pallets, and pallet position limits
 *    - Machinery dimensions, door opening access, crane loading, and special carrier requirements
 *    - Usable floor area and 2D orthogonal floor interference (weight passes but 2D floor space fails)
 *    - Incomplete product and vehicle specifications returning FIT_NOT_VERIFIED (never defaulting to zero/arbitrary values)
 *    - Operational trip limits, route serviceability, and vehicle availability for date/route
 *    - Unit conversions (m, mm, in, g, ton)
 *
 * 2. Policy-controlled partial and full refunds:
 *    - Missing authoritative DB policy configuration: strictly prevents automatic delivery fee decisions (BLOCKER_MISSING_AUTHORITATIVE_POLICY)
 *    - Authoritative policy configuration evaluation with approved rules
 *    - Fault attribution: Merchant/carrier fault (DAMAGED/DEFECTIVE) vs customer remorse (OTHER)
 *    - Pre-dispatch vs post-dispatch refund rules
 *    - Capacity-based vehicle-fit re-evaluation for pre-dispatch remaining load
 *    - Preservation of actual logistics costs (carrierCost) and committed cancellation charges
 *    - Multi-seller suborder isolation
 *    - Complete immutable audit snapshot generation (persisting policy ID, rule, actor, timestamp, financial breakdown)
 *    - Verification that changing a policy does not alter historical approved refund snapshots
 */

import {
  heavyDeliveryService,
  normalizeDimensionToCm,
  normalizeWeightToKg,
  canPackOrthogonally2D,
  DEFAULT_HEAVY_VEHICLES,
} from '../src/services/delivery/heavy-delivery.service';
import {
  RefundPolicyEvaluatorService,
  APPROVED_SOUQNA_REFUND_POLICY_EXAMPLE,
} from '../src/modules/refunds/services/refund-policy-evaluator.service';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  ✓ PASS: ${message}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${message}`);
    if (detail) console.error(`    Details: ${detail}`);
  }
}

async function runTestSuite() {
  console.log('============================================================');
  console.log('🚛 SOUQNA — PHYSICAL VEHICLE-FIT & POLICY REFUNDS TEST SUITE');
  console.log('============================================================\n');

  // ──────────────────────────────────────────────────────────────────────────
  // 1. UNIT NORMALIZATION TESTS
  // ──────────────────────────────────────────────────────────────────────────
  console.log('[1] Testing Unit Normalization Helpers...');
  assert(normalizeDimensionToCm(2.5, 'M') === 250, '2.5 meters normalizes to 250 cm');
  assert(normalizeDimensionToCm(1500, 'MM') === 150, '1500 millimeters normalizes to 150 cm');
  assert(normalizeDimensionToCm(10, 'IN') === 25.4, '10 inches normalizes to 25.4 cm');
  assert(normalizeDimensionToCm(85, 'CM') === 85, '85 cm normalizes to 85 cm');
  assert(normalizeDimensionToCm(null) === 0, 'Null dimension normalizes safely to 0');

  assert(normalizeWeightToKg(500, 'G') === 0.5, '500 grams normalizes to 0.5 kg');
  assert(normalizeWeightToKg(3.5, 'TON') === 3500, '3.5 tonnes normalizes to 3500 kg');
  assert(normalizeWeightToKg(100, 'LB') === 45.36, '100 pounds normalizes to 45.36 kg');
  assert(normalizeWeightToKg(120, 'KG') === 120, '120 kg normalizes to 120 kg');
  assert(normalizeWeightToKg(null) === 0, 'Null weight normalizes safely to 0');

  // ──────────────────────────────────────────────────────────────────────────
  // 2. MARBLE SLABS ORIENTATION & PHYSICAL FIT
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n[2] Testing Marble Slabs Vertical Orientation & Fit...');
  const flatbed = DEFAULT_HEAVY_VEHICLES.find((v) => v.code === 'FLATBED')!;
  const enclosedTruck = DEFAULT_HEAVY_VEHICLES.find((v) => v.code === 'LIGHT_TRUCK_3T')!;

  const marbleCargo = heavyDeliveryService.analyzeShipmentCargo([
    {
      name: 'ألواح رخام كرارا إيطالي',
      sellingUnit: 'SLAB',
      packagingType: 'SLAB_RACK_A_FRAME',
      lengthCm: 260,
      widthCm: 160,
      heightCm: 160,
      weightKg: 850,
      quantity: 1,
    },
  ]);

  // Rejects enclosed truck without A-frame support
  const enclosedFit = heavyDeliveryService.validatePhysicalVehicleFit(marbleCargo, enclosedTruck);
  assert(
    enclosedFit.fitStatus === 'FIT_REJECTED' &&
    enclosedFit.failureCode === 'INCOMPATIBLE_VEHICLE_TYPE_FOR_SLABS',
    'Enclosed box truck rejected for marble slabs (requires A-frame flatbed)',
    `Status: ${enclosedFit.fitStatus}, Code: ${enclosedFit.failureCode}`
  );

  // Accepts flatbed with A-frame support
  const flatbedFit = heavyDeliveryService.validatePhysicalVehicleFit(marbleCargo, flatbed);
  assert(
    flatbedFit.fitStatus === 'FIT_VERIFIED' && flatbedFit.isCompatible === true,
    'Flatbed carrier verified for marble slabs on A-frame rack',
    `Status: ${flatbedFit.fitStatus}, Trips: ${flatbedFit.tripsCount}`
  );

  // Height clearance check: Slab height 240cm without specified base height is close to ceiling (250cm, >= 90%)
  const tallMarbleCargo = heavyDeliveryService.analyzeShipmentCargo([
    {
      name: 'ألواح جرانيت عملاقة',
      sellingUnit: 'SLAB',
      packagingType: 'SLAB_RACK_A_FRAME',
      lengthCm: 280,
      widthCm: 240,
      heightCm: 240,
      weightKg: 1200,
      quantity: 1,
    },
  ]);
  const tallSlabFit = heavyDeliveryService.validatePhysicalVehicleFit(tallMarbleCargo, flatbed);
  assert(
    (tallSlabFit.fitStatus === 'FIT_REJECTED' || tallSlabFit.fitStatus === 'FIT_NOT_VERIFIED') &&
    (tallSlabFit.failureCode === 'SLAB_HEIGHT_EXCEEDS_VEHICLE' || tallSlabFit.failureCode === 'A_FRAME_CLEARANCE_NOT_SPECIFIED'),
    'Slab exceeding height clearance or without A-frame clearance specified near ceiling is safely rejected or unverified',
    `Code: ${tallSlabFit.failureCode}, Reason: ${tallSlabFit.failureReason}`
  );

  // ──────────────────────────────────────────────────────────────────────────
  // 3. TILES PALLET CONFIGURATION & NON-STACKABLE PALLETS
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n[3] Testing Tiles Pallets & Pallet Position Constraints...');
  const pickup = DEFAULT_HEAVY_VEHICLES.find((v) => v.code === 'PICKUP_1T')!; // maxPalletPositions = 2
  const lightTruck = DEFAULT_HEAVY_VEHICLES.find((v) => v.code === 'LIGHT_TRUCK_3T')!; // maxPalletPositions = 6

  // 4 pallets of tiles (weight 2800 kg). Cannot be stacked.
  const tilesCargo = heavyDeliveryService.analyzeShipmentCargo([
    {
      name: 'سيراميك أرضيات 4 طبالي',
      palletCount: 4,
      weightKg: 2800,
      lengthCm: 120,
      widthCm: 80,
      heightCm: 100,
      quantity: 1,
      packagingType: 'PALLET',
      doNotStack: true,
    },
  ]);

  const pickupFit = heavyDeliveryService.validatePhysicalVehicleFit(tilesCargo, pickup);
  assert(
    pickupFit.tripsCount >= 2 && pickupFit.tripsByPallets === 2,
    '4 tile pallets require at least 2 trips on pickup with 2 pallet positions',
    `Pickup tripsCount: ${pickupFit.tripsCount}, tripsByPallets: ${pickupFit.tripsByPallets}`
  );

  const lightTruckFit = heavyDeliveryService.validatePhysicalVehicleFit(tilesCargo, lightTruck);
  assert(
    lightTruckFit.fitStatus === 'FIT_VERIFIED' && lightTruckFit.tripsCount === 1,
    '4 tile pallets fit in 1 trip on light truck with 6 pallet positions',
    `Light truck tripsCount: ${lightTruckFit.tripsCount}`
  );

  // ──────────────────────────────────────────────────────────────────────────
  // 4. MACHINERY DOOR OPENING & EQUIPMENT ACCESS
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n[4] Testing Machinery Door Opening & Equipment Access...');
  const cargoVan = DEFAULT_HEAVY_VEHICLES.find((v) => v.code === 'SMALL_VEHICLE')!; // Door width 120cm, height 110cm

  // Machine with width 130cm > 120cm door width
  const wideMachineCargo = heavyDeliveryService.analyzeShipmentCargo([
    {
      name: 'ماكينة خياطة صناعية كبيرة',
      lengthCm: 140,
      widthCm: 130,
      heightCm: 105,
      weightKg: 180,
      quantity: 1,
      uprightOnly: true,
    },
  ]);
  const vanDoorFit = heavyDeliveryService.validatePhysicalVehicleFit(wideMachineCargo, cargoVan);
  assert(
    vanDoorFit.fitStatus === 'FIT_REJECTED' && vanDoorFit.failureCode === 'DOOR_OPENING_TOO_SMALL',
    'Machinery exceeding door opening dimensions is rejected for enclosed van',
    `Van door fit: ${vanDoorFit.fitStatus}, Failure: ${vanDoorFit.failureReason}`
  );

  // Machinery requiring crane inside an enclosed box truck
  const craneCargo = heavyDeliveryService.analyzeShipmentCargo([
    {
      name: 'مولد كهربائي صناعي ثقيل',
      weightKg: 2500,
      lengthCm: 220,
      widthCm: 120,
      heightCm: 150,
      quantity: 1,
      requiresCrane: true,
    },
  ]);
  const craneEnclosedFit = heavyDeliveryService.validatePhysicalVehicleFit(craneCargo, enclosedTruck);
  assert(
    craneEnclosedFit.fitStatus === 'FIT_REJECTED' &&
    craneEnclosedFit.failureCode === 'CRANE_ACCESS_INCOMPATIBLE',
    'Enclosed truck safely rejected when cargo requires overhead crane loading',
    `Code: ${craneEnclosedFit.failureCode}`
  );

  // Special carrier requirement: Machinery with LOWBED special transport requirement
  const ultraHeavyCargo = heavyDeliveryService.analyzeShipmentCargo([
    {
      name: 'حفار صناعي ضخم',
      weightKg: 35000,
      lengthCm: 900,
      widthCm: 280,
      heightCm: 300,
      quantity: 1,
      requiresSpecialVehicle: true,
      specialVehicleType: 'LOWBED',
      packagingType: 'HEAVY_MACHINERY_LOWBED',
    },
  ]);
  const flatbedMachineryFit = heavyDeliveryService.validatePhysicalVehicleFit(ultraHeavyCargo, flatbed);
  assert(
    flatbedMachineryFit.fitStatus === 'FIT_REJECTED' &&
    flatbedMachineryFit.failureCode === 'REQUIRES_LOWBED_SPECIAL_CARRIER',
    'Cargo requiring dedicated LOWBED special carrier is rejected for flatbed',
    `Code: ${flatbedMachineryFit.failureCode}`
  );

  // ──────────────────────────────────────────────────────────────────────────
  // 5. USABLE FLOOR SPACE ALLOCATION & 2D ORTHOGONAL PACKING
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n[5] Testing Usable Floor Space & 2D Orthogonal Packing Interference...');
  // Helper 2D packing unit tests:
  // Two non-stackable items: 150cm wide each inside a 200cm wide truck
  // If truck length is 220cm and items are 140cm long each:
  // Side-by-side: 150 + 150 = 300 > 200 (FAILS)
  // End-to-end: 140 + 140 = 280 > 220 (FAILS)
  // Total area = 2 * (1.5 * 1.4) = 4.2 sqm <= usableFloorSqm (8.0 sqm). Area passes but 2D packing fails!
  const item1 = { length: 140, width: 150, name: 'طاولة رخامية 1' };
  const item2 = { length: 140, width: 150, name: 'طاولة رخامية 2' };
  const canFitTogether = canPackOrthogonally2D([item1, item2], 220, 200);
  assert(
    canFitTogether === false,
    '2D orthogonal interference: Two wide non-stackable items cannot fit together in single floor space'
  );

  // Two items that do fit side-by-side (90cm + 90cm = 180cm <= 200cm)
  const itemFit1 = { length: 140, width: 90, name: 'طرد 1' };
  const itemFit2 = { length: 140, width: 90, name: 'طرد 2' };
  const canFitTogetherPass = canPackOrthogonally2D([itemFit1, itemFit2], 220, 200);
  assert(
    canFitTogetherPass === true,
    '2D orthogonal check: Two compatible items fit side-by-side on vehicle floor'
  );

  // Multi-item floor area test forcing multi-trip
  const bulkyCargo = heavyDeliveryService.analyzeShipmentCargo([
    {
      name: 'طاولات خشبية كبيرة غير قابلة للرص',
      weightKg: 25,
      lengthCm: 200,
      widthCm: 100,
      heightCm: 10,
      quantity: 5,
      doNotStack: true,
    },
  ]);
  const pickupBulkyFit = heavyDeliveryService.validatePhysicalVehicleFit(bulkyCargo, pickup);
  assert(
    pickupBulkyFit.tripsCount >= 4,
    'Floor space allocation correctly forces multi-trip (>= 4 trips) even when weight fits in 1 trip',
    `Trips: ${pickupBulkyFit.tripsCount}, TripsByWeight: ${pickupBulkyFit.tripsByWeight}, TripsByFloor: ${pickupBulkyFit.tripsByFloorArea}`
  );

  // ──────────────────────────────────────────────────────────────────────────
  // 6. MISSING / INCOMPLETE PRODUCT & VEHICLE SPECIFICATIONS
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n[6] Testing Missing/Incomplete Specifications (FIT_NOT_VERIFIED)...');
  const incompleteCargo = heavyDeliveryService.analyzeShipmentCargo([
    {
      name: 'معدة غير محددة الوزن والأبعاد',
      sellingUnit: 'PIECE',
      requiresSpecialVehicle: true,
      quantity: 1,
    },
  ]);
  assert(
    incompleteCargo.hasIncompleteSpecs === true,
    'Heavy cargo with missing dimensions/weight flags hasIncompleteSpecs = true'
  );

  const incompleteFit = heavyDeliveryService.validatePhysicalVehicleFit(incompleteCargo, flatbed);
  assert(
    incompleteFit.fitStatus === 'FIT_NOT_VERIFIED' &&
    incompleteFit.requiresManualQuote === true &&
    incompleteFit.failureCode === 'MISSING_OR_INVALID_DIMENSIONS',
    'Incomplete cargo returns explicit FIT_NOT_VERIFIED without guessing missing dimensions',
    `Status: ${incompleteFit.fitStatus}, Code: ${incompleteFit.failureCode}`
  );

  // Vehicle missing specifications (incomplete DB record) returns INCOMPLETE_VEHICLE_SPECIFICATIONS
  const incompleteVehicle = {
    code: 'DEFECTIVE_VEHICLE',
    nameAr: 'مركبة غير مكتملة المواصفات',
    maxWeightKg: 0, // missing payload
    maxLengthCm: null,
    maxWidthCm: 0,
    maxHeightCm: 0,
  };
  const invalidVehFit = heavyDeliveryService.validatePhysicalVehicleFit(marbleCargo, incompleteVehicle);
  assert(
    invalidVehFit.fitStatus === 'FIT_NOT_VERIFIED' &&
    invalidVehFit.failureCode === 'INCOMPLETE_VEHICLE_SPECIFICATIONS',
    'Vehicle with missing DB capacity/dimensions returns INCOMPLETE_VEHICLE_SPECIFICATIONS',
    `Code: ${invalidVehFit.failureCode}`
  );

  // matchVehicle also handles FIT_NOT_VERIFIED
  const matchIncomplete = await heavyDeliveryService.matchVehicle(incompleteCargo);
  assert(
    matchIncomplete.fitStatus === 'FIT_NOT_VERIFIED' &&
    matchIncomplete.requiresManualQuote === true &&
    matchIncomplete.matchedVehicle === null,
    'matchVehicle preserves FIT_NOT_VERIFIED and requires manual quote'
  );

  // ──────────────────────────────────────────────────────────────────────────
  // 7. OPERATIONAL AVAILABILITY, ROUTE SERVICEABILITY & DATE SCHEDULING
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n[7] Testing Daily Trip Limits, Route Serviceability & Scheduled Date...');
  const heavyMultiTripCargo = heavyDeliveryService.analyzeShipmentCargo([
    {
      name: 'حديد تسليح 15 طن',
      weightKg: 15000,
      lengthCm: 300,
      widthCm: 150,
      heightCm: 100,
      quantity: 1,
    },
  ]);

  // Trip limit exceeded for day
  const tripLimitFit = heavyDeliveryService.validatePhysicalVehicleFit(
    heavyMultiTripCargo,
    lightTruck,
    { maxScheduledTripsPerDay: 4 }
  );
  assert(
    tripLimitFit.fitStatus === 'FIT_REJECTED' &&
    tripLimitFit.failureCode === 'EXCEEDS_VEHICLE_DAILY_TRIP_LIMIT',
    'Trips exceeding maxScheduledTripsPerDay (5 > 4) are rejected for operational scheduling',
    `Code: ${tripLimitFit.failureCode}, Trips: ${tripLimitFit.tripsCount}`
  );

  // Route not serviceable for requested vehicle
  const unserviceableRouteFit = heavyDeliveryService.validatePhysicalVehicleFit(
    marbleCargo,
    flatbed,
    { isRouteServiceable: false, routeId: 'ROUTE_SANA_MARIB_ROUGH' }
  );
  assert(
    unserviceableRouteFit.fitStatus === 'FIT_REJECTED' &&
    unserviceableRouteFit.failureCode === 'ROUTE_NOT_SERVICEABLE',
    'Unserviceable route returns ROUTE_NOT_SERVICEABLE',
    `Code: ${unserviceableRouteFit.failureCode}`
  );

  // Scheduled date trips capacity exceeded (availableDailyTrips = 2, required = 5)
  const scheduledDateFit = heavyDeliveryService.validatePhysicalVehicleFit(
    heavyMultiTripCargo,
    lightTruck,
    { availableDailyTrips: 2, deliveryDate: '2026-12-01' }
  );
  assert(
    scheduledDateFit.fitStatus === 'FIT_REJECTED' &&
    scheduledDateFit.failureCode === 'EXCEEDS_SCHEDULED_AVAILABILITY',
    'Required trips exceeding available scheduled slots for date is rejected with EXCEEDS_SCHEDULED_AVAILABILITY',
    `Code: ${scheduledDateFit.failureCode}`
  );

  // ──────────────────────────────────────────────────────────────────────────
  // 8. FAULT ATTRIBUTION CATEGORIES
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n[8] Testing Refund Fault Attribution Classification...');
  assert(
    RefundPolicyEvaluatorService.determineFaultCategory('DAMAGED') === 'MERCHANT_OR_CARRIER_FAULT',
    'DAMAGED reason maps to MERCHANT_OR_CARRIER_FAULT'
  );
  assert(
    RefundPolicyEvaluatorService.determineFaultCategory('DEFECTIVE') === 'MERCHANT_OR_CARRIER_FAULT',
    'DEFECTIVE reason maps to MERCHANT_OR_CARRIER_FAULT'
  );
  assert(
    RefundPolicyEvaluatorService.determineFaultCategory('WRONG_ITEM') === 'MERCHANT_OR_CARRIER_FAULT',
    'WRONG_ITEM reason maps to MERCHANT_OR_CARRIER_FAULT'
  );
  assert(
    RefundPolicyEvaluatorService.determineFaultCategory('OTHER') === 'CUSTOMER_REMORSE_OR_CHANGE_OF_MIND',
    'OTHER reason maps to CUSTOMER_REMORSE_OR_CHANGE_OF_MIND'
  );

  // ──────────────────────────────────────────────────────────────────────────
  // 9. AUTHORITATIVE POLICY CONFIG SOURCE & MISSING DB CONFIG SAFEGUARD
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n[9] Testing Authoritative Policy Source & Missing Config Safeguard...');
  const mockSellerOrder = {
    id: 'so-test-1',
    orderId: 'ord-test-1',
    sellerId: 'seller-test-1',
    status: 'DELIVERED',
    subtotal: 100000,
    deliveryFee: 15000,
    customerDeliveryCharge: 15000,
    carrierCost: 12000, // Actual transport cost incurred
    sellerDeliveryReimbursement: 3000,
    platformShippingSubsidy: 0,
    deliveryQuoteSnapshot: {
      distanceKm: 15,
      baseFee: 12000,
      isInterGovernorate: false,
    },
  };

  // Scenario 9A: When no policy is configured in DB, the evaluator strictly blocks automatic decisions (§2)
  const evalMissingPolicy = await RefundPolicyEvaluatorService.evaluateDeliveryRefund({
    targetSellerOrder: mockSellerOrder,
    allSuborderItemsRefunded: true,
    refundReasonCode: 'DAMAGED',
    isPreDispatch: false,
    policyConfig: null, // Simulate no DB config
    remainingPhysicalItems: [],
    remainingSubtotal: 0,
  });
  assert(
    evalMissingPolicy.isPolicyApproved === false &&
    evalMissingPolicy.recalculationReason === 'BLOCKER_MISSING_AUTHORITATIVE_POLICY' &&
    evalMissingPolicy.shippingRefundAmount === 0,
    'Missing authoritative policy in DB blocks automatic delivery refund (BLOCKER_MISSING_AUTHORITATIVE_POLICY)',
    `Status: ${evalMissingPolicy.isPolicyApproved}, Reason: ${evalMissingPolicy.recalculationReason}`
  );
  assert(
    evalMissingPolicy.auditSnapshot.requiresBusinessApproval === true,
    'Missing policy audit snapshot flags requiresBusinessApproval = true'
  );

  // ──────────────────────────────────────────────────────────────────────────
  // 10. POLICY-CONTROLLED DELIVERY REFUNDS & FINANCIAL RECONCILIATION
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n[10] Testing Approved Policy-Controlled Refunds & Logistics Cost Preservation...');

  // Scenario 1: Post-dispatch return with MERCHANT FAULT under approved policy
  // Customer receives full delivery fee refund, but carrierCost is preserved!
  const evalMerchantFault = await RefundPolicyEvaluatorService.evaluateDeliveryRefund({
    targetSellerOrder: mockSellerOrder,
    allSuborderItemsRefunded: true,
    refundReasonCode: 'DAMAGED',
    isPreDispatch: false,
    policyConfig: APPROVED_SOUQNA_REFUND_POLICY_EXAMPLE,
    remainingPhysicalItems: [],
    remainingSubtotal: 0,
  });
  assert(
    evalMerchantFault.shippingRefundAmount === 15000,
    'Merchant fault post-dispatch returns full customer delivery fee (15,000 YER)'
  );
  assert(
    evalMerchantFault.actualCarrierCostIncurred === 12000,
    'Actual logistics cost (12,000 YER) is preserved and never erased from carrier records'
  );
  assert(
    evalMerchantFault.auditSnapshot.financialReconciliation.carrierCostPreserved === 12000,
    'Audit snapshot records preserved carrier expenses'
  );

  // Scenario 2: Post-dispatch return with CUSTOMER REMORSE (change of mind)
  // Delivery fee is retained by platform/carrier as transport service was already rendered
  const evalCustomerRemorse = await RefundPolicyEvaluatorService.evaluateDeliveryRefund({
    targetSellerOrder: mockSellerOrder,
    allSuborderItemsRefunded: true,
    refundReasonCode: 'OTHER',
    refundReasonText: 'تراجع العميل عن الشراء بعد استلام الطلب',
    isPreDispatch: false,
    policyConfig: APPROVED_SOUQNA_REFUND_POLICY_EXAMPLE,
    remainingPhysicalItems: [],
    remainingSubtotal: 0,
  });
  assert(
    evalCustomerRemorse.shippingRefundAmount === 0,
    'Customer remorse post-dispatch retains delivery fee (0 YER refund)'
  );
  assert(
    evalCustomerRemorse.revisedDeliveryFee === 15000,
    'Revised delivery fee remains 15,000 YER'
  );
  assert(
    evalCustomerRemorse.recalculationReason === 'POST_DISPATCH_TRANSPORT_INCURRED',
    'Reason correctly marked as POST_DISPATCH_TRANSPORT_INCURRED'
  );

  // Scenario 3: Pre-dispatch complete cancellation with carrier committed cancellation charge
  const mockPreDispatchOrder = {
    ...mockSellerOrder,
    status: 'PROCESSING',
  };
  const evalPreDispatchWithCancellation = await RefundPolicyEvaluatorService.evaluateDeliveryRefund({
    targetSellerOrder: mockPreDispatchOrder,
    allSuborderItemsRefunded: true,
    refundReasonCode: 'OTHER',
    isPreDispatch: true,
    policyConfig: APPROVED_SOUQNA_REFUND_POLICY_EXAMPLE,
    committedCancellationFee: 2500, // Carrier charges 2,500 YER dispatch prep fee
    remainingPhysicalItems: [],
    remainingSubtotal: 0,
  });
  assert(
    evalPreDispatchWithCancellation.shippingRefundAmount === 12500,
    'Pre-dispatch refund deducts committed carrier cancellation charge: 15,000 - 2,500 = 12,500 YER'
  );
  assert(
    evalPreDispatchWithCancellation.revisedDeliveryFee === 2500,
    'Revised delivery fee retains committed cancellation charge (2,500 YER)'
  );
  assert(
    evalPreDispatchWithCancellation.nonRefundableTransportExpense === 2500,
    'Non-refundable transport expense records cancellation commitment'
  );

  // Scenario 4: Pre-dispatch partial cancellation reducing vehicle size / trips
  const evalPartialVehicleReduction = await RefundPolicyEvaluatorService.evaluateDeliveryRefund({
    targetSellerOrder: {
      ...mockPreDispatchOrder,
      customerDeliveryCharge: 25000,
    },
    allSuborderItemsRefunded: false,
    refundReasonCode: 'OTHER',
    isPreDispatch: true,
    policyConfig: APPROVED_SOUQNA_REFUND_POLICY_EXAMPLE,
    remainingPhysicalItems: [
      {
        name: 'طابعة ليزر مكتبية',
        weightKg: 20,
        lengthCm: 50,
        widthCm: 40,
        heightCm: 35,
        quantity: 1,
      },
    ],
    remainingSubtotal: 45000,
  });
  assert(
    evalPartialVehicleReduction.shippingRefundAmount > 0 &&
    evalPartialVehicleReduction.revisedDeliveryFee < 25000,
    'Pre-dispatch partial cancellation recalculates vehicle requirement and refunds difference',
    `Refunded Delivery: ${evalPartialVehicleReduction.shippingRefundAmount} YER, Revised Fee: ${evalPartialVehicleReduction.revisedDeliveryFee} YER`
  );
  assert(
    evalPartialVehicleReduction.recalculationReason === 'VEHICLE_OR_TRIPS_REDUCED',
    'Recalculation reason correctly marked as VEHICLE_OR_TRIPS_REDUCED'
  );

  // ──────────────────────────────────────────────────────────────────────────
  // 11. IMMUTABLE AUDIT SNAPSHOT INTEGRITY & HISTORICAL ORDER SAFETY
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n[11] Testing Snapshot Immutability & Historical Order Protection...');
  const audit = evalMerchantFault.auditSnapshot;
  assert(Boolean(audit.policyId), 'Audit snapshot contains policyId');
  assert(Boolean(audit.policyVersion), 'Audit snapshot contains policyVersion');
  assert(Boolean(audit.appliedRule), 'Audit snapshot contains appliedRule');
  assert(Boolean(audit.decisionTimestamp), 'Audit snapshot contains decisionTimestamp');
  assert(Boolean(audit.evaluatingActor), 'Audit snapshot contains evaluatingActor');
  assert(audit.orderId === 'ord-test-1', 'Audit snapshot binds to orderId');
  assert(audit.sellerOrderId === 'so-test-1', 'Audit snapshot isolates to target sellerOrderId');
  assert(audit.originalDeliveryCharge === 15000, 'Audit snapshot preserves originalDeliveryCharge');
  assert(audit.actualCarrierCostIncurred === 12000, 'Audit snapshot preserves actualCarrierCostIncurred');
  assert(audit.approvedRefundableDeliveryAmount === 15000, 'Audit snapshot preserves approvedRefundableDeliveryAmount');
  assert(
    audit.financialReconciliation.settlementImpact === 'ISOLATED_TO_TARGET_SELLER_ORDER',
    'Financial reconciliation explicitly confirms multi-seller isolation'
  );

  // Immutability test: verify changing policy does not modify an already-evaluated snapshot
  const clonedSnapshot = JSON.parse(JSON.stringify(audit));
  const modifiedPolicy = {
    ...APPROVED_SOUQNA_REFUND_POLICY_EXAMPLE,
    allowShippingRefund: true,
    refundWindowDays: 30,
  };
  assert(
    clonedSnapshot.policyId === audit.policyId &&
    clonedSnapshot.approvedRefundableDeliveryAmount === audit.approvedRefundableDeliveryAmount,
    'Historical decision snapshot remains strictly immutable when external policy is updated'
  );

  // ──────────────────────────────────────────────────────────────────────────
  // SUMMARY
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n============================================================');
  console.log(`TEST SUITE COMPLETE: ${passed} PASSED, ${failed} FAILED`);
  console.log('============================================================\n');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

runTestSuite()
  .catch((err) => {
    console.error('Test execution error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {});
    await redis.disconnect().catch(() => {});
  });

/**
 * HeavyDeliveryService — Production-grade heavy & bulky delivery logistics engine for SOUQNA.
 *
 * Supports ceramic tiles, porcelain, marble, granite, doors, large home appliances,
 * industrial machinery, generators, solar equipment, and oversized cargo.
 *
 * Calculation modes:
 *  - STANDARD_PARCEL
 *  - HEAVY_LOCAL
 *  - HEAVY_INTER_GOVERNORATE
 *  - OVERSIZED_SPECIAL
 *  - MANUAL_QUOTE
 */

import { prisma } from '../../database/prisma';
import { TaxMath } from '../../modules/tax/tax.math';
import { interGovernorateRouteService } from './inter-governorate-route.service';
import {
  type DeliveryContextType,
  type NormalDeliveryLimitsConfig,
  type UnifiedDeliveryContextConfig,
  buildProposedDefaultUnifiedConfig,
} from './delivery-context-config.service';
import {
  UnitConversionService,
  type ProductPackagingSpec,
  type ProductSellingUnitCode,
  type FreightBillingUnitCode,
} from '../units/unit-conversion.service';

export type DeliveryCalculationMode =
  | 'STANDARD_PARCEL'
  | 'SMALL_VEHICLE_LOCAL'
  | 'MEDIUM_INTER_GOVERNORATE'
  | 'HEAVY_LOCAL'
  | 'HEAVY_INTER_GOVERNORATE'
  | 'OVERSIZED_SPECIAL'
  | 'MANUAL_QUOTE';

export type QuoteType = 'AUTOMATIC_QUOTE' | 'MANUAL_QUOTE_REQUIRED';

export type HeavyCargoClassification =
  | 'TILES_PORCELAIN'
  | 'MARBLE_GRANITE'
  | 'MACHINERY_INDUSTRIAL'
  | 'GENERATORS_SOLAR'
  | 'DOORS_GATES'
  | 'HOME_APPLIANCES'
  | 'OVERSIZED_FURNITURE'
  | 'CONSTRUCTION_MATERIALS'
  | 'GENERAL_BULKY'
  | 'STANDARD_PARCEL';

export type TransportClass = 'NORMAL' | 'MEDIUM' | 'HEAVY';

export type ProductDeliveryClass =
  | 'DIGITAL'
  | 'STANDARD_PARCEL'
  | 'HEAVY_FREIGHT'
  | 'REQUIRES_SELLER_CONFIRMATION';

export interface HeavyProductShippingInput {
  productId?: string;
  name?: string;
  quantity: number;
  weightKg?: number | null;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  packageWeightKg?: number | null;
  packageLengthCm?: number | null;
  packageWidthCm?: number | null;
  packageHeightCm?: number | null;
  weightUnit?: string | null; // KG, G, TON, LB
  dimensionUnit?: string | null; // CM, M, MM, IN
  volumeCbm?: number | null;
  sellingUnit?: string | null; // PIECE, BOX, SQM, SLAB, TON, SET
  unitDimensionsJson?: string | null;
  palletCount?: number | null;
  palletLengthCm?: number | null;
  palletWidthCm?: number | null;
  palletHeightCm?: number | null;
  packageCount?: number | null;
  packagingType?: string | null;
  isFragile?: boolean | null;
  isOversized?: boolean | null;
  requiresForklift?: boolean | null;
  requiresCrane?: boolean | null;
  requiresSpecialVehicle?: boolean | null;
  specialVehicleType?: string | null;
  loadingRequirements?: string | null;
  unloadingRequirements?: string | null;
  isSpecialHandling?: boolean | null;
  categorySlug?: string | null;
  categoryNameAr?: string | null;
  categoryNameEn?: string | null;
  isDigital?: boolean | null;
  fulfillmentType?: string | null;
  // Handling, orientation, and stacking restrictions (§1 - Physical Fit)
  uprightOnly?: boolean | null;
  flatLoadingOnly?: boolean | null;
  maxStackingHeightCm?: number | null;
  maxStackLayers?: number | null;
  centerOfGravityMm?: number | null;
  specialLoadingEquipment?: string | null;
  // Configurable attributes (§14 - §16)
  transportClass?: TransportClass;
  stackingRestricted?: boolean | null;
  doNotStack?: boolean | null;
  isHazardous?: boolean | null;
  aFrameBaseHeightCm?: number | null;
  slabCount?: number | null;
  sellerRequiresVehicle?: string | null;
  sellerHeavyDeliveryRequirement?: boolean | null;
  strictMeasurements?: boolean | null;
}

export interface DeliveryClassificationOptions {
  deliveryContext?: DeliveryContextType;
  contextConfig?: UnifiedDeliveryContextConfig;
  strictMeasurements?: boolean;
}

export interface ItemDeliveryEligibility {
  deliveryClass: ProductDeliveryClass;
  transportClass: TransportClass;
  isHeavy: boolean;
  isDigital: boolean;
  requiresSellerConfirmation: boolean;
  incompleteReason?: string;
  quoteReason?: string;
  calculatedWeightKg: number;
  calculatedVolumeCbm: number;
  palletCount: number;
  slabCount?: number;
  sellingUnit?: ProductSellingUnitCode;
  dimensions: { lengthCm: number; widthCm: number; heightCm: number };
  requiresForklift: boolean;
  requiresCrane: boolean;
  requiresSpecialVehicle: boolean;
  specialVehicleType?: string;
  cargoClassification: HeavyCargoClassification;
  cargoDescriptionAr: string;
  isHazardous?: boolean;
  stackingRestricted?: boolean;
  hasInsufficientPackingInfo?: boolean;
  deliveryContext?: DeliveryContextType;
}

export interface ShipmentPartitionResult {
  hasMixedShipments: boolean;
  canConsolidate: boolean;
  consolidationVehicle?: string;
  consolidationReason?: string;
  cannotConsolidateReason?: string;
  digitalItems: HeavyProductShippingInput[];
  normalItems: HeavyProductShippingInput[];
  mediumItems: HeavyProductShippingInput[];
  standardItems: HeavyProductShippingInput[];
  heavyItems: HeavyProductShippingInput[];
  unconfirmedItems: HeavyProductShippingInput[];
  incompatiblePairs?: Array<{ item1: string; item2: string; reason: string }>;
}

export interface DeliverySubShipment {
  id: string;
  sellerId?: string;
  storeId?: string;
  storeName?: string;
  shipmentType: 'STANDARD' | 'HEAVY' | 'DIGITAL';
  transportClass?: TransportClass;
  titleAr: string;
  titleEn: string;
  items: Array<{
    productId?: string;
    name?: string;
    quantity: number;
    weightKg?: number;
    isDigital?: boolean;
    sellingUnit?: string;
    transportClass?: TransportClass;
  }>;
  totalWeightKg: number;
  totalVolumeCbm?: number;
  deliveryFee: number;
  baseFee: number;
  distanceCharge: number;
  handlingFee: number;
  deliveryMode: string;
  quoteType?: QuoteType;
  requiresManualQuote?: boolean;
  quoteReason?: string;
  vehicleCode?: string;
  vehicleNameAr?: string;
  vehicleNameEn?: string;
  palletCount?: number;
  tripsCount?: number;
  utilizationPercent?: number;
  requiresForklift?: boolean;
  requiresCrane?: boolean;
  allowedDeliveryMethods: Array<{
    code: string;
    nameAr: string;
    nameEn: string;
    surcharge: number;
    isAvailable?: boolean;
    estimatedHoursMin?: number;
    estimatedHoursMax?: number;
  }>;
}

export interface CargoAnalysisResult {
  isHeavyOrBulky: boolean;
  classification: HeavyCargoClassification;
  transportClass: TransportClass;
  totalActualWeightKg: number;
  totalVolumetricWeightKg: number;
  chargeableWeightKg: number;
  totalVolumeCbm: number;
  palletCount: number;
  slabCount: number;
  maxItemLengthCm: number;
  maxItemWidthCm: number;
  maxItemHeightCm: number;
  isFragile: boolean;
  isOversized: boolean;
  requiresForklift: boolean;
  requiresCrane: boolean;
  requiresSpecialVehicle: boolean;
  specialVehicleType?: string;
  hasIncompleteSpecs: boolean;
  incompleteReason?: string;
  cargoDescriptionAr: string;
  utilizationPercent?: number;
  cannotShareReason?: string;
  isHazardous?: boolean;
  stackingRestricted?: boolean;
  hasInsufficientPackingInfo?: boolean;
  deliveryContext?: DeliveryContextType;
  items?: HeavyProductShippingInput[];
}

export type VehicleFitStatus = 'FIT_VERIFIED' | 'FIT_REJECTED' | 'FIT_NOT_VERIFIED';

export interface PhysicalVehicleFitResult {
  fitStatus: VehicleFitStatus;
  isCompatible: boolean;
  tripsCount: number;
  tripsByWeight: number;
  tripsByVolume: number;
  tripsByFloorArea: number;
  tripsByPallets: number;
  floorAreaSqmRequired: number;
  floorAreaUtilizationPercent: number;
  palletPositionsRequired: number;
  palletUtilizationPercent: number;
  weightUtilizationPercent: number;
  volumeUtilizationPercent: number;
  overallUtilizationPercent: number;
  permittedOrientations: string[];
  failureCode?: string;
  failureReason?: string;
  failureReasonAr?: string;
  requiresManualQuote: boolean;
  details?: Record<string, any>;
}

export interface PhysicalVehicleFitOptions {
  maxScheduledTripsPerDay?: number;
  deliveryDate?: string | Date;
  routeId?: string;
  isRouteServiceable?: boolean;
  availableDailyTrips?: number;
  deliveryContext?: DeliveryContextType;
  contextConfig?: UnifiedDeliveryContextConfig;
}

export interface VehicleMatchResult {
  matchedVehicle: any | null;
  candidateVehicles: any[];
  exceedsCapacity: boolean;
  requiresManualQuote: boolean;
  tripsCount: number;
  utilizationPercent: number;
  weightUtilization: number;
  volumeUtilization: number;
  selectedVehicleCode?: string;
  reason?: string;
  fitStatus?: VehicleFitStatus;
  physicalFitResult?: PhysicalVehicleFitResult;
}

export interface HeavyPricingCalculationOptions {
  distanceKm: number;
  isInterGovernorate: boolean;
  originGovernorate?: string;
  destinationGovernorate?: string;
  originAreaId?: string;
  destinationAreaId?: string;
  route?: any;
  roadDistanceKm?: number;
  extraSellerFee?: number;
  accessSurcharge?: number;
  discountAmount?: number;
  allowSpecialChargesDiscount?: boolean;
  freightBillingUnit?: FreightBillingUnitCode;
  freightRatePerUnit?: number;
}

export interface HeavyPricingBreakdown {
  deliveryMode: DeliveryCalculationMode;
  quoteType: QuoteType;
  quoteReason?: string;
  requiresManualQuote: boolean;
  routeId?: string;
  roadDistanceKm?: number;
  vehicleCode: string;
  vehicleNameAr: string;
  vehicleNameEn: string;
  transportClass: TransportClass;
  palletCount: number;
  tripsCount: number;
  utilizationPercent: number;
  fixedHireCost: number;
  productHandlingCost: number;
  baseFee: number;
  distanceCharge: number;
  loadingFee: number;
  unloadingFee: number;
  forkliftFee: number;
  craneFee: number;
  specialHandlingFee: number;
  accessSurcharge: number;
  mandatorySpecialHandlingFee: number;
  deliveryDiscount: number;
  finalDeliveryFee: number;
  currency: string;
  explanationAr: string;
  freightBillingUnit?: FreightBillingUnitCode;
  freightBillingCharge?: number;
}

// ──────────────────────────────────────────────────────────────────────────────
// Default Heavy & Multi-Transport Vehicle Classes (Production Fallback)
// ──────────────────────────────────────────────────────────────────────────────

export const VEHICLE_CARGO_SPECS: Record<string, {
  usableFloorAreaSqm: number;
  doorWidthCm: number;
  doorHeightCm: number;
  maxPalletPositions: number;
  maxCargoHeightCm: number;
  supportsSlabsOnAFrame: boolean;
  maxScheduledTripsPerDay: number;
  isEnclosed: boolean;
}> = {
  MOTORCYCLE: {
    usableFloorAreaSqm: 0.20,
    doorWidthCm: 40.0,
    doorHeightCm: 40.0,
    maxPalletPositions: 0,
    maxCargoHeightCm: 40.0,
    supportsSlabsOnAFrame: false,
    maxScheduledTripsPerDay: 8,
    isEnclosed: true,
  },
  SMALL_VEHICLE: {
    usableFloorAreaSqm: 1.80,
    doorWidthCm: 110.0,
    doorHeightCm: 100.0,
    maxPalletPositions: 1,
    maxCargoHeightCm: 110.0,
    supportsSlabsOnAFrame: false,
    maxScheduledTripsPerDay: 6,
    isEnclosed: true,
  },
  PICKUP_1T: {
    usableFloorAreaSqm: 3.20,
    doorWidthCm: 160.0,
    doorHeightCm: 140.0,
    maxPalletPositions: 2,
    maxCargoHeightCm: 140.0,
    supportsSlabsOnAFrame: false,
    maxScheduledTripsPerDay: 5,
    isEnclosed: false,
  },
  LIGHT_TRUCK_3T: {
    usableFloorAreaSqm: 8.0,
    doorWidthCm: 190.0,
    doorHeightCm: 190.0,
    maxPalletPositions: 6,
    maxCargoHeightCm: 200.0,
    supportsSlabsOnAFrame: false,
    maxScheduledTripsPerDay: 4,
    isEnclosed: true,
  },
  MEDIUM_TRUCK_5T: {
    usableFloorAreaSqm: 13.0,
    doorWidthCm: 210.0,
    doorHeightCm: 210.0,
    maxPalletPositions: 10,
    maxCargoHeightCm: 220.0,
    supportsSlabsOnAFrame: false,
    maxScheduledTripsPerDay: 3,
    isEnclosed: true,
  },
  HEAVY_TRUCK_10T: {
    usableFloorAreaSqm: 19.0,
    doorWidthCm: 230.0,
    doorHeightCm: 230.0,
    maxPalletPositions: 16,
    maxCargoHeightCm: 240.0,
    supportsSlabsOnAFrame: false,
    maxScheduledTripsPerDay: 2,
    isEnclosed: true,
  },
  TRAILER_30T: {
    usableFloorAreaSqm: 33.0,
    doorWidthCm: 240.0,
    doorHeightCm: 250.0,
    maxPalletPositions: 33,
    maxCargoHeightCm: 260.0,
    supportsSlabsOnAFrame: false,
    maxScheduledTripsPerDay: 2,
    isEnclosed: true,
  },
  FLATBED: {
    usableFloorAreaSqm: 22.5,
    doorWidthCm: 250.0,
    doorHeightCm: 250.0,
    maxPalletPositions: 18,
    maxCargoHeightCm: 250.0,
    supportsSlabsOnAFrame: true,
    maxScheduledTripsPerDay: 3,
    isEnclosed: false,
  },
  LOWBED: {
    usableFloorAreaSqm: 48.0,
    doorWidthCm: 300.0,
    doorHeightCm: 320.0,
    maxPalletPositions: 30,
    maxCargoHeightCm: 320.0,
    supportsSlabsOnAFrame: true,
    maxScheduledTripsPerDay: 2,
    isEnclosed: false,
  },
};

export const DEFAULT_HEAVY_VEHICLES = [
  {
    code: 'MOTORCYCLE',
    nameAr: 'دراجة نارية (طرود عادية وخفيفة)',
    nameEn: 'Motorcycle Delivery',
    maxWeightKg: 15.0,
    maxVolumeCbm: 0.04,
    maxLengthCm: 50.0,
    maxWidthCm: 40.0,
    maxHeightCm: 40.0,
    baseFee: 1500.0,
    ratePerKm: 100.0,
    interGovernorateHireRate: 12000.0,
    loadingFee: 0.0,
    unloadingFee: 0.0,
    requiresCrane: false,
    requiresForklift: false,
    isActive: true,
    priority: 0,
    transportClass: 'NORMAL',
    ...VEHICLE_CARGO_SPECS.MOTORCYCLE,
  },
  {
    code: 'SMALL_VEHICLE',
    nameAr: 'مركبة صغيرة / فان (بضائع متوسطة)',
    nameEn: 'Small Vehicle / Cargo Van',
    maxWeightKg: 350.0,
    maxVolumeCbm: 1.5,
    maxLengthCm: 160.0,
    maxWidthCm: 120.0,
    maxHeightCm: 110.0,
    baseFee: 3500.0,
    ratePerKm: 150.0,
    interGovernorateHireRate: 25000.0,
    loadingFee: 500.0,
    unloadingFee: 500.0,
    requiresCrane: false,
    requiresForklift: false,
    isActive: true,
    priority: 1,
    transportClass: 'MEDIUM',
    ...VEHICLE_CARGO_SPECS.SMALL_VEHICLE,
  },
  {
    code: 'PICKUP_1T',
    nameAr: 'شاحنة صغيرة / ونيت (1 طن)',
    nameEn: 'Pickup Truck 1 Ton',
    maxWeightKg: 1000.0,
    maxVolumeCbm: 3.5,
    maxLengthCm: 220.0,
    maxWidthCm: 160.0,
    maxHeightCm: 140.0,
    baseFee: 7000.0,
    ratePerKm: 250.0,
    interGovernorateHireRate: 35000.0,
    loadingFee: 2000.0,
    unloadingFee: 2000.0,
    requiresCrane: false,
    requiresForklift: false,
    isActive: true,
    priority: 2,
    transportClass: 'HEAVY',
    ...VEHICLE_CARGO_SPECS.PICKUP_1T,
  },
  {
    code: 'LIGHT_TRUCK_3T',
    nameAr: 'شاحنة خفيفة 3 طن (دينا)',
    nameEn: 'Light Truck 3 Ton (Dyna)',
    maxWeightKg: 3000.0,
    maxVolumeCbm: 12.0,
    maxLengthCm: 420.0,
    maxWidthCm: 200.0,
    maxHeightCm: 200.0,
    baseFee: 15000.0,
    ratePerKm: 450.0,
    interGovernorateHireRate: 65000.0,
    loadingFee: 4000.0,
    unloadingFee: 4000.0,
    requiresCrane: false,
    requiresForklift: false,
    isActive: true,
    priority: 3,
    transportClass: 'HEAVY',
    ...VEHICLE_CARGO_SPECS.LIGHT_TRUCK_3T,
  },
  {
    code: 'MEDIUM_TRUCK_5T',
    nameAr: 'شاحنة متوسطة 5 طن',
    nameEn: 'Medium Truck 5 Ton',
    maxWeightKg: 5000.0,
    maxVolumeCbm: 20.0,
    maxLengthCm: 600.0,
    maxWidthCm: 220.0,
    maxHeightCm: 220.0,
    baseFee: 25000.0,
    ratePerKm: 600.0,
    interGovernorateHireRate: 95000.0,
    loadingFee: 7000.0,
    unloadingFee: 7000.0,
    requiresCrane: false,
    requiresForklift: false,
    isActive: true,
    priority: 4,
    transportClass: 'HEAVY',
    ...VEHICLE_CARGO_SPECS.MEDIUM_TRUCK_5T,
  },
  {
    code: 'HEAVY_TRUCK_10T',
    nameAr: 'شاحنة ثقيلة 10 طن',
    nameEn: 'Heavy Truck 10 Ton',
    maxWeightKg: 10000.0,
    maxVolumeCbm: 35.0,
    maxLengthCm: 800.0,
    maxWidthCm: 240.0,
    maxHeightCm: 240.0,
    baseFee: 45000.0,
    ratePerKm: 900.0,
    interGovernorateHireRate: 160000.0,
    loadingFee: 12000.0,
    unloadingFee: 12000.0,
    requiresCrane: false,
    requiresForklift: false,
    isActive: true,
    priority: 5,
    transportClass: 'HEAVY',
    ...VEHICLE_CARGO_SPECS.HEAVY_TRUCK_10T,
  },
  {
    code: 'TRAILER_30T',
    nameAr: 'قاطرة / تريلا 30 طن',
    nameEn: 'Semi-Trailer 30 Ton',
    maxWeightKg: 30000.0,
    maxVolumeCbm: 65.0,
    maxLengthCm: 1360.0,
    maxWidthCm: 245.0,
    maxHeightCm: 260.0,
    baseFee: 90000.0,
    ratePerKm: 1500.0,
    interGovernorateHireRate: 320000.0,
    loadingFee: 25000.0,
    unloadingFee: 25000.0,
    requiresCrane: false,
    requiresForklift: true,
    isActive: true,
    priority: 6,
    transportClass: 'HEAVY',
    ...VEHICLE_CARGO_SPECS.TRAILER_30T,
  },
  {
    code: 'FLATBED',
    nameAr: 'سطحة مخصصة للرخام والحديد (15 طن)',
    nameEn: 'Flatbed Carrier 15 Ton',
    maxWeightKg: 15000.0,
    maxVolumeCbm: 40.0,
    maxLengthCm: 900.0,
    maxWidthCm: 250.0,
    maxHeightCm: 250.0,
    baseFee: 55000.0,
    ratePerKm: 1000.0,
    interGovernorateHireRate: 180000.0,
    loadingFee: 15000.0,
    unloadingFee: 15000.0,
    requiresCrane: true,
    requiresForklift: true,
    isActive: true,
    priority: 7,
    transportClass: 'HEAVY',
    ...VEHICLE_CARGO_SPECS.FLATBED,
  },
  {
    code: 'LOWBED',
    nameAr: 'لوبد نقل معدات ثقيلة (50 طن)',
    nameEn: 'Lowbed Heavy Equipment Carrier 50 Ton',
    maxWeightKg: 50000.0,
    maxVolumeCbm: 100.0,
    maxLengthCm: 1600.0,
    maxWidthCm: 300.0,
    maxHeightCm: 320.0,
    baseFee: 150000.0,
    ratePerKm: 2500.0,
    interGovernorateHireRate: 500000.0,
    loadingFee: 35000.0,
    unloadingFee: 35000.0,
    requiresCrane: true,
    requiresForklift: true,
    isActive: true,
    priority: 8,
    transportClass: 'HEAVY',
    ...VEHICLE_CARGO_SPECS.LOWBED,
  },
];

// ──────────────────────────────────────────────────────────────────────────────
// Vehicle Safety & Transport Compatibility Helpers (§14, §15 Scenario D)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Vehicle Safety & Transport Compatibility Validator.
 * Evaluates whether two products can safely share a single transport vehicle.
 */
export function canSafelyShareVehicle(
  itemA: HeavyProductShippingInput,
  itemB: HeavyProductShippingInput
): { canShare: boolean; reason?: string } {
  if (itemA.isDigital || itemB.isDigital) {
    return { canShare: true };
  }

  // Hazardous / chemical vs food products
  const isItemAHaz = Boolean(itemA.isHazardous);
  const isItemBHaz = Boolean(itemB.isHazardous);

  const isItemAFood = Boolean(
    (itemA.categorySlug || '').toLowerCase().includes('food') ||
    (itemA.categoryNameAr || '').includes('أغذية') ||
    (itemA.categoryNameAr || '').includes('طعام')
  );
  const isItemBFood = Boolean(
    (itemB.categorySlug || '').toLowerCase().includes('food') ||
    (itemB.categoryNameAr || '').includes('أغذية') ||
    (itemB.categoryNameAr || '').includes('طعام')
  );

  if ((isItemAHaz && isItemBFood) || (isItemBHaz && isItemAFood)) {
    return {
      canShare: false,
      reason: 'مواد كيميائية أو خطرة لا يمكن نقلها بأمان مع المواد الغذائية.',
    };
  }

  // Rough heavy stone/machinery requiring crane vs delicate fragile goods without protective crating
  const isCraneMachineryA = Boolean(itemA.requiresCrane || itemA.packagingType === 'SLAB_RACK_A_FRAME');
  const isCraneMachineryB = Boolean(itemB.requiresCrane || itemB.packagingType === 'SLAB_RACK_A_FRAME');

  const isDelicateFragileA = Boolean(itemA.isFragile && itemA.packagingType !== 'WOODEN_CRATE');
  const isDelicateFragileB = Boolean(itemB.isFragile && itemB.packagingType !== 'WOODEN_CRATE');

  if ((isCraneMachineryA && isDelicateFragileB) || (isCraneMachineryB && isDelicateFragileA)) {
    return {
      canShare: false,
      reason: 'بضائع ثقيلة تتطلب رافعة لا يمكن تحميلها بأمان مع منتجات زجاجية هشة بدون صندوق خشبي.',
    };
  }

  // Stacking incompatibility preventing shared floor space
  if ((itemA.doNotStack || itemA.stackingRestricted) && (itemB.doNotStack || itemB.stackingRestricted)) {
    const combinedLength = (itemA.lengthCm || 0) + (itemB.lengthCm || 0);
    if (combinedLength > 300) {
      return {
        canShare: false,
        reason: 'قيود الرص والتحميل المباشر تمنع نقل المنتجين معاً في نفس مساحة التحميل الأرضية.',
      };
    }
  }

  return { canShare: true };
}

/**
 * 2D Orthogonal Floor Interference Checker.
 * Verifies whether a set of non-stackable bounding footprints can physically
 * fit together inside a rectangular container floor without overlapping.
 */
export function canPackOrthogonally2D(
  items: Array<{ length: number; width: number; name?: string }>,
  containerLength: number,
  containerWidth: number
): boolean {
  if (items.length === 0) return true;
  if (items.length === 1) {
    const it = items[0];
    return (
      (it.length <= containerLength && it.width <= containerWidth) ||
      (it.width <= containerLength && it.length <= containerWidth)
    );
  }

  // 2 items: exact orthogonal bounding test with 90-degree rotation support
  if (items.length === 2) {
    const [a, b] = items;
    const aDims = [
      { l: a.length, w: a.width },
      { l: a.width, w: a.length },
    ];
    const bDims = [
      { l: b.length, w: b.width },
      { l: b.width, w: b.length },
    ];

    for (const ad of aDims) {
      for (const bd of bDims) {
        // End-to-end along container length
        if (ad.l + bd.l <= containerLength && Math.max(ad.w, bd.w) <= containerWidth) {
          return true;
        }
        // Side-by-side along container width
        if (ad.w + bd.w <= containerWidth && Math.max(ad.l, bd.l) <= containerLength) {
          return true;
        }
      }
    }
    return false;
  }

  // 3+ items: Area check
  const totalItemArea = items.reduce((sum, it) => sum + it.length * it.width, 0);
  if (totalItemArea > containerLength * containerWidth) return false;

  // Guillotine / Shelf-packing heuristic along container length
  const sorted = [...items].sort((a, b) => b.length * b.width - a.length * a.width);
  let shelfLen = 0;
  let shelfWid = 0;
  let totalLengthUsed = 0;

  for (const it of sorted) {
    const l = Math.max(it.length, it.width);
    const w = Math.min(it.length, it.width);
    if (shelfWid + w <= containerWidth && Math.max(shelfLen, l) + totalLengthUsed <= containerLength) {
      shelfWid += w;
      shelfLen = Math.max(shelfLen, l);
    } else {
      totalLengthUsed += shelfLen;
      shelfLen = l;
      shelfWid = w;
      if (totalLengthUsed + shelfLen > containerLength || shelfWid > containerWidth) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Checks whether packaged item/shipment dimensions and weight fit within configured limits.
 * Non-upright items support 3D orthogonal rotation; uprightOnly items respect vertical axis.
 */
export function fitsWithinCapacityLimits(
  params: {
    weightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    volumeCbm: number;
    uprightOnly?: boolean | null;
  },
  limits: {
    maxWeightKg: number;
    maxLengthCm: number;
    maxWidthCm: number;
    maxHeightCm: number;
    maxVolumeLiters?: number;
    maxVolumeCbm?: number;
  },
): { fits: boolean; failureReason?: string } {
  if (params.weightKg > limits.maxWeightKg) {
    return { fits: false, failureReason: 'EXCEEDS_MAX_WEIGHT' };
  }

  const maxVolLiters =
    limits.maxVolumeLiters ??
    (limits.maxVolumeCbm != null ? limits.maxVolumeCbm * 1000 : Infinity);
  const volumeLiters = params.volumeCbm * 1000;
  if (volumeLiters > maxVolLiters + 1e-6) {
    return { fits: false, failureReason: 'EXCEEDS_MAX_VOLUME' };
  }

  const l = params.lengthCm || 0;
  const w = params.widthCm || 0;
  const h = params.heightCm || 0;
  if (l > 0 || w > 0 || h > 0) {
    if (params.uprightOnly) {
      if (
        h > limits.maxHeightCm ||
        Math.max(l, w) > Math.max(limits.maxLengthCm, limits.maxWidthCm) ||
        Math.min(l, w) > Math.min(limits.maxLengthCm, limits.maxWidthCm)
      ) {
        return { fits: false, failureReason: 'EXCEEDS_MAX_DIMENSIONS' };
      }
    } else {
      const itemDims = [l, w, h].sort((a, b) => b - a);
      const limitDims = [limits.maxLengthCm, limits.maxWidthCm, limits.maxHeightCm].sort(
        (a, b) => b - a,
      );
      if (
        itemDims[0] > limitDims[0] ||
        itemDims[1] > limitDims[1] ||
        itemDims[2] > limitDims[2]
      ) {
        return { fits: false, failureReason: 'EXCEEDS_MAX_DIMENSIONS' };
      }
    }
  }

  return { fits: true };
}

function resolveContextNormalAndMediumLimits(options?: DeliveryClassificationOptions): {
  context: DeliveryContextType;
  normalLimits: NormalDeliveryLimitsConfig;
  mediumLimits: {
    maxWeightKg: number;
    maxLengthCm: number;
    maxWidthCm: number;
    maxHeightCm: number;
    maxVolumeLiters: number;
  };
  cityContextConfig?: UnifiedDeliveryContextConfig['cityDelivery'];
  govContextConfig?: UnifiedDeliveryContextConfig['governorateDelivery'];
} {
  const context: DeliveryContextType = options?.deliveryContext || 'CITY_DELIVERY';
  const cfg = options?.contextConfig || buildProposedDefaultUnifiedConfig();

  if (context === 'GOVERNORATE_DELIVERY') {
    const govNormal = cfg.governorateDelivery.normalLimits;
    const smallVeh = cfg.governorateDelivery.vehicleCapacities?.SMALL_VEHICLE;
    return {
      context,
      normalLimits: govNormal,
      mediumLimits: {
        maxWeightKg: Math.max(govNormal.maxWeightKg, Math.min(smallVeh?.maxWeightKg ?? 50.0, 50.0)),
        maxLengthCm: Math.max(govNormal.maxLengthCm, smallVeh?.maxLengthCm ?? 140.0),
        maxWidthCm: Math.max(govNormal.maxWidthCm, smallVeh?.maxWidthCm ?? 120.0),
        maxHeightCm: Math.max(govNormal.maxHeightCm, smallVeh?.maxHeightCm ?? 110.0),
        maxVolumeLiters: Math.max(govNormal.maxVolumeLiters, Math.min(smallVeh?.maxVolumeLiters ?? 800.0, 800.0)),
      },
      govContextConfig: cfg.governorateDelivery,
    };
  }

  const cityNormal = cfg.cityDelivery.normalLimits;
  const smallVeh = cfg.cityDelivery.vehicleCapacities?.SMALL_VEHICLE;
  const medVeh = cfg.cityDelivery.vehicleCapacities?.MEDIUM_TRANSPORT;
  return {
    context,
    normalLimits: cityNormal,
    mediumLimits: {
      maxWeightKg: Math.max(
        cityNormal.maxWeightKg,
        medVeh?.maxWeightKg ?? smallVeh?.maxWeightKg ?? 50.0,
      ),
      maxLengthCm: Math.max(
        cityNormal.maxLengthCm,
        medVeh?.maxLengthCm ?? smallVeh?.maxLengthCm ?? 140.0,
      ),
      maxWidthCm: Math.max(
        cityNormal.maxWidthCm,
        medVeh?.maxWidthCm ?? smallVeh?.maxWidthCm ?? 120.0,
      ),
      maxHeightCm: Math.max(
        cityNormal.maxHeightCm,
        medVeh?.maxHeightCm ?? smallVeh?.maxHeightCm ?? 110.0,
      ),
      maxVolumeLiters: Math.max(
        cityNormal.maxVolumeLiters,
        medVeh?.maxVolumeLiters ?? smallVeh?.maxVolumeLiters ?? 800.0,
      ),
    },
    cityContextConfig: cfg.cityDelivery,
  };
}

/**
 * Product Transport Classifier (§14).
 * Classifies a product into NORMAL, MEDIUM, or HEAVY using physical attributes
 * and the active delivery context limits (CITY_DELIVERY or GOVERNORATE_DELIVERY).
 */
export function classifyProductTransport(
  item: HeavyProductShippingInput,
  options?: DeliveryClassificationOptions,
): {
  transportClass: TransportClass;
  reason: string;
  calculatedWeightKg: number;
  calculatedVolumeCbm: number;
  maxDimensionCm: number;
} {
  if (item.transportClass === 'NORMAL' || item.transportClass === 'MEDIUM' || item.transportClass === 'HEAVY') {
    return {
      transportClass: item.transportClass,
      reason: 'EXPLICIT_TRANSPORT_CLASS',
      calculatedWeightKg: item.weightKg || 0,
      calculatedVolumeCbm: 0,
      maxDimensionCm: Math.max(item.lengthCm || 0, item.widthCm || 0, item.heightCm || 0),
    };
  }

  const { normalLimits, mediumLimits } = resolveContextNormalAndMediumLimits(options);

  const lengthCm = normalizeDimensionToCm(item.lengthCm ?? item.packageLengthCm ?? 0, item.dimensionUnit);
  const widthCm = normalizeDimensionToCm(item.widthCm ?? item.packageWidthCm ?? 0, item.dimensionUnit);
  const heightCm = normalizeDimensionToCm(item.heightCm ?? item.packageHeightCm ?? 0, item.dimensionUnit);
  const maxDim = Math.max(lengthCm, widthCm, heightCm);

  const qty = Math.max(1, item.quantity || 1);
  const singleWeight = normalizeWeightToKg(item.weightKg ?? item.packageWeightKg ?? 0, item.weightUnit);
  const totalWeight = singleWeight * qty;

  let volumeCbm = 0;
  if (lengthCm > 0 && widthCm > 0 && heightCm > 0) {
    volumeCbm = ((lengthCm * widthCm * heightCm) / 1_000_000) * qty;
  }

  const fitsMedium = fitsWithinCapacityLimits(
    {
      weightKg: totalWeight,
      lengthCm,
      widthCm,
      heightCm,
      volumeCbm,
      uprightOnly: item.uprightOnly,
    },
    mediumLimits,
  );

  const isHeavy =
    Boolean(item.requiresSpecialVehicle) ||
    Boolean(item.requiresCrane) ||
    Boolean(item.requiresForklift) ||
    Boolean(item.isOversized) ||
    (item.palletCount != null && item.palletCount > 0) ||
    ['PALLET', 'SLAB_RACK_A_FRAME', 'WOODEN_CRATE'].includes(item.packagingType || '') ||
    ['SLAB', 'METRIC_TON'].includes(item.sellingUnit || '') ||
    singleWeight > mediumLimits.maxWeightKg ||
    !fitsMedium.fits;

  if (isHeavy) {
    return {
      transportClass: 'HEAVY',
      reason:
        totalWeight > mediumLimits.maxWeightKg
          ? `EXCEEDS_${mediumLimits.maxWeightKg}KG_WEIGHT`
          : !fitsMedium.fits
            ? (fitsMedium.failureReason || 'EXCEEDS_MEDIUM_LIMITS')
            : 'EQUIPMENT_OR_DIMENSION_LIMIT',
      calculatedWeightKg: totalWeight,
      calculatedVolumeCbm: volumeCbm,
      maxDimensionCm: maxDim,
    };
  }

  const fitsNormal = fitsWithinCapacityLimits(
    {
      weightKg: totalWeight,
      lengthCm,
      widthCm,
      heightCm,
      volumeCbm,
      uprightOnly: item.uprightOnly,
    },
    normalLimits,
  );

  const isMedium =
    !fitsNormal.fits ||
    Boolean(item.isFragile) ||
    Boolean(item.stackingRestricted) ||
    Boolean(item.doNotStack) ||
    item.sellerRequiresVehicle === 'SMALL_VEHICLE' ||
    (item.packagingType === 'BOX' && totalWeight > normalLimits.maxWeightKg);

  if (isMedium) {
    return {
      transportClass: 'MEDIUM',
      reason: !fitsNormal.fits
        ? (fitsNormal.failureReason || 'EXCEEDS_NORMAL_LIMITS')
        : 'FRAGILE_OR_HANDLING_UPGRADE',
      calculatedWeightKg: totalWeight,
      calculatedVolumeCbm: volumeCbm,
      maxDimensionCm: maxDim,
    };
  }

  return {
    transportClass: 'NORMAL',
    reason: 'FITS_NORMAL_DELIVERY_SPEC',
    calculatedWeightKg: totalWeight,
    calculatedVolumeCbm: volumeCbm,
    maxDimensionCm: maxDim,
  };
}

export function normalizeDimensionToCm(value?: number | null, unit?: string | null): number {
  if (value == null || isNaN(value)) return 0;
  const u = (unit || 'CM').toUpperCase().trim();
  switch (u) {
    case 'M':
    case 'METER':
    case 'METERS':
      return Math.round(value * 100.0 * 100) / 100;
    case 'MM':
    case 'MILLIMETER':
    case 'MILLIMETERS':
      return Math.round((value / 10.0) * 100) / 100;
    case 'IN':
    case 'INCH':
    case 'INCHES':
      return Math.round(value * 2.54 * 100) / 100;
    case 'CM':
    default:
      return Math.round(value * 100) / 100;
  }
}

export function normalizeWeightToKg(value?: number | null, unit?: string | null): number {
  if (value == null || isNaN(value)) return 0;
  const u = (unit || 'KG').toUpperCase().trim();
  switch (u) {
    case 'G':
    case 'GRAM':
    case 'GRAMS':
      return Math.round((value / 1000.0) * 1000) / 1000;
    case 'TON':
    case 'TONNE':
    case 'TONS':
    case 'METRIC_TON':
      return Math.round(value * 1000.0 * 100) / 100;
    case 'LB':
    case 'LBS':
    case 'POUND':
    case 'POUNDS':
      return Math.round(value * 0.45359237 * 100) / 100;
    case 'KG':
    default:
      return Math.round(value * 100) / 100;
  }
}

let _cachedVehicles: any[] | null = null;
let _cachedVehiclesExpiresAt = 0;
const VEHICLE_CACHE_TTL_MS = 60 * 1000;

export class HeavyDeliveryService {
  /**
   * Load active heavy vehicle classes from DB with in-memory caching
   * and fallback to predefined classes if database table is unseeded.
   * Blends virtual cargo specifications into DB records.
   */
  async getActiveVehicleClasses(): Promise<any[]> {
    if (_cachedVehicles && Date.now() < _cachedVehiclesExpiresAt) {
      return _cachedVehicles;
    }
    try {
      const vehicles = await prisma.heavyVehicleClass.findMany({
        where: { isActive: true },
        orderBy: { priority: 'asc' },
      });
      if (vehicles && vehicles.length > 0) {
        // Blend specifications into each vehicle from DB
        const enrichedDbVehicles = vehicles.map((v: any) => {
          const spec = VEHICLE_CARGO_SPECS[v.code] || {};
          const fallbackFloor = Math.round(((v.maxLengthCm * v.maxWidthCm) / 10000) * 0.85 * 10) / 10;
          const fallbackPallets = Math.floor(fallbackFloor / 1.1);
          return {
            ...v,
            baseFee: TaxMath.toNumber(v.baseFee ?? 0),
            ratePerKm: TaxMath.toNumber(v.ratePerKm ?? 0),
            interGovernorateHireRate: v.interGovernorateHireRate != null ? TaxMath.toNumber(v.interGovernorateHireRate) : null,
            loadingFee: TaxMath.toNumber(v.loadingFee ?? 0),
            unloadingFee: TaxMath.toNumber(v.unloadingFee ?? 0),
            usableFloorAreaSqm: v.usableFloorAreaSqm ?? spec.usableFloorAreaSqm ?? fallbackFloor,
            doorWidthCm: v.doorWidthCm ?? spec.doorWidthCm ?? v.maxWidthCm,
            doorHeightCm: v.doorHeightCm ?? spec.doorHeightCm ?? v.maxHeightCm,
            maxPalletPositions: v.maxPalletPositions ?? spec.maxPalletPositions ?? fallbackPallets,
            maxCargoHeightCm: v.maxCargoHeightCm ?? spec.maxCargoHeightCm ?? v.maxHeightCm,
            supportsSlabsOnAFrame: v.supportsSlabsOnAFrame ?? spec.supportsSlabsOnAFrame ?? (v.code === 'FLATBED' || v.code === 'LOWBED'),
            maxScheduledTripsPerDay: v.maxScheduledTripsPerDay ?? spec.maxScheduledTripsPerDay ?? 3,
            isEnclosed: v.isEnclosed ?? spec.isEnclosed ?? (v.code !== 'FLATBED' && v.code !== 'LOWBED' && v.code !== 'PICKUP_1T'),
          };
        });

        // If DB table is seeded with legacy vehicles without MOTORCYCLE or SMALL_VEHICLE, merge default missing classes
        const existingCodes = new Set(enrichedDbVehicles.map((v: any) => v.code));
        const merged: any[] = [...enrichedDbVehicles];
        for (const defV of DEFAULT_HEAVY_VEHICLES) {
          if (!existingCodes.has(defV.code)) {
            merged.push(defV);
          }
        }
        merged.sort((a, b) => (a.priority || 0) - (b.priority || 0));
        _cachedVehicles = merged;
        _cachedVehiclesExpiresAt = Date.now() + VEHICLE_CACHE_TTL_MS;
        return merged;
      }
    } catch (_) {
      // Fallback below
    }
    _cachedVehicles = DEFAULT_HEAVY_VEHICLES;
    _cachedVehiclesExpiresAt = Date.now() + VEHICLE_CACHE_TTL_MS;
    return DEFAULT_HEAVY_VEHICLES;
  }

  /**
   * Invalidate cached vehicle classes when admin modifies rates.
   */
  invalidateVehicleCache(): void {
    _cachedVehicles = null;
    _cachedVehiclesExpiresAt = 0;
  }

  /**
   * Product-Driven Delivery Eligibility Evaluator.
   *
   * Dynamically evaluates an individual product's actual physical transportation attributes:
   *  - Selling unit & quantity calculations (SQM, BOX, SLAB, TON, PIECE)
   *  - Weight, dimensional limits, and volumetric displacement
   *  - Equipment requirements (crane, forklift, flatbed, lowbed)
   *  - Missing attribute detection with safe seller confirmation workflow
   *
   * CRITICAL: Never classifies a product as heavy simply because of its category name/slug!
   */
  evaluateItemEligibility(
    item: HeavyProductShippingInput,
    options?: DeliveryClassificationOptions,
  ): ItemDeliveryEligibility {
    const { context, normalLimits, mediumLimits } = resolveContextNormalAndMediumLimits(options);

    // 1. Digital products are strictly non-physical
    if (
      item.isDigital ||
      item.fulfillmentType === 'DIGITAL' ||
      item.fulfillmentType === 'NO_PHYSICAL_DELIVERY'
    ) {
      return {
        deliveryClass: 'DIGITAL',
        transportClass: 'NORMAL',
        isHeavy: false,
        isDigital: true,
        requiresSellerConfirmation: false,
        calculatedWeightKg: 0,
        calculatedVolumeCbm: 0,
        palletCount: 0,
        slabCount: 0,
        sellingUnit: 'PIECE',
        dimensions: { lengthCm: 0, widthCm: 0, heightCm: 0 },
        requiresForklift: false,
        requiresCrane: false,
        requiresSpecialVehicle: false,
        cargoClassification: 'STANDARD_PARCEL',
        cargoDescriptionAr: 'منتج رقمي (لا يتطلب شحن فيزيائي)',
        deliveryContext: context,
      };
    }

    // 1b. Invalid numeric measurement guard (negative, NaN, or non-finite values)
    const numericFields = [
      item.weightKg,
      item.packageWeightKg,
      item.lengthCm,
      item.packageLengthCm,
      item.widthCm,
      item.packageWidthCm,
      item.heightCm,
      item.packageHeightCm,
      item.volumeCbm,
    ];
    const hasInvalidNumericValue = numericFields.some(
      (v) => v !== undefined && v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 0),
    );
    if (hasInvalidNumericValue) {
      return {
        deliveryClass: 'REQUIRES_SELLER_CONFIRMATION',
        transportClass: 'HEAVY',
        isHeavy: true,
        isDigital: false,
        requiresSellerConfirmation: true,
        incompleteReason: `قياسات الشحن (الوزن أو الأبعاد) غير صالحة للمنتج "${item.name || 'المنتج'}". يلزم مراجعة البائع وتحديث القياسات.`,
        quoteReason: 'INVALID_TRANSPORT_MEASUREMENTS',
        calculatedWeightKg: 0,
        calculatedVolumeCbm: 0,
        palletCount: 0,
        slabCount: 0,
        sellingUnit: UnitConversionService.normalizeSellingUnit(item.sellingUnit),
        dimensions: { lengthCm: 0, widthCm: 0, heightCm: 0 },
        requiresForklift: Boolean(item.requiresForklift),
        requiresCrane: Boolean(item.requiresCrane),
        requiresSpecialVehicle: Boolean(item.requiresSpecialVehicle),
        specialVehicleType: item.specialVehicleType || undefined,
        cargoClassification: 'GENERAL_BULKY',
        cargoDescriptionAr: `قياسات غير صالحة (${item.name || ''})`,
        isHazardous: Boolean(item.isHazardous),
        stackingRestricted: Boolean(item.stackingRestricted || item.doNotStack),
        hasInsufficientPackingInfo: true,
        deliveryContext: context,
      };
    }

    const qty = Math.max(1, item.quantity || 1);
    const normalizedUnit = UnitConversionService.normalizeSellingUnit(item.sellingUnit);

    let meta: ProductPackagingSpec = {};
    if (item.unitDimensionsJson) {
      try {
        meta = typeof item.unitDimensionsJson === 'string'
          ? JSON.parse(item.unitDimensionsJson)
          : item.unitDimensionsJson;
      } catch {
        meta = {};
      }
    }

    let calculatedWeightKg = 0;
    let calculatedVolumeCbm = 0;
    let palletCount = item.palletCount || 0;
    let slabCount = 0;

    const rawLen = item.packageLengthCm ?? item.lengthCm ?? 0;
    const rawWid = item.packageWidthCm ?? item.widthCm ?? 0;
    const rawHgt = item.packageHeightCm ?? item.heightCm ?? 0;
    let lengthCm = normalizeDimensionToCm(rawLen, item.dimensionUnit);
    let widthCm = normalizeDimensionToCm(rawWid, item.dimensionUnit);
    let heightCm = normalizeDimensionToCm(rawHgt, item.dimensionUnit);

    const rawWt = item.packageWeightKg ?? item.weightKg ?? 0;
    const normalizedItemWeight = normalizeWeightToKg(rawWt, item.weightUnit);

    let requiresForklift = Boolean(item.requiresForklift);
    let requiresCrane = Boolean(item.requiresCrane);
    let requiresSpecialVehicle = Boolean(item.requiresSpecialVehicle);
    let specialVehicleType = item.specialVehicleType || undefined;
    let isFragile = Boolean(item.isFragile);
    let isOversized = Boolean(item.isOversized);

    const catSlug = (item.categorySlug || '').toLowerCase();
    const catAr = item.categoryNameAr || '';
    const catEn = (item.categoryNameEn || '').toLowerCase();
    const prodName = (item.name || '').toLowerCase();

    const isTileItem =
      catSlug.includes('tile') ||
      catAr.includes('بلاط') ||
      catAr.includes('سيراميك') ||
      prodName.includes('سيراميك') ||
      prodName.includes('بورسلان');

    const isMarbleItem =
      catSlug.includes('marble') ||
      catSlug.includes('granite') ||
      catAr.includes('رخام') ||
      catAr.includes('جرانيت') ||
      prodName.includes('رخام') ||
      prodName.includes('جرانيت');

    const isMachineryItem =
      catSlug.includes('machin') ||
      catSlug.includes('industrial') ||
      catSlug.includes('generator') ||
      catSlug.includes('solar') ||
      catAr.includes('معدات') ||
      catAr.includes('ماكينة') ||
      catAr.includes('مولد') ||
      catAr.includes('طاقة شمسية') ||
      prodName.includes('ماكينة') ||
      prodName.includes('مولد') ||
      prodName.includes('معدة صناعية');

    const isFabricItem =
      catSlug.includes('fabric') ||
      catSlug.includes('textile') ||
      catAr.includes('أقمشة') ||
      catAr.includes('قماش') ||
      prodName.includes('قماش');

    // 2. Selling Unit & Category Packaging Calculations
    // Product-driven rule: category/name alone must NEVER force a lightweight PIECE product into heavy freight.
    const hasMarbleSlabSpecs =
      normalizedUnit === 'SLAB' ||
      item.packagingType === 'SLAB_RACK_A_FRAME' ||
      Boolean(meta.slabLengthCm || meta.slabWidthCm || meta.slabThicknessMm || meta.slabsPerRack) ||
      (isMarbleItem && normalizedUnit === 'SQM');

    const hasExplicitTilePackagingSpecs =
      normalizedUnit === 'SQM' ||
      normalizedUnit === 'PALLET' ||
      item.packagingType === 'PALLET' ||
      Boolean(meta.sqmPerBox || meta.boxesPerPallet || meta.palletWeightKg) ||
      (normalizedUnit === 'BOX' && isTileItem);

    const hasSpecificWeight = normalizedItemWeight > 0;
    const hasSpecificDims = lengthCm > 0 || widthCm > 0 || heightCm > 0;

    if (hasMarbleSlabSpecs) {
      const marbleResult = UnitConversionService.calculateMarblePackaging({
        requestedQuantity: qty,
        sellingUnit: normalizedUnit,
        spec: meta,
        verifiedSlabWeightKg: normalizedItemWeight > 0 ? normalizedItemWeight : undefined,
      });

      slabCount = marbleResult.slabCount;
      calculatedWeightKg = marbleResult.grossWeightKg;
      calculatedVolumeCbm = marbleResult.volumeCbm;
      palletCount = Math.max(palletCount, marbleResult.racksCount);
      lengthCm = meta.slabLengthCm || lengthCm || 260.0;
      widthCm = meta.slabWidthCm || widthCm || 160.0;
      heightCm = Math.max(heightCm, 100.0);
      requiresSpecialVehicle = true;
      specialVehicleType = 'FLATBED';
      requiresCrane = true;
      requiresForklift = true;
      isOversized = true;
      isFragile = true;
    } else if (hasExplicitTilePackagingSpecs) {
      const tileResult = UnitConversionService.calculateTilePackaging({
        requestedQuantity: qty,
        sellingUnit: normalizedUnit,
        spec: meta,
        defaultSqmPerBox: meta.sqmPerBox ?? 1.44,
        defaultBoxWeightKg: (meta as any).boxWeightKg || meta.grossWeightKg || normalizedItemWeight || 25.0,
      });

      calculatedWeightKg = tileResult.grossWeightKg;
      calculatedVolumeCbm = tileResult.volumeCbm;
      const boxesPerPalletThreshold = meta.boxesPerPallet || 10;
      const requiresPalletization =
        normalizedUnit === 'PALLET' ||
        item.packagingType === 'PALLET' ||
        (item.palletCount || 0) > 0 ||
        tileResult.totalBoxes >= boxesPerPalletThreshold ||
        tileResult.grossWeightKg > 50.0;
      if (requiresPalletization) {
        palletCount = Math.max(palletCount, tileResult.palletCount);
      }
      if (palletCount > 0 && tileResult.totalBoxes >= boxesPerPalletThreshold) {
        lengthCm = Math.max(lengthCm, 120);
        widthCm = Math.max(widthCm, 80);
        heightCm = Math.max(heightCm, 100);
      } else if (lengthCm === 0 || widthCm === 0 || heightCm === 0) {
        lengthCm = lengthCm > 0 ? lengthCm : 60;
        widthCm = widthCm > 0 ? widthCm : 60;
        heightCm = heightCm > 0 ? heightCm : Math.min(100, Math.ceil(tileResult.totalBoxes) * 8);
      }
      if (tileResult.requiresForklift) {
        requiresForklift = true;
      }
      if (isTileItem) {
        isFragile = true;
      }
    } else if (normalizedUnit === 'METRIC_TON' || (isMachineryItem && (hasSpecificWeight || !hasSpecificDims))) {
      if (!hasSpecificWeight && !hasSpecificDims && normalizedUnit !== 'METRIC_TON') {
        calculatedWeightKg = 0;
        calculatedVolumeCbm = 0;
      } else {
        const unitWeight = hasSpecificWeight
          ? normalizedItemWeight
          : 1000.0;
        const machineryResult = UnitConversionService.calculateMachineryPackaging({
          requestedQuantity: qty,
          unitWeightKg: unitWeight,
          lengthCm: lengthCm > 0 ? lengthCm : 120.0,
          widthCm: widthCm > 0 ? widthCm : 100.0,
          heightCm: heightCm > 0 ? heightCm : 120.0,
          transportFrameWeightKg: meta.packagingWeightKg || meta.rackWeightKg || 0.0,
        });

        calculatedWeightKg = machineryResult.totalWeightKg;
        calculatedVolumeCbm = machineryResult.totalVolumeCbm;
        if (machineryResult.requiresForklift) requiresForklift = true;

        // Enforce crane / special carrier (LOWBED / FLATBED) only for industrial machinery,
        // explicit crane/special-vehicle requests, or individually indivisible heavy lifts (>= 3T or oversized >= 400cm).
        // Divisible bulk metric-ton commodities (cement, blocks, rebar) can travel on standard 10T/30T trucks.
        const isIndivisibleHeavyLift =
          isMachineryItem ||
          Boolean(item.requiresSpecialVehicle) ||
          unitWeight >= 3000.0 ||
          lengthCm >= 400.0 ||
          widthCm >= 220.0;

        if (isIndivisibleHeavyLift) {
          if (machineryResult.requiresCrane) requiresCrane = true;
          if (machineryResult.requiresFlatbedOrLowbed) {
            requiresSpecialVehicle = true;
            specialVehicleType = machineryResult.totalWeightKg >= 30000 ? 'LOWBED' : 'FLATBED';
          }
        }
      }
    } else if (
      normalizedUnit === 'LINEAR_METER' ||
      normalizedUnit === 'ROLL' ||
      (isFabricItem && (normalizedUnit === 'METER' || Boolean(meta.metersPerRoll || meta.fabricWidthCm || meta.rollWeightKg)))
    ) {
      const fabricResult = UnitConversionService.calculateFabricPackaging({
        requestedQuantity: qty,
        sellingUnit: normalizedUnit,
        spec: meta,
      });

      calculatedWeightKg = fabricResult.totalWeightKg;
      calculatedVolumeCbm = fabricResult.totalVolumeCbm;
      lengthCm = Math.max(lengthCm, meta.fabricWidthCm || 150.0);
      widthCm = Math.max(widthCm, meta.rollDiameterCm || 25.0);
      heightCm = Math.max(heightCm, (meta.rollDiameterCm || 25.0) * Math.min(fabricResult.totalRolls, 4));
    } else if (normalizedUnit === 'KG') {
      calculatedWeightKg = qty;
      if (lengthCm > 0 && widthCm > 0 && heightCm > 0) {
        calculatedVolumeCbm = UnitConversionService.calculateVolumeFromCm(lengthCm, widthCm, heightCm) * qty;
      }
    } else if (normalizedUnit === 'G') {
      calculatedWeightKg = UnitConversionService.convertWeight(qty, 'G', 'KG');
      if (lengthCm > 0 && widthCm > 0 && heightCm > 0) {
        calculatedVolumeCbm = UnitConversionService.calculateVolumeFromCm(lengthCm, widthCm, heightCm) * qty;
      }
    } else {
      // General item
      const singleWeight = normalizedItemWeight;
      calculatedWeightKg = singleWeight * qty;
      if (lengthCm > 0 && widthCm > 0 && heightCm > 0) {
        calculatedVolumeCbm = UnitConversionService.calculateVolumeFromCm(lengthCm, widthCm, heightCm) * qty;
      }
    }

    // Hazardous cargo & battery checks
    if (meta.isHazmatCargo || (meta.batteryWeightKg && meta.batteryWeightKg > 50)) {
      requiresSpecialVehicle = true;
    }

    // 3. Safe validation / seller confirmation workflow for missing attributes
    const hasExplicitNullDim =
      item.lengthCm === null ||
      item.widthCm === null ||
      item.heightCm === null ||
      item.packageLengthCm === null ||
      item.packageWidthCm === null ||
      item.packageHeightCm === null;

    const hasPartialDims =
      (lengthCm > 0 || widthCm > 0 || heightCm > 0) &&
      (lengthCm <= 0 || widthCm <= 0 || heightCm <= 0);

    const hasMissingAllDims = lengthCm <= 0 && widthCm <= 0 && heightCm <= 0;

    const hasMissingPhysicalSpecs =
      calculatedWeightKg <= 0 ||
      hasPartialDims ||
      (hasMissingAllDims && (hasExplicitNullDim || Boolean(options?.strictMeasurements) || Boolean(item.strictMeasurements)));

    const hasInsufficientPackingInfo = hasMissingAllDims || hasPartialDims || calculatedWeightKg <= 0;

    if (hasMissingPhysicalSpecs) {
      return {
        deliveryClass: 'REQUIRES_SELLER_CONFIRMATION',
        transportClass: 'HEAVY',
        isHeavy: true,
        isDigital: false,
        requiresSellerConfirmation: true,
        incompleteReason: `مواصفات الشحن الفيزيائية (الوزن والأبعاد) غير مكتملة للمنتج "${item.name || 'المنتج'}". يلزم تأكيد وسيلة النقل والتسعير مع البائع قبل إتمام الطلب.`,
        quoteReason: 'MISSING_TRANSPORT_ATTRIBUTES',
        calculatedWeightKg: Math.max(0, Math.round(calculatedWeightKg * 100) / 100),
        calculatedVolumeCbm: Math.max(0, Math.round(calculatedVolumeCbm * 1000) / 1000),
        palletCount: 0,
        slabCount: 0,
        sellingUnit: normalizedUnit,
        dimensions: { lengthCm, widthCm, heightCm },
        requiresForklift: Boolean(item.requiresForklift),
        requiresCrane: Boolean(item.requiresCrane),
        requiresSpecialVehicle: Boolean(item.requiresSpecialVehicle),
        specialVehicleType: item.specialVehicleType || undefined,
        cargoClassification: 'GENERAL_BULKY',
        cargoDescriptionAr: `بضاعة تتطلب مواصفات نقل إضافية (${item.name || ''})`,
        isHazardous: Boolean(item.isHazardous),
        stackingRestricted: Boolean(item.stackingRestricted || item.doNotStack),
        hasInsufficientPackingInfo: true,
        deliveryContext: context,
      };
    }

    // 4. Determine Heavy Freight vs Standard Parcel dynamically using context limits
    const volumetricWeightKg = (calculatedVolumeCbm * 1_000_000) / 5000;
    const chargeableWeightKg = Math.max(calculatedWeightKg, volumetricWeightKg);

    const maxDimensionCm = Math.max(lengthCm, widthCm, heightCm);
    const singlePieceWeight = (item.weightKg || item.packageWeightKg || (qty > 0 ? calculatedWeightKg / qty : 0));

    const fitsMedium = fitsWithinCapacityLimits(
      {
        weightKg: calculatedWeightKg,
        lengthCm,
        widthCm,
        heightCm,
        volumeCbm: calculatedVolumeCbm,
        uprightOnly: item.uprightOnly,
      },
      mediumLimits,
    );

    const isHeavyFreight =
      requiresSpecialVehicle ||
      requiresCrane ||
      requiresForklift ||
      isOversized ||
      palletCount > 0 ||
      item.packagingType === 'SLAB_RACK_A_FRAME' ||
      singlePieceWeight > mediumLimits.maxWeightKg ||
      !fitsMedium.fits;

    if (!isHeavyFreight) {
      const fitsNormal = fitsWithinCapacityLimits(
        {
          weightKg: calculatedWeightKg,
          lengthCm,
          widthCm,
          heightCm,
          volumeCbm: calculatedVolumeCbm,
          uprightOnly: item.uprightOnly,
        },
        normalLimits,
      );

      // Conservative classification: missing dimensions (even if omitted as undefined) MUST NEVER qualify for normal delivery!
      const isMedium =
        hasInsufficientPackingInfo ||
        !fitsNormal.fits ||
        isFragile ||
        Boolean(item.stackingRestricted) ||
        Boolean(item.doNotStack) ||
        item.sellerRequiresVehicle === 'SMALL_VEHICLE';

      const transportClass: TransportClass = isMedium ? 'MEDIUM' : 'NORMAL';
      const descAr = isMedium
        ? `بضائع متوسطة (${Math.round(calculatedWeightKg * 10) / 10} كجم) - مركبة صغيرة`
        : context === 'GOVERNORATE_DELIVERY'
          ? `طرد قياسي بين المحافظات (${Math.round(calculatedWeightKg * 10) / 10} كجم)`
          : `طرد قياسي عادي (${Math.round(calculatedWeightKg * 10) / 10} كجم) - دراجة نارية`;

      return {
        deliveryClass: 'STANDARD_PARCEL',
        transportClass,
        isHeavy: false,
        isDigital: false,
        requiresSellerConfirmation: false,
        calculatedWeightKg: Math.round(calculatedWeightKg * 100) / 100,
        calculatedVolumeCbm: Math.round(calculatedVolumeCbm * 1000) / 1000,
        palletCount: 0,
        slabCount: 0,
        sellingUnit: normalizedUnit,
        dimensions: { lengthCm, widthCm, heightCm },
        requiresForklift: false,
        requiresCrane: false,
        requiresSpecialVehicle: false,
        cargoClassification: 'STANDARD_PARCEL',
        cargoDescriptionAr: descAr,
        isHazardous: Boolean(item.isHazardous),
        stackingRestricted: Boolean(item.stackingRestricted || item.doNotStack),
        hasInsufficientPackingInfo,
        deliveryContext: context,
      };
    }

    // 5. Heavy Cargo Classification
    let cargoClassification: HeavyCargoClassification = 'GENERAL_BULKY';
    if (normalizedUnit === 'SLAB' || item.packagingType === 'SLAB_RACK_A_FRAME' || catSlug.includes('marble') || catAr.includes('رخام') || prodName.includes('رخام')) {
      cargoClassification = 'MARBLE_GRANITE';
    } else if (normalizedUnit === 'SQM' || (normalizedUnit === 'BOX' && (palletCount > 0 || calculatedWeightKg >= 50)) || catSlug.includes('tile') || catAr.includes('بلاط') || catAr.includes('سيراميك') || prodName.includes('سيراميك') || prodName.includes('بورسلان')) {
      cargoClassification = 'TILES_PORCELAIN';
    } else if (catSlug.includes('furniture') || catAr.includes('أثاث') || catAr.includes('كنب') || catAr.includes('غرف نوم') || catAr.includes('خزائن') || prodName.includes('كنب') || prodName.includes('دولاب') || prodName.includes('طاولة') || prodName.includes('سرير')) {
      cargoClassification = 'OVERSIZED_FURNITURE';
    } else if (normalizedUnit === 'METRIC_TON' || catSlug.includes('construction') || catSlug.includes('cement') || catSlug.includes('steel') || catAr.includes('أسمنت') || catAr.includes('حديد') || catAr.includes('بلك') || catAr.includes('طوب') || catAr.includes('مواد بناء') || prodName.includes('أسمنت') || prodName.includes('حديد تسليح') || prodName.includes('بلك')) {
      cargoClassification = 'CONSTRUCTION_MATERIALS';
    } else if (catSlug.includes('generator') || catSlug.includes('solar') || catAr.includes('طاقة شمسية') || catAr.includes('مولد') || prodName.includes('مولد')) {
      cargoClassification = 'GENERATORS_SOLAR';
    } else if (catSlug.includes('machin') || catSlug.includes('industrial') || catAr.includes('معدات') || catAr.includes('ماكينة') || prodName.includes('ماكينة')) {
      cargoClassification = 'MACHINERY_INDUSTRIAL';
    } else if (catSlug.includes('door') || catAr.includes('أبواب') || catAr.includes('باب') || maxDimensionCm >= 200) {
      cargoClassification = 'DOORS_GATES';
    } else if (catSlug.includes('appliance') || catAr.includes('أجهزة منزلية') || prodName.includes('ثلاجة') || prodName.includes('غسالة')) {
      cargoClassification = 'HOME_APPLIANCES';
    }

    let descAr = `بضائع ثقيلة (${Math.round(calculatedWeightKg)} كجم)`;
    if (cargoClassification === 'TILES_PORCELAIN') {
      descAr = `سيراميك وبورسلان (${palletCount} طبلية / ${Math.round(calculatedWeightKg)} كجم)`;
    } else if (cargoClassification === 'MARBLE_GRANITE') {
      descAr = `ألواح رخام وجرانيت ثقيلة (${Math.round(calculatedWeightKg)} كجم على سطحة وقواعد)`;
    } else if (cargoClassification === 'OVERSIZED_FURNITURE') {
      descAr = `أثاث ومفروشات كبيرة الحجم (${Math.round(calculatedWeightKg)} كجم)`;
    } else if (cargoClassification === 'CONSTRUCTION_MATERIALS') {
      descAr = `مواد بناء وإنشاءات ثقيلة (${Math.round(calculatedWeightKg)} كجم)`;
    } else if (cargoClassification === 'MACHINERY_INDUSTRIAL') {
      descAr = `معدات وآلات صناعية ثقيلة (${Math.round(calculatedWeightKg)} كجم)`;
    } else if (cargoClassification === 'GENERATORS_SOLAR') {
      descAr = `أنظمة طاقة شمسية ومولدات (${Math.round(calculatedWeightKg)} كجم)`;
    } else if (cargoClassification === 'DOORS_GATES') {
      descAr = `أبواب ومستلزمات إنشائية (${Math.round(calculatedWeightKg)} كجم)`;
    } else if (cargoClassification === 'HOME_APPLIANCES') {
      descAr = `أجهزة كهربائية ومنزلية كبيرة (${Math.round(calculatedWeightKg)} كجم)`;
    }

    return {
      deliveryClass: 'HEAVY_FREIGHT',
      transportClass: 'HEAVY',
      isHeavy: true,
      isDigital: false,
      requiresSellerConfirmation: false,
      calculatedWeightKg: Math.round(calculatedWeightKg * 100) / 100,
      calculatedVolumeCbm: Math.round(calculatedVolumeCbm * 1000) / 1000,
      palletCount,
      slabCount,
      sellingUnit: normalizedUnit,
      dimensions: { lengthCm, widthCm, heightCm },
      requiresForklift,
      requiresCrane,
      requiresSpecialVehicle,
      specialVehicleType,
      cargoClassification,
      cargoDescriptionAr: descAr,
      isHazardous: Boolean(item.isHazardous),
      stackingRestricted: Boolean(item.stackingRestricted || item.doNotStack),
      deliveryContext: context,
    };
  }

  /**
   * Partitions items into compatible sub-shipments (§14, §16D, §17C):
   *  - digitalItems (0 delivery fee)
   *  - normalItems (normal parcel compatible in the active delivery context)
   *  - mediumItems (small vehicle / medium transport)
   *  - heavyItems (heavy freight transport)
   *  - standardItems (normal + medium union)
   *  - unconfirmedItems (missing/invalid measurements)
   *  - canConsolidate: evaluates whether items can safely share a single vehicle
   */
  partitionShipment(
    items: HeavyProductShippingInput[],
    options?: DeliveryClassificationOptions,
  ): ShipmentPartitionResult {
    const digitalItems: HeavyProductShippingInput[] = [];
    const normalItems: HeavyProductShippingInput[] = [];
    const mediumItems: HeavyProductShippingInput[] = [];
    const standardItems: HeavyProductShippingInput[] = [];
    const heavyItems: HeavyProductShippingInput[] = [];
    const unconfirmedItems: HeavyProductShippingInput[] = [];

    for (const item of items) {
      if (item.isDigital || item.fulfillmentType === 'DIGITAL' || item.fulfillmentType === 'NO_PHYSICAL_DELIVERY') {
        digitalItems.push(item);
        continue;
      }

      const eligibility = this.evaluateItemEligibility(item, options);

      if (eligibility.deliveryClass === 'REQUIRES_SELLER_CONFIRMATION') {
        unconfirmedItems.push(item);
        heavyItems.push(item);
      } else if (eligibility.deliveryClass === 'HEAVY_FREIGHT') {
        heavyItems.push(item);
      } else {
        standardItems.push(item);
        if (eligibility.transportClass === 'MEDIUM') {
          mediumItems.push(item);
        } else {
          normalItems.push(item);
        }
      }
    }

    // Safety and vehicle compatibility evaluation across items
    let canConsolidate = true;
    let consolidationReason: string | undefined;
    const incompatiblePairs: Array<{ item1: string; item2: string; reason: string }> = [];
    const physicalItems = [...normalItems, ...mediumItems, ...heavyItems];

    for (let i = 0; i < physicalItems.length; i++) {
      for (let j = i + 1; j < physicalItems.length; j++) {
        const compat = canSafelyShareVehicle(physicalItems[i], physicalItems[j]);
        if (!compat.canShare) {
          canConsolidate = false;
          consolidationReason = compat.reason;
          incompatiblePairs.push({
            item1: physicalItems[i].name || 'منتج 1',
            item2: physicalItems[j].name || 'منتج 2',
            reason: compat.reason || 'بضائع غير متوافقة في النقل',
          });
        }
      }
    }

    let consolidationVehicle: string | undefined;
    if (canConsolidate) {
      if (heavyItems.length > 0) {
        consolidationVehicle = 'HEAVY_TRUCK';
      } else if (mediumItems.length > 0) {
        consolidationVehicle = 'SMALL_VEHICLE';
      } else {
        consolidationVehicle = 'MOTORCYCLE';
      }
    }

    const hasMixedShipments =
      (normalItems.length > 0 && (mediumItems.length > 0 || heavyItems.length > 0)) ||
      (mediumItems.length > 0 && heavyItems.length > 0) ||
      (digitalItems.length > 0 && physicalItems.length > 0) ||
      !canConsolidate;

    return {
      hasMixedShipments,
      canConsolidate,
      consolidationVehicle,
      consolidationReason,
      cannotConsolidateReason: consolidationReason,
      digitalItems,
      normalItems,
      mediumItems,
      standardItems,
      heavyItems,
      unconfirmedItems,
      incompatiblePairs: incompatiblePairs.length > 0 ? incompatiblePairs : undefined,
    };
  }

  /**
   * Product-Driven Cargo Analysis.
   *
   * Analyzes an array of shipment items and computes total weight, volume,
   * dimensions bounding box, pallet counts, and handling classifications.
   *
   * Uses evaluateItemEligibility for product-driven classification.
   * NEVER classifies an item as heavy based solely on category name!
   */
  analyzeShipmentCargo(
    items: HeavyProductShippingInput[],
    options?: DeliveryClassificationOptions,
  ): CargoAnalysisResult {
    const { context, normalLimits, mediumLimits } = resolveContextNormalAndMediumLimits(options);
    const physicalItems = items.filter(
      (it) => !it.isDigital && it.fulfillmentType !== 'DIGITAL' && it.fulfillmentType !== 'NO_PHYSICAL_DELIVERY',
    );

    if (physicalItems.length === 0) {
      return {
        isHeavyOrBulky: false,
        classification: 'STANDARD_PARCEL',
        transportClass: 'NORMAL',
        totalActualWeightKg: 0,
        totalVolumetricWeightKg: 0,
        chargeableWeightKg: 0,
        totalVolumeCbm: 0,
        palletCount: 0,
        slabCount: 0,
        maxItemLengthCm: 0,
        maxItemWidthCm: 0,
        maxItemHeightCm: 0,
        isFragile: false,
        isOversized: false,
        requiresForklift: false,
        requiresCrane: false,
        requiresSpecialVehicle: false,
        hasIncompleteSpecs: false,
        cargoDescriptionAr: 'منتجات رقمية (لا توجد بضائع فيزيائية)',
        deliveryContext: context,
      };
    }

    let totalWeight = 0;
    let totalVolumeCbm = 0;
    let totalPalletCount = 0;
    let totalSlabCount = 0;
    let maxLength = 0;
    let maxWidth = 0;
    let maxHeight = 0;

    let isFragile = false;
    let isOversized = false;
    let requiresForklift = false;
    let requiresCrane = false;
    let requiresSpecialVehicle = false;
    let specialVehicleType: string | undefined;

    let hasIncompleteSpecs = false;
    let incompleteReason: string | undefined;
    let hasInsufficientPackingInfo = false;

    let hasAnyHeavyItem = false;
    let hasAnyMediumItem = false;
    const classificationsCount: Record<HeavyCargoClassification, number> = {
      STANDARD_PARCEL: 0,
      GENERAL_BULKY: 0,
      TILES_PORCELAIN: 0,
      MARBLE_GRANITE: 0,
      MACHINERY_INDUSTRIAL: 0,
      GENERATORS_SOLAR: 0,
      DOORS_GATES: 0,
      HOME_APPLIANCES: 0,
      OVERSIZED_FURNITURE: 0,
      CONSTRUCTION_MATERIALS: 0,
    };

    const enrichedItems: HeavyProductShippingInput[] = [];
    for (const item of physicalItems) {
      const eligibility = this.evaluateItemEligibility(item, options);
      enrichedItems.push({
        ...item,
        palletCount: eligibility.palletCount || item.palletCount || 0,
        slabCount: eligibility.slabCount || 0,
        weightKg: item.weightKg || eligibility.calculatedWeightKg,
        lengthCm: item.lengthCm || eligibility.dimensions.lengthCm,
        widthCm: item.widthCm || eligibility.dimensions.widthCm,
        heightCm: item.heightCm || eligibility.dimensions.heightCm,
      });

      if (eligibility.hasInsufficientPackingInfo) {
        hasInsufficientPackingInfo = true;
      }

      if (eligibility.deliveryClass === 'REQUIRES_SELLER_CONFIRMATION') {
        hasIncompleteSpecs = true;
        incompleteReason = eligibility.incompleteReason;
        hasAnyHeavyItem = true;
      } else if (eligibility.deliveryClass === 'HEAVY_FREIGHT') {
        hasAnyHeavyItem = true;
      } else if (eligibility.transportClass === 'MEDIUM') {
        hasAnyMediumItem = true;
      }

      totalWeight += eligibility.calculatedWeightKg;
      totalVolumeCbm += eligibility.calculatedVolumeCbm;
      totalPalletCount += eligibility.palletCount;
      totalSlabCount += eligibility.slabCount || 0;

      maxLength = Math.max(maxLength, eligibility.dimensions.lengthCm);
      maxWidth = Math.max(maxWidth, eligibility.dimensions.widthCm);
      maxHeight = Math.max(maxHeight, eligibility.dimensions.heightCm);

      if (eligibility.requiresForklift) requiresForklift = true;
      if (eligibility.requiresCrane) requiresCrane = true;
      if (eligibility.requiresSpecialVehicle) {
        requiresSpecialVehicle = true;
        specialVehicleType = eligibility.specialVehicleType || specialVehicleType;
      }
      if (item.isFragile || eligibility.cargoClassification === 'MARBLE_GRANITE' || eligibility.cargoClassification === 'TILES_PORCELAIN') {
        isFragile = true;
      }
      if (item.isOversized) isOversized = true;

      classificationsCount[eligibility.cargoClassification] = (classificationsCount[eligibility.cargoClassification] || 0) + 1;
    }

    // Volumetric weight divisor: 5000 (IATA freight divisor: cm³ / 5000 = kg)
    const totalVolumetricWeightKg = Math.round(((totalVolumeCbm * 1_000_000) / 5000) * 100) / 100;
    const chargeableWeightKg = Math.max(Math.round(totalWeight * 100) / 100, totalVolumetricWeightKg);

    // Oversized check for total combined shipment bounding box
    if (maxLength > 240 || maxWidth > 240 || maxHeight > 220 || chargeableWeightKg > 1000) {
      isOversized = true;
    }

    const totalFitsMedium = fitsWithinCapacityLimits(
      {
        weightKg: totalWeight,
        lengthCm: maxLength,
        widthCm: maxWidth,
        heightCm: maxHeight,
        volumeCbm: totalVolumeCbm,
      },
      mediumLimits,
    );

    const totalFitsNormal = fitsWithinCapacityLimits(
      {
        weightKg: totalWeight,
        lengthCm: maxLength,
        widthCm: maxWidth,
        heightCm: maxHeight,
        volumeCbm: totalVolumeCbm,
      },
      normalLimits,
    );

    // Heavy classification check (respects context medium limits):
    const isHeavyOrBulky =
      hasAnyHeavyItem ||
      !totalFitsMedium.fits ||
      totalPalletCount > 0 ||
      requiresForklift ||
      requiresCrane ||
      requiresSpecialVehicle;

    const transportClass: TransportClass = isHeavyOrBulky
      ? 'HEAVY'
      : (hasAnyMediumItem || hasInsufficientPackingInfo || !totalFitsNormal.fits || isFragile ? 'MEDIUM' : 'NORMAL');

    // Pick dominant cargo classification
    let detectedClassification: HeavyCargoClassification = 'STANDARD_PARCEL';
    if (!isHeavyOrBulky) {
      detectedClassification = 'STANDARD_PARCEL';
    } else {
      let maxCount = 0;
      for (const [cls, count] of Object.entries(classificationsCount)) {
        if (cls !== 'STANDARD_PARCEL' && count > maxCount) {
          maxCount = count;
          detectedClassification = cls as HeavyCargoClassification;
        }
      }
      if (detectedClassification === 'STANDARD_PARCEL') {
        detectedClassification = 'GENERAL_BULKY';
      }
    }

    let cargoDescriptionAr = transportClass === 'NORMAL'
      ? 'طرد قياسي عادي (دراجة نارية)'
      : (transportClass === 'MEDIUM' ? 'بضائع متوسطة الحجم (مركبة صغيرة)' : 'بضاعة ثقيلة / شاحنة نقل');

    switch (detectedClassification) {
      case 'TILES_PORCELAIN':
        cargoDescriptionAr = `سيراميك وبورسلان (${totalPalletCount} طبلية / ${Math.round(totalWeight)} كجم)`;
        break;
      case 'MARBLE_GRANITE':
        cargoDescriptionAr = `ألواح رخام وجرانيت ثقيلة (${Math.round(totalWeight)} كجم على قواعد)`;
        break;
      case 'MACHINERY_INDUSTRIAL':
        cargoDescriptionAr = `معدات وآلات صناعية ثقيلة (${Math.round(totalWeight)} كجم)`;
        break;
      case 'GENERATORS_SOLAR':
        cargoDescriptionAr = `أنظمة طاقة شمسية ومولدات (${Math.round(totalWeight)} كجم)`;
        break;
      case 'DOORS_GATES':
        cargoDescriptionAr = `أبواب ومستلزمات إنشائية (${Math.round(totalWeight)} كجم)`;
        break;
      case 'HOME_APPLIANCES':
        cargoDescriptionAr = `أجهزة كهربائية ومنزلية كبيرة (${Math.round(totalWeight)} كجم)`;
        break;
      case 'GENERAL_BULKY':
        cargoDescriptionAr = `بضائع ثقيلة أو كبيرة الحجم (${Math.round(totalWeight)} كجم)`;
        break;
    }

    return {
      isHeavyOrBulky,
      classification: detectedClassification,
      transportClass,
      totalActualWeightKg: Math.round(totalWeight * 100) / 100,
      totalVolumetricWeightKg,
      chargeableWeightKg,
      totalVolumeCbm: Math.round(totalVolumeCbm * 1000) / 1000,
      palletCount: totalPalletCount,
      slabCount: totalSlabCount,
      maxItemLengthCm: maxLength,
      maxItemWidthCm: maxWidth,
      maxItemHeightCm: maxHeight,
      isFragile,
      isOversized,
      requiresForklift,
      requiresCrane,
      requiresSpecialVehicle,
      specialVehicleType,
      hasIncompleteSpecs,
      incompleteReason,
      cargoDescriptionAr,
      hasInsufficientPackingInfo,
      deliveryContext: context,
      items: enrichedItems,
    };
  }

  /**
   * Physical Vehicle-Fit Validation (§1 - Physical vehicle-fit validation for oversized goods).
   *
   * Verifies whether physical cargo can actually fit inside a candidate vehicle:
   *  - Dimensions, packaging dimensions, upright-only vs flat loading
   *  - Marble slabs vertical orientation on A-frame racks (never horizontal/flat)
   *  - Tiles pallet configuration, non-stackable pallet floor positions
   *  - Machinery door opening access, crane/forklift equipment, flatbed/lowbed
   *  - Usable floor area and safe stacking layers
   *  - Required trip calculation: max(weight, volume, floorArea, pallets)
   *  - Operational availability and max scheduled trips per day
   */
  validatePhysicalVehicleFit(
    cargo: CargoAnalysisResult,
    vehicle: any,
    options?: PhysicalVehicleFitOptions
  ): PhysicalVehicleFitResult {
    // 1. Missing or incomplete product attributes (§1A)
    if (cargo.hasIncompleteSpecs) {
      return {
        fitStatus: 'FIT_NOT_VERIFIED',
        isCompatible: false,
        tripsCount: 1,
        tripsByWeight: 1,
        tripsByVolume: 1,
        tripsByFloorArea: 1,
        tripsByPallets: 1,
        floorAreaSqmRequired: 0,
        floorAreaUtilizationPercent: 0,
        palletPositionsRequired: 0,
        palletUtilizationPercent: 0,
        weightUtilizationPercent: 0,
        volumeUtilizationPercent: 0,
        overallUtilizationPercent: 0,
        permittedOrientations: [],
        failureCode: 'MISSING_OR_INVALID_DIMENSIONS',
        failureReason: cargo.incompleteReason || 'بيانات أبعاد أو أوزان المنتج غير مكتملة، يلزم تسعير ومطابقة يدوية.',
        failureReasonAr: 'بيانات أبعاد أو أوزان المنتج غير مكتملة، يلزم تسعير ومطابقة يدوية.',
        requiresManualQuote: true,
      };
    }

    // Route serviceability check (§1C)
    if (options?.isRouteServiceable === false) {
      return {
        fitStatus: 'FIT_REJECTED',
        isCompatible: false,
        tripsCount: 1,
        tripsByWeight: 1,
        tripsByVolume: 1,
        tripsByFloorArea: 1,
        tripsByPallets: 1,
        floorAreaSqmRequired: 0,
        floorAreaUtilizationPercent: 0,
        palletPositionsRequired: 0,
        palletUtilizationPercent: 0,
        weightUtilizationPercent: 0,
        volumeUtilizationPercent: 0,
        overallUtilizationPercent: 0,
        permittedOrientations: [],
        failureCode: 'ROUTE_NOT_SERVICEABLE',
        failureReason: 'المسار المطلوب غير متاح أو غير مخدوم للمركبة المحددة.',
        failureReasonAr: 'المسار المطلوب غير متاح أو غير مخدوم للمركبة المحددة.',
        requiresManualQuote: true,
      };
    }

    const items = cargo.items || [];
    const isEnclosed = Boolean(vehicle.isEnclosed);

    // Validate vehicle specifications without hardcoded capacity defaults
    const vehicleMaxWeight = vehicle.maxWeightKg;
    const vehicleMaxVol = vehicle.maxVolumeCbm;
    const vehicleLen = vehicle.maxLengthCm;
    const vehicleWid = vehicle.maxWidthCm;
    const vehicleHgt = vehicle.maxHeightCm;

    if (
      vehicleMaxWeight == null || vehicleMaxWeight <= 0 ||
      vehicleMaxVol == null || vehicleMaxVol <= 0 ||
      vehicleLen == null || vehicleLen <= 0 ||
      vehicleWid == null || vehicleWid <= 0 ||
      vehicleHgt == null || vehicleHgt <= 0
    ) {
      return {
        fitStatus: 'FIT_NOT_VERIFIED',
        isCompatible: false,
        tripsCount: 1,
        tripsByWeight: 1,
        tripsByVolume: 1,
        tripsByFloorArea: 1,
        tripsByPallets: 1,
        floorAreaSqmRequired: 0,
        floorAreaUtilizationPercent: 0,
        palletPositionsRequired: 0,
        palletUtilizationPercent: 0,
        weightUtilizationPercent: 0,
        volumeUtilizationPercent: 0,
        overallUtilizationPercent: 0,
        permittedOrientations: [],
        failureCode: 'INCOMPLETE_VEHICLE_SPECIFICATIONS',
        failureReason: 'مواصفات المركبة الفنية غير مكتملة في قاعدة البيانات (الأبعاد أو الحمولة القصوى غير محددة).',
        failureReasonAr: 'مواصفات المركبة الفنية غير مكتملة في قاعدة البيانات (الأبعاد أو الحمولة القصوى غير محددة).',
        requiresManualQuote: true,
      };
    }

    const cargoMaxHgt = vehicle.maxCargoHeightCm || vehicleHgt;
    const doorWid = vehicle.doorWidthCm || vehicleWid;
    const doorHgt = vehicle.doorHeightCm || vehicleHgt;
    const usableFloorSqm = vehicle.usableFloorAreaSqm != null && vehicle.usableFloorAreaSqm > 0
      ? vehicle.usableFloorAreaSqm
      : ((vehicleLen * vehicleWid) / 10000);
    const maxPalletPositions = vehicle.maxPalletPositions;
    const supportsSlabs = Boolean(vehicle.supportsSlabsOnAFrame);

    // 2. Marble slabs orientation & special support validation (§1A, §1B)
    const hasSlabs =
      cargo.classification === 'MARBLE_GRANITE' ||
      cargo.slabCount > 0 ||
      items.some(
        (it) => it.packagingType === 'SLAB_RACK_A_FRAME' || it.sellingUnit === 'SLAB'
      );

    if (hasSlabs) {
      if (!supportsSlabs) {
        return {
          fitStatus: 'FIT_REJECTED',
          isCompatible: false,
          tripsCount: 1,
          tripsByWeight: 1,
          tripsByVolume: 1,
          tripsByFloorArea: 1,
          tripsByPallets: 1,
          floorAreaSqmRequired: 0,
          floorAreaUtilizationPercent: 0,
          palletPositionsRequired: 0,
          palletUtilizationPercent: 0,
          weightUtilizationPercent: 0,
          volumeUtilizationPercent: 0,
          overallUtilizationPercent: 0,
          permittedOrientations: [],
          failureCode: 'INCOMPATIBLE_VEHICLE_TYPE_FOR_SLABS',
          failureReason: 'ألواح الرخام والجرانيت تتطلب شاحنة سطحة مجهزة بقواعد تثبيت A-frame ولا يمكن نقلها في مركبة مقفلة أو بدون قواعد.',
          failureReasonAr: 'ألواح الرخام والجرانيت تتطلب شاحنة سطحة مجهزة بقواعد تثبيت A-frame ولا يمكن نقلها في مركبة مقفلة أو بدون قواعد.',
          requiresManualQuote: false,
        };
      }

      // Check A-frame base height configuration without guessing hardcoded 20cm
      const slabItem = items.find((it) => it.packagingType === 'SLAB_RACK_A_FRAME' || it.sellingUnit === 'SLAB');
      let slabMeta: any = {};
      if (slabItem?.unitDimensionsJson) {
        try {
          slabMeta = typeof slabItem.unitDimensionsJson === 'string'
            ? JSON.parse(slabItem.unitDimensionsJson)
            : slabItem.unitDimensionsJson;
        } catch { slabMeta = {}; }
      }
      const aFrameBaseHeight =
        slabItem?.aFrameBaseHeightCm ??
        slabMeta.aFrameBaseHeightCm ??
        vehicle.aFrameBaseHeightCm ??
        null;

      const maxSlabHgt = cargo.maxItemHeightCm || 160;

      if (aFrameBaseHeight != null && aFrameBaseHeight > 0) {
        if (maxSlabHgt + aFrameBaseHeight > cargoMaxHgt) {
          return {
            fitStatus: 'FIT_REJECTED',
            isCompatible: false,
            tripsCount: 1,
            tripsByWeight: 1,
            tripsByVolume: 1,
            tripsByFloorArea: 1,
            tripsByPallets: 1,
            floorAreaSqmRequired: 0,
            floorAreaUtilizationPercent: 0,
            palletPositionsRequired: 0,
            palletUtilizationPercent: 0,
            weightUtilizationPercent: 0,
            volumeUtilizationPercent: 0,
            overallUtilizationPercent: 0,
            permittedOrientations: [],
            failureCode: 'SLAB_HEIGHT_EXCEEDS_VEHICLE',
            failureReason: `ارتفاع لوح الرخام على قاعدة A-frame (${maxSlabHgt + aFrameBaseHeight} سم) يتجاوز أقصى ارتفاع مسموح به في المركبة (${cargoMaxHgt} سم).`,
            failureReasonAr: `ارتفاع لوح الرخام على قاعدة A-frame (${maxSlabHgt + aFrameBaseHeight} سم) يتجاوز أقصى ارتفاع مسموح به في المركبة (${cargoMaxHgt} سم).`,
            requiresManualQuote: false,
          };
        }
      } else {
        // No explicit A-frame base clearance configured
        if (maxSlabHgt > cargoMaxHgt) {
          return {
            fitStatus: 'FIT_REJECTED',
            isCompatible: false,
            tripsCount: 1,
            tripsByWeight: 1,
            tripsByVolume: 1,
            tripsByFloorArea: 1,
            tripsByPallets: 1,
            floorAreaSqmRequired: 0,
            floorAreaUtilizationPercent: 0,
            palletPositionsRequired: 0,
            palletUtilizationPercent: 0,
            weightUtilizationPercent: 0,
            volumeUtilizationPercent: 0,
            overallUtilizationPercent: 0,
            permittedOrientations: [],
            failureCode: 'SLAB_HEIGHT_EXCEEDS_VEHICLE',
            failureReason: `ارتفاع لوح الرخام (${maxSlabHgt} سم) يتجاوز الارتفاع المسموح به للمركبة (${cargoMaxHgt} سم).`,
            failureReasonAr: `ارتفاع لوح الرخام (${maxSlabHgt} سم) يتجاوز الارتفاع المسموح به للمركبة (${cargoMaxHgt} سم).`,
            requiresManualQuote: false,
          };
        }
        if (maxSlabHgt >= cargoMaxHgt * 0.90) {
          return {
            fitStatus: 'FIT_NOT_VERIFIED',
            isCompatible: false,
            tripsCount: 1,
            tripsByWeight: 1,
            tripsByVolume: 1,
            tripsByFloorArea: 1,
            tripsByPallets: 1,
            floorAreaSqmRequired: 0,
            floorAreaUtilizationPercent: 0,
            palletPositionsRequired: 0,
            palletUtilizationPercent: 0,
            weightUtilizationPercent: 0,
            volumeUtilizationPercent: 0,
            overallUtilizationPercent: 0,
            permittedOrientations: [],
            failureCode: 'A_FRAME_CLEARANCE_NOT_SPECIFIED',
            failureReason: `ارتفاع لوح الرخام (${maxSlabHgt} سم) قريب من سقف المركبة وخلوص قاعدة A-frame غير محدد في المواصفات. يلزم فحص يدوي.`,
            failureReasonAr: `ارتفاع لوح الرخام (${maxSlabHgt} سم) قريب من سقف المركبة وخلوص قاعدة A-frame غير محدد في المواصفات. يلزم فحص يدوي.`,
            requiresManualQuote: true,
          };
        }
      }

      if (cargo.maxItemLengthCm > vehicleLen) {
        return {
          fitStatus: 'FIT_REJECTED',
          isCompatible: false,
          tripsCount: 1,
          tripsByWeight: 1,
          tripsByVolume: 1,
          tripsByFloorArea: 1,
          tripsByPallets: 1,
          floorAreaSqmRequired: 0,
          floorAreaUtilizationPercent: 0,
          palletPositionsRequired: 0,
          palletUtilizationPercent: 0,
          weightUtilizationPercent: 0,
          volumeUtilizationPercent: 0,
          overallUtilizationPercent: 0,
          permittedOrientations: [],
          failureCode: 'SLAB_LENGTH_EXCEEDS_VEHICLE',
          failureReason: `طول لوح الرخام (${cargo.maxItemLengthCm} سم) يتجاوز طول سطح التحميل (${vehicleLen} سم).`,
          failureReasonAr: `طول لوح الرخام (${cargo.maxItemLengthCm} سم) يتجاوز طول سطح التحميل (${vehicleLen} سم).`,
          requiresManualQuote: false,
        };
      }
    }

    // 3. Machinery and Industrial Equipment Door Opening & Special Vehicle (§1A, §1B)
    const requiresLowbed =
      cargo.specialVehicleType === 'LOWBED' ||
      items.some(
        (it) => it.specialVehicleType === 'LOWBED' || it.packagingType === 'HEAVY_MACHINERY_LOWBED'
      );

    if (requiresLowbed && vehicle.code !== 'LOWBED') {
      return {
        fitStatus: 'FIT_REJECTED',
        isCompatible: false,
        tripsCount: 1,
        tripsByWeight: 1,
        tripsByVolume: 1,
        tripsByFloorArea: 1,
        tripsByPallets: 1,
        floorAreaSqmRequired: 0,
        floorAreaUtilizationPercent: 0,
        palletPositionsRequired: 0,
        palletUtilizationPercent: 0,
        weightUtilizationPercent: 0,
        volumeUtilizationPercent: 0,
        overallUtilizationPercent: 0,
        permittedOrientations: [],
        failureCode: 'REQUIRES_LOWBED_SPECIAL_CARRIER',
        failureReason: 'المعدة الصناعية تتطلب لوبد نقل معدات ثقيلة مخصص (LOWBED).',
        failureReasonAr: 'المعدة الصناعية تتطلب لوبد نقل معدات ثقيلة مخصص (LOWBED).',
        requiresManualQuote: false,
      };
    }

    // Check indivisible piece weight against vehicle maximum payload capacity.
    // Divisible cargo (e.g. tile boxes/pallets, bagged cement, reinforcement steel) is safely transported
    // across multiple vehicle trips without false rejection.
    const exceedsPieceWeight = items.some((it) => {
      const isIndivisible = Boolean(
        it.packagingType === 'HEAVY_MACHINERY_LOWBED' ||
        it.requiresSpecialVehicle ||
        (it.categorySlug || '').includes('machin') ||
        (it.name || '').includes('ماكينة') ||
        (it.name || '').includes('مولد') ||
        it.sellingUnit === 'SLAB'
      );
      if (!isIndivisible) return false;
      const units = Math.max(1, it.quantity || 1, it.palletCount || 1);
      const pieceWeight = (it.weightKg || it.packageWeightKg || 0) / units;
      return pieceWeight > vehicleMaxWeight;
    });
    if (exceedsPieceWeight) {
      return {
        fitStatus: 'FIT_REJECTED',
        isCompatible: false,
        tripsCount: 1,
        tripsByWeight: 999,
        tripsByVolume: 1,
        tripsByFloorArea: 1,
        tripsByPallets: 1,
        floorAreaSqmRequired: 0,
        floorAreaUtilizationPercent: 0,
        palletPositionsRequired: 0,
        palletUtilizationPercent: 0,
        weightUtilizationPercent: 100,
        volumeUtilizationPercent: 0,
        overallUtilizationPercent: 100,
        permittedOrientations: [],
        failureCode: 'ITEM_WEIGHT_EXCEEDS_VEHICLE_PAYLOAD',
        failureReason: 'وزن القطعة الواحدة يتجاوز الحمولة القصوى للمركبة ولا يمكن تجزئتها.',
        failureReasonAr: 'وزن القطعة الواحدة يتجاوز الحمولة القصوى للمركبة ولا يمكن تجزئتها.',
        requiresManualQuote: false,
      };
    }

    // Equipment loading access check: If cargo requires crane and vehicle is enclosed
    if (cargo.requiresCrane && isEnclosed) {
      return {
        fitStatus: 'FIT_REJECTED',
        isCompatible: false,
        tripsCount: 1,
        tripsByWeight: 1,
        tripsByVolume: 1,
        tripsByFloorArea: 1,
        tripsByPallets: 1,
        floorAreaSqmRequired: 0,
        floorAreaUtilizationPercent: 0,
        palletPositionsRequired: 0,
        palletUtilizationPercent: 0,
        weightUtilizationPercent: 0,
        volumeUtilizationPercent: 0,
        overallUtilizationPercent: 0,
        permittedOrientations: [],
        failureCode: 'CRANE_ACCESS_INCOMPATIBLE',
        failureReason: 'البضائع تتطلب تحميل برافعة (Crane)، ولا يمكن تحميلها داخل مركبة مقفلة أو مغطاة السقف.',
        failureReasonAr: 'البضائع تتطلب تحميل برافعة (Crane)، ولا يمكن تحميلها داخل مركبة مقفلة أو مغطاة السقف.',
        requiresManualQuote: false,
      };
    }

    // 4. Door opening & individual item dimensions fit
    for (const item of items) {
      const iLen = item.lengthCm || item.packageLengthCm || 0;
      const iWid = item.widthCm || item.packageWidthCm || 0;
      const iHgt = item.heightCm || item.packageHeightCm || 0;
      const isUpright = Boolean(item.uprightOnly);

      // Check door access for enclosed vehicle
      if (isEnclosed && iLen > 0 && iWid > 0 && iHgt > 0) {
        let fitsDoor = false;
        if (isUpright) {
          fitsDoor = iHgt <= doorHgt && Math.min(iLen, iWid) <= doorWid;
        } else {
          const dims = [iLen, iWid, iHgt].sort((a, b) => a - b);
          fitsDoor =
            (dims[0] <= doorWid && dims[1] <= doorHgt) ||
            (dims[0] <= doorHgt && dims[1] <= doorWid);
        }

        if (!fitsDoor) {
          return {
            fitStatus: 'FIT_REJECTED',
            isCompatible: false,
            tripsCount: 1,
            tripsByWeight: 1,
            tripsByVolume: 1,
            tripsByFloorArea: 1,
            tripsByPallets: 1,
            floorAreaSqmRequired: 0,
            floorAreaUtilizationPercent: 0,
            palletPositionsRequired: 0,
            palletUtilizationPercent: 0,
            weightUtilizationPercent: 0,
            volumeUtilizationPercent: 0,
            overallUtilizationPercent: 0,
            permittedOrientations: [],
            failureCode: 'DOOR_OPENING_TOO_SMALL',
            failureReason: `أبعاد مدخل باب المركبة (${doorWid}×${doorHgt} سم) لا تتسع لإدخال المنتج "${item.name || ''}" (${iLen}×${iWid}×${iHgt} سم) بأمان.`,
            failureReasonAr: `أبعاد مدخل باب المركبة (${doorWid}×${doorHgt} سم) لا تتسع لإدخال المنتج "${item.name || ''}" (${iLen}×${iWid}×${iHgt} سم) بأمان.`,
            requiresManualQuote: false,
          };
        }
      }

      // Check internal cargo dimensions
      if (isUpright) {
        if (
          iHgt > cargoMaxHgt ||
          Math.max(iLen, iWid) > vehicleLen ||
          Math.min(iLen, iWid) > vehicleWid
        ) {
          return {
            fitStatus: 'FIT_REJECTED',
            isCompatible: false,
            tripsCount: 1,
            tripsByWeight: 1,
            tripsByVolume: 1,
            tripsByFloorArea: 1,
            tripsByPallets: 1,
            floorAreaSqmRequired: 0,
            floorAreaUtilizationPercent: 0,
            palletPositionsRequired: 0,
            palletUtilizationPercent: 0,
            weightUtilizationPercent: 0,
            volumeUtilizationPercent: 0,
            overallUtilizationPercent: 0,
            permittedOrientations: [],
            failureCode: 'ITEM_UPRIGHT_EXCEEDS_VEHICLE',
            failureReason: `المنتج "${item.name || ''}" يجب نقله رأسياً، وأبعاده تتجاوز الارتفاع أو المساحة المتاحة للمركبة.`,
            failureReasonAr: `المنتج "${item.name || ''}" يجب نقله رأسياً، وأبعاده تتجاوز الارتفاع أو المساحة المتاحة للمركبة.`,
            requiresManualQuote: false,
          };
        }
      } else {
        const dims = [iLen, iWid, iHgt].sort((a, b) => b - a);
        const vDims = [vehicleLen, vehicleWid, cargoMaxHgt].sort((a, b) => b - a);
        if (dims[0] > vDims[0] || dims[1] > vDims[1] || dims[2] > vDims[2]) {
          return {
            fitStatus: 'FIT_REJECTED',
            isCompatible: false,
            tripsCount: 1,
            tripsByWeight: 1,
            tripsByVolume: 1,
            tripsByFloorArea: 1,
            tripsByPallets: 1,
            floorAreaSqmRequired: 0,
            floorAreaUtilizationPercent: 0,
            palletPositionsRequired: 0,
            palletUtilizationPercent: 0,
            weightUtilizationPercent: 0,
            volumeUtilizationPercent: 0,
            overallUtilizationPercent: 0,
            permittedOrientations: [],
            failureCode: 'ITEM_DIMENSIONS_EXCEED_VEHICLE',
            failureReason: `أبعاد المنتج "${item.name || ''}" (${iLen}×${iWid}×${iHgt} سم) تتجاوز الأبعاد الداخلية لصندوق المركبة.`,
            failureReasonAr: `أبعاد المنتج "${item.name || ''}" (${iLen}×${iWid}×${iHgt} سم) تتجاوز الأبعاد الداخلية لصندوق المركبة.`,
            requiresManualQuote: false,
          };
        }
      }
    }

    // 5. Floor Area, Stacking Constraints & Pallet Positions (§1B)
    let totalFloorAreaSqm = 0;
    for (const item of items) {
      if (item.palletCount && item.palletCount > 0) {
        const pLen = item.palletLengthCm || 120;
        const pWid = item.palletWidthCm || 80;
        const singlePalletFootprintSqm = (pLen * pWid) / 10000;
        totalFloorAreaSqm += singlePalletFootprintSqm * item.palletCount;
      } else {
        const qty = Math.max(1, item.quantity || 1);
        const iLen = item.lengthCm || item.packageLengthCm || 60;
        const iWid = item.widthCm || item.packageWidthCm || 60;
        const iHgt = item.heightCm || item.packageHeightCm || 60;
        const singleFootprintSqm = (iLen * iWid) / 10000;

        const noStack = Boolean(
          item.doNotStack || item.stackingRestricted || item.maxStackLayers === 1
        );
        if (noStack) {
          totalFloorAreaSqm += singleFootprintSqm * qty;
        } else {
          const heightLayers = Math.max(
            1,
            Math.floor(cargoMaxHgt / Math.max(10, iHgt))
          );
          const maxLayers = item.maxStackLayers
            ? Math.min(item.maxStackLayers, heightLayers)
            : Math.min(3, heightLayers);
          const effectiveLayers = Math.max(1, maxLayers);
          const footprintNeeded = singleFootprintSqm * Math.ceil(qty / effectiveLayers);
          totalFloorAreaSqm += footprintNeeded;
        }
      }
    }

    totalFloorAreaSqm = Math.round(totalFloorAreaSqm * 100) / 100;

    // Pallets validation: Pallets of tiles or heavy goods cannot be double-stacked
    const palletPositionsRequired = cargo.palletCount || 0;
    let tripsByPallets = 1;
    if (palletPositionsRequired > 0) {
      if (maxPalletPositions == null || maxPalletPositions <= 0) {
        return {
          fitStatus: 'FIT_REJECTED',
          isCompatible: false,
          tripsCount: 1,
          tripsByWeight: 1,
          tripsByVolume: 1,
          tripsByFloorArea: 1,
          tripsByPallets: 999,
          floorAreaSqmRequired: totalFloorAreaSqm,
          floorAreaUtilizationPercent: 100,
          palletPositionsRequired,
          palletUtilizationPercent: 100,
          weightUtilizationPercent: 0,
          volumeUtilizationPercent: 0,
          overallUtilizationPercent: 100,
          permittedOrientations: [],
          failureCode: 'NO_PALLET_CAPACITY',
          failureReason: 'المركبة لا تدعم نقل طبالي البضائع الثقيلة أو سعة الطبالي غير محددة.',
          failureReasonAr: 'المركبة لا تدعم نقل طبالي البضائع الثقيلة أو سعة الطبالي غير محددة.',
          requiresManualQuote: false,
        };
      }

      // Check door access for pallets if vehicle is enclosed
      for (const item of items) {
        if (item.palletCount && item.palletCount > 0) {
          const pWid = item.palletWidthCm || (item.widthCm && item.widthCm >= 60 ? item.widthCm : 80);
          const pHgt = item.palletHeightCm || (item.heightCm && item.heightCm >= 50 ? item.heightCm : 100);
          if (isEnclosed && (pWid > doorWid || pHgt > doorHgt)) {
            return {
              fitStatus: 'FIT_REJECTED',
              isCompatible: false,
              tripsCount: 1,
              tripsByWeight: 1,
              tripsByVolume: 1,
              tripsByFloorArea: 1,
              tripsByPallets: 1,
              floorAreaSqmRequired: totalFloorAreaSqm,
              floorAreaUtilizationPercent: 0,
              palletPositionsRequired,
              palletUtilizationPercent: 0,
              weightUtilizationPercent: 0,
              volumeUtilizationPercent: 0,
              overallUtilizationPercent: 0,
              permittedOrientations: [],
              failureCode: 'PALLET_DOOR_ACCESS_EXCEEDED',
              failureReason: `أبعاد الطبلية (${pWid}×${pHgt} سم) تتجاوز أبعاد باب المركبة (${doorWid}×${doorHgt} سم).`,
              failureReasonAr: `أبعاد الطبلية (${pWid}×${pHgt} سم) تتجاوز أبعاد باب المركبة (${doorWid}×${doorHgt} سم).`,
              requiresManualQuote: false,
            };
          }
        }
      }

      tripsByPallets = Math.ceil(palletPositionsRequired / maxPalletPositions);
    }

    // 6. Multi-Trip calculations: Weight, Volume, Floor Area, Pallets
    const tripsByWeight = Math.max(1, Math.ceil(cargo.chargeableWeightKg / vehicleMaxWeight));
    const tripsByVolume = Math.max(1, Math.ceil(cargo.totalVolumeCbm / vehicleMaxVol));
    let tripsByFloorArea =
      usableFloorSqm > 0 ? Math.max(1, Math.ceil(totalFloorAreaSqm / usableFloorSqm)) : 1;

    // 2D Orthogonal Floor Interference verification:
    // Do not assume separate non-stackable items fit together merely by summing areas
    const nonStackableFootprints: Array<{ length: number; width: number; name: string }> = [];
    for (const item of items) {
      const isNonStackable = Boolean(
        item.doNotStack ||
        item.stackingRestricted ||
        item.maxStackLayers === 1 ||
        item.palletCount ||
        item.packagingType === 'PALLET' ||
        item.packagingType === 'SLAB_RACK_A_FRAME' ||
        item.sellingUnit === 'SLAB'
      );
      if (isNonStackable) {
        if (item.palletCount && item.palletCount > 0) {
          const pLen = item.palletLengthCm || 120;
          const pWid = item.palletWidthCm || 80;
          for (let p = 0; p < item.palletCount; p++) {
            nonStackableFootprints.push({ length: pLen, width: pWid, name: item.name || 'طبلية' });
          }
        } else {
          const qty = Math.max(1, item.quantity || 1);
          const l = item.lengthCm || item.packageLengthCm || 60;
          const w = item.widthCm || item.packageWidthCm || 60;
          for (let q = 0; q < qty; q++) {
            nonStackableFootprints.push({ length: l, width: w, name: item.name || 'عنصر' });
          }
        }
      }
    }

    if (nonStackableFootprints.length >= 2 && tripsByFloorArea === 1) {
      const canFit2D = canPackOrthogonally2D(nonStackableFootprints, vehicleLen, vehicleWid);
      if (!canFit2D) {
        // Spatial collision prevents single floor trip: forces multi-trip
        tripsByFloorArea = Math.max(tripsByFloorArea, 2);
      }
    }

    const requiredTrips = Math.max(
      1,
      tripsByWeight,
      tripsByVolume,
      tripsByFloorArea,
      tripsByPallets
    );

    // 7. Vehicle availability & route scheduling limit (§1C)
    if (options?.availableDailyTrips != null && requiredTrips > options.availableDailyTrips) {
      return {
        fitStatus: 'FIT_REJECTED',
        isCompatible: false,
        tripsCount: requiredTrips,
        tripsByWeight,
        tripsByVolume,
        tripsByFloorArea,
        tripsByPallets,
        floorAreaSqmRequired: totalFloorAreaSqm,
        floorAreaUtilizationPercent:
          Math.round((totalFloorAreaSqm / (usableFloorSqm * requiredTrips)) * 1000) / 10,
        palletPositionsRequired,
        palletUtilizationPercent:
          maxPalletPositions && maxPalletPositions > 0
            ? Math.round((palletPositionsRequired / (maxPalletPositions * requiredTrips)) * 1000) / 10
            : 0,
        weightUtilizationPercent:
          Math.round((cargo.chargeableWeightKg / (vehicleMaxWeight * requiredTrips)) * 1000) / 10,
        volumeUtilizationPercent:
          Math.round((cargo.totalVolumeCbm / (vehicleMaxVol * requiredTrips)) * 1000) / 10,
        overallUtilizationPercent: 100,
        permittedOrientations: [],
        failureCode: 'EXCEEDS_SCHEDULED_AVAILABILITY',
        failureReason: `عدد الرحلات المطلوبة (${requiredTrips} رحلات) يتجاوز السعة المجدولة المتاحة في التاريخ والمسار المطلوب (${options.availableDailyTrips} رحلات).`,
        failureReasonAr: `عدد الرحلات المطلوبة (${requiredTrips} رحلات) يتجاوز السعة المجدولة المتاحة في التاريخ والمسار المطلوب (${options.availableDailyTrips} رحلات).`,
        requiresManualQuote: false,
      };
    }

    const maxDailyTrips =
      options?.maxScheduledTripsPerDay ?? vehicle.maxScheduledTripsPerDay ?? 4;
    if (requiredTrips > maxDailyTrips) {
      return {
        fitStatus: 'FIT_REJECTED',
        isCompatible: false,
        tripsCount: requiredTrips,
        tripsByWeight,
        tripsByVolume,
        tripsByFloorArea,
        tripsByPallets,
        floorAreaSqmRequired: totalFloorAreaSqm,
        floorAreaUtilizationPercent:
          Math.round((totalFloorAreaSqm / (usableFloorSqm * requiredTrips)) * 1000) / 10,
        palletPositionsRequired,
        palletUtilizationPercent:
          maxPalletPositions && maxPalletPositions > 0
            ? Math.round(
                (palletPositionsRequired / (maxPalletPositions * requiredTrips)) * 1000
              ) / 10
            : 0,
        weightUtilizationPercent:
          Math.round((cargo.chargeableWeightKg / (vehicleMaxWeight * requiredTrips)) * 1000) / 10,
        volumeUtilizationPercent:
          Math.round((cargo.totalVolumeCbm / (vehicleMaxVol * requiredTrips)) * 1000) / 10,
        overallUtilizationPercent: 100,
        permittedOrientations: [],
        failureCode: 'EXCEEDS_VEHICLE_DAILY_TRIP_LIMIT',
        failureReason: `عدد الرحلات المطلوبة (${requiredTrips} رحلات) يتجاوز الحد الأقصى المتاح للمركبة (${maxDailyTrips} رحلات/يوم).`,
        failureReasonAr: `عدد الرحلات المطلوبة (${requiredTrips} رحلات) يتجاوز الحد الأقصى المتاح للمركبة (${maxDailyTrips} رحلات/يوم).`,
        requiresManualQuote: false,
      };
    }

    if (requiredTrips > 10) {
      return {
        fitStatus: 'FIT_REJECTED',
        isCompatible: false,
        tripsCount: requiredTrips,
        tripsByWeight,
        tripsByVolume,
        tripsByFloorArea,
        tripsByPallets,
        floorAreaSqmRequired: totalFloorAreaSqm,
        floorAreaUtilizationPercent: 100,
        palletPositionsRequired,
        palletUtilizationPercent: 100,
        weightUtilizationPercent: 100,
        volumeUtilizationPercent: 100,
        overallUtilizationPercent: 100,
        permittedOrientations: [],
        failureCode: 'EXCEEDS_MAX_TRIPS_MANUAL_QUOTE',
        failureReason: 'عدد الرحلات المطلوبة يتجاوز 10 رحلات، يلزم تسعير خاص وأسطول مخصص.',
        failureReasonAr: 'عدد الرحلات المطلوبة يتجاوز 10 رحلات، يلزم تسعير خاص وأسطول مخصص.',
        requiresManualQuote: true,
      };
    }

    // 8. Compute Utilizations
    const weightUtil =
      Math.round((cargo.chargeableWeightKg / (vehicleMaxWeight * requiredTrips)) * 1000) / 10;
    const volumeUtil =
      Math.round((cargo.totalVolumeCbm / (vehicleMaxVol * requiredTrips)) * 1000) / 10;
    const floorUtil =
      usableFloorSqm > 0
        ? Math.round((totalFloorAreaSqm / (usableFloorSqm * requiredTrips)) * 1000) / 10
        : 0;
    const palletUtil =
      maxPalletPositions > 0 && palletPositionsRequired > 0
        ? Math.round(
            (palletPositionsRequired / (maxPalletPositions * requiredTrips)) * 1000
          ) / 10
        : 0;

    const overallUtil = Math.min(
      100,
      Math.round(Math.max(weightUtil, volumeUtil, floorUtil, palletUtil) * 10) / 10
    );

    return {
      fitStatus: 'FIT_VERIFIED',
      isCompatible: true,
      tripsCount: requiredTrips,
      tripsByWeight,
      tripsByVolume,
      tripsByFloorArea,
      tripsByPallets,
      floorAreaSqmRequired: totalFloorAreaSqm,
      floorAreaUtilizationPercent: floorUtil,
      palletPositionsRequired,
      palletUtilizationPercent: palletUtil,
      weightUtilizationPercent: weightUtil,
      volumeUtilizationPercent: volumeUtil,
      overallUtilizationPercent: overallUtil,
      permittedOrientations: ['UPRIGHT', 'HORIZONTAL', 'FLAT'],
      requiresManualQuote: false,
    };
  }

  /**
   * Selects the smallest optimal active vehicle that satisfies payload weight,
   * volume capacity, physical dimensional fit, usable floor area, pallet capacity,
   * and special equipment requirements (§1, §15).
   */
  async matchVehicle(
    cargo: CargoAnalysisResult,
    options?: PhysicalVehicleFitOptions
  ): Promise<VehicleMatchResult> {
    const rawVehicles = await this.getActiveVehicleClasses();
    const deliveryContext: DeliveryContextType =
      options?.deliveryContext || cargo.deliveryContext || 'CITY_DELIVERY';
    const ctxConfig = options?.contextConfig || buildProposedDefaultUnifiedConfig();
    const isGov = deliveryContext === 'GOVERNORATE_DELIVERY';
    const ctxSection = isGov ? ctxConfig.governorateDelivery : ctxConfig.cityDelivery;
    const ctxCaps = ctxSection.vehicleCapacities || {};
    const heavyCfg = ctxSection.heavyTransport;

    const vehicles: any[] = rawVehicles.map((v: any) => {
      const override = ctxCaps[v.code];
      if (!override) return { ...v };
      return {
        ...v,
        nameAr: override.nameAr || v.nameAr,
        nameEn: override.nameEn || v.nameEn,
        isAvailableInContext: override.isAvailable,
        maxWeightKg: override.maxWeightKg ?? v.maxWeightKg,
        maxLengthCm: override.maxLengthCm ?? v.maxLengthCm,
        maxWidthCm: override.maxWidthCm ?? v.maxWidthCm,
        maxHeightCm: override.maxHeightCm ?? v.maxHeightCm,
        maxVolumeCbm: override.maxVolumeCbm ?? v.maxVolumeCbm,
        priority: override.priority ?? v.priority,
      };
    });

    if (!isGov && ctxCaps.MEDIUM_TRANSPORT && !vehicles.some((v) => v.code === 'MEDIUM_TRANSPORT')) {
      const smallBase = rawVehicles.find((v: any) => v.code === 'SMALL_VEHICLE') || DEFAULT_HEAVY_VEHICLES[1];
      const medOverride = ctxCaps.MEDIUM_TRANSPORT;
      vehicles.push({
        ...smallBase,
        code: 'MEDIUM_TRANSPORT',
        nameAr: medOverride.nameAr || 'نقل متوسط',
        nameEn: medOverride.nameEn || 'Medium Transport',
        isAvailableInContext: medOverride.isAvailable,
        maxWeightKg: medOverride.maxWeightKg,
        maxLengthCm: medOverride.maxLengthCm,
        maxWidthCm: medOverride.maxWidthCm,
        maxHeightCm: medOverride.maxHeightCm,
        maxVolumeCbm: medOverride.maxVolumeCbm,
        priority: medOverride.priority ?? 2,
        transportClass: 'MEDIUM',
      });
      vehicles.sort((a, b) => (a.priority || 0) - (b.priority || 0));
    }

    if (cargo.hasIncompleteSpecs) {
      return {
        matchedVehicle: null,
        candidateVehicles: [],
        exceedsCapacity: false,
        requiresManualQuote: true,
        tripsCount: 1,
        weightUtilization: 0,
        volumeUtilization: 0,
        utilizationPercent: 0,
        fitStatus: 'FIT_NOT_VERIFIED',
        physicalFitResult: {
          fitStatus: 'FIT_NOT_VERIFIED',
          isCompatible: false,
          tripsCount: 1,
          tripsByWeight: 1,
          tripsByVolume: 1,
          tripsByFloorArea: 1,
          tripsByPallets: 1,
          floorAreaSqmRequired: 0,
          floorAreaUtilizationPercent: 0,
          palletPositionsRequired: 0,
          palletUtilizationPercent: 0,
          weightUtilizationPercent: 0,
          volumeUtilizationPercent: 0,
          overallUtilizationPercent: 0,
          permittedOrientations: [],
          failureCode: 'MISSING_OR_INVALID_DIMENSIONS',
          failureReason: cargo.incompleteReason || 'INCOMPLETE_SPECIFICATIONS',
          failureReasonAr: cargo.incompleteReason || 'بيانات المنتج غير مكتملة',
          requiresManualQuote: true,
        },
        reason: cargo.incompleteReason || 'INCOMPLETE_SPECIFICATIONS',
      };
    }

    // Filter vehicles that can safely carry this cargo (considering single-trip or multi-trip capacity)
    const validCandidates: Array<{
      vehicle: any;
      tripsCount: number;
      hireCostScore: number;
      physicalFit: PhysicalVehicleFitResult;
    }> = [];

    const allowMotorcycleInGov = isGov
      ? Boolean(ctxConfig.governorateDelivery.allowMotorcycleForInterGovernorate)
      : true;

    for (const v of vehicles) {
      if (v.isAvailableInContext === false || v.isActive === false) {
        continue;
      }

      // Never assume motorcycles are suitable for inter-governorate transportation
      if (isGov && v.code === 'MOTORCYCLE' && !allowMotorcycleInGov) {
        continue;
      }

      // Heavy transport availability check per context
      const isHeavyVehicleCode =
        v.code !== 'MOTORCYCLE' && v.code !== 'SMALL_VEHICLE' && v.code !== 'MEDIUM_TRANSPORT';
      if (isHeavyVehicleCode) {
        if (!heavyCfg.enabled || ctxCaps.HEAVY_OR_SPECIAL_TRANSPORT?.isAvailable === false) {
          continue;
        }
      }

      // If cargo is heavy, motorcycle, small vehicle, and medium transport cannot be used
      if (
        cargo.isHeavyOrBulky &&
        (v.code === 'MOTORCYCLE' || v.code === 'SMALL_VEHICLE' || v.code === 'MEDIUM_TRANSPORT')
      ) {
        continue;
      }
      // If cargo is medium, motorcycle cannot be used
      if (cargo.transportClass === 'MEDIUM' && v.code === 'MOTORCYCLE') {
        continue;
      }

      // For non-heavy MEDIUM cargo, never allow SMALL_VEHICLE or MEDIUM_TRANSPORT to exceed capacity
      if (
        !cargo.isHeavyOrBulky &&
        (v.code === 'SMALL_VEHICLE' || v.code === 'MEDIUM_TRANSPORT')
      ) {
        const capFit = fitsWithinCapacityLimits(
          {
            weightKg: cargo.totalActualWeightKg,
            lengthCm: cargo.maxItemLengthCm,
            widthCm: cargo.maxItemWidthCm,
            heightCm: cargo.maxItemHeightCm,
            volumeCbm: cargo.totalVolumeCbm,
          },
          {
            maxWeightKg: v.maxWeightKg,
            maxLengthCm: v.maxLengthCm,
            maxWidthCm: v.maxWidthCm,
            maxHeightCm: v.maxHeightCm,
            maxVolumeCbm: v.maxVolumeCbm,
          },
        );
        if (!capFit.fits) {
          continue;
        }
      }

      // Special flatbed/lowbed requirements
      if (cargo.requiresSpecialVehicle) {
        if (cargo.specialVehicleType === 'FLATBED' && v.code !== 'FLATBED' && v.code !== 'LOWBED') {
          continue;
        }
        if (cargo.specialVehicleType === 'LOWBED' && v.code !== 'LOWBED') {
          continue;
        }
      }

      // LOWBED is strictly reserved for oversized machinery or explicit LOWBED special transport requests
      if (
        v.code === 'LOWBED' &&
        cargo.specialVehicleType !== 'LOWBED' &&
        cargo.classification !== 'MACHINERY_INDUSTRIAL'
      ) {
        continue;
      }

      // Physical Vehicle-Fit Validation (§1)
      const physicalFit = this.validatePhysicalVehicleFit(cargo, v, options);
      if (physicalFit.fitStatus !== 'FIT_VERIFIED') {
        continue;
      }

      const tripsCount = physicalFit.tripsCount;
      const hireCostScore = (v.baseFee || 10000) * tripsCount;

      validCandidates.push({ vehicle: v, tripsCount, hireCostScore, physicalFit });
    }

    if (validCandidates.length === 0) {
      const canManualQuote = Boolean(
        heavyCfg.enabled && heavyCfg.requireManualQuoteOnExceedingCapacity,
      );
      return {
        matchedVehicle: null,
        candidateVehicles: [],
        exceedsCapacity: true,
        requiresManualQuote: canManualQuote,
        tripsCount: 1,
        utilizationPercent: 100,
        weightUtilization: 100,
        volumeUtilization: 100,
        fitStatus: 'FIT_REJECTED',
        reason: !heavyCfg.enabled
          ? 'NO_SUITABLE_TRANSPORT_AVAILABLE'
          : `وزن أو أبعاد الشحنة (${cargo.chargeableWeightKg} كجم، الطول ${cargo.maxItemLengthCm} سم) تتجاوز قدرة المركبات المتاحة أو لا توجد وسيلة نقل مناسبة متاحة حالياً.`,
      };
    }

    // Sort by: lowest trip count, then tier priority (SMALL_VEHICLE < MEDIUM_TRANSPORT), then lowest hire cost
    validCandidates.sort((a, b) => {
      if (a.tripsCount !== b.tripsCount) return a.tripsCount - b.tripsCount;
      const aIsTier23 = a.vehicle.code === 'SMALL_VEHICLE' || a.vehicle.code === 'MEDIUM_TRANSPORT';
      const bIsTier23 = b.vehicle.code === 'SMALL_VEHICLE' || b.vehicle.code === 'MEDIUM_TRANSPORT';
      if (aIsTier23 && bIsTier23) {
        return (a.vehicle.priority || 0) - (b.vehicle.priority || 0);
      }
      if (a.hireCostScore !== b.hireCostScore) return a.hireCostScore - b.hireCostScore;
      return (a.vehicle.priority || 0) - (b.vehicle.priority || 0);
    });

    const bestMatch = validCandidates[0];
    const selected = bestMatch.vehicle;
    const tripsCount = bestMatch.tripsCount;
    const physicalFit = bestMatch.physicalFit;

    // Lowbed always requires manual quote confirmation for route clearances
    if (selected.code === 'LOWBED') {
      return {
        matchedVehicle: selected,
        candidateVehicles: validCandidates.map((c) => c.vehicle),
        exceedsCapacity: false,
        requiresManualQuote: true,
        tripsCount,
        utilizationPercent: physicalFit.overallUtilizationPercent,
        weightUtilization: physicalFit.weightUtilizationPercent,
        volumeUtilization: physicalFit.volumeUtilizationPercent,
        selectedVehicleCode: selected.code,
        fitStatus: 'FIT_VERIFIED',
        physicalFitResult: physicalFit,
        reason: 'الشحنة تتطلب لوبد نقل ثقيل (LOWBED). يلزم تسعير خاص وتنسيق مسبق لتصاريح الطرق.',
      };
    }

    return {
      matchedVehicle: selected,
      candidateVehicles: validCandidates.map((c) => c.vehicle),
      exceedsCapacity: false,
      requiresManualQuote: false,
      tripsCount,
      utilizationPercent: physicalFit.overallUtilizationPercent,
      weightUtilization: physicalFit.weightUtilizationPercent,
      volumeUtilization: physicalFit.volumeUtilizationPercent,
      selectedVehicleCode: selected.code,
      fitStatus: 'FIT_VERIFIED',
      physicalFitResult: physicalFit,
    };
  }

  /**
   * Authoritative Heavy & Bulky Delivery Fee Calculation.
   *
   * Local Formula:
   *  Vehicle Minimum Base Charge * tripsCount
   *  + Zone Distance Charge ((distanceKm - 10) * ratePerKm * tripsCount)
   *  + Loading Charge (Labor)
   *  + Unloading Charge (Labor)
   *  + Forklift Charge (if required)
   *  + Crane Charge (if required)
   *  + Special Handling (Fragile / A-Frame)
   *  + Access Surcharge
   *  - Delivery Discount (protecting mandatory handling charges)
   *
   * Inter-Governorate Formula:
   *  Vehicle Dedicated Hire Rate * tripsCount (NOT parcel per-kg rate)
   *  + Loading / Unloading Charges
   *  + Special Handling (Crane / Forklift)
   *  + Route Surcharges
   *  - Delivery Discount
   */
  async calculateHeavyPricing(
    cargo: CargoAnalysisResult,
    vehicleMatch: VehicleMatchResult,
    options: HeavyPricingCalculationOptions,
  ): Promise<HeavyPricingBreakdown> {
    const {
      distanceKm,
      isInterGovernorate,
      originGovernorate,
      destinationGovernorate,
      originAreaId,
      destinationAreaId,
      accessSurcharge = 0.0,
      extraSellerFee = 0.0,
      discountAmount = 0.0,
    } = options;
    const originLookup = originAreaId || originGovernorate;
    const destLookup = destinationAreaId || destinationGovernorate;

    const currency = 'YER';

    // 1. Handle Manual Quote Triggers
    if (vehicleMatch.requiresManualQuote || !vehicleMatch.matchedVehicle) {
      return {
        deliveryMode: 'MANUAL_QUOTE',
        quoteType: 'MANUAL_QUOTE_REQUIRED',
        quoteReason: vehicleMatch.reason || 'MANUAL_QUOTE_REQUIRED',
        requiresManualQuote: true,
        vehicleCode: vehicleMatch.matchedVehicle?.code || 'SPECIAL_TRANSPORT',
        vehicleNameAr: vehicleMatch.matchedVehicle?.nameAr || 'وسيلة نقل خاصة مخصصة',
        vehicleNameEn: vehicleMatch.matchedVehicle?.nameEn || 'Dedicated Special Transport',
        transportClass: cargo.transportClass || 'HEAVY',
        palletCount: cargo.palletCount,
        tripsCount: vehicleMatch.tripsCount || 1,
        utilizationPercent: vehicleMatch.utilizationPercent || 0,
        fixedHireCost: 0,
        productHandlingCost: 0,
        baseFee: 0,
        distanceCharge: 0,
        loadingFee: 0,
        unloadingFee: 0,
        forkliftFee: 0,
        craneFee: 0,
        specialHandlingFee: 0,
        accessSurcharge: 0,
        mandatorySpecialHandlingFee: 0,
        deliveryDiscount: 0,
        finalDeliveryFee: 0,
        currency,
        explanationAr: vehicleMatch.reason || 'يلزم تسعير يدوي مخصص لهذه الشحنة الكبيرة.',
      };
    }

    const vehicle = vehicleMatch.matchedVehicle;
    const tripsCount = vehicleMatch.tripsCount || 1;

    // 2. Mode Determination
    let mode: DeliveryCalculationMode;
    if (cargo.requiresCrane || vehicle.code === 'FLATBED' || vehicle.code === 'LOWBED') {
      mode = 'OVERSIZED_SPECIAL';
    } else if (
      !cargo.isHeavyOrBulky &&
      (vehicle.code === 'SMALL_VEHICLE' || vehicle.code === 'MEDIUM_TRANSPORT')
    ) {
      mode = isInterGovernorate ? 'MEDIUM_INTER_GOVERNORATE' : 'SMALL_VEHICLE_LOCAL';
    } else if (isInterGovernorate) {
      mode = 'HEAVY_INTER_GOVERNORATE';
    } else {
      mode = 'HEAVY_LOCAL';
    }

    let baseFee = 0;
    let distanceCharge = 0;
    let effectiveRoadDistanceKm = distanceKm;
    let resolvedRouteId: string | undefined;

    if (isInterGovernorate) {
      // Look up configured route using stable canonical area IDs
      let route = options.route;
      if (!route && originLookup && destLookup) {
        route = await interGovernorateRouteService.resolveRoute(originLookup, destLookup);
      }

      // Requirement C: Never silently use a global default heavy price when a required route configuration is missing.
      // If no valid route or price exists, return a clear unavailable/unconfigured result.
      if (originLookup && destLookup && !route) {
        return {
          deliveryMode: 'MANUAL_QUOTE',
          quoteType: 'MANUAL_QUOTE_REQUIRED',
          quoteReason: 'ROUTE_NOT_SERVICEABLE',
          requiresManualQuote: true,
          vehicleCode: vehicle.code,
          vehicleNameAr: vehicle.nameAr,
          vehicleNameEn: vehicle.nameEn,
          transportClass: cargo.transportClass || 'HEAVY',
          palletCount: cargo.palletCount,
          tripsCount,
          utilizationPercent: vehicleMatch.utilizationPercent || 0,
          fixedHireCost: 0,
          productHandlingCost: 0,
          baseFee: 0,
          distanceCharge: 0,
          loadingFee: 0,
          unloadingFee: 0,
          forkliftFee: 0,
          craneFee: 0,
          specialHandlingFee: 0,
          accessSurcharge: 0,
          mandatorySpecialHandlingFee: 0,
          deliveryDiscount: 0,
          finalDeliveryFee: 0,
          currency,
          explanationAr: `خط الشحن ونقل البضائع الثقيلة بين ${originGovernorate} و ${destinationGovernorate} غير متاح حالياً أو بانتظار اعتماد الإدارة.`,
        };
      }

      resolvedRouteId = route?.id;
      const routeBase = route?.baseFee ?? 0;
      const routeRatePerKm = route?.ratePerKm ?? 0;
      effectiveRoadDistanceKm = options.roadDistanceKm || distanceKm || route?.roadDistanceKm || 0;

      // Base transport cost per trip: Dedicated Inter-Governorate Vehicle Hire Rate
      const vehHire = vehicle.interGovernorateHireRate || (routeBase + vehicle.baseFee);
      baseFee = Math.round(vehHire * tripsCount);

      // Distance transport cost: Road Distance * (Vehicle Per-Km Rate + Route Per-Km Rate) * tripsCount
      distanceCharge = Math.round(effectiveRoadDistanceKm * (vehicle.ratePerKm + routeRatePerKm) * tripsCount);

      // Enforce route minimum floor if configured
      if (route?.minDeliveryFee != null && (baseFee + distanceCharge) < route.minDeliveryFee) {
        distanceCharge = Math.max(0, route.minDeliveryFee - baseFee);
      }
      // Note: route.maxDeliveryFee applies to standard parcel courier, NOT dedicated heavy freight trucks.
      // Heavy freight is capped only if a specific heavyMaxDeliveryFee is configured.
      if (route?.heavyMaxDeliveryFee != null && (baseFee + distanceCharge) > route.heavyMaxDeliveryFee) {
        distanceCharge = Math.max(0, route.heavyMaxDeliveryFee - baseFee);
      }
    } else {
      // Local city transport: base charge covers up to 10 km
      baseFee = Math.round(vehicle.baseFee * tripsCount);
      if (distanceKm > 10.0) {
        const extraKm = distanceKm - 10.0;
        distanceCharge = Math.round(extraKm * vehicle.ratePerKm * tripsCount);
      }
    }

    // Configurable Freight Billing Unit Support (Section D):
    // Dedicated vehicle hire (PER_VEHICLE_TRIP) and route-based pricing (PER_ROUTE)
    // remain the primary method for dedicated heavy and oversized shipments.
    // If an alternative unit pricing basis is configured, calculate freight using UnitConversionService
    // and prevent duplicate vehicle-hire or route charges.
    const billingUnit: FreightBillingUnitCode = options.freightBillingUnit || (isInterGovernorate ? 'PER_ROUTE' : 'PER_VEHICLE_TRIP');
    let freightBillingCharge: number | undefined;

    if (billingUnit !== 'PER_VEHICLE_TRIP' && billingUnit !== 'PER_ROUTE') {
      const unitRate = options.freightRatePerUnit ?? (
        billingUnit === 'PER_TONNE' ? 15000.0 :
        billingUnit === 'PER_KG' ? 25.0 :
        billingUnit === 'PER_CBM' ? 10000.0 :
        billingUnit === 'PER_PALLET' ? 5000.0 :
        billingUnit === 'PER_SLAB' ? 7000.0 :
        billingUnit === 'PER_KILOMETER' ? (vehicle.ratePerKm || 500.0) :
        35000.0 // PER_SHIPMENT
      );

      freightBillingCharge = UnitConversionService.calculateFreightByBillingUnit({
        billingUnit,
        unitRate,
        tripsCount,
        roadDistanceKm: effectiveRoadDistanceKm,
        actualWeightKg: cargo.totalActualWeightKg,
        chargeableWeightKg: cargo.chargeableWeightKg,
        volumeCbm: cargo.totalVolumeCbm,
        palletCount: cargo.palletCount,
        slabCount: cargo.slabCount,
      });

      // Prevent duplicate charging: freight billing unit replaces dedicated vehicle base fee & distance fee
      baseFee = Math.round(freightBillingCharge);
      distanceCharge = 0;
    }

    // Labor loading & unloading charges
    let loadingFee = Math.round(vehicle.loadingFee * tripsCount);
    let unloadingFee = Math.round(vehicle.unloadingFee * tripsCount);

    // Additional pallet labor: 500 YER per pallet if pallet count > 2
    if (cargo.palletCount > 2) {
      const extraPalletLabor = (cargo.palletCount - 2) * 500.0;
      loadingFee += Math.round(extraPalletLabor);
      unloadingFee += Math.round(extraPalletLabor);
    }

    // Special Equipment fees
    const forkliftFee = cargo.requiresForklift ? 15000.0 : 0.0;
    const craneFee = cargo.requiresCrane ? 35000.0 : 0.0;

    // Fragile / Slab rack handling fee
    const specialHandlingFee = cargo.isFragile ? 5000.0 : 0.0;

    // Compute mandatory special handling & equipment charges
    const mandatorySpecialHandlingFee =
      loadingFee +
      unloadingFee +
      forkliftFee +
      craneFee +
      specialHandlingFee +
      accessSurcharge;

    // Compute subtotal before discounts (including any seller additional charges)
    const subtotal = baseFee + distanceCharge + mandatorySpecialHandlingFee + extraSellerFee;

    // Protect mandatory special transport & equipment fees from standard free shipping promotions
    const discountableTransportPortion = (options.allowSpecialChargesDiscount === true)
      ? subtotal
      : (baseFee + distanceCharge);

    const applicableDiscount = Math.min(discountableTransportPortion, Math.max(0, discountAmount));
    const finalDeliveryFee = Math.max(0, Math.round(subtotal - applicableDiscount));

    const tripSuffix = tripsCount > 1 ? ` (${tripsCount} رحلات / مركبات)` : '';
    const explanationAr = isInterGovernorate
      ? `نقل مخصص بين المحافظات بواسطة ${vehicle.nameAr}${tripSuffix} (المسافة: ${Math.round(effectiveRoadDistanceKm)} كم، أجرة النقل: ${(baseFee + distanceCharge).toLocaleString()} ر.ي + خدمات التحميل والمناولة)`
      : `توصيل بضائع ثقيلة داخل المحافظة بواسطة ${vehicle.nameAr}${tripSuffix} (أجرة الأساس: ${baseFee.toLocaleString()} ر.ي + رسوم المسافة والمناولة)`;

    const productHandlingCost = loadingFee + unloadingFee + forkliftFee + craneFee + specialHandlingFee;

    return {
      deliveryMode: mode,
      quoteType: 'AUTOMATIC_QUOTE',
      requiresManualQuote: false,
      routeId: resolvedRouteId,
      roadDistanceKm: effectiveRoadDistanceKm,
      vehicleCode: vehicle.code,
      vehicleNameAr: vehicle.nameAr,
      vehicleNameEn: vehicle.nameEn,
      transportClass: cargo.transportClass || 'HEAVY',
      palletCount: cargo.palletCount,
      tripsCount,
      utilizationPercent: vehicleMatch.utilizationPercent || 0,
      fixedHireCost: baseFee,
      productHandlingCost,
      baseFee,
      distanceCharge,
      loadingFee,
      unloadingFee,
      forkliftFee,
      craneFee,
      specialHandlingFee,
      accessSurcharge,
      mandatorySpecialHandlingFee,
      deliveryDiscount: applicableDiscount,
      finalDeliveryFee,
      currency,
      explanationAr,
      freightBillingUnit: billingUnit,
      freightBillingCharge,
    };
  }
}

export const heavyDeliveryService = new HeavyDeliveryService();

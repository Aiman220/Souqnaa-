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
import { interGovernorateRouteService } from './inter-governorate-route.service';
import {
  UnitConversionService,
  type ProductPackagingSpec,
  type ProductSellingUnitCode,
  type FreightBillingUnitCode,
} from '../units/unit-conversion.service';

export type DeliveryCalculationMode =
  | 'STANDARD_PARCEL'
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
  sellingUnit?: string | null; // PIECE, BOX, SQM, SLAB, TON, SET
  unitDimensionsJson?: string | null;
  palletCount?: number | null;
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
  // Configurable attributes (§14 - §16)
  transportClass?: TransportClass;
  stackingRestricted?: boolean | null;
  doNotStack?: boolean | null;
  isHazardous?: boolean | null;
  sellerRequiresVehicle?: string | null;
  sellerHeavyDeliveryRequirement?: boolean | null;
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
 * Product Transport Classifier (§14).
 * Classifies a product into NORMAL, MEDIUM, or HEAVY using physical attributes.
 */
export function classifyProductTransport(item: HeavyProductShippingInput): {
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

  const lengthCm = item.lengthCm || item.packageLengthCm || 0;
  const widthCm = item.widthCm || item.packageWidthCm || 0;
  const heightCm = item.heightCm || item.packageHeightCm || 0;
  const maxDim = Math.max(lengthCm, widthCm, heightCm);

  const qty = Math.max(1, item.quantity || 1);
  const singleWeight = item.weightKg || item.packageWeightKg || 0;
  const totalWeight = singleWeight * qty;

  let volumeCbm = 0;
  if (lengthCm > 0 && widthCm > 0 && heightCm > 0) {
    volumeCbm = ((lengthCm * widthCm * heightCm) / 1_000_000) * qty;
  }

  const isHeavy =
    Boolean(item.requiresSpecialVehicle) ||
    Boolean(item.requiresCrane) ||
    Boolean(item.requiresForklift) ||
    Boolean(item.isOversized) ||
    (item.palletCount != null && item.palletCount > 0) ||
    ['PALLET', 'SLAB_RACK_A_FRAME', 'WOODEN_CRATE'].includes(item.packagingType || '') ||
    ['SLAB', 'METRIC_TON'].includes(item.sellingUnit || '') ||
    totalWeight > 50.0 ||
    singleWeight > 50.0 ||
    volumeCbm > 0.8 ||
    maxDim > 140.0;

  if (isHeavy) {
    return {
      transportClass: 'HEAVY',
      reason: totalWeight > 50 ? 'EXCEEDS_50KG_WEIGHT' : (volumeCbm > 0.8 ? 'EXCEEDS_0.8CBM_VOLUME' : 'EQUIPMENT_OR_DIMENSION_LIMIT'),
      calculatedWeightKg: totalWeight,
      calculatedVolumeCbm: volumeCbm,
      maxDimensionCm: maxDim,
    };
  }

  const isMedium =
    totalWeight > 15.0 ||
    volumeCbm > 0.04 ||
    maxDim > 50.0 ||
    Boolean(item.isFragile) ||
    Boolean(item.stackingRestricted) ||
    Boolean(item.doNotStack) ||
    item.sellerRequiresVehicle === 'SMALL_VEHICLE' ||
    (item.packagingType === 'BOX' && totalWeight > 15.0);

  if (isMedium) {
    return {
      transportClass: 'MEDIUM',
      reason: totalWeight > 15 ? 'WEIGHT_15_TO_50KG' : (volumeCbm > 0.04 ? 'VOLUME_0.04_TO_0.8CBM' : 'FRAGILE_OR_DIMENSION_50_TO_140CM'),
      calculatedWeightKg: totalWeight,
      calculatedVolumeCbm: volumeCbm,
      maxDimensionCm: maxDim,
    };
  }

  return {
    transportClass: 'NORMAL',
    reason: 'FITS_MOTORCYCLE_SPEC',
    calculatedWeightKg: totalWeight,
    calculatedVolumeCbm: volumeCbm,
    maxDimensionCm: maxDim,
  };
}

let _cachedVehicles: any[] | null = null;
let _cachedVehiclesExpiresAt = 0;
const VEHICLE_CACHE_TTL_MS = 60 * 1000;

export class HeavyDeliveryService {
  /**
   * Load active heavy vehicle classes from DB with in-memory caching
   * and fallback to predefined classes if database table is unseeded.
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
        // If DB table is seeded with legacy vehicles without MOTORCYCLE or SMALL_VEHICLE, merge default missing classes
        const existingCodes = new Set(vehicles.map((v: any) => v.code));
        const merged: any[] = [...vehicles];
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
  evaluateItemEligibility(item: HeavyProductShippingInput): ItemDeliveryEligibility {
    // 1. Digital products are strictly non-physical
    if (item.isDigital) {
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
    let lengthCm = item.lengthCm || item.packageLengthCm || 0;
    let widthCm = item.widthCm || item.packageWidthCm || 0;
    let heightCm = item.heightCm || item.packageHeightCm || 0;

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
    if (normalizedUnit === 'SLAB' || item.packagingType === 'SLAB_RACK_A_FRAME' || isMarbleItem) {
      const marbleResult = UnitConversionService.calculateMarblePackaging({
        requestedQuantity: qty,
        sellingUnit: normalizedUnit,
        spec: meta,
        verifiedSlabWeightKg: item.weightKg && item.weightKg > 0 ? item.weightKg : undefined,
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
    } else if (normalizedUnit === 'SQM' || normalizedUnit === 'BOX' || isTileItem || normalizedUnit === 'PALLET') {
      const tileResult = UnitConversionService.calculateTilePackaging({
        requestedQuantity: qty,
        sellingUnit: normalizedUnit,
        spec: meta,
        defaultSqmPerBox: meta.sqmPerBox ?? 1.44,
        defaultBoxWeightKg: (meta as any).boxWeightKg || meta.grossWeightKg || item.packageWeightKg || item.weightKg || 25.0,
      });

      calculatedWeightKg = tileResult.grossWeightKg;
      calculatedVolumeCbm = tileResult.volumeCbm;
      palletCount = Math.max(palletCount, tileResult.palletCount);
      if (palletCount > 0 && tileResult.totalBoxes >= (meta.boxesPerPallet || 10)) {
        lengthCm = Math.max(lengthCm, 120);
        widthCm = Math.max(widthCm, 80);
        heightCm = Math.max(heightCm, 100);
      } else {
        lengthCm = Math.max(lengthCm, 60);
        widthCm = Math.max(widthCm, 60);
        heightCm = Math.max(heightCm, Math.min(100, Math.ceil(tileResult.totalBoxes) * 8));
      }
      if (tileResult.requiresForklift) {
        requiresForklift = true;
      }
      isFragile = true;
    } else if (isMachineryItem || normalizedUnit === 'METRIC_TON') {
      const hasSpecificWeight = item.weightKg != null && item.weightKg > 0;
      const hasSpecificDims = lengthCm > 0 || widthCm > 0 || heightCm > 0;
      if (!hasSpecificWeight && !hasSpecificDims && normalizedUnit !== 'METRIC_TON') {
        calculatedWeightKg = 0;
        calculatedVolumeCbm = 0;
      } else {
        const unitWeight = hasSpecificWeight
          ? item.weightKg!
          : (normalizedUnit === 'METRIC_TON' ? 1000.0 : 500.0);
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
        if (machineryResult.requiresCrane) requiresCrane = true;
        if (machineryResult.requiresFlatbedOrLowbed) {
          requiresSpecialVehicle = true;
          specialVehicleType = machineryResult.totalWeightKg >= 30000 ? 'LOWBED' : 'FLATBED';
        }
      }
    } else if (isFabricItem || normalizedUnit === 'LINEAR_METER' || normalizedUnit === 'ROLL') {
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
      const singleWeight = item.weightKg || item.packageWeightKg || 0;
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
    const hasHeavyIndicators =
      Boolean(item.requiresSpecialVehicle) ||
      Boolean(item.requiresCrane) ||
      Boolean(item.requiresForklift) ||
      Boolean(item.isOversized) ||
      (palletCount > 0) ||
      ['PALLET', 'SLAB_RACK_A_FRAME', 'WOODEN_CRATE'].includes(item.packagingType || '') ||
      Boolean(item.loadingRequirements) ||
      Boolean(item.unloadingRequirements) ||
      ['METRIC_TON', 'SLAB'].includes(normalizedUnit) ||
      catSlug.includes('machin') || catSlug.includes('industrial') ||
      catAr.includes('معدات') || catAr.includes('ماكينات') ||
      prodName.includes('ماكينة') || prodName.includes('معدة صناعية') ||
      prodName.includes('مخرطة');

    const hasMissingPhysicalSpecs =
      calculatedWeightKg === 0 && (lengthCm === 0 || widthCm === 0 || heightCm === 0);

    if (hasHeavyIndicators && hasMissingPhysicalSpecs) {
      return {
        deliveryClass: 'REQUIRES_SELLER_CONFIRMATION',
        transportClass: 'HEAVY',
        isHeavy: true,
        isDigital: false,
        requiresSellerConfirmation: true,
        incompleteReason: `مواصفات الشحن الفيزيائية (الوزن والأبعاد) غير مكتملة للمنتج "${item.name || 'المنتج'}". يلزم تأكيد وسيلة النقل والتسعير مع البائع قبل إتمام الطلب.`,
        quoteReason: 'MISSING_TRANSPORT_ATTRIBUTES',
        calculatedWeightKg: 0,
        calculatedVolumeCbm: 0,
        palletCount: 0,
        slabCount: 0,
        sellingUnit: normalizedUnit,
        dimensions: { lengthCm: 0, widthCm: 0, heightCm: 0 },
        requiresForklift: Boolean(item.requiresForklift),
        requiresCrane: Boolean(item.requiresCrane),
        requiresSpecialVehicle: Boolean(item.requiresSpecialVehicle),
        specialVehicleType: item.specialVehicleType || undefined,
        cargoClassification: 'GENERAL_BULKY',
        cargoDescriptionAr: `بضاعة تتطلب مواصفات نقل إضافية (${item.name || ''})`,
        isHazardous: Boolean(item.isHazardous),
        stackingRestricted: Boolean(item.stackingRestricted || item.doNotStack),
      };
    }

    // 4. Determine Heavy Freight vs Standard Parcel dynamically
    const volumetricWeightKg = (calculatedVolumeCbm * 1_000_000) / 5000;
    const chargeableWeightKg = Math.max(calculatedWeightKg, volumetricWeightKg);

    const maxDimensionCm = Math.max(lengthCm, widthCm, heightCm);
    const girthCm = lengthCm + 2 * (widthCm + heightCm);
    const singlePieceWeight = (item.weightKg || item.packageWeightKg || (qty > 0 ? calculatedWeightKg / qty : 0));

    // Dynamic threshold: An item is only heavy if it physically exceeds small vehicle handling (Section 14-17)
    const isHeavyFreight =
      requiresSpecialVehicle ||
      requiresCrane ||
      requiresForklift ||
      isOversized ||
      palletCount > 0 ||
      item.packagingType === 'SLAB_RACK_A_FRAME' ||
      singlePieceWeight > 50.0 ||   // Small vehicle handling upper limit is 50 kg per item
      calculatedWeightKg > 50.0 ||   // Combined weight limit for medium transport class is 50 kg
      maxDimensionCm > 140.0 ||      // Small vehicle single item maximum dimension is 140 cm
      calculatedVolumeCbm > 0.8;     // Small vehicle cargo volume upper limit is 0.8 m³

    if (!isHeavyFreight) {
      const isMedium =
        calculatedWeightKg > 15.0 ||
        calculatedVolumeCbm > 0.04 ||
        maxDimensionCm > 50.0 ||
        isFragile ||
        Boolean(item.stackingRestricted) ||
        Boolean(item.doNotStack) ||
        item.sellerRequiresVehicle === 'SMALL_VEHICLE';

      const transportClass: TransportClass = isMedium ? 'MEDIUM' : 'NORMAL';
      const descAr = isMedium
        ? `بضائع متوسطة (${Math.round(calculatedWeightKg * 10) / 10} كجم) - مركبة صغيرة`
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
    };
  }

  /**
   * Partitions items into compatible sub-shipments (§14, §16D, §17C):
   *  - digitalItems (0 delivery fee)
   *  - normalItems (motorcycle compatible)
   *  - mediumItems (small vehicle / van)
   *  - heavyItems (heavy freight transport)
   *  - standardItems (normal + medium union)
   *  - unconfirmedItems (missing specs)
   *  - canConsolidate: evaluates whether items can safely share a single vehicle
   */
  partitionShipment(items: HeavyProductShippingInput[]): ShipmentPartitionResult {
    const digitalItems: HeavyProductShippingInput[] = [];
    const normalItems: HeavyProductShippingInput[] = [];
    const mediumItems: HeavyProductShippingInput[] = [];
    const standardItems: HeavyProductShippingInput[] = [];
    const heavyItems: HeavyProductShippingInput[] = [];
    const unconfirmedItems: HeavyProductShippingInput[] = [];

    for (const item of items) {
      if (item.isDigital) {
        digitalItems.push(item);
        continue;
      }

      const eligibility = this.evaluateItemEligibility(item);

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
  analyzeShipmentCargo(items: HeavyProductShippingInput[]): CargoAnalysisResult {
    const physicalItems = items.filter((it) => !it.isDigital);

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

    for (const item of physicalItems) {
      const eligibility = this.evaluateItemEligibility(item);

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

    // Heavy classification check:
    const isHeavyOrBulky =
      hasAnyHeavyItem ||
      totalWeight > 50.0 ||
      totalVolumeCbm > 0.80 ||
      totalPalletCount > 0 ||
      maxLength > 140 ||
      requiresForklift ||
      requiresCrane ||
      requiresSpecialVehicle;

    const transportClass: TransportClass = isHeavyOrBulky
      ? 'HEAVY'
      : (hasAnyMediumItem || chargeableWeightKg > 15.0 || totalVolumeCbm > 0.04 || maxLength > 50.0 || isFragile ? 'MEDIUM' : 'NORMAL');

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
      totalVolumeCbm: Math.round(totalVolumeCbm * 100) / 100,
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
    };
  }

  /**
   * Selects the smallest optimal active vehicle that satisfies payload weight,
   * volume capacity, cargo dimensions, and special equipment requirements.
   */
  async matchVehicle(cargo: CargoAnalysisResult): Promise<VehicleMatchResult> {
    const vehicles = await this.getActiveVehicleClasses();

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
        reason: cargo.incompleteReason || 'INCOMPLETE_SPECIFICATIONS',
      };
    }

    // Filter vehicles that can safely carry this cargo (considering single-trip or multi-trip capacity)
    const validCandidates: Array<{ vehicle: any; tripsCount: number; hireCostScore: number }> = [];

    for (const v of vehicles) {
      // If cargo is heavy, motorcycle and small vehicle cannot be used
      if (cargo.isHeavyOrBulky && (v.code === 'MOTORCYCLE' || v.code === 'SMALL_VEHICLE')) {
        continue;
      }
      // If cargo is medium, motorcycle cannot be used
      if (cargo.transportClass === 'MEDIUM' && v.code === 'MOTORCYCLE') {
        continue;
      }

      // 1. Dimensional limits check for single item physical fit
      if (cargo.maxItemLengthCm > v.maxLengthCm) continue;
      if (cargo.maxItemWidthCm > v.maxWidthCm) continue;
      if (cargo.maxItemHeightCm > v.maxHeightCm) continue;

      // 2. Special flatbed/lowbed requirements
      if (cargo.requiresSpecialVehicle) {
        if (cargo.specialVehicleType === 'FLATBED' && v.code !== 'FLATBED' && v.code !== 'LOWBED') {
          continue;
        }
        if (cargo.specialVehicleType === 'LOWBED' && v.code !== 'LOWBED') {
          continue;
        }
      }

      // LOWBED is strictly reserved for oversized machinery or explicit LOWBED special transport requests
      if (v.code === 'LOWBED' && cargo.specialVehicleType !== 'LOWBED' && cargo.classification !== 'MACHINERY_INDUSTRIAL') {
        continue;
      }

      // 3. Calculate trips required based on weight payload and volume capacity
      const tripsByWeight = Math.ceil(cargo.chargeableWeightKg / v.maxWeightKg);
      const tripsByVolume = Math.ceil(cargo.totalVolumeCbm / v.maxVolumeCbm);
      const tripsCount = Math.max(1, tripsByWeight, tripsByVolume);

      // Excessive trip count check (more than 10 trips requires manual quote / dedicated fleet dispatch)
      if (tripsCount > 10) continue;

      // Score by total vehicle hire cost to pick the most economical vehicle
      const hireCostScore = (v.baseFee || 10000) * tripsCount;

      validCandidates.push({ vehicle: v, tripsCount, hireCostScore });
    }

    if (validCandidates.length === 0) {
      return {
        matchedVehicle: null,
        candidateVehicles: [],
        exceedsCapacity: true,
        requiresManualQuote: true,
        tripsCount: 1,
        utilizationPercent: 100,
        weightUtilization: 100,
        volumeUtilization: 100,
        reason: `وزن أو أبعاد الشحنة (${cargo.chargeableWeightKg} كجم، الطول ${cargo.maxItemLengthCm} سم) تتجاوز قدرة المركبات المتاحة أو تتطلب شحن أسطول كبير. يلزم تسعير يدوي خاص (MANUAL_QUOTE).`,
      };
    }

    // Sort by: lowest trip count, then lowest hire cost, then vehicle priority
    validCandidates.sort((a, b) => {
      if (a.tripsCount !== b.tripsCount) return a.tripsCount - b.tripsCount;
      if (a.hireCostScore !== b.hireCostScore) return a.hireCostScore - b.hireCostScore;
      return (a.vehicle.priority || 0) - (b.vehicle.priority || 0);
    });

    const bestMatch = validCandidates[0];
    const selected = bestMatch.vehicle;
    const tripsCount = bestMatch.tripsCount;

    const weightUtil = Math.round((cargo.chargeableWeightKg / (selected.maxWeightKg * tripsCount)) * 1000) / 10;
    const volumeUtil = Math.round((cargo.totalVolumeCbm / (selected.maxVolumeCbm * tripsCount)) * 1000) / 10;
    const utilizationPercent = Math.min(100, Math.round(Math.max(weightUtil, volumeUtil) * 10) / 10);

    // Lowbed always requires manual quote confirmation for route clearances
    if (selected.code === 'LOWBED') {
      return {
        matchedVehicle: selected,
        candidateVehicles: validCandidates.map((c) => c.vehicle),
        exceedsCapacity: false,
        requiresManualQuote: true,
        tripsCount,
        utilizationPercent,
        weightUtilization: weightUtil,
        volumeUtilization: volumeUtil,
        selectedVehicleCode: selected.code,
        reason: 'الشحنة تتطلب لوبد نقل ثقيل (LOWBED). يلزم تسعير خاص وتنسيق مسبق لتصاريح الطرق.',
      };
    }

    return {
      matchedVehicle: selected,
      candidateVehicles: validCandidates.map((c) => c.vehicle),
      exceedsCapacity: false,
      requiresManualQuote: false,
      tripsCount,
      utilizationPercent,
      weightUtilization: weightUtil,
      volumeUtilization: volumeUtil,
      selectedVehicleCode: selected.code,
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

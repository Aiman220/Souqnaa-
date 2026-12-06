/**
 * DeliveryFeeService — authoritative delivery fee calculation engine.
 *
 * §13: Delivery Fee = Zone Base Fee + Extra Seller Fee + Weight/Size Fee + Express Fee - Discount
 * §33: Flutter NEVER determines delivery fee, distance, zone, or discount.
 *       All authoritative values come from this service.
 */

import crypto from 'crypto';
import { prisma } from '../../database/prisma';
import { TaxMath } from '../../modules/tax/tax.math';
import { config } from '../../config';
import { geoService } from '../geo/geo.service';
import type { GeoCoordinates } from '../geo/providers/map.provider';
import { interGovernorateRouteService } from './inter-governorate-route.service';
import { supportedAreasService } from '../../modules/locations/supported-areas.service';
import {
  heavyDeliveryService,
  type HeavyProductShippingInput,
  type DeliveryCalculationMode,
  type QuoteType,
  type HeavyCargoClassification,
  type DeliverySubShipment,
  type ShipmentPartitionResult,
  type TransportClass,
} from './heavy-delivery.service';
import {
  deliveryContextConfigService,
  type DeliveryContextType,
} from './delivery-context-config.service';
import type { FreightBillingUnitCode } from '../units/unit-conversion.service';

// ──────────────────────────────────────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────────────────────────────────────

export interface DeliveryFeeOptions {
  isExpress?: boolean;
  extraSellerFee?: number;
  weightKg?: number;
  weightFeePerKg?: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  slotFee?: number;          // time-slot surcharge from DeliveryTimeSlot.slotFee
  discountAmount?: number;
  discountFundedBy?: 'MARKETPLACE' | 'SELLER' | 'COUPON';
  deliveryMethodCode?: string;
  originAreaId?: string;
  destinationAreaId?: string;
  isRemoteArea?: boolean;
  isSpecialHandling?: boolean;
  heavyItems?: HeavyProductShippingInput[];
  accessSurcharge?: number;
  isDigital?: boolean;
  freightBillingUnit?: FreightBillingUnitCode;
  freightRatePerUnit?: number;
}

export interface SellerDeliveryQuote {
  sellerId: string;
  sellerLat: number;
  sellerLng: number;
  customerLat: number;
  customerLng: number;
  options?: DeliveryFeeOptions;
}

export interface DeliveryQuoteResult {
  deliveryAvailable: boolean;
  reason?: string; // OUTSIDE_DELIVERY_AREA | NO_ROUTE_FOUND | PROVIDER_UNAVAILABLE | ROUTE_NOT_SERVICEABLE | MANUAL_QUOTE_REQUIRED | NO_SUITABLE_TRANSPORT_AVAILABLE
  deliveryContext?: DeliveryContextType;
  configVersion?: number;
  quoteExpiresAt?: string;

  distanceKm: number;
  durationMinutes: number;

  zoneId: string | null;
  zoneName: string;

  baseFee: number;
  extraSellerFee: number;
  weightFee: number;
  slotFee: number;           // time-slot surcharge (0 for ASAP/Express)
  expressFee: number;
  deliveryDiscount: number;
  discountFundedBy?: string;

  deliveryFee: number; // final amount
  currency: string;
  pricingVersion: string;
  isExpress: boolean;
  isDigital?: boolean;

  // Heavy & Bulky Delivery Engine Extensions
  deliveryMode?: DeliveryCalculationMode;
  quoteType?: QuoteType;
  quoteReason?: string;
  requiresManualQuote?: boolean;
  transportClass?: TransportClass;
  vehicleClass?: string;
  vehicleClassNameAr?: string;
  vehicleClassNameEn?: string;
  palletCount?: number;
  tripsCount?: number;
  utilizationPercent?: number;
  fixedHireCost?: number;
  productHandlingCost?: number;
  originalDeliveryFee?: number;
  adjustedDeliveryFee?: number;
  deliveryFeeRefundAmount?: number;
  loadingFee?: number;
  unloadingFee?: number;
  forkliftFee?: number;
  craneFee?: number;
  accessSurcharge?: number;
  mandatorySpecialHandlingFee?: number;
  cargoClassification?: HeavyCargoClassification;
  cargoDescriptionAr?: string;
  isHeavyDelivery?: boolean;
  hasMixedShipments?: boolean;
  subShipments?: DeliverySubShipment[];
  freightBillingUnit?: FreightBillingUnitCode;
  freightBillingCharge?: number;

  // Inter-Governorate route & pricing details
  isInterGovernorate?: boolean;
  routeId?: string;
  routeKey?: string;
  deliveryMethodCode?: string;
  shippingProviderId?: string;
  shippingProviderName?: string;
  actualWeightKg?: number;
  volumetricWeightKg?: number;
  chargeableWeightKg?: number;
  routeBaseFee?: number;
  distanceCharge?: number;
  weightSurcharge?: number;
  oversizedSurcharge?: number;
  deliveryMethodCharge?: number;
  remoteAreaCharge?: number;
  specialHandlingCharge?: number;
  carrierCost?: number;
  sellerContribution?: number;
  marketplaceSubsidy?: number;
  estimatedHoursMin?: number;
  estimatedHoursMax?: number;
  expressSupported?: boolean;
  expressSurcharge?: number;
  allowedDeliveryMethods?: Array<{
    code: string;
    nameAr: string;
    nameEn: string;
    surcharge: number;
    isAvailable?: boolean;
    estimatedHoursMin?: number;
    estimatedHoursMax?: number;
  }>;
}

export interface MultiVendorDeliveryResult {
  sellerQuotes: (DeliveryQuoteResult & { sellerId: string })[];
  totalDeliveryFee: number;
  currency: string;
  policy: string;
}

export interface ItemFeeAllocation {
  productId?: string;
  name?: string;
  allocatedFee: number;
  weightKg: number;
  sharePercent: number;
}

/**
 * Delivery Fee Allocation Helper (§19).
 * Allocates authoritative shipment delivery fees across products using integer monetary units
 * ensuring sum(allocated) === totalDeliveryFee with zero floating-point drift.
 */
export function allocateShipmentFeeProportionally(
  items: Array<{ productId?: string; name?: string; weightKg?: number; quantity?: number; price?: number }>,
  totalDeliveryFee: number,
  basis: 'WEIGHT' | 'PRICE' = 'WEIGHT'
): ItemFeeAllocation[] {
  if (items.length === 0) return [];
  const integerTotal = Math.max(0, Math.round(totalDeliveryFee));
  if (integerTotal === 0) {
    return items.map((it) => ({
      productId: it.productId,
      name: it.name,
      allocatedFee: 0,
      weightKg: (it.weightKg || 0) * (it.quantity || 1),
      sharePercent: 0,
    }));
  }

  const weights = items.map((it) => {
    const qty = Math.max(1, it.quantity || 1);
    if (basis === 'PRICE') {
      return Math.max(1, (it.price || 1) * qty);
    }
    return Math.max(0.1, (it.weightKg || 1.0) * qty);
  });
  const sumWeights = weights.reduce((a, b) => a + b, 0);

  let allocatedSum = 0;
  const allocations: ItemFeeAllocation[] = items.map((it, idx) => {
    const w = weights[idx];
    const rawShare = (w / sumWeights) * integerTotal;
    const allocated = Math.floor(rawShare);
    allocatedSum += allocated;
    return {
      productId: it.productId,
      name: it.name,
      allocatedFee: allocated,
      weightKg: (it.weightKg || 0) * (it.quantity || 1),
      sharePercent: Math.round((w / sumWeights) * 1000) / 10,
    };
  });

  // Distribute integer remainder to items with largest fractional shares
  let remainder = integerTotal - allocatedSum;
  if (remainder > 0) {
    const fractionalParts = items.map((it, idx) => ({
      idx,
      fraction: ((weights[idx] / sumWeights) * integerTotal) - allocations[idx].allocatedFee,
    }));
    fractionalParts.sort((a, b) => b.fraction - a.fraction);
    for (let i = 0; i < remainder; i++) {
      const targetIdx = fractionalParts[i % fractionalParts.length].idx;
      allocations[targetIdx].allocatedFee += 1;
    }
  }

  return allocations;
}

/**
 * Multi-Seller Delivery Fee Reconciliation Helper.
 * Allocates parent Order totalDeliveryFee across participating physical SellerOrders
 * under policies like COMBINED, MAXIMUM_FEE, or FREE_ABOVE_ORDER_VALUE using integer
 * largest-remainder units so sum(sellerOrder.deliveryFee) === totalDeliveryFee.
 */
export function allocateMultiSellerDeliveryFees(
  sellerQuotes: Array<{ sellerId: string; deliveryFee: number; isDigital?: boolean }>,
  totalDeliveryFee: number,
  policy?: string,
): Map<string, number> {
  const result = new Map<string, number>();
  if (!sellerQuotes || sellerQuotes.length === 0) return result;

  const integerTotal = Math.max(0, Math.round(totalDeliveryFee));
  const physicalQuotes = sellerQuotes.filter((q) => !q.isDigital);

  for (const q of sellerQuotes) {
    if (q.isDigital) {
      result.set(q.sellerId, 0);
    }
  }

  if (physicalQuotes.length === 0 || integerTotal === 0) {
    for (const q of physicalQuotes) {
      result.set(q.sellerId, 0);
    }
    return result;
  }

  const rawPhysicalSum = physicalQuotes.reduce((sum, q) => sum + Math.max(0, Math.round(q.deliveryFee)), 0);
  if (policy === 'PER_SELLER' || rawPhysicalSum === integerTotal) {
    for (const q of physicalQuotes) {
      result.set(q.sellerId, Math.max(0, Math.round(q.deliveryFee)));
    }
    return result;
  }

  const weights = physicalQuotes.map((q) => Math.max(1, Math.round(q.deliveryFee)));
  const weightSum = weights.reduce((a, b) => a + b, 0);

  let allocatedSum = 0;
  const allocated: number[] = weights.map((w) => {
    const share = Math.floor((w / weightSum) * integerTotal);
    allocatedSum += share;
    return share;
  });

  const remainder = integerTotal - allocatedSum;
  if (remainder > 0) {
    const remainders = weights.map((w, idx) => ({
      idx,
      frac: ((w / weightSum) * integerTotal) - allocated[idx],
    }));
    remainders.sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < remainder; i++) {
      allocated[remainders[i % remainders.length].idx] += 1;
    }
  }

  physicalQuotes.forEach((q, idx) => {
    result.set(q.sellerId, allocated[idx]);
  });

  return result;
}

// ──────────────────────────────────────────────────────────────────────────────
// Pricing version — updated whenever admin changes zone prices
// ──────────────────────────────────────────────────────────────────────────────

let _pricingVersionRevision = 0;

function getPricingVersion(): string {
  const today = new Date().toISOString().slice(0, 10);
  return `${today}-v1-${_pricingVersionRevision}`;
}

// ──────────────────────────────────────────────────────────────────────────────
// In-memory quote & distance cache
// ──────────────────────────────────────────────────────────────────────────────

interface CacheEntry {
  result: DeliveryQuoteResult;
  expiresAt: number;
}

interface DistanceCacheEntry {
  distanceKm: number;
  durationMinutes: number;
  expiresAt: number;
}

const _quoteCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 5 * 60 * 1000;

const _distanceCache = new Map<string, DistanceCacheEntry>();
const DISTANCE_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour coordinate distance cache

export function buildCacheKey(
  sellerLat: number, sellerLng: number,
  customerLat: number, customerLng: number,
  isExpress: boolean, pricingVersion: string,
  slotFee: number = 0,
  methodCode: string = '',
  destAreaId: string = '',
  extraSellerFee: number = 0,
  weightKg: number = 0,
  discountAmount: number = 0,
  originAreaId: string = '',
  itemsFingerprint: string = '',
  extraFingerprint: string = '',
): string {
  return `${sellerLat.toFixed(4)},${sellerLng.toFixed(4)}|${customerLat.toFixed(4)},${customerLng.toFixed(4)}|orig=${originAreaId}|dest=${destAreaId}|m=${methodCode}|express=${isExpress}|slotFee=${slotFee}|extraSellerFee=${extraSellerFee}|w=${weightKg}|disc=${discountAmount}|items=${itemsFingerprint}|ext=${extraFingerprint}|v=${pricingVersion}`;
}

function getCached(key: string): DeliveryQuoteResult | null {
  const entry = _quoteCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    _quoteCache.delete(key);
    return null;
  }
  return entry.result;
}

function setCached(key: string, result: DeliveryQuoteResult): void {
  _quoteCache.set(key, { result, expiresAt: Date.now() + CACHE_TTL_MS });
}

// ──────────────────────────────────────────────────────────────────────────────
// Core engine
// ──────────────────────────────────────────────────────────────────────────────

export class DeliveryFeeService {
  public buildCacheKey = buildCacheKey;
  private _zonesCache: { data: any[]; expiresAt: number } | null = null;

  /**
   * Calculate driving distance + duration between two coordinate pairs.
   * Uses high-speed memory cache, bounded Geoapify routing with 1.5s timeout,
   * and geodesic road distance fallback.
   */
  async calculateDistance(
    origin: GeoCoordinates,
    destination: GeoCoordinates,
  ): Promise<{ distanceKm: number; durationMinutes: number }> {
    const distKey = `${origin.lat.toFixed(4)},${origin.lng.toFixed(4)}->${destination.lat.toFixed(4)},${destination.lng.toFixed(4)}`;
    const cachedDist = _distanceCache.get(distKey);
    if (cachedDist && Date.now() < cachedDist.expiresAt) {
      return { distanceKm: cachedDist.distanceKm, durationMinutes: cachedDist.durationMinutes };
    }

    try {
      if (geoService.isConfigured()) {
        // Strict 1500ms timeout for Geoapify routing so international latency never delays checkout
        const routePromise = geoService.routing().getDrivingRoute(origin, destination);
        const timeoutPromise = new Promise<null>((_, reject) =>
          setTimeout(() => reject(new Error('GEO_TIMEOUT')), 1500)
        );

        const route = await Promise.race([routePromise, timeoutPromise]);
        if (route && route.distanceKm > 0) {
          const res = {
            distanceKm: Math.max(0.3, Math.round(route.distanceKm * 100) / 100),
            durationMinutes: route.durationMinutes,
          };
          _distanceCache.set(distKey, { ...res, expiresAt: Date.now() + DISTANCE_CACHE_TTL_MS });
          return res;
        }
      }
    } catch {
      // Fallback quickly on timeout or error
    }

    // Geodesic driving distance with 1.25x road curvature factor
    const R = 6371; // Earth radius in km
    const dLat = (destination.lat - origin.lat) * (Math.PI / 180);
    const dLon = (destination.lng - origin.lng) * (Math.PI / 180);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(origin.lat * (Math.PI / 180)) * Math.cos(destination.lat * (Math.PI / 180)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const directKm = R * c;
    const distanceKm = Math.max(0.3, Math.round(directKm * 1.25 * 100) / 100);
    const durationMinutes = Math.round((distanceKm / 25) * 60) + 5;

    const res = { distanceKm, durationMinutes };
    _distanceCache.set(distKey, { ...res, expiresAt: Date.now() + DISTANCE_CACHE_TTL_MS });
    return res;
  }

  /**
   * Determine which pricing zone a given distance falls into.
   * Zones are loaded from DeliveryZonePricing with 60s in-memory caching.
   */
  async determineZone(distanceKm: number): Promise<{
    zoneId: string | null;
    zoneName: string;
    minDistanceKm: number;
    baseFee: number;
    extraFeePerKm: number;
    currency: string;
  } | null> {
    if (!this._zonesCache || Date.now() > this._zonesCache.expiresAt) {
      const zones = await prisma.deliveryZonePricing.findMany({
        where: { isActive: true },
        orderBy: { priority: 'asc' },
      });
      this._zonesCache = { data: zones, expiresAt: Date.now() + 60_000 };
    }

    const zones = this._zonesCache.data;
    for (const zone of zones) {
      const minOk = distanceKm >= zone.minDistanceKm;
      const maxOk = zone.maxDistanceKm === null || distanceKm < zone.maxDistanceKm;
      if (minOk && maxOk) {
        return {
          zoneId: zone.id,
          zoneName: zone.nameAr || zone.name,
          minDistanceKm: zone.minDistanceKm,
          baseFee: TaxMath.toNumber(zone.baseFee),
          extraFeePerKm: TaxMath.toNumber(zone.extraFeePerKm),
          currency: zone.currency,
        };
      }
    }

    return null; // distance exceeds all configured zones
  }

  /**
   * Calculate the full delivery fee for a single seller→customer pair.
   * §33: This is the authoritative calculation. Flutter displays the result.
   */
  async calculateFee(
    sellerLat: number, sellerLng: number,
    customerLat: number, customerLng: number,
    options: DeliveryFeeOptions = {},
  ): Promise<DeliveryQuoteResult> {
    // Authoritative Digital Product Zero-Fee Enforcement (§1, §33)
    // Digital products must NEVER incur shipping or delivery fees, regardless of weight, express, or distance.
    const isDigitalOrder = Boolean(
      options.isDigital ||
      (options.heavyItems &&
        options.heavyItems.length > 0 &&
        options.heavyItems.every(
          (it) => it.isDigital || it.fulfillmentType === 'DIGITAL' || it.fulfillmentType === 'NO_PHYSICAL_DELIVERY',
        ))
    );

    if (isDigitalOrder) {
      return {
        deliveryAvailable: true,
        distanceKm: 0,
        durationMinutes: 0,
        zoneId: null,
        zoneName: 'التسليم الرقمي',
        baseFee: 0,
        extraSellerFee: 0,
        weightFee: 0,
        slotFee: 0,
        expressFee: 0,
        deliveryDiscount: 0,
        deliveryFee: 0,
        currency: config.marketplace.currency || 'YER',
        pricingVersion: 'digital-v1',
        isExpress: false,
        isDigital: true,
      };
    }

    const effectiveRequestedExpress = Boolean(
      options.isExpress || options.deliveryMethodCode?.toLowerCase().includes('express'),
    );
    const {
      isExpress: _rawIsExpress = false,
      extraSellerFee = 0,
      weightKg = 0,
      weightFeePerKg = 0,
      slotFee = 0,
      discountAmount = 0,
      discountFundedBy,
    } = options;
    const isExpress = effectiveRequestedExpress;

    // 1.1 Inter-Governorate Route Check
    let originAreaId = options.originAreaId;
    let destAreaId = options.destinationAreaId;

    if (!originAreaId) {
      const match = supportedAreasService.findSupportedAreaByCoordinates(sellerLat, sellerLng, 60.0);
      originAreaId = match.area?.canonicalId;
    }
    if (!destAreaId) {
      const match = supportedAreasService.findSupportedAreaByCoordinates(customerLat, customerLng, 60.0);
      destAreaId = match.area?.canonicalId;
    }

    const itemsFingerprint = options.heavyItems && options.heavyItems.length > 0
      ? crypto
          .createHash('sha256')
          .update(
            JSON.stringify(
              options.heavyItems.map((it) => ({
                id: it.productId || '',
                qty: it.quantity || 1,
                w: it.weightKg ?? it.packageWeightKg ?? 0,
                wu: it.weightUnit || '',
                l: it.lengthCm ?? it.packageLengthCm ?? 0,
                wd: it.widthCm ?? it.packageWidthCm ?? 0,
                h: it.heightCm ?? it.packageHeightCm ?? 0,
                du: it.dimensionUnit || '',
                vol: it.volumeCbm ?? 0,
                u: it.sellingUnit || '',
                ud: it.unitDimensionsJson || '',
                pc: it.palletCount ?? 0,
                pt: it.packagingType || '',
                dig: Boolean(it.isDigital || it.fulfillmentType === 'DIGITAL' || it.fulfillmentType === 'NO_PHYSICAL_DELIVERY'),
                ft: it.fulfillmentType || '',
                fr: Boolean(it.isFragile),
                ov: Boolean(it.isOversized),
                fk: Boolean(it.requiresForklift),
                cr: Boolean(it.requiresCrane),
                sv: Boolean(it.requiresSpecialVehicle),
                svt: it.specialVehicleType || '',
                sh: Boolean(it.isSpecialHandling),
                hz: Boolean(it.isHazardous),
                sr: Boolean(it.stackingRestricted || it.doNotStack),
                tc: it.transportClass || '',
                srv: it.sellerRequiresVehicle || '',
                cat: it.categorySlug || '',
              })),
            ),
          )
          .digest('hex')
          .slice(0, 16)
      : '';

    const extraFingerprint = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          wfp: weightFeePerKg || 0,
          l: options.lengthCm || 0,
          w: options.widthCm || 0,
          h: options.heightCm || 0,
          rem: Boolean(options.isRemoteArea),
          sh: Boolean(options.isSpecialHandling),
          acc: options.accessSurcharge || 0,
          dfb: discountFundedBy || '',
          dig: Boolean(options.isDigital),
          fbu: options.freightBillingUnit || '',
          frpu: options.freightRatePerUnit || 0,
        }),
      )
      .digest('hex')
      .slice(0, 12);

    const pricingVersion = getPricingVersion();
    const cacheKey = buildCacheKey(
      sellerLat,
      sellerLng,
      customerLat,
      customerLng,
      isExpress,
      pricingVersion,
      slotFee,
      options.deliveryMethodCode || '',
      destAreaId || '',
      extraSellerFee,
      weightKg,
      discountAmount,
      originAreaId || '',
      itemsFingerprint,
      extraFingerprint,
    );

    // Check cache (§30)
    const cached = getCached(cacheKey);
    if (cached) return cached;

    const currency = config.marketplace.currency;

    // 1. Calculate route distance
    let distanceKm: number;
    let durationMinutes: number;

    try {
      const route = await this.calculateDistance(
        { lat: sellerLat, lng: sellerLng },
        { lat: customerLat, lng: customerLng },
      );
      distanceKm = route.distanceKm;
      durationMinutes = route.durationMinutes;
    } catch (err: any) {
      // §31 §35: Return controlled error, do not invent a distance
      const isNoRoute = err?.code === 'NO_ROUTE_FOUND';
      return {
        deliveryAvailable: false,
        reason: isNoRoute ? 'NO_ROUTE_FOUND' : 'PROVIDER_UNAVAILABLE',
        distanceKm: 0,
        durationMinutes: 0,
        zoneId: null,
        zoneName: '',
        baseFee: 0,
        extraSellerFee: 0,
        weightFee: 0,
        slotFee: 0,
        expressFee: 0,
        deliveryDiscount: 0,
        deliveryFee: 0,
        currency,
        pricingVersion,
        isExpress,
      };
    }

    const isDifferentAreas = Boolean(originAreaId && destAreaId && originAreaId !== destAreaId);

    const contextConfig = await deliveryContextConfigService.getPublishedConfig();
    const deliveryContext: DeliveryContextType = isDifferentAreas
      ? 'GOVERNORATE_DELIVERY'
      : 'CITY_DELIVERY';
    const ctxConfigVersion = contextConfig.configVersion || 1;
    const quoteExpiresAt = new Date(
      Date.now() + (contextConfig.quoteTtlMinutes || 15) * 60 * 1000,
    ).toISOString();
    const versionedPricingVersion = `${pricingVersion}-cfg${ctxConfigVersion}`;
    const contextCacheKey = `${cacheKey}|ctx=${deliveryContext}|cfg=${ctxConfigVersion}`;

    const cachedWithCtx = getCached(contextCacheKey);
    if (cachedWithCtx) return cachedWithCtx;

    if (deliveryContext === 'CITY_DELIVERY' && !contextConfig.cityDelivery.enabled) {
      return {
        deliveryAvailable: false,
        reason: 'CITY_DELIVERY_DISABLED',
        deliveryContext,
        configVersion: ctxConfigVersion,
        quoteExpiresAt,
        distanceKm,
        durationMinutes,
        zoneId: null,
        zoneName: 'التوصيل داخل المدينة غير مفعل حالياً',
        baseFee: 0,
        extraSellerFee: 0,
        weightFee: 0,
        slotFee: 0,
        expressFee: 0,
        deliveryDiscount: 0,
        deliveryFee: 0,
        currency,
        pricingVersion: versionedPricingVersion,
        isExpress,
      };
    }

    if (deliveryContext === 'GOVERNORATE_DELIVERY' && !contextConfig.governorateDelivery.enabled) {
      return {
        deliveryAvailable: false,
        reason: 'GOVERNORATE_DELIVERY_DISABLED',
        deliveryContext,
        configVersion: ctxConfigVersion,
        quoteExpiresAt,
        distanceKm,
        durationMinutes,
        zoneId: null,
        zoneName: 'التوصيل بين المحافظات غير مفعل حالياً',
        baseFee: 0,
        extraSellerFee: 0,
        weightFee: 0,
        slotFee: 0,
        expressFee: 0,
        deliveryDiscount: 0,
        deliveryFee: 0,
        currency,
        pricingVersion: versionedPricingVersion,
        isExpress,
        isInterGovernorate: true,
      };
    }

    // 1.2 Product-Driven Shipment Partitioning & Heavy Cargo Logistics Evaluation (§2 - §6)
    const physicalHeavyItems = options.heavyItems && options.heavyItems.length > 0
      ? options.heavyItems.filter(
          (it) => !it.isDigital && it.fulfillmentType !== 'DIGITAL' && it.fulfillmentType !== 'NO_PHYSICAL_DELIVERY',
        )
      : undefined;

    if (physicalHeavyItems && physicalHeavyItems.length > 1) {
      const partition = heavyDeliveryService.partitionShipment(physicalHeavyItems, {
        deliveryContext,
        contextConfig,
      });
      const hasStandardAndHeavy = partition.heavyItems.length > 0 && partition.standardItems.length > 0;
      if (hasStandardAndHeavy || (partition.hasMixedShipments && !partition.canConsolidate)) {
        if (hasStandardAndHeavy) {
        // 1. Heavy sub-shipment
        let mixedRouteObj: any = null;
        let mixedDistanceKm = distanceKm;
        if (isDifferentAreas && originAreaId && destAreaId) {
          mixedRouteObj = await interGovernorateRouteService.resolveRoute(originAreaId, destAreaId);
          if (mixedRouteObj) {
            const roadInfo = await interGovernorateRouteService.getRoadDistance(
              { lat: sellerLat, lng: sellerLng },
              { lat: customerLat, lng: customerLng },
              mixedRouteObj.roadDistanceKm,
            );
            mixedDistanceKm = roadInfo.roadDistanceKm;
          }
        }

        const heavyCargo = heavyDeliveryService.analyzeShipmentCargo(partition.heavyItems, {
          deliveryContext,
          contextConfig,
        });
        const vehicleMatch = await heavyDeliveryService.matchVehicle(heavyCargo, {
          deliveryContext,
          contextConfig,
        });
        const heavyPricing = await heavyDeliveryService.calculateHeavyPricing(heavyCargo, vehicleMatch, {
          distanceKm: mixedDistanceKm,
          isInterGovernorate: isDifferentAreas,
          originGovernorate: originAreaId,
          destinationGovernorate: destAreaId,
          route: mixedRouteObj,
          accessSurcharge: options.accessSurcharge,
          extraSellerFee: 0,
          discountAmount: 0,
          freightBillingUnit: options.freightBillingUnit,
          freightRatePerUnit: options.freightRatePerUnit,
        });

        // 2. Standard sub-shipment (call calculateFee for standard items)
        const standardResult = await this.calculateFee(
          sellerLat, sellerLng,
          customerLat, customerLng,
          {
            ...options,
            heavyItems: partition.standardItems,
            weightKg: partition.standardItems.reduce((s, it) => s + ((it.weightKg || it.packageWeightKg || 0) * (it.quantity || 1)), 0),
          }
        );

        const standardSubShipment: DeliverySubShipment = {
          id: `sub_std_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          shipmentType: 'STANDARD',
          titleAr: 'شحنة الطرود العادية',
          titleEn: 'Standard Parcel Shipment',
          items: partition.standardItems.map((it) => ({
            productId: it.productId,
            name: it.name,
            quantity: it.quantity,
            weightKg: it.weightKg || undefined,
            sellingUnit: it.sellingUnit || undefined,
            isDigital: false,
          })),
          totalWeightKg: partition.standardItems.reduce((s, it) => s + ((it.weightKg || it.packageWeightKg || 0) * (it.quantity || 1)), 0),
          deliveryFee: standardResult.deliveryFee,
          baseFee: standardResult.baseFee,
          distanceCharge: standardResult.extraSellerFee,
          handlingFee: standardResult.weightFee,
          deliveryMode: standardResult.deliveryMode || 'STANDARD_PARCEL',
          allowedDeliveryMethods: standardResult.allowedDeliveryMethods || [
            { code: 'standard', nameAr: 'توصيل عادي', nameEn: 'Standard Delivery', surcharge: 0, isAvailable: true },
          ],
        };

        const heavySubShipment: DeliverySubShipment = {
          id: `sub_hvy_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          shipmentType: 'HEAVY',
          titleAr: `شحنة النقل الثقيل والخاص (${heavyPricing.vehicleNameAr})`,
          titleEn: `Heavy & Special Freight (${heavyPricing.vehicleNameEn})`,
          items: partition.heavyItems.map((it) => ({
            productId: it.productId,
            name: it.name,
            quantity: it.quantity,
            weightKg: it.weightKg || undefined,
            sellingUnit: it.sellingUnit || undefined,
            isDigital: false,
          })),
          totalWeightKg: heavyCargo.totalActualWeightKg,
          deliveryFee: heavyPricing.finalDeliveryFee,
          baseFee: heavyPricing.baseFee,
          distanceCharge: heavyPricing.distanceCharge,
          handlingFee: heavyPricing.loadingFee + heavyPricing.unloadingFee + heavyPricing.forkliftFee + heavyPricing.craneFee + heavyPricing.specialHandlingFee,
          deliveryMode: heavyPricing.deliveryMode,
          quoteType: heavyPricing.quoteType,
          requiresManualQuote: heavyPricing.requiresManualQuote,
          quoteReason: heavyPricing.quoteReason,
          vehicleCode: heavyPricing.vehicleCode,
          vehicleNameAr: heavyPricing.vehicleNameAr,
          vehicleNameEn: heavyPricing.vehicleNameEn,
          palletCount: heavyPricing.palletCount,
          requiresForklift: heavyCargo.requiresForklift,
          requiresCrane: heavyCargo.requiresCrane,
          allowedDeliveryMethods: [
            { code: 'heavy_transport', nameAr: heavyPricing.vehicleNameAr, nameEn: heavyPricing.vehicleNameEn, surcharge: 0, isAvailable: !heavyPricing.requiresManualQuote },
          ],
        };

        const totalMixedFee = standardResult.deliveryFee + heavyPricing.finalDeliveryFee;

        const mixedResult: DeliveryQuoteResult = {
          deliveryAvailable: standardResult.deliveryAvailable && !heavyPricing.requiresManualQuote,
          reason: heavyPricing.requiresManualQuote ? (heavyPricing.quoteReason || 'MANUAL_QUOTE_REQUIRED') : standardResult.reason,
          deliveryContext,
          configVersion: ctxConfigVersion,
          quoteExpiresAt,
          distanceKm,
          durationMinutes: Math.max(standardResult.durationMinutes, isDifferentAreas ? Math.round((distanceKm / 45) * 60) + 15 : durationMinutes),
          zoneId: standardResult.zoneId,
          zoneName: isDifferentAreas
            ? `${originAreaId || 'المصدر'} إلى ${destAreaId || 'الوجهة'} (${heavyPricing.vehicleNameAr} + شحن قياسي)`
            : `${standardResult.zoneName || 'توصيل قياسي'} + ${heavyPricing.vehicleNameAr}`,
          baseFee: standardResult.baseFee + heavyPricing.baseFee,
          extraSellerFee: standardResult.extraSellerFee + heavyPricing.distanceCharge,
          weightFee: standardResult.weightFee + heavyPricing.specialHandlingFee,
          slotFee: standardResult.slotFee,
          expressFee: standardResult.expressFee,
          deliveryDiscount: standardResult.deliveryDiscount + heavyPricing.deliveryDiscount,
          discountFundedBy,
          deliveryFee: totalMixedFee,
          currency,
          pricingVersion: versionedPricingVersion,
          isExpress: standardResult.isExpress,
          isHeavyDelivery: true,
          isInterGovernorate: isDifferentAreas,
          deliveryMode: heavyPricing.deliveryMode,
          quoteType: heavyPricing.quoteType,
          quoteReason: heavyPricing.quoteReason,
          requiresManualQuote: heavyPricing.requiresManualQuote,
          transportClass: 'HEAVY',
          vehicleClass: heavyPricing.vehicleCode,
          vehicleClassNameAr: heavyPricing.vehicleNameAr,
          vehicleClassNameEn: heavyPricing.vehicleNameEn,
          palletCount: heavyPricing.palletCount,
          tripsCount: (heavyPricing.tripsCount || 1) + (standardResult.tripsCount || 1),
          utilizationPercent: heavyPricing.utilizationPercent,
          fixedHireCost: heavyPricing.fixedHireCost + standardResult.baseFee,
          productHandlingCost: heavyPricing.productHandlingCost + (standardResult.weightFee || 0),
          originalDeliveryFee: totalMixedFee,
          adjustedDeliveryFee: totalMixedFee,
          deliveryFeeRefundAmount: 0,
          loadingFee: heavyPricing.loadingFee,
          unloadingFee: heavyPricing.unloadingFee,
          forkliftFee: heavyPricing.forkliftFee,
          craneFee: heavyPricing.craneFee,
          accessSurcharge: heavyPricing.accessSurcharge,
          cargoClassification: heavyCargo.classification,
          cargoDescriptionAr: `${standardSubShipment.titleAr} + ${heavySubShipment.titleAr}`,
          hasMixedShipments: true,
          subShipments: [standardSubShipment, heavySubShipment],
          freightBillingUnit: heavyPricing.freightBillingUnit,
          freightBillingCharge: heavyPricing.freightBillingCharge,
        };

        setCached(contextCacheKey, mixedResult);
        return mixedResult;
        } else {
          // Incompatible items (e.g. hazardous vs food, or normal vs medium incompatible): split into separate sub-shipments
          const groupAItems = partition.normalItems.length > 0 && partition.mediumItems.length > 0
            ? partition.normalItems
            : [physicalHeavyItems[0]];
          const groupBItems = partition.normalItems.length > 0 && partition.mediumItems.length > 0
            ? partition.mediumItems
            : physicalHeavyItems.slice(1);

          const groupAResult = await this.calculateFee(
            sellerLat, sellerLng,
            customerLat, customerLng,
            {
              ...options,
              heavyItems: groupAItems,
              weightKg: groupAItems.reduce((s, it) => s + ((it.weightKg || it.packageWeightKg || 0) * (it.quantity || 1)), 0),
            }
          );
          const groupBResult = await this.calculateFee(
            sellerLat, sellerLng,
            customerLat, customerLng,
            {
              ...options,
              heavyItems: groupBItems,
              weightKg: groupBItems.reduce((s, it) => s + ((it.weightKg || it.packageWeightKg || 0) * (it.quantity || 1)), 0),
            }
          );

          const subA: DeliverySubShipment = {
            id: `sub_grpA_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            shipmentType: groupAResult.isHeavyDelivery ? 'HEAVY' : 'STANDARD',
            titleAr: groupAResult.vehicleClassNameAr || 'شحنة مستقلة أ',
            titleEn: groupAResult.vehicleClassNameEn || 'Separate Shipment A',
            items: groupAItems.map((it) => ({
              productId: it.productId,
              name: it.name,
              quantity: it.quantity,
              weightKg: it.weightKg || undefined,
              sellingUnit: it.sellingUnit || undefined,
              isDigital: false,
            })),
            totalWeightKg: groupAItems.reduce((s, it) => s + ((it.weightKg || it.packageWeightKg || 0) * (it.quantity || 1)), 0),
            deliveryFee: groupAResult.deliveryFee,
            baseFee: groupAResult.baseFee,
            distanceCharge: groupAResult.extraSellerFee,
            handlingFee: groupAResult.weightFee,
            deliveryMode: groupAResult.deliveryMode || 'STANDARD_PARCEL',
            vehicleCode: groupAResult.vehicleClass || 'MOTORCYCLE',
            vehicleNameAr: groupAResult.vehicleClassNameAr || 'دراجة نارية',
            vehicleNameEn: groupAResult.vehicleClassNameEn || 'Motorcycle Delivery',
            allowedDeliveryMethods: groupAResult.allowedDeliveryMethods || [
              { code: 'standard', nameAr: 'توصيل عادي', nameEn: 'Standard Delivery', surcharge: 0, isAvailable: true },
            ],
          };

          const subB: DeliverySubShipment = {
            id: `sub_grpB_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            shipmentType: 'HEAVY',
            titleAr: groupBResult.vehicleClassNameAr || 'شحنة مستقلة ب',
            titleEn: groupBResult.vehicleClassNameEn || 'Separate Shipment B',
            items: groupBItems.map((it) => ({
              productId: it.productId,
              name: it.name,
              quantity: it.quantity,
              weightKg: it.weightKg || undefined,
              sellingUnit: it.sellingUnit || undefined,
              isDigital: false,
            })),
            totalWeightKg: groupBItems.reduce((s, it) => s + ((it.weightKg || it.packageWeightKg || 0) * (it.quantity || 1)), 0),
            deliveryFee: groupBResult.deliveryFee,
            baseFee: groupBResult.baseFee,
            distanceCharge: groupBResult.extraSellerFee,
            handlingFee: groupBResult.weightFee,
            deliveryMode: groupBResult.deliveryMode || 'STANDARD_PARCEL',
            vehicleCode: groupBResult.vehicleClass || 'SMALL_VEHICLE',
            vehicleNameAr: groupBResult.vehicleClassNameAr || 'مركبة صغيرة / فان',
            vehicleNameEn: groupBResult.vehicleClassNameEn || 'Small Delivery Vehicle',
            allowedDeliveryMethods: groupBResult.allowedDeliveryMethods || [
              { code: 'small_vehicle', nameAr: 'توصيل مركبة صغيرة', nameEn: 'Small Vehicle Delivery', surcharge: 0, isAvailable: true },
            ],
          };

          const totalMixedFee = groupAResult.deliveryFee + groupBResult.deliveryFee;
          const mixedResult: DeliveryQuoteResult = {
            deliveryAvailable: groupAResult.deliveryAvailable && groupBResult.deliveryAvailable,
            reason: groupAResult.reason || groupBResult.reason,
            deliveryContext,
            configVersion: ctxConfigVersion,
            quoteExpiresAt,
            distanceKm,
            durationMinutes: Math.max(groupAResult.durationMinutes, groupBResult.durationMinutes),
            zoneId: groupAResult.zoneId,
            zoneName: `${subA.titleAr} + ${subB.titleAr}`,
            baseFee: groupAResult.baseFee + groupBResult.baseFee,
            extraSellerFee: groupAResult.extraSellerFee + groupBResult.extraSellerFee,
            weightFee: groupAResult.weightFee + groupBResult.weightFee,
            slotFee: groupAResult.slotFee,
            expressFee: groupAResult.expressFee,
            deliveryDiscount: groupAResult.deliveryDiscount + groupBResult.deliveryDiscount,
            discountFundedBy,
            deliveryFee: totalMixedFee,
            currency,
            pricingVersion: versionedPricingVersion,
            isExpress: false,
            isInterGovernorate: isDifferentAreas,
            deliveryMode: 'STANDARD_PARCEL',
            transportClass: 'MEDIUM',
            vehicleClass: groupBResult.vehicleClass || 'SMALL_VEHICLE',
            vehicleClassNameAr: `${subA.titleAr} + ${subB.titleAr} (شحنات منفصلة)`,
            vehicleClassNameEn: 'Separate Incompatible Shipments',
            tripsCount: 2,
            utilizationPercent: Math.max(groupAResult.utilizationPercent || 0, groupBResult.utilizationPercent || 0),
            fixedHireCost: groupAResult.baseFee + groupBResult.baseFee,
            productHandlingCost: (groupAResult.weightFee || 0) + (groupBResult.weightFee || 0),
            originalDeliveryFee: totalMixedFee,
            adjustedDeliveryFee: totalMixedFee,
            deliveryFeeRefundAmount: 0,
            hasMixedShipments: true,
            subShipments: [subA, subB],
          };

          setCached(contextCacheKey, mixedResult);
          return mixedResult;
        }
      }
    }

    const itemsToAnalyze: HeavyProductShippingInput[] = physicalHeavyItems && physicalHeavyItems.length > 0
      ? physicalHeavyItems
      : [
          {
            quantity: 1,
            weightKg: options.weightKg || 1,
            lengthCm: options.lengthCm || 10,
            widthCm: options.widthCm || 10,
            heightCm: options.heightCm || 10,
            isSpecialHandling: options.isSpecialHandling,
          },
        ];

    const cargo = heavyDeliveryService.analyzeShipmentCargo(itemsToAnalyze, {
      deliveryContext,
      contextConfig,
    });

    const isMotorcycleUnavailableInCity =
      deliveryContext === 'CITY_DELIVERY' &&
      contextConfig.cityDelivery.vehicleCapacities?.MOTORCYCLE?.isAvailable === false;

    if (
      cargo.isHeavyOrBulky ||
      cargo.transportClass === 'MEDIUM' ||
      isMotorcycleUnavailableInCity ||
      itemsToAnalyze.some((it) => it.transportClass === 'MEDIUM' || it.sellerRequiresVehicle === 'SMALL_VEHICLE')
    ) {
      let routeObj: any = null;
      let effectiveDistanceKm = distanceKm;
      if (isDifferentAreas && originAreaId && destAreaId) {
        routeObj = await interGovernorateRouteService.resolveRoute(originAreaId, destAreaId);
        if (routeObj) {
          const roadInfo = await interGovernorateRouteService.getRoadDistance(
            { lat: sellerLat, lng: sellerLng },
            { lat: customerLat, lng: customerLng },
            routeObj.roadDistanceKm,
          );
          effectiveDistanceKm = roadInfo.roadDistanceKm;
        }
      }

      // Check route-level heavy_transport availability for inter-governorate
      if (isDifferentAreas && routeObj) {
        const heavyMethodRule = routeObj.routeMethods?.find?.(
          (rm: any) => rm.methodCode === 'heavy_transport',
        );
        if (heavyMethodRule && heavyMethodRule.isAvailable === false) {
          return {
            deliveryAvailable: false,
            reason: 'ROUTE_HEAVY_TRANSPORT_UNAVAILABLE',
            deliveryContext,
            configVersion: ctxConfigVersion,
            quoteExpiresAt,
            distanceKm: effectiveDistanceKm,
            durationMinutes,
            zoneId: null,
            zoneName: routeObj.nameAr || 'النقل الثقيل غير متاح لهذا المسار',
            baseFee: 0,
            extraSellerFee: 0,
            weightFee: 0,
            slotFee: 0,
            expressFee: 0,
            deliveryDiscount: 0,
            deliveryFee: 0,
            currency,
            pricingVersion: versionedPricingVersion,
            isExpress: false,
            isInterGovernorate: true,
            routeId: routeObj.id,
            routeKey: routeObj.routeKey,
          };
        }
      }

      const vehicleMatch = await heavyDeliveryService.matchVehicle(cargo, {
        deliveryContext,
        contextConfig,
      });
      const heavyPricing = await heavyDeliveryService.calculateHeavyPricing(cargo, vehicleMatch, {
        distanceKm: effectiveDistanceKm,
        isInterGovernorate: isDifferentAreas,
        originGovernorate: originAreaId,
        destinationGovernorate: destAreaId,
        route: routeObj,
        accessSurcharge: options.accessSurcharge,
        extraSellerFee,
        discountAmount,
        freightBillingUnit: options.freightBillingUnit,
        freightRatePerUnit: options.freightRatePerUnit,
      });

      const isActuallyHeavy = Boolean(
        cargo.isHeavyOrBulky ||
        heavyPricing.requiresManualQuote ||
        (heavyPricing.deliveryMode !== 'SMALL_VEHICLE_LOCAL' && heavyPricing.deliveryMode !== 'MEDIUM_INTER_GOVERNORATE')
      );

      let mediumSlotFee = 0;
      let mediumExpressFee = 0;
      let effectiveMediumIsExpress = false;
      let resolvedAllowedMethods: Array<{
        code: string;
        nameAr: string;
        nameEn: string;
        surcharge: number;
        isAvailable?: boolean;
      }> = [
        { code: 'heavy_transport', nameAr: heavyPricing.vehicleNameAr, nameEn: heavyPricing.vehicleNameEn, surcharge: 0, isAvailable: !heavyPricing.requiresManualQuote },
      ];

      if (!isActuallyHeavy) {
        const requestedExpress = Boolean(
          isExpress || options.deliveryMethodCode?.toLowerCase().includes('express'),
        );
        mediumSlotFee = slotFee || 0;

        if (isDifferentAreas) {
          const expressSupported = routeObj?.expressSupported ?? true;
          effectiveMediumIsExpress = requestedExpress && expressSupported;
          mediumExpressFee = effectiveMediumIsExpress ? (routeObj?.expressSurcharge ?? 0) : 0;
          resolvedAllowedMethods = [
            {
              code: 'intercity_transport',
              nameAr: `نقل بين المحافظات (${heavyPricing.vehicleNameAr})`,
              nameEn: `Inter-Governorate (${heavyPricing.vehicleNameEn})`,
              surcharge: 0,
              isAvailable: true,
            },
            {
              code: 'scheduled',
              nameAr: 'توصيل مجدول',
              nameEn: 'Scheduled Delivery',
              surcharge: mediumSlotFee,
              isAvailable: true,
            },
            ...(expressSupported
              ? [
                  {
                    code: 'express',
                    nameAr: 'توصيل سريع بين المحافظات',
                    nameEn: 'Inter-Governorate Express',
                    surcharge: routeObj?.expressSurcharge ?? 0,
                    isAvailable: true,
                  },
                ]
              : []),
          ];
        } else {
          const settings = await this._getSettings();
          const expressSupported = Boolean(settings.expressEnabled);
          effectiveMediumIsExpress = requestedExpress && expressSupported;
          mediumExpressFee = effectiveMediumIsExpress ? (settings.expressFeeFixed ?? 0) : 0;
          resolvedAllowedMethods = [
            { code: 'standard', nameAr: 'توصيل عادي', nameEn: 'Standard Delivery', surcharge: 0, isAvailable: true },
            { code: 'scheduled', nameAr: 'توصيل مجدول', nameEn: 'Scheduled Delivery', surcharge: mediumSlotFee, isAvailable: true },
            ...(expressSupported
              ? [{ code: 'express', nameAr: 'توصيل سريع', nameEn: 'Express Delivery', surcharge: settings.expressFeeFixed ?? 0, isAvailable: true }]
              : []),
          ];
        }
      }

      const finalVehicleDeliveryFee = isActuallyHeavy
        ? heavyPricing.finalDeliveryFee
        : Math.max(0, Math.round(heavyPricing.finalDeliveryFee + mediumSlotFee + mediumExpressFee));

      const heavySubShipment: DeliverySubShipment = {
        id: `sub_${isActuallyHeavy ? 'hvy' : 'std'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        shipmentType: isActuallyHeavy ? 'HEAVY' : 'STANDARD',
        titleAr: isActuallyHeavy
          ? `شحنة النقل الثقيل والخاص (${heavyPricing.vehicleNameAr})`
          : `شحنة متوسطة (${heavyPricing.vehicleNameAr})`,
        titleEn: isActuallyHeavy
          ? `Heavy & Special Freight (${heavyPricing.vehicleNameEn})`
          : `Medium Cargo (${heavyPricing.vehicleNameEn})`,
        items: itemsToAnalyze.map((it) => ({
          productId: it.productId,
          name: it.name,
          quantity: it.quantity,
          weightKg: it.weightKg || undefined,
          sellingUnit: it.sellingUnit || undefined,
          isDigital: false,
        })),
        totalWeightKg: cargo.totalActualWeightKg,
        deliveryFee: finalVehicleDeliveryFee,
        baseFee: heavyPricing.baseFee,
        distanceCharge: heavyPricing.distanceCharge,
        handlingFee: heavyPricing.loadingFee + heavyPricing.unloadingFee + heavyPricing.forkliftFee + heavyPricing.craneFee + heavyPricing.specialHandlingFee,
        deliveryMode: heavyPricing.deliveryMode,
        quoteType: heavyPricing.quoteType,
        requiresManualQuote: heavyPricing.requiresManualQuote,
        quoteReason: heavyPricing.quoteReason,
        vehicleCode: heavyPricing.vehicleCode,
        vehicleNameAr: heavyPricing.vehicleNameAr,
        vehicleNameEn: heavyPricing.vehicleNameEn,
        transportClass: cargo.transportClass,
        palletCount: heavyPricing.palletCount,
        tripsCount: heavyPricing.tripsCount || 1,
        utilizationPercent: heavyPricing.utilizationPercent || 0,
        requiresForklift: cargo.requiresForklift,
        requiresCrane: cargo.requiresCrane,
        allowedDeliveryMethods: resolvedAllowedMethods,
      };

      const heavyResult: DeliveryQuoteResult = {
        deliveryAvailable: !heavyPricing.requiresManualQuote && Boolean(vehicleMatch.matchedVehicle),
        reason: !vehicleMatch.matchedVehicle
          ? (vehicleMatch.reason || heavyPricing.quoteReason || 'NO_SUITABLE_TRANSPORT_AVAILABLE')
          : (heavyPricing.requiresManualQuote ? (heavyPricing.quoteReason || 'MANUAL_QUOTE_REQUIRED') : undefined),
        deliveryContext,
        configVersion: ctxConfigVersion,
        quoteExpiresAt,
        distanceKm: effectiveDistanceKm,
        durationMinutes: isDifferentAreas ? Math.round((effectiveDistanceKm / 45) * 60) + 15 : durationMinutes,
        zoneId: null,
        zoneName: isDifferentAreas
          ? `${originAreaId || 'المصدر'} إلى ${destAreaId || 'الوجهة'} (${heavyPricing.vehicleNameAr})`
          : heavyPricing.vehicleNameAr,
        baseFee: heavyPricing.baseFee,
        distanceCharge: heavyPricing.distanceCharge,
        extraSellerFee: extraSellerFee || 0,
        weightFee: heavyPricing.specialHandlingFee,
        slotFee: isActuallyHeavy ? slotFee : mediumSlotFee,
        expressFee: isActuallyHeavy ? 0 : mediumExpressFee,
        deliveryDiscount: heavyPricing.deliveryDiscount,
        discountFundedBy,
        deliveryFee: finalVehicleDeliveryFee,
        currency,
        pricingVersion: versionedPricingVersion,
        isExpress: isActuallyHeavy ? false : effectiveMediumIsExpress,
        isInterGovernorate: isDifferentAreas,
        routeId: isDifferentAreas ? (heavyPricing.routeId || routeObj?.id) : undefined,
        routeKey: isDifferentAreas && originAreaId && destAreaId ? `${originAreaId}:${destAreaId}` : undefined,
        deliveryMode: heavyPricing.deliveryMode,
        quoteType: heavyPricing.quoteType,
        quoteReason: heavyPricing.quoteReason,
        requiresManualQuote: heavyPricing.requiresManualQuote,
        transportClass: cargo.transportClass,
        vehicleClass: heavyPricing.vehicleCode,
        vehicleClassNameAr: heavyPricing.vehicleNameAr,
        vehicleClassNameEn: heavyPricing.vehicleNameEn,
        palletCount: heavyPricing.palletCount,
        tripsCount: heavyPricing.tripsCount || 1,
        utilizationPercent: heavyPricing.utilizationPercent || 0,
        fixedHireCost: heavyPricing.fixedHireCost,
        productHandlingCost: heavyPricing.productHandlingCost,
        originalDeliveryFee: finalVehicleDeliveryFee,
        adjustedDeliveryFee: finalVehicleDeliveryFee,
        deliveryFeeRefundAmount: 0,
        loadingFee: heavyPricing.loadingFee,
        unloadingFee: heavyPricing.unloadingFee,
        forkliftFee: heavyPricing.forkliftFee,
        craneFee: heavyPricing.craneFee,
        accessSurcharge: heavyPricing.accessSurcharge,
        mandatorySpecialHandlingFee: heavyPricing.mandatorySpecialHandlingFee,
        cargoClassification: cargo.classification,
        cargoDescriptionAr: cargo.cargoDescriptionAr,
        isHeavyDelivery: isActuallyHeavy,
        allowedDeliveryMethods: resolvedAllowedMethods,
        hasMixedShipments: false,
        subShipments: [heavySubShipment],
        freightBillingUnit: heavyPricing.freightBillingUnit,
        freightBillingCharge: heavyPricing.freightBillingCharge,
      };

      setCached(contextCacheKey, heavyResult);
      return heavyResult;
    }

    if (isDifferentAreas) {
      const isInterEnabled = await interGovernorateRouteService.isInterGovernorateEnabled();
      if (!isInterEnabled) {
        return {
          deliveryAvailable: false,
          reason: 'INTER_GOVERNORATE_DISABLED',
          distanceKm,
          durationMinutes,
          zoneId: null,
          zoneName: 'الشحن بين المحافظات غير مفعل حالياً',
          baseFee: 0,
          extraSellerFee: 0,
          weightFee: 0,
          slotFee: 0,
          expressFee: 0,
          deliveryDiscount: 0,
          deliveryFee: 0,
          currency,
          pricingVersion,
          isExpress,
        };
      }

      try {
        const interPricing = await interGovernorateRouteService.calculatePricing({
          originAreaId: originAreaId!,
          destinationAreaId: destAreaId!,
          originCoords: { lat: sellerLat, lng: sellerLng },
          destinationCoords: { lat: customerLat, lng: customerLng },
          deliveryMethodCode: options.deliveryMethodCode,
          isExpress,
          actualWeightKg: options.weightKg || 1.0,
          packageDimensions: {
            lengthCm: options.lengthCm,
            widthCm: options.widthCm,
            heightCm: options.heightCm,
          },
          isRemoteArea: options.isRemoteArea,
          isSpecialHandling: options.isSpecialHandling,
          discountAmount,
          discountFundedBy,
        });

        const interTotalFee = interPricing.finalDeliveryFee + (slotFee || 0);
        const stdSubShipment: DeliverySubShipment = {
          id: `sub_std_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          shipmentType: 'STANDARD',
          titleAr: 'شحنة الطرود بين المحافظات',
          titleEn: 'Inter-Governorate Parcel Shipment',
          items: itemsToAnalyze.map((it) => ({
            productId: it.productId,
            name: it.name,
            quantity: it.quantity,
            weightKg: it.weightKg || undefined,
            sellingUnit: it.sellingUnit || undefined,
            isDigital: false,
          })),
          totalWeightKg: interPricing.actualWeightKg,
          deliveryFee: interTotalFee,
          baseFee: interPricing.routeBaseFee,
          distanceCharge: interPricing.distanceCharge,
          handlingFee: interPricing.weightSurcharge + interPricing.oversizedSurcharge + interPricing.specialHandlingCharge,
          deliveryMode: 'STANDARD_PARCEL',
          allowedDeliveryMethods: (interPricing.allowedDeliveryMethods || []).map((m: any) => ({
            code: m.code,
            nameAr: m.nameAr,
            nameEn: m.nameEn,
            surcharge: m.surcharge,
            isAvailable: true,
          })),
        };

        const result: DeliveryQuoteResult = {
          deliveryAvailable: true,
          deliveryContext: 'GOVERNORATE_DELIVERY',
          configVersion: ctxConfigVersion,
          quoteExpiresAt,
          distanceKm: interPricing.roadDistanceKm,
          durationMinutes: Math.round((interPricing.roadDistanceKm / 45) * 60) + 15,
          zoneId: null,
          zoneName: interPricing.routeNameAr,
          baseFee: interPricing.routeBaseFee,
          extraSellerFee: interPricing.deliveryMethodCharge,
          weightFee: interPricing.weightSurcharge,
          slotFee,
          expressFee: interPricing.expressCharge,
          deliveryDiscount: interPricing.deliveryDiscount,
          discountFundedBy,
          deliveryFee: interTotalFee,
          currency,
          pricingVersion: `${interPricing.pricingVersion}-cfg${ctxConfigVersion}`,
          isExpress,
          isInterGovernorate: true,
          routeId: interPricing.routeId,
          routeKey: interPricing.routeKey,
          deliveryMethodCode: interPricing.deliveryMethodCode,
          shippingProviderId: interPricing.shippingProviderId,
          shippingProviderName: interPricing.shippingProviderName,
          actualWeightKg: interPricing.actualWeightKg,
          volumetricWeightKg: interPricing.volumetricWeightKg,
          chargeableWeightKg: interPricing.chargeableWeightKg,
          routeBaseFee: interPricing.routeBaseFee,
          distanceCharge: interPricing.distanceCharge,
          weightSurcharge: interPricing.weightSurcharge,
          oversizedSurcharge: interPricing.oversizedSurcharge,
          deliveryMethodCharge: interPricing.deliveryMethodCharge,
          remoteAreaCharge: interPricing.remoteAreaCharge,
          specialHandlingCharge: interPricing.specialHandlingCharge,
          carrierCost: interPricing.carrierCost,
          sellerContribution: interPricing.sellerContribution,
          marketplaceSubsidy: interPricing.marketplaceSubsidy,
          allowedDeliveryMethods: interPricing.allowedDeliveryMethods,
          estimatedHoursMin: interPricing.estimatedHoursMin,
          estimatedHoursMax: interPricing.estimatedHoursMax,
          expressSupported: interPricing.expressSupported,
          expressSurcharge: interPricing.expressSurcharge,
          transportClass: 'NORMAL',
          vehicleClass: contextConfig.governorateDelivery.allowMotorcycleForInterGovernorate
            ? 'MOTORCYCLE'
            : 'INTERCITY_PARCEL',
          vehicleClassNameAr: 'طرد عادي بين المحافظات',
          vehicleClassNameEn: 'Inter-Governorate Standard Parcel',
          tripsCount: 1,
          utilizationPercent: Math.min(
            100,
            Math.round(
              ((interPricing.actualWeightKg || 1) /
                (contextConfig.governorateDelivery.normalLimits.maxWeightKg || 30.0)) *
                1000,
            ) / 10,
          ),
          fixedHireCost: interPricing.routeBaseFee,
          productHandlingCost: (interPricing.weightSurcharge || 0) + (interPricing.oversizedSurcharge || 0) + (interPricing.specialHandlingCharge || 0),
          originalDeliveryFee: interTotalFee,
          adjustedDeliveryFee: interTotalFee,
          deliveryFeeRefundAmount: 0,
          hasMixedShipments: false,
          subShipments: [stdSubShipment],
        };

        setCached(contextCacheKey, result);
        return result;
      } catch (err: any) {
        return {
          deliveryAvailable: false,
          reason: err?.code || 'ROUTE_NOT_SERVICEABLE',
          distanceKm,
          durationMinutes,
          zoneId: null,
          zoneName: err?.message || 'المسار بين هذه المحافظات غير متاح حالياً',
          baseFee: 0,
          extraSellerFee: 0,
          weightFee: 0,
          slotFee: 0,
          expressFee: 0,
          deliveryDiscount: 0,
          deliveryFee: 0,
          currency,
          pricingVersion,
          isExpress,
        };
      }
    }

    // 2. Check max delivery radius (§32)
    const settings = await this._getSettings();
    const maxRadius = settings.maxDeliveryRadiusKm ?? config.marketplace.maxDeliveryRadiusKm;

    if (distanceKm > maxRadius) {
      return {
        deliveryAvailable: false,
        reason: 'OUTSIDE_DELIVERY_AREA',
        distanceKm,
        durationMinutes,
        zoneId: null,
        zoneName: 'خارج نطاق التوصيل',
        baseFee: 0,
        extraSellerFee: 0,
        weightFee: 0,
        slotFee: 0,
        expressFee: 0,
        deliveryDiscount: 0,
        deliveryFee: 0,
        currency,
        pricingVersion,
        isExpress,
      };
    }


    // 3. Determine pricing zone
    const zone = await this.determineZone(distanceKm);
    if (!zone) {
      return {
        deliveryAvailable: false,
        reason: 'OUTSIDE_DELIVERY_AREA',
        distanceKm,
        durationMinutes,
        zoneId: null,
        zoneName: '',
        baseFee: 0,
        extraSellerFee: 0,
        weightFee: 0,
        slotFee: 0,
        expressFee: 0,
        deliveryDiscount: 0,
        deliveryFee: 0,
        currency,
        pricingVersion,
        isExpress,
      };
    }

    // 4. Compute base fee & distance fee (authoritative separation)
    const baseFee = zone.baseFee;
    let distanceCharge = 0;
    if (zone.extraFeePerKm > 0) {
      const extraKm = Math.max(0, distanceKm - zone.minDistanceKm);
      distanceCharge = Math.round(extraKm * zone.extraFeePerKm);
    }

    // 5. Weight/size fee (respects both explicit weightFeePerKg and configured city context weight adjustment)
    const cityPricing = contextConfig.cityDelivery.pricingRules;
    let effectiveWeightKg = weightKg;
    if (options.heavyItems && options.heavyItems.length > 0) {
      const physicalItems = options.heavyItems.filter((it) => !it.isDigital);
      effectiveWeightKg = physicalItems.reduce((sum, it) => sum + ((it.weightKg || it.packageWeightKg || 0) * (it.quantity || 1)), 0);
    }
    const effectiveWeightRate = weightFeePerKg > 0 ? weightFeePerKg : (cityPricing.extraWeightFeePerKg || 0);
    const weightThreshold = weightFeePerKg > 0 ? 0 : (cityPricing.weightAdjustmentThresholdKg ?? 0);
    const chargeableExtraWeightKg = Math.max(0, effectiveWeightKg - weightThreshold);
    const weightFee = Math.round(chargeableExtraWeightKg * effectiveWeightRate);

    // 6. Express fee (§19)
    const expressFee = (isExpress && settings.expressEnabled) ? settings.expressFeeFixed : 0;

    // 7. Special handling & remote area charges (if applicable)
    const specialHandlingCharge = options.isSpecialHandling ? (cityPricing.specialHandlingFee ?? 500) : 0;
    const remoteAreaCharge = options.isRemoteArea ? (cityPricing.remoteAreaFee ?? 500) : 0;

    // 8. Raw Subtotal before discounts
    let rawCityFee =
      baseFee +
      distanceCharge +
      extraSellerFee +
      weightFee +
      slotFee +
      expressFee +
      specialHandlingCharge +
      remoteAreaCharge;

    // 9. Enforce Minimum & Maximum delivery fee bounds
    const minFee = settings.minDeliveryFee ?? 0;
    const maxFee = settings.maxDeliveryFee ?? null;
    if (minFee > 0 && rawCityFee < minFee) {
      rawCityFee = minFee;
    }
    if (maxFee !== null && maxFee > 0 && rawCityFee > maxFee) {
      rawCityFee = maxFee;
    }

    // 10. Delivery discount
    const deliveryDiscount = Math.min(Math.max(0, discountAmount), rawCityFee);

    // 11. Final authoritative fee
    const deliveryFee = Math.max(0, Math.round(rawCityFee - deliveryDiscount));

    const stdSubShipment: DeliverySubShipment = {
      id: `sub_std_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      shipmentType: 'STANDARD',
      titleAr: 'شحنة الطرود العادية (توصيل محلي)',
      titleEn: 'Standard Local Parcel Shipment',
      items: itemsToAnalyze.map((it) => ({
        productId: it.productId,
        name: it.name,
        quantity: it.quantity,
        weightKg: it.weightKg || undefined,
        sellingUnit: it.sellingUnit || undefined,
        isDigital: false,
      })),
      totalWeightKg: effectiveWeightKg,
      deliveryFee,
      baseFee,
      distanceCharge,
      handlingFee: weightFee + specialHandlingCharge,
      deliveryMode: 'STANDARD_PARCEL',
      allowedDeliveryMethods: [
        { code: 'standard', nameAr: 'توصيل عادي', nameEn: 'Standard Delivery', surcharge: 0, isAvailable: true },
        ...(isExpress ? [{ code: 'express', nameAr: 'توصيل سريع', nameEn: 'Express Delivery', surcharge: expressFee, isAvailable: true }] : []),
      ],
    };

    const result: DeliveryQuoteResult = {
      deliveryAvailable: true,
      deliveryContext: 'CITY_DELIVERY',
      configVersion: ctxConfigVersion,
      quoteExpiresAt,
      distanceKm,
      durationMinutes,
      zoneId: zone.zoneId,
      zoneName: zone.zoneName,
      baseFee,
      distanceCharge,
      extraSellerFee,
      weightFee,
      slotFee,
      expressFee,
      specialHandlingCharge,
      remoteAreaCharge,
      deliveryDiscount,
      ...(discountFundedBy ? { discountFundedBy } : {}),
      deliveryFee,
      currency: zone.currency || currency,
      pricingVersion: versionedPricingVersion,
      isExpress,
      transportClass: 'NORMAL',
      vehicleClass: 'MOTORCYCLE',
      vehicleClassNameAr: 'دراجة نارية (طرود عادية)',
      vehicleClassNameEn: 'Motorcycle Delivery',
      tripsCount: 1,
      utilizationPercent: Math.min(
        100,
        Math.round(
          ((effectiveWeightKg || 1) /
            (contextConfig.cityDelivery.normalLimits.maxWeightKg || 15.0)) *
            1000,
        ) / 10,
      ),
      fixedHireCost: baseFee,
      productHandlingCost: weightFee + specialHandlingCharge,
      originalDeliveryFee: deliveryFee,
      adjustedDeliveryFee: deliveryFee,
      deliveryFeeRefundAmount: 0,
      hasMixedShipments: false,
      subShipments: [stdSubShipment],
    };

    setCached(contextCacheKey, result);
    return result;
  }

  /**
   * Compute multi-vendor delivery fee applying the configured policy.
   * §15: Each seller has an independent location and fee.
   */
  async calculateMultiVendorFee(
    quotes: (DeliveryQuoteResult & { sellerId: string })[],
    policy?: string,
  ): Promise<MultiVendorDeliveryResult> {
    const activePolicy = policy ?? config.marketplace.multiVendorPolicy;
    const currency = config.marketplace.currency;
    const availableQuotes = quotes.filter((q) => q.deliveryAvailable);

    let totalDeliveryFee = 0;

    switch (activePolicy) {
      case 'PER_SELLER':
        // Each seller's fee is charged separately — total is the sum
        totalDeliveryFee = availableQuotes.reduce((sum, q) => sum + q.deliveryFee, 0);
        break;

      case 'MAXIMUM_FEE':
        // Customer pays only the highest fee
        totalDeliveryFee = availableQuotes.reduce((max, q) => Math.max(max, q.deliveryFee), 0);
        break;

      case 'COMBINED': {
        // Combined multi-seller delivery policy: Highest single delivery fee + incremental consolidation fee (500 YER) per extra physical seller
        const physicalQuotes = availableQuotes.filter((q) => !q.isDigital);
        if (physicalQuotes.length === 0) {
          totalDeliveryFee = 0;
        } else if (physicalQuotes.length === 1) {
          totalDeliveryFee = physicalQuotes[0].deliveryFee;
        } else {
          const maxFee = physicalQuotes.reduce((max, q) => Math.max(max, q.deliveryFee), 0);
          const additionalSellers = physicalQuotes.length - 1;
          const incrementalFee = additionalSellers * 500.0;
          totalDeliveryFee = Math.round(maxFee + incrementalFee);
        }
        break;
      }

      case 'FREE_ABOVE_ORDER_VALUE':
        // Handled at checkout level — fee is zero if order value threshold is met
        totalDeliveryFee = 0;
        break;

      default:
        totalDeliveryFee = availableQuotes.reduce((sum, q) => sum + q.deliveryFee, 0);
    }

    return { sellerQuotes: quotes, totalDeliveryFee, currency, policy: activePolicy };
  }

  private _settingsCache: { data: any; expiresAt: number } | null = null;

  private async _getSettings() {
    if (this._settingsCache && Date.now() < this._settingsCache.expiresAt) {
      return this._settingsCache.data;
    }
    let settings = await prisma.deliverySettings.findFirst();
    if (!settings) {
      settings = {
        multiVendorPolicy: config.marketplace.multiVendorPolicy,
        expressEnabled: true,
        expressFeeFixed: config.marketplace.expressFeeFixed,
        maxDeliveryRadiusKm: config.marketplace.maxDeliveryRadiusKm,
        freeDeliveryThreshold: config.marketplace.freeDeliveryThreshold,
        currency: config.marketplace.currency,
      } as any;
    }
    const normalizedSettings = {
      ...settings!,
      expressFeeFixed: TaxMath.toNumber((settings as any).expressFeeFixed ?? config.marketplace.expressFeeFixed),
      freeDeliveryThreshold:
        (settings as any).freeDeliveryThreshold != null
          ? TaxMath.toNumber((settings as any).freeDeliveryThreshold)
          : null,
      minDeliveryFee:
        (settings as any).minDeliveryFee != null
          ? TaxMath.toNumber((settings as any).minDeliveryFee)
          : 0,
      maxDeliveryFee:
        (settings as any).maxDeliveryFee != null
          ? TaxMath.toNumber((settings as any).maxDeliveryFee)
          : null,
    };
    this._settingsCache = { data: normalizedSettings, expiresAt: Date.now() + 60_000 };
    return normalizedSettings;
  }

  clearCache(): void {
    _pricingVersionRevision += 1;
    _quoteCache.clear();
    _distanceCache.clear();
    this._zonesCache = null;
    this._settingsCache = null;
    deliveryContextConfigService.invalidateCache();
  }
}

// Singleton
export const deliveryFeeService = new DeliveryFeeService();

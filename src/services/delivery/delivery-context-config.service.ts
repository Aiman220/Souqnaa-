/**
 * DeliveryContextConfigService — Unified, independent CITY_DELIVERY and GOVERNORATE_DELIVERY
 * configuration engine with draft/publish, versioning, and audit logging.
 *
 * Preserves existing production configurations in DeliverySettings, HeavyVehicleClass,
 * DeliveryZonePricing, and InterGovernorateRoute without overwriting them with proposed defaults.
 */

import { prisma } from '../../database/prisma';
import { config } from '../../config';
import { TaxMath } from '../../modules/tax/tax.math';

export type DeliveryContextType = 'CITY_DELIVERY' | 'GOVERNORATE_DELIVERY';

export type CityVehicleTier =
  | 'MOTORCYCLE'
  | 'SMALL_VEHICLE'
  | 'MEDIUM_TRANSPORT'
  | 'HEAVY_OR_SPECIAL_TRANSPORT';

export interface NormalDeliveryLimitsConfig {
  maxWeightKg: number;
  maxLengthCm: number;
  maxWidthCm: number;
  maxHeightCm: number;
  maxVolumeLiters: number;
}

export interface ContextVehicleCapacityConfig {
  code: string;
  tier: CityVehicleTier;
  nameAr: string;
  nameEn: string;
  isAvailable: boolean;
  maxWeightKg: number;
  maxLengthCm: number;
  maxWidthCm: number;
  maxHeightCm: number;
  maxVolumeLiters: number;
  maxVolumeCbm: number;
  priority: number;
}

export interface CityDeliveryContextConfig {
  enabled: boolean;
  normalLimits: NormalDeliveryLimitsConfig;
  vehicleCapacities: Record<string, ContextVehicleCapacityConfig>;
  heavyTransport: {
    enabled: boolean;
    requireManualQuoteOnMissingSpecs: boolean;
    requireManualQuoteOnExceedingCapacity: boolean;
    allowExpress: boolean;
    maxTripsPerOrder: number;
  };
  pricingRules: {
    preserveExistingZonePricing: boolean;
    extraWeightFeePerKg: number;
    weightAdjustmentThresholdKg: number;
    oversizedSurcharge: number;
    specialHandlingFee: number;
    remoteAreaFee: number;
    expressEnabled: boolean;
    expressFeeFixed: number;
    minDeliveryFee: number;
    maxDeliveryFee: number | null;
  };
}

export interface GovernorateDeliveryContextConfig {
  enabled: boolean;
  normalLimits: NormalDeliveryLimitsConfig;
  allowMotorcycleForInterGovernorate: boolean;
  vehicleCapacities: Record<string, ContextVehicleCapacityConfig>;
  heavyTransport: {
    enabled: boolean;
    requireActiveRoute: boolean;
    requireManualQuoteOnMissingSpecs: boolean;
    requireManualQuoteOnExceedingCapacity: boolean;
    allowExpress: boolean;
    maxTripsPerOrder: number;
  };
  pricingRules: {
    preserveExistingRoutePricing: boolean;
    oversizedSurcharge: number;
    specialHandlingFee: number;
    remoteAreaFee: number;
  };
}

export interface UnifiedDeliveryContextConfig {
  configVersion: number;
  status: 'DRAFT' | 'PUBLISHED';
  publishedAt: string | null;
  publishedBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
  quoteTtlMinutes: number;
  cityDelivery: CityDeliveryContextConfig;
  governorateDelivery: GovernorateDeliveryContextConfig;
}

export interface DeliveryConfigAuditEntry {
  id: string;
  action: string;
  version: number;
  changedBy: string | null;
  reason?: string | null;
  createdAt: string;
}

const PUBLISHED_SETTING_KEY = 'delivery_context_config_published';
const DRAFT_SETTING_KEY = 'delivery_context_config_draft';
const CACHE_TTL_MS = 60_000;

export const PROPOSED_CITY_NORMAL_DEFAULTS: NormalDeliveryLimitsConfig = {
  maxWeightKg: 15.0,
  maxLengthCm: 60.0,
  maxWidthCm: 40.0,
  maxHeightCm: 40.0,
  maxVolumeLiters: 96.0, // 0.096 m³
};

export const PROPOSED_GOVERNORATE_NORMAL_DEFAULTS: NormalDeliveryLimitsConfig = {
  maxWeightKg: 30.0,
  maxLengthCm: 100.0,
  maxWidthCm: 50.0,
  maxHeightCm: 50.0,
  maxVolumeLiters: 250.0, // 0.250 m³
};

export function buildProposedDefaultUnifiedConfig(): UnifiedDeliveryContextConfig {
  const nowIso = new Date().toISOString();
  return {
    configVersion: 1,
    status: 'PUBLISHED',
    publishedAt: nowIso,
    publishedBy: 'SYSTEM_DEFAULT',
    updatedAt: nowIso,
    updatedBy: 'SYSTEM_DEFAULT',
    quoteTtlMinutes: 15,
    cityDelivery: {
      enabled: true,
      normalLimits: { ...PROPOSED_CITY_NORMAL_DEFAULTS },
      vehicleCapacities: {
        MOTORCYCLE: {
          code: 'MOTORCYCLE',
          tier: 'MOTORCYCLE',
          nameAr: 'دراجة نارية (طرود عادية)',
          nameEn: 'Motorcycle Delivery',
          isAvailable: true,
          maxWeightKg: 15.0,
          maxLengthCm: 60.0,
          maxWidthCm: 40.0,
          maxHeightCm: 40.0,
          maxVolumeLiters: 96.0,
          maxVolumeCbm: 0.096,
          priority: 0,
        },
        SMALL_VEHICLE: {
          code: 'SMALL_VEHICLE',
          tier: 'SMALL_VEHICLE',
          nameAr: 'مركبة صغيرة / فان (بضائع متوسطة)',
          nameEn: 'Small Vehicle / Cargo Van',
          isAvailable: true,
          maxWeightKg: 50.0,
          maxLengthCm: 140.0,
          maxWidthCm: 120.0,
          maxHeightCm: 110.0,
          maxVolumeLiters: 800.0,
          maxVolumeCbm: 0.8,
          priority: 1,
        },
        MEDIUM_TRANSPORT: {
          code: 'MEDIUM_TRANSPORT',
          tier: 'MEDIUM_TRANSPORT',
          nameAr: 'نقل متوسط (حتى 50 كجم)',
          nameEn: 'Medium Transport',
          isAvailable: true,
          maxWeightKg: 50.0,
          maxLengthCm: 140.0,
          maxWidthCm: 120.0,
          maxHeightCm: 110.0,
          maxVolumeLiters: 800.0,
          maxVolumeCbm: 0.8,
          priority: 2,
        },
        HEAVY_OR_SPECIAL_TRANSPORT: {
          code: 'HEAVY_OR_SPECIAL_TRANSPORT',
          tier: 'HEAVY_OR_SPECIAL_TRANSPORT',
          nameAr: 'نقل ثقيل وخاص',
          nameEn: 'Heavy or Special Transport',
          isAvailable: true,
          maxWeightKg: 50000.0,
          maxLengthCm: 1600.0,
          maxWidthCm: 300.0,
          maxHeightCm: 320.0,
          maxVolumeLiters: 100000.0,
          maxVolumeCbm: 100.0,
          priority: 3,
        },
      },
      heavyTransport: {
        enabled: true,
        requireManualQuoteOnMissingSpecs: true,
        requireManualQuoteOnExceedingCapacity: true,
        allowExpress: false,
        maxTripsPerOrder: 10,
      },
      pricingRules: {
        preserveExistingZonePricing: true,
        extraWeightFeePerKg: 0,
        weightAdjustmentThresholdKg: 15.0,
        oversizedSurcharge: 0,
        specialHandlingFee: 500,
        remoteAreaFee: 500,
        expressEnabled: true,
        expressFeeFixed: config.marketplace.expressFeeFixed || 500,
        minDeliveryFee: 0,
        maxDeliveryFee: null,
      },
    },
    governorateDelivery: {
      enabled: true,
      normalLimits: { ...PROPOSED_GOVERNORATE_NORMAL_DEFAULTS },
      allowMotorcycleForInterGovernorate: false,
      vehicleCapacities: {
        SMALL_VEHICLE: {
          code: 'SMALL_VEHICLE',
          tier: 'SMALL_VEHICLE',
          nameAr: 'مركبة صغيرة / فان بين المحافظات',
          nameEn: 'Inter-Governorate Small Vehicle',
          isAvailable: true,
          maxWeightKg: 350.0,
          maxLengthCm: 160.0,
          maxWidthCm: 120.0,
          maxHeightCm: 110.0,
          maxVolumeLiters: 1500.0,
          maxVolumeCbm: 1.5,
          priority: 1,
        },
        PICKUP_1T: {
          code: 'PICKUP_1T',
          tier: 'HEAVY_OR_SPECIAL_TRANSPORT',
          nameAr: 'شاحنة صغيرة / ونيت (1 طن)',
          nameEn: 'Pickup Truck 1 Ton',
          isAvailable: true,
          maxWeightKg: 1000.0,
          maxLengthCm: 220.0,
          maxWidthCm: 160.0,
          maxHeightCm: 140.0,
          maxVolumeLiters: 3500.0,
          maxVolumeCbm: 3.5,
          priority: 2,
        },
        LIGHT_TRUCK_3T: {
          code: 'LIGHT_TRUCK_3T',
          tier: 'HEAVY_OR_SPECIAL_TRANSPORT',
          nameAr: 'شاحنة خفيفة 3 طن (دينا)',
          nameEn: 'Light Truck 3 Ton (Dyna)',
          isAvailable: true,
          maxWeightKg: 3000.0,
          maxLengthCm: 420.0,
          maxWidthCm: 200.0,
          maxHeightCm: 200.0,
          maxVolumeLiters: 12000.0,
          maxVolumeCbm: 12.0,
          priority: 3,
        },
        MEDIUM_TRUCK_5T: {
          code: 'MEDIUM_TRUCK_5T',
          tier: 'HEAVY_OR_SPECIAL_TRANSPORT',
          nameAr: 'شاحنة متوسطة 5 طن',
          nameEn: 'Medium Truck 5 Ton',
          isAvailable: true,
          maxWeightKg: 5000.0,
          maxLengthCm: 600.0,
          maxWidthCm: 220.0,
          maxHeightCm: 220.0,
          maxVolumeLiters: 20000.0,
          maxVolumeCbm: 20.0,
          priority: 4,
        },
        HEAVY_TRUCK_10T: {
          code: 'HEAVY_TRUCK_10T',
          tier: 'HEAVY_OR_SPECIAL_TRANSPORT',
          nameAr: 'شاحنة ثقيلة 10 طن',
          nameEn: 'Heavy Truck 10 Ton',
          isAvailable: true,
          maxWeightKg: 10000.0,
          maxLengthCm: 800.0,
          maxWidthCm: 240.0,
          maxHeightCm: 240.0,
          maxVolumeLiters: 35000.0,
          maxVolumeCbm: 35.0,
          priority: 5,
        },
        TRAILER_30T: {
          code: 'TRAILER_30T',
          tier: 'HEAVY_OR_SPECIAL_TRANSPORT',
          nameAr: 'قاطرة / تريلا 30 طن',
          nameEn: 'Semi-Trailer 30 Ton',
          isAvailable: true,
          maxWeightKg: 30000.0,
          maxLengthCm: 1360.0,
          maxWidthCm: 245.0,
          maxHeightCm: 260.0,
          maxVolumeLiters: 65000.0,
          maxVolumeCbm: 65.0,
          priority: 6,
        },
        FLATBED: {
          code: 'FLATBED',
          tier: 'HEAVY_OR_SPECIAL_TRANSPORT',
          nameAr: 'سطحة مخصصة للرخام والحديد (15 طن)',
          nameEn: 'Flatbed Carrier 15 Ton',
          isAvailable: true,
          maxWeightKg: 15000.0,
          maxLengthCm: 900.0,
          maxWidthCm: 250.0,
          maxHeightCm: 250.0,
          maxVolumeLiters: 40000.0,
          maxVolumeCbm: 40.0,
          priority: 7,
        },
        LOWBED: {
          code: 'LOWBED',
          tier: 'HEAVY_OR_SPECIAL_TRANSPORT',
          nameAr: 'لوبد نقل معدات ثقيلة (50 طن)',
          nameEn: 'Lowbed Heavy Equipment Carrier 50 Ton',
          isAvailable: true,
          maxWeightKg: 50000.0,
          maxLengthCm: 1600.0,
          maxWidthCm: 300.0,
          maxHeightCm: 320.0,
          maxVolumeLiters: 100000.0,
          maxVolumeCbm: 100.0,
          priority: 8,
        },
      },
      heavyTransport: {
        enabled: true,
        requireActiveRoute: true,
        requireManualQuoteOnMissingSpecs: true,
        requireManualQuoteOnExceedingCapacity: true,
        allowExpress: false,
        maxTripsPerOrder: 10,
      },
      pricingRules: {
        preserveExistingRoutePricing: true,
        oversizedSurcharge: 1000,
        specialHandlingFee: 400,
        remoteAreaFee: 600,
      },
    },
  };
}

function deepMergeConfig(
  base: UnifiedDeliveryContextConfig,
  patch: Partial<UnifiedDeliveryContextConfig> | Record<string, any>,
): UnifiedDeliveryContextConfig {
  const next: UnifiedDeliveryContextConfig = JSON.parse(JSON.stringify(base));
  if (!patch || typeof patch !== 'object') return next;

  if (patch.quoteTtlMinutes !== undefined) {
    const ttl = Number(patch.quoteTtlMinutes);
    if (Number.isFinite(ttl) && ttl >= 1 && ttl <= 1440) {
      next.quoteTtlMinutes = ttl;
    }
  }

  if (patch.cityDelivery && typeof patch.cityDelivery === 'object') {
    const c = patch.cityDelivery;
    if (c.enabled !== undefined) next.cityDelivery.enabled = Boolean(c.enabled);
    if (c.normalLimits && typeof c.normalLimits === 'object') {
      next.cityDelivery.normalLimits = sanitizeNormalLimits(
        c.normalLimits,
        next.cityDelivery.normalLimits,
      );
    }
    if (c.vehicleCapacities && typeof c.vehicleCapacities === 'object') {
      for (const [code, v] of Object.entries(c.vehicleCapacities)) {
        if (!v || typeof v !== 'object') continue;
        const existing = next.cityDelivery.vehicleCapacities[code] || {
          code,
          tier: (v as any).tier || 'HEAVY_OR_SPECIAL_TRANSPORT',
          nameAr: (v as any).nameAr || code,
          nameEn: (v as any).nameEn || code,
          isAvailable: true,
          maxWeightKg: 50,
          maxLengthCm: 140,
          maxWidthCm: 120,
          maxHeightCm: 110,
          maxVolumeLiters: 800,
          maxVolumeCbm: 0.8,
          priority: 10,
        };
        next.cityDelivery.vehicleCapacities[code] = sanitizeVehicleCap(v, existing);
      }
    }
    if (c.heavyTransport && typeof c.heavyTransport === 'object') {
      next.cityDelivery.heavyTransport = {
        ...next.cityDelivery.heavyTransport,
        ...c.heavyTransport,
      };
    }
    if (c.pricingRules && typeof c.pricingRules === 'object') {
      next.cityDelivery.pricingRules = {
        ...next.cityDelivery.pricingRules,
        ...c.pricingRules,
      };
    }
  }

  if (patch.governorateDelivery && typeof patch.governorateDelivery === 'object') {
    const g = patch.governorateDelivery;
    if (g.enabled !== undefined) next.governorateDelivery.enabled = Boolean(g.enabled);
    if (g.allowMotorcycleForInterGovernorate !== undefined) {
      next.governorateDelivery.allowMotorcycleForInterGovernorate = Boolean(
        g.allowMotorcycleForInterGovernorate,
      );
    }
    if (g.normalLimits && typeof g.normalLimits === 'object') {
      next.governorateDelivery.normalLimits = sanitizeNormalLimits(
        g.normalLimits,
        next.governorateDelivery.normalLimits,
      );
    }
    if (g.vehicleCapacities && typeof g.vehicleCapacities === 'object') {
      for (const [code, v] of Object.entries(g.vehicleCapacities)) {
        if (!v || typeof v !== 'object') continue;
        const existing = next.governorateDelivery.vehicleCapacities[code] || {
          code,
          tier: (v as any).tier || 'HEAVY_OR_SPECIAL_TRANSPORT',
          nameAr: (v as any).nameAr || code,
          nameEn: (v as any).nameEn || code,
          isAvailable: true,
          maxWeightKg: 1000,
          maxLengthCm: 220,
          maxWidthCm: 160,
          maxHeightCm: 140,
          maxVolumeLiters: 3500,
          maxVolumeCbm: 3.5,
          priority: 10,
        };
        next.governorateDelivery.vehicleCapacities[code] = sanitizeVehicleCap(v, existing);
      }
    }
    if (g.heavyTransport && typeof g.heavyTransport === 'object') {
      next.governorateDelivery.heavyTransport = {
        ...next.governorateDelivery.heavyTransport,
        ...g.heavyTransport,
      };
    }
    if (g.pricingRules && typeof g.pricingRules === 'object') {
      next.governorateDelivery.pricingRules = {
        ...next.governorateDelivery.pricingRules,
        ...g.pricingRules,
      };
    }
  }

  return next;
}

function sanitizeNormalLimits(
  incoming: Record<string, any>,
  fallback: NormalDeliveryLimitsConfig,
): NormalDeliveryLimitsConfig {
  const num = (val: any, fb: number) => {
    const parsed = Number(val);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fb;
  };
  const maxVolumeLiters = incoming.maxVolumeLiters !== undefined
    ? num(incoming.maxVolumeLiters, fallback.maxVolumeLiters)
    : (incoming.maxVolumeCbm !== undefined
        ? num(incoming.maxVolumeCbm, fallback.maxVolumeLiters / 1000) * 1000
        : fallback.maxVolumeLiters);

  return {
    maxWeightKg: num(incoming.maxWeightKg, fallback.maxWeightKg),
    maxLengthCm: num(incoming.maxLengthCm, fallback.maxLengthCm),
    maxWidthCm: num(incoming.maxWidthCm, fallback.maxWidthCm),
    maxHeightCm: num(incoming.maxHeightCm, fallback.maxHeightCm),
    maxVolumeLiters,
  };
}

function sanitizeVehicleCap(
  incoming: Record<string, any>,
  fallback: ContextVehicleCapacityConfig,
): ContextVehicleCapacityConfig {
  const num = (val: any, fb: number) => {
    const parsed = Number(val);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fb;
  };

  let maxVolumeLiters = fallback.maxVolumeLiters;
  let maxVolumeCbm = fallback.maxVolumeCbm;

  if (incoming.maxVolumeLiters !== undefined && Number(incoming.maxVolumeLiters) > 0) {
    maxVolumeLiters = num(incoming.maxVolumeLiters, fallback.maxVolumeLiters);
    maxVolumeCbm = Math.round((maxVolumeLiters / 1000) * 10000) / 10000;
  } else if (incoming.maxVolumeCbm !== undefined && Number(incoming.maxVolumeCbm) > 0) {
    maxVolumeCbm = num(incoming.maxVolumeCbm, fallback.maxVolumeCbm);
    maxVolumeLiters = Math.round(maxVolumeCbm * 1000 * 100) / 100;
  }

  return {
    code: String(incoming.code || fallback.code).trim().toUpperCase(),
    tier: (incoming.tier || fallback.tier) as CityVehicleTier,
    nameAr: incoming.nameAr ? String(incoming.nameAr) : fallback.nameAr,
    nameEn: incoming.nameEn ? String(incoming.nameEn) : fallback.nameEn,
    isAvailable: incoming.isAvailable !== undefined ? Boolean(incoming.isAvailable) : fallback.isAvailable,
    maxWeightKg: num(incoming.maxWeightKg, fallback.maxWeightKg),
    maxLengthCm: num(incoming.maxLengthCm, fallback.maxLengthCm),
    maxWidthCm: num(incoming.maxWidthCm, fallback.maxWidthCm),
    maxHeightCm: num(incoming.maxHeightCm, fallback.maxHeightCm),
    maxVolumeLiters,
    maxVolumeCbm,
    priority: incoming.priority !== undefined ? Number(incoming.priority) : fallback.priority,
  };
}

export class DeliveryContextConfigService {
  private static instance: DeliveryContextConfigService;
  private publishedCache: { data: UnifiedDeliveryContextConfig; expiresAt: number } | null = null;
  private draftCache: { data: UnifiedDeliveryContextConfig | null; expiresAt: number } | null = null;
  private overrideConfig: UnifiedDeliveryContextConfig | null = null;

  public static getInstance(): DeliveryContextConfigService {
    if (!DeliveryContextConfigService.instance) {
      DeliveryContextConfigService.instance = new DeliveryContextConfigService();
    }
    return DeliveryContextConfigService.instance;
  }

  public invalidateCache(): void {
    this.publishedCache = null;
    this.draftCache = null;
  }

  /**
   * Used exclusively in isolated unit tests when DB is intentionally disconnected.
   */
  public setInMemoryTestConfig(cfg: UnifiedDeliveryContextConfig | null): void {
    this.overrideConfig = cfg;
    this.invalidateCache();
  }

  /**
   * Loads the authoritative PUBLISHED unified delivery context configuration.
   * Preserves existing DB DeliverySettings and HeavyVehicleClass records when no
   * dedicated published SystemSetting override exists yet.
   */
  public async getPublishedConfig(): Promise<UnifiedDeliveryContextConfig> {
    if (this.overrideConfig) {
      return this.overrideConfig;
    }
    if (this.publishedCache && Date.now() < this.publishedCache.expiresAt) {
      return this.publishedCache.data;
    }

    const base = buildProposedDefaultUnifiedConfig();
    let hydrated = base;

    try {
      const [publishedSetting, deliverySettings, dbVehicles] = await Promise.all([
        prisma.systemSetting.findUnique({ where: { key: PUBLISHED_SETTING_KEY } }),
        prisma.deliverySettings.findFirst(),
        prisma.heavyVehicleClass.findMany({ orderBy: { priority: 'asc' } }),
      ]);

      // Preserve existing DeliverySettings values (express, fees) without overwriting
      if (deliverySettings) {
        hydrated.cityDelivery.pricingRules.expressEnabled = deliverySettings.expressEnabled;
        hydrated.cityDelivery.pricingRules.expressFeeFixed = TaxMath.toNumber(
          deliverySettings.expressFeeFixed ?? config.marketplace.expressFeeFixed,
        );
      }

      // Preserve existing DB HeavyVehicleClass configurations where present
      if (Array.isArray(dbVehicles) && dbVehicles.length > 0) {
        for (const v of dbVehicles) {
          const code = String(v.code || '').trim().toUpperCase();
          if (!code) continue;
          const existingCityCap = hydrated.cityDelivery.vehicleCapacities[code];
          if (existingCityCap) {
            hydrated.cityDelivery.vehicleCapacities[code] = {
              ...existingCityCap,
              isAvailable: Boolean(v.isActive),
              maxWeightKg: Number(v.maxWeightKg) > 0 ? Number(v.maxWeightKg) : existingCityCap.maxWeightKg,
              maxLengthCm: Number(v.maxLengthCm) > 0 ? Number(v.maxLengthCm) : existingCityCap.maxLengthCm,
              maxWidthCm: Number(v.maxWidthCm) > 0 ? Number(v.maxWidthCm) : existingCityCap.maxWidthCm,
              maxHeightCm: Number(v.maxHeightCm) > 0 ? Number(v.maxHeightCm) : existingCityCap.maxHeightCm,
              maxVolumeCbm: Number(v.maxVolumeCbm) > 0 ? Number(v.maxVolumeCbm) : existingCityCap.maxVolumeCbm,
              maxVolumeLiters: Number(v.maxVolumeCbm) > 0
                ? Math.round(Number(v.maxVolumeCbm) * 1000 * 100) / 100
                : existingCityCap.maxVolumeLiters,
            };
          }
          // For MOTORCYCLE in DB, preserve its existing maxWeightKg (e.g. 15 kg) in city normalLimits
          if (code === 'MOTORCYCLE' && Number(v.maxWeightKg) > 0) {
            hydrated.cityDelivery.normalLimits.maxWeightKg = Number(v.maxWeightKg);
          }

          // Governorate vehicles (except motorcycle unless explicitly enabled)
          if (code !== 'MOTORCYCLE') {
            const existingGovCap = hydrated.governorateDelivery.vehicleCapacities[code];
            hydrated.governorateDelivery.vehicleCapacities[code] = {
              ...(existingGovCap || {
                code,
                tier: code === 'SMALL_VEHICLE' ? 'SMALL_VEHICLE' : 'HEAVY_OR_SPECIAL_TRANSPORT',
                nameAr: v.nameAr || code,
                nameEn: v.nameEn || code,
                isAvailable: Boolean(v.isActive),
                maxWeightKg: Number(v.maxWeightKg) || 1000,
                maxLengthCm: Number(v.maxLengthCm) || 220,
                maxWidthCm: Number(v.maxWidthCm) || 160,
                maxHeightCm: Number(v.maxHeightCm) || 140,
                maxVolumeCbm: Number(v.maxVolumeCbm) || 3.5,
                maxVolumeLiters: Math.round((Number(v.maxVolumeCbm) || 3.5) * 1000),
                priority: Number(v.priority) || 5,
              }),
              isAvailable: Boolean(v.isActive),
              maxWeightKg: Number(v.maxWeightKg) > 0 ? Number(v.maxWeightKg) : (existingGovCap?.maxWeightKg || 1000),
              maxLengthCm: Number(v.maxLengthCm) > 0 ? Number(v.maxLengthCm) : (existingGovCap?.maxLengthCm || 220),
              maxWidthCm: Number(v.maxWidthCm) > 0 ? Number(v.maxWidthCm) : (existingGovCap?.maxWidthCm || 160),
              maxHeightCm: Number(v.maxHeightCm) > 0 ? Number(v.maxHeightCm) : (existingGovCap?.maxHeightCm || 140),
              maxVolumeCbm: Number(v.maxVolumeCbm) > 0 ? Number(v.maxVolumeCbm) : (existingGovCap?.maxVolumeCbm || 3.5),
              maxVolumeLiters: Number(v.maxVolumeCbm) > 0
                ? Math.round(Number(v.maxVolumeCbm) * 1000 * 100) / 100
                : (existingGovCap?.maxVolumeLiters || 3500),
            };
          }
        }
      }

      // If admin has explicitly saved/published unified context config, apply it on top
      // so published context-specific rules take authoritative precedence without overwriting.
      if (publishedSetting?.value) {
        const parsed = JSON.parse(publishedSetting.value);
        hydrated = deepMergeConfig(hydrated, parsed);
        hydrated.configVersion = Number(parsed.configVersion) || 1;
        hydrated.status = 'PUBLISHED';
        hydrated.publishedAt = parsed.publishedAt || hydrated.publishedAt;
        hydrated.publishedBy = parsed.publishedBy || hydrated.publishedBy;
        hydrated.updatedAt = parsed.updatedAt || hydrated.updatedAt;
        hydrated.updatedBy = parsed.updatedBy || hydrated.updatedBy;
      }
    } catch (_) {
      // Safe fallback to hydrated defaults when DB is unavailable (e.g., pure unit tests)
    }

    this.publishedCache = { data: hydrated, expiresAt: Date.now() + CACHE_TTL_MS };
    return hydrated;
  }

  /**
   * Returns both published and draft (if any) configurations for Admin management.
   */
  public async getAdminConfigState(): Promise<{
    published: UnifiedDeliveryContextConfig;
    draft: UnifiedDeliveryContextConfig | null;
    hasUnpublishedDraft: boolean;
    auditLogs: DeliveryConfigAuditEntry[];
  }> {
    const published = await this.getPublishedConfig();
    let draft: UnifiedDeliveryContextConfig | null = null;
    let auditLogs: DeliveryConfigAuditEntry[] = [];

    try {
      const [draftRec, logs] = await Promise.all([
        prisma.systemSetting.findUnique({ where: { key: DRAFT_SETTING_KEY } }),
        prisma.auditLog.findMany({
          where: { resource: 'delivery_context_config' },
          orderBy: { createdAt: 'desc' },
          take: 25,
        }),
      ]);

      if (draftRec?.value) {
        const parsedDraft = JSON.parse(draftRec.value);
        draft = deepMergeConfig(published, parsedDraft);
        draft.status = 'DRAFT';
        draft.configVersion = Number(parsedDraft.configVersion) || published.configVersion;
        draft.updatedAt = parsedDraft.updatedAt || draftRec.updatedAt.toISOString();
        draft.updatedBy = parsedDraft.updatedBy || null;
      }

      auditLogs = logs.map((l) => {
        let details: any = {};
        try {
          details = l.details ? JSON.parse(l.details) : {};
        } catch {}
        return {
          id: l.id,
          action: l.action,
          version: Number(details.configVersion) || published.configVersion,
          changedBy: l.userId || null,
          reason: details.reason || null,
          createdAt: l.createdAt.toISOString(),
        };
      });
    } catch (_) {}

    return {
      published,
      draft,
      hasUnpublishedDraft: draft !== null,
      auditLogs,
    };
  }

  /**
   * Saves changes to DRAFT (without altering live PUBLISHED quotes until published).
   */
  public async saveDraft(
    patch: Partial<UnifiedDeliveryContextConfig> | Record<string, any>,
    actor?: { userId?: string; ipAddress?: string; userAgent?: string; reason?: string },
  ): Promise<UnifiedDeliveryContextConfig> {
    const state = await this.getAdminConfigState();
    const base = state.draft || state.published;
    const merged = deepMergeConfig(base, patch);
    merged.status = 'DRAFT';
    merged.configVersion = state.published.configVersion;
    merged.updatedAt = new Date().toISOString();
    merged.updatedBy = actor?.userId || 'ADMIN';

    await prisma.systemSetting.upsert({
      where: { key: DRAFT_SETTING_KEY },
      update: {
        value: JSON.stringify(merged),
        type: 'json',
        group: 'delivery',
      },
      create: {
        key: DRAFT_SETTING_KEY,
        value: JSON.stringify(merged),
        type: 'json',
        group: 'delivery',
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: actor?.userId || null,
        action: 'DELIVERY_CONTEXT_DRAFT_SAVED',
        resource: 'delivery_context_config',
        ipAddress: actor?.ipAddress || null,
        userAgent: actor?.userAgent || null,
        details: JSON.stringify({
          configVersion: merged.configVersion,
          reason: actor?.reason || 'Admin saved delivery context draft',
          cityNormalLimits: merged.cityDelivery.normalLimits,
          governorateNormalLimits: merged.governorateDelivery.normalLimits,
        }),
      },
    });

    this.draftCache = null;
    return merged;
  }

  /**
   * Publishes either the existing DRAFT or a direct configuration payload,
   * atomically incrementing configVersion, recording an AuditLog entry,
   * and clearing caches so active checkout quotes invalidate immediately.
   */
  public async publishConfig(
    patchOrNull: Partial<UnifiedDeliveryContextConfig> | Record<string, any> | null,
    actor?: { userId?: string; ipAddress?: string; userAgent?: string; reason?: string },
  ): Promise<UnifiedDeliveryContextConfig> {
    const state = await this.getAdminConfigState();
    const startingConfig = state.draft || state.published;
    const nextConfig = patchOrNull ? deepMergeConfig(startingConfig, patchOrNull) : JSON.parse(JSON.stringify(startingConfig));

    const nextVersion = (state.published.configVersion || 1) + 1;
    const nowIso = new Date().toISOString();

    nextConfig.configVersion = nextVersion;
    nextConfig.status = 'PUBLISHED';
    nextConfig.publishedAt = nowIso;
    nextConfig.publishedBy = actor?.userId || 'ADMIN';
    nextConfig.updatedAt = nowIso;
    nextConfig.updatedBy = actor?.userId || 'ADMIN';

    await prisma.$transaction(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key: PUBLISHED_SETTING_KEY },
        update: {
          value: JSON.stringify(nextConfig),
          type: 'json',
          group: 'delivery',
        },
        create: {
          key: PUBLISHED_SETTING_KEY,
          value: JSON.stringify(nextConfig),
          type: 'json',
          group: 'delivery',
        },
      });

      // Clear pending draft after successful publish
      await tx.systemSetting.deleteMany({
        where: { key: DRAFT_SETTING_KEY },
      });

      await tx.auditLog.create({
        data: {
          userId: actor?.userId || null,
          action: 'DELIVERY_CONTEXT_CONFIG_PUBLISHED',
          resource: 'delivery_context_config',
          ipAddress: actor?.ipAddress || null,
          userAgent: actor?.userAgent || null,
          details: JSON.stringify({
            previousVersion: state.published.configVersion,
            configVersion: nextVersion,
            reason: actor?.reason || 'Admin published delivery context configuration',
            oldCityNormal: state.published.cityDelivery.normalLimits,
            newCityNormal: nextConfig.cityDelivery.normalLimits,
            oldGovernorateNormal: state.published.governorateDelivery.normalLimits,
            newGovernorateNormal: nextConfig.governorateDelivery.normalLimits,
          }),
        },
      });
    });

    this.invalidateCache();
    return nextConfig;
  }
}

export const deliveryContextConfigService = DeliveryContextConfigService.getInstance();

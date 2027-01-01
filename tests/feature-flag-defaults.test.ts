/**
 * SOUQNAA — Feature Flag Default States & Tax Dependency Verification Suite
 *
 * Non-destructive automated verification suite (uses in-memory Prisma/Socket stubs;
 * never modifies production databases or historical records).
 *
 * Verifies:
 * 1. The four requested sensitive flags default to false on fresh installations.
 * 2. All other ordinary feature flags default to true (with the 8 explicitly retained false flags preserved).
 * 3. Existing administrator-configured values are preserved during ensureInitialized().
 * 4. Missing database rows fall back to the canonical DEFAULT_FEATURE_FLAGS values.
 * 5. Tax dependency restrictions (tax_engine_enabled gating) remain enforced in both
 *    RemoteConfigService and TaxEngine.calculateCartTax().
 * 6. Configuration changes propagate cleanly after cache invalidation and broadcast WebSocket events.
 * 7. Unrelated features and metadata remain intact.
 */

import assert from 'node:assert/strict';
import { prisma } from '../src/database/prisma';
import { DEFAULT_FEATURE_FLAGS } from '../src/modules/remote-config/feature-flags.defaults';
import { RemoteConfigService } from '../src/modules/remote-config/remote-config.service';
import { supportedAreasService } from '../src/modules/locations/supported-areas.service';
import { launcherCampaignService } from '../src/modules/remote-config/launcher-campaign.service';
import { SocketService } from '../src/services/websocket/socket.service';
import { TaxEngine } from '../src/modules/tax/tax.service';
import { TaxRuleResolver } from '../src/modules/tax/tax-rule-resolver.service';
import {
  DiscountTaxTreatment,
  Prisma,
  RoundingLevel,
  RoundingStrategy,
  TaxCalculationMethod,
  TaxTargetType,
} from '@prisma/client';

const REQUIRED_SENSITIVE_DEFAULT_OFF_FLAGS = [
  'city_based_product_discovery',
  'tax_on_shipping_enabled',
  'tax_on_platform_fees_enabled',
  'tax_inclusive_prices',
] as const;

const EXPLICITLY_RETAINED_DEFAULT_OFF_FLAGS = [
  'online_payment',
  'electronic_wallet_providers',
  'coins_rewards',
  'maintenance_mode_enabled',
  'scheduled_delivery',
  'express_delivery',
  'free_delivery_campaigns',
  'analytics_ai_enabled',
] as const;

const ALL_EXPECTED_OFF_FLAGS = new Set<string>([
  ...REQUIRED_SENSITIVE_DEFAULT_OFF_FLAGS,
  ...EXPLICITLY_RETAINED_DEFAULT_OFF_FLAGS,
]);

type MockFlagRow = {
  id: string;
  key: string;
  enabled: boolean;
  displayNameAr: string;
  displayNameEn: string;
  descriptionAr: string | null;
  descriptionEn: string | null;
  maintenanceMessageAr: string | null;
  maintenanceMessageEn: string | null;
  isSensitive: boolean;
  rolloutPercentage: number;
  startDate: Date | null;
  endDate: Date | null;
  platforms: string;
  dependencies: string;
  metadata: string;
  configVersion: number;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function makeFlagRow(
  key: string,
  enabled: boolean,
  overrides: Partial<MockFlagRow> = {}
): MockFlagRow {
  const def = DEFAULT_FEATURE_FLAGS.find((f) => f.key === key);
  const now = new Date('2027-01-01T00:00:00.000Z');
  return {
    id: `mock-${key}`,
    key,
    enabled,
    displayNameAr: def?.displayNameAr || key,
    displayNameEn: def?.displayNameEn || key,
    descriptionAr: def?.descriptionAr || null,
    descriptionEn: def?.descriptionEn || null,
    maintenanceMessageAr: def?.maintenanceMessageAr || null,
    maintenanceMessageEn: def?.maintenanceMessageEn || null,
    isSensitive: def?.isSensitive ?? false,
    rolloutPercentage: def?.rolloutPercentage ?? 100,
    startDate: null,
    endDate: null,
    platforms: JSON.stringify(def?.platforms || ['android', 'ios', 'web']),
    dependencies: JSON.stringify(def?.dependencies || []),
    metadata: JSON.stringify(def?.metadata || {}),
    configVersion: 1,
    updatedBy: 'SYSTEM_BOOTSTRAP',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

async function run() {
  console.log('🧪 Starting SOUQNAA Feature Flag Defaults & Tax Dependency Verification Suite...\n');

  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      console.log(`  ✓ PASS: ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`  ✗ FAIL: ${name}`);
      console.error(`    ${err?.message || err}`);
      failed++;
    }
  }

  // Save originals for clean restoration
  const origFeatureFlagFindMany = prisma.featureFlag.findMany;
  const origFeatureFlagCreateMany = (prisma.featureFlag as any).createMany;
  const origFeatureFlagCreate = prisma.featureFlag.create;
  const origFeatureFlagUpdate = prisma.featureFlag.update;
  const origFeatureFlagFindUnique = prisma.featureFlag.findUnique;
  const origSystemSettingFindMany = prisma.systemSetting.findMany;
  const origSystemSettingFindUnique = prisma.systemSetting.findUnique;
  const origSystemSettingCreateMany = (prisma.systemSetting as any).createMany;
  const origSystemSettingUpsert = prisma.systemSetting.upsert;
  const origAuditLogCreate = prisma.featureFlagAuditLog.create;
  const origLauncherFindMany = prisma.launcherIconConfig.findMany;
  const origSupportedAreasSync = supportedAreasService.ensureDatabaseSync;
  const origLauncherGetConfig = launcherCampaignService.getConfig;
  const origSocketGet = SocketService.get;
  const origTaxConfigFindUnique = prisma.taxConfiguration.findUnique;
  const origTaxConfigCreate = prisma.taxConfiguration.create;
  const origTaxRuleFindFirst = prisma.taxRule.findFirst;
  const origTaxRuleCreate = prisma.taxRule.create;
  const origTaxRuleResolve = TaxRuleResolver.resolve;

  const svc = RemoteConfigService.getInstance();
  const origIsInitialized = (svc as any).isInitialized;
  const origInitPromise = (svc as any).initPromise;

  // In-memory mock store
  let mockFlags: MockFlagRow[] = [];
  let mockSettings = new Map<string, { key: string; value: string; updatedAt: Date }>();
  let emittedEvents: Array<{ event: string; payload: any }> = [];
  let mockTaxConfig: any = null;
  let mockDefaultRule: any = null;

  function resetMocks() {
    mockFlags = [];
    mockSettings = new Map([
      ['remote_config_version', { key: 'remote_config_version', value: '1', updatedAt: new Date() }],
    ]);
    emittedEvents = [];
    (svc as any).isInitialized = false;
    (svc as any).initPromise = null;
    svc.invalidateCache();
  }

  try {
    // Install lightweight stubs
    (supportedAreasService as any).ensureDatabaseSync = async () => {};
    (launcherCampaignService as any).getConfig = async () => {
      throw new Error('skip launcher in unit test');
    };
    (SocketService as any).get = () => ({
      emitGlobal: (event: string, payload: any) => {
        emittedEvents.push({ event, payload });
      },
    });
    (prisma.launcherIconConfig as any).findMany = async () => [];
    (prisma.systemSetting as any).findMany = async () => Array.from(mockSettings.values());
    (prisma.systemSetting as any).findUnique = async ({ where }: any) =>
      mockSettings.get(where.key) || null;
    (prisma.systemSetting as any).createMany = async ({ data }: any) => {
      for (const row of data) {
        if (!mockSettings.has(row.key)) {
          mockSettings.set(row.key, { key: row.key, value: row.value, updatedAt: new Date() });
        }
      }
      return { count: data.length };
    };
    (prisma.systemSetting as any).upsert = async ({ where, create, update }: any) => {
      const existing = mockSettings.get(where.key);
      const next = existing
        ? { key: where.key, value: update.value, updatedAt: new Date() }
        : { key: create.key, value: create.value, updatedAt: new Date() };
      mockSettings.set(where.key, next);
      return next;
    };
    (prisma.featureFlagAuditLog as any).create = async ({ data }: any) => ({ id: 'audit-1', ...data });

    (prisma.featureFlag as any).findMany = async () => mockFlags.map((f) => ({ ...f }));
    (prisma.featureFlag as any).findUnique = async ({ where }: any) =>
      mockFlags.find((f) => f.key === where.key) || null;
    (prisma.featureFlag as any).createMany = async ({ data, skipDuplicates }: any) => {
      let count = 0;
      for (const row of data) {
        if (skipDuplicates && mockFlags.some((f) => f.key === row.key)) continue;
        const now = new Date();
        mockFlags.push({
          id: `mock-${row.key}`,
          startDate: null,
          endDate: null,
          descriptionAr: null,
          descriptionEn: null,
          maintenanceMessageAr: null,
          maintenanceMessageEn: null,
          updatedBy: null,
          ...row,
          createdAt: now,
          updatedAt: now,
        });
        count++;
      }
      return { count };
    };
    (prisma.featureFlag as any).create = async ({ data }: any) => {
      const now = new Date();
      const row: MockFlagRow = {
        id: `mock-${data.key}`,
        startDate: null,
        endDate: null,
        descriptionAr: null,
        descriptionEn: null,
        maintenanceMessageAr: null,
        maintenanceMessageEn: null,
        updatedBy: null,
        ...data,
        createdAt: now,
        updatedAt: now,
      };
      mockFlags.push(row);
      return row;
    };
    (prisma.featureFlag as any).update = async ({ where, data }: any) => {
      const idx = mockFlags.findIndex((f) => f.key === where.key);
      if (idx === -1) throw new Error(`Mock flag not found: ${where.key}`);
      mockFlags[idx] = { ...mockFlags[idx], ...data, updatedAt: new Date() };
      return mockFlags[idx];
    };

    (prisma.taxConfiguration as any).findUnique = async () => mockTaxConfig;
    (prisma.taxConfiguration as any).create = async ({ data }: any) => {
      mockTaxConfig = {
        ...data,
        defaultRate: new Prisma.Decimal(data.defaultRate),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      return mockTaxConfig;
    };
    (prisma.taxRule as any).findFirst = async () => mockDefaultRule;
    (prisma.taxRule as any).create = async ({ data }: any) => {
      mockDefaultRule = {
        id: 'rule-auto-default',
        ...data,
        rate: new Prisma.Decimal(data.rate),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      return mockDefaultRule;
    };
    (TaxRuleResolver as any).resolve = async () => ({
      isExempt: false,
      rule: mockDefaultRule,
      resolutionSource: 'DEFAULT',
      exemptionReason: null,
    });

    // ── 1. Default Definitions Audit ─────────────────────────────────────────
    console.log('--- 1. Default Definitions Audit ---');

    await test('No duplicate keys in DEFAULT_FEATURE_FLAGS', () => {
      const keys = DEFAULT_FEATURE_FLAGS.map((f) => f.key);
      const unique = new Set(keys);
      assert.equal(keys.length, unique.size, 'Duplicate feature flag keys detected');
    });

    await test('All four requested sensitive flags default to false and are marked isSensitive=true', () => {
      for (const key of REQUIRED_SENSITIVE_DEFAULT_OFF_FLAGS) {
        const def = DEFAULT_FEATURE_FLAGS.find((f) => f.key === key);
        assert.ok(def, `Missing default definition for ${key}`);
        assert.equal(def.enabled, false, `${key} must default to false`);
        assert.equal(def.isSensitive, true, `${key} must be marked sensitive`);
      }
    });

    await test('Every other flag matches approved defaults (110 true, 8 explicitly retained false)', () => {
      const unexpectedFalse = DEFAULT_FEATURE_FLAGS.filter(
        (f) => !f.enabled && !ALL_EXPECTED_OFF_FLAGS.has(f.key)
      ).map((f) => f.key);
      assert.deepEqual(
        unexpectedFalse,
        [],
        `Unexpected default-false flags: ${unexpectedFalse.join(', ')}`
      );

      for (const key of EXPLICITLY_RETAINED_DEFAULT_OFF_FLAGS) {
        const def = DEFAULT_FEATURE_FLAGS.find((f) => f.key === key);
        assert.ok(def, `Missing retained false flag definition: ${key}`);
        assert.equal(def.enabled, false, `${key} must remain default false`);
      }

      const trueFlags = DEFAULT_FEATURE_FLAGS.filter((f) => f.enabled);
      assert.equal(
        trueFlags.length,
        DEFAULT_FEATURE_FLAGS.length - ALL_EXPECTED_OFF_FLAGS.size,
        'Count of default-true flags must equal total minus the 12 default-off flags'
      );
    });

    await test('Tax sub-flags declare dependency on tax_engine_enabled', () => {
      for (const key of [
        'tax_display_enabled',
        'tax_on_shipping_enabled',
        'tax_on_platform_fees_enabled',
        'tax_inclusive_prices',
        'tax_invoice_display',
      ]) {
        const def = DEFAULT_FEATURE_FLAGS.find((f) => f.key === key);
        assert.ok(def, `Missing definition for ${key}`);
        assert.ok(
          def.dependencies.includes('tax_engine_enabled'),
          `${key} must depend on tax_engine_enabled`
        );
      }
    });

    // ── 2. Fresh Installation Seeding & Resolved Config ──────────────────────
    console.log('\n--- 2. Fresh Installation Seeding & Resolved Config ---');

    await test('Fresh DB initialization seeds all flags with correct defaults', async () => {
      resetMocks();
      await svc.ensureInitialized();
      assert.equal(mockFlags.length, DEFAULT_FEATURE_FLAGS.length);

      const resolved = await svc.getResolvedConfig();
      for (const key of REQUIRED_SENSITIVE_DEFAULT_OFF_FLAGS) {
        assert.equal(resolved.features[key], false, `Fresh resolved ${key} must be false`);
      }
      for (const def of DEFAULT_FEATURE_FLAGS) {
        if (!ALL_EXPECTED_OFF_FLAGS.has(def.key)) {
          assert.equal(resolved.features[def.key], true, `Fresh resolved ${def.key} must be true`);
        }
      }
    });

    // ── 3. Administrator Configuration Preservation ──────────────────────────
    console.log('\n--- 3. Administrator Configuration Preservation ---');

    await test('ensureInitialized() NEVER overwrites explicit admin values', async () => {
      resetMocks();
      mockFlags = [
        makeFlagRow('city_based_product_discovery', true, { updatedBy: 'admin@souqnaa.ye' }),
        makeFlagRow('tax_on_shipping_enabled', true, { updatedBy: 'admin@souqnaa.ye' }),
        makeFlagRow('tax_on_platform_fees_enabled', true, { updatedBy: 'admin@souqnaa.ye' }),
        makeFlagRow('tax_inclusive_prices', true, { updatedBy: 'admin@souqnaa.ye' }),
        makeFlagRow('recommendations', false, { updatedBy: 'admin@souqnaa.ye' }),
      ];

      await svc.ensureInitialized();
      const resolved = await svc.getResolvedConfig();

      assert.equal(resolved.features['city_based_product_discovery'], true);
      assert.equal(resolved.features['tax_on_shipping_enabled'], true);
      assert.equal(resolved.features['tax_on_platform_fees_enabled'], true);
      assert.equal(resolved.features['tax_inclusive_prices'], true);
      assert.equal(resolved.features['recommendations'], false);
      // Missing flags were seeded with defaults
      assert.equal(resolved.features['cash_on_delivery'], true);
      assert.equal(resolved.features['tax_engine_enabled'], true);
      assert.equal(resolved.features['online_payment'], false);
    });

    // ── 4. Missing Database Configuration Fallback ───────────────────────────
    console.log('\n--- 4. Missing Database Configuration Fallback ---');

    await test('getResolvedConfig() falls back to canonical defaults when DB rows are missing', async () => {
      resetMocks();
      // Pretend initialization already happened, yet DB rows are missing (partial/empty DB)
      (svc as any).isInitialized = true;
      mockFlags = [makeFlagRow('recommendations', false, { updatedBy: 'admin@souqnaa.ye' })];

      const resolved = await svc.getResolvedConfig();
      // Admin row preserved
      assert.equal(resolved.features['recommendations'], false);
      // Missing rows fall back to defaults
      for (const key of REQUIRED_SENSITIVE_DEFAULT_OFF_FLAGS) {
        assert.equal(resolved.features[key], false, `Fallback ${key} must be false`);
      }
      assert.equal(resolved.features['tax_engine_enabled'], true);
      assert.equal(resolved.features['cash_on_delivery'], true);
      assert.equal(resolved.features['refunds'], true);
      assert.equal(resolved.features['online_payment'], false);
    });

    // ── 5. Tax Dependency Protection ─────────────────────────────────────────
    console.log('\n--- 5. Tax Dependency Protection ---');

    await test('Disabling tax_engine_enabled forces all dependent tax flags effectively false', async () => {
      resetMocks();
      (svc as any).isInitialized = true;
      mockFlags = [
        makeFlagRow('tax_engine_enabled', false, { updatedBy: 'admin@souqnaa.ye' }),
        makeFlagRow('tax_on_shipping_enabled', true, { updatedBy: 'admin@souqnaa.ye' }),
        makeFlagRow('tax_on_platform_fees_enabled', true, { updatedBy: 'admin@souqnaa.ye' }),
        makeFlagRow('tax_inclusive_prices', true, { updatedBy: 'admin@souqnaa.ye' }),
        makeFlagRow('tax_display_enabled', true, { updatedBy: 'admin@souqnaa.ye' }),
        makeFlagRow('tax_invoice_display', true, { updatedBy: 'admin@souqnaa.ye' }),
      ];

      const resolved = await svc.getResolvedConfig();
      assert.equal(resolved.features['tax_engine_enabled'], false);
      assert.equal(resolved.features['tax_on_shipping_enabled'], false);
      assert.equal(resolved.features['tax_on_platform_fees_enabled'], false);
      assert.equal(resolved.features['tax_inclusive_prices'], false);
      assert.equal(resolved.features['tax_display_enabled'], false);
      assert.equal(resolved.features['tax_invoice_display'], false);
    });

    await test('TaxEngine.getEffectiveTaxConfiguration() auto-creates safe defaults (taxEnabled=true, sensitive options=false)', async () => {
      mockTaxConfig = null;
      mockDefaultRule = null;
      const cfg = await TaxEngine.getEffectiveTaxConfiguration();
      assert.equal(cfg.taxEnabled, true);
      assert.equal(cfg.taxOnShippingEnabled, false);
      assert.equal(cfg.taxOnPlatformFeesEnabled, false);
      assert.equal(cfg.taxInclusivePrices, false);
    });

    const sampleOrderInput = {
      items: [
        {
          id: 'item-1',
          productId: 'prod-1',
          sellerId: 'seller-1',
          productNameAr: 'منتج اختبار',
          productNameEn: 'Test Product',
          unitPrice: 1000,
          quantity: 1,
          categoryId: 'cat-1',
        },
      ],
      shippingAmount: 200,
      platformFee: 100,
      currency: 'YER',
    };

    mockDefaultRule = {
      id: 'rule-default',
      name: 'Default VAT 5%',
      code: 'VAT_DEFAULT',
      rate: new Prisma.Decimal(0.05),
      calculationMethod: TaxCalculationMethod.PERCENTAGE,
      priceIncludesTax: false,
      active: true,
      priority: 100,
      targetType: TaxTargetType.DEFAULT,
      version: 1,
    };

    await test('TaxEngine calculates ZERO tax when tax_engine_enabled is false (even if DB TaxConfiguration enables everything)', async () => {
      resetMocks();
      (svc as any).isInitialized = true;
      mockTaxConfig = {
        id: 'global',
        taxEnabled: true,
        taxInclusivePrices: true,
        taxOnShippingEnabled: true,
        taxOnPlatformFeesEnabled: true,
        taxOnPaymentFeesEnabled: true,
        discountTreatment: DiscountTaxTreatment.AFTER_DISCOUNT,
        roundingStrategy: RoundingStrategy.HALF_UP,
        roundingLevel: RoundingLevel.LINE_ITEM,
        defaultRate: new Prisma.Decimal(0.05),
        currency: 'YER',
        version: 1,
      };
      mockFlags = [
        makeFlagRow('tax_engine_enabled', false),
        makeFlagRow('tax_on_shipping_enabled', true),
        makeFlagRow('tax_on_platform_fees_enabled', true),
        makeFlagRow('tax_inclusive_prices', true),
      ];

      const result = await TaxEngine.calculateCartTax(sampleOrderInput);
      assert.equal(result.productTax, 0);
      assert.equal(result.shippingTax, 0);
      assert.equal(result.platformFeeTax, 0);
      assert.equal(result.paymentFeeTax, 0);
      assert.equal(result.totalTax, 0);
    });

    await test('TaxEngine blocks shipping/platform-fee/inclusive tax when Remote Config flags are default false even if DB TaxConfiguration is true', async () => {
      resetMocks();
      (svc as any).isInitialized = true;
      mockTaxConfig = {
        id: 'global',
        taxEnabled: true,
        taxInclusivePrices: true,
        taxOnShippingEnabled: true,
        taxOnPlatformFeesEnabled: true,
        taxOnPaymentFeesEnabled: false,
        discountTreatment: DiscountTaxTreatment.AFTER_DISCOUNT,
        roundingStrategy: RoundingStrategy.HALF_UP,
        roundingLevel: RoundingLevel.LINE_ITEM,
        defaultRate: new Prisma.Decimal(0.05),
        currency: 'YER',
        version: 1,
      };
      // Empty mockFlags -> falls back to defaults: tax_engine_enabled=true, 3 sensitive tax flags=false
      const result = await TaxEngine.calculateCartTax(sampleOrderInput);
      assert.equal(result.productTax, 50, 'Exclusive product tax (5% of 1000) should be 50');
      assert.equal(result.shippingTax, 0, 'Shipping tax must stay 0 when tax_on_shipping_enabled=false');
      assert.equal(result.platformFeeTax, 0, 'Platform fee tax must stay 0 when tax_on_platform_fees_enabled=false');
      assert.equal(result.priceIncludesTax, false, 'priceIncludesTax must stay false when tax_inclusive_prices=false');
    });

    await test('TaxEngine enables shipping/platform-fee/inclusive tax only when BOTH TaxConfiguration and Remote Config (including tax_engine_enabled) are true', async () => {
      resetMocks();
      (svc as any).isInitialized = true;
      mockTaxConfig = {
        id: 'global',
        taxEnabled: true,
        taxInclusivePrices: true,
        taxOnShippingEnabled: true,
        taxOnPlatformFeesEnabled: true,
        taxOnPaymentFeesEnabled: false,
        discountTreatment: DiscountTaxTreatment.AFTER_DISCOUNT,
        roundingStrategy: RoundingStrategy.HALF_UP,
        roundingLevel: RoundingLevel.LINE_ITEM,
        defaultRate: new Prisma.Decimal(0.05),
        currency: 'YER',
        version: 1,
      };
      mockFlags = [
        makeFlagRow('tax_engine_enabled', true),
        makeFlagRow('tax_on_shipping_enabled', true),
        makeFlagRow('tax_on_platform_fees_enabled', true),
        makeFlagRow('tax_inclusive_prices', true),
      ];

      const result = await TaxEngine.calculateCartTax(sampleOrderInput);
      assert.equal(result.priceIncludesTax, true);
      assert.equal(result.shippingTax, 10, '5% of 200 shipping = 10');
      assert.equal(result.platformFeeTax, 5, '5% of 100 platform fee = 5');
      assert.ok(result.productTax > 0);
    });

    // ── 6. Configuration Change Propagation ──────────────────────────────────
    console.log('\n--- 6. Configuration Change Propagation ---');

    await test('updateFlag() persists change, bumps version, invalidates cache, and broadcasts events', async () => {
      resetMocks();
      await svc.ensureInitialized();

      const before = await svc.getResolvedConfig();
      assert.equal(before.features['city_based_product_discovery'], false);
      const prevVersion = before.configVersion;

      await svc.updateFlag(
        'city_based_product_discovery',
        { enabled: true, reason: 'Enable for rollout test' },
        { id: 'admin-1', email: 'admin@souqnaa.ye' }
      );

      const after = await svc.getResolvedConfig();
      assert.equal(after.features['city_based_product_discovery'], true);
      assert.equal(after.configVersion, prevVersion + 1);
      assert.notEqual(after.etag, before.etag);
      assert.ok(emittedEvents.some((e) => e.event === 'remote_config:updated'));
      assert.ok(
        emittedEvents.some(
          (e) =>
            e.event === 'feature_flag:updated' &&
            e.payload.key === 'city_based_product_discovery'
        )
      );
    });

    await test('updateFlag() refuses enabling tax_on_shipping_enabled when tax_engine_enabled is false', async () => {
      resetMocks();
      await svc.ensureInitialized();
      await svc.updateFlag(
        'tax_engine_enabled',
        { enabled: false, reason: 'Disable master tax engine' },
        { id: 'admin-1', email: 'admin@souqnaa.ye' }
      );

      let threw = false;
      try {
        await svc.updateFlag(
          'tax_on_shipping_enabled',
          { enabled: true, reason: 'Should be rejected' },
          { id: 'admin-1', email: 'admin@souqnaa.ye' }
        );
      } catch (err: any) {
        threw = true;
        assert.equal(err.statusCode, 400);
      }
      assert.equal(threw, true, 'Enabling tax_on_shipping_enabled without tax_engine_enabled must throw 400');
    });

    // ── 7. Unrelated Features Remain Intact ──────────────────────────────────
    console.log('\n--- 7. Unrelated Features Remain Intact ---');

    await test('Core marketplace features remain enabled by default', () => {
      for (const key of [
        'cash_on_delivery',
        'standard_delivery',
        'refunds',
        'recommendations',
        'inter_governorate_delivery',
        'tax_engine_enabled',
        'tax_display_enabled',
        'tax_invoice_display',
        'smart_search_enabled',
        'social_auth',
        'customer_membership',
      ]) {
        const def = DEFAULT_FEATURE_FLAGS.find((f) => f.key === key);
        assert.ok(def, `Missing core flag ${key}`);
        assert.equal(def.enabled, true, `${key} must remain enabled by default`);
      }
    });
  } finally {
    // Restore all originals
    (prisma.featureFlag as any).findMany = origFeatureFlagFindMany;
    (prisma.featureFlag as any).createMany = origFeatureFlagCreateMany;
    (prisma.featureFlag as any).create = origFeatureFlagCreate;
    (prisma.featureFlag as any).update = origFeatureFlagUpdate;
    (prisma.featureFlag as any).findUnique = origFeatureFlagFindUnique;
    (prisma.systemSetting as any).findMany = origSystemSettingFindMany;
    (prisma.systemSetting as any).findUnique = origSystemSettingFindUnique;
    (prisma.systemSetting as any).createMany = origSystemSettingCreateMany;
    (prisma.systemSetting as any).upsert = origSystemSettingUpsert;
    (prisma.featureFlagAuditLog as any).create = origAuditLogCreate;
    (prisma.launcherIconConfig as any).findMany = origLauncherFindMany;
    (supportedAreasService as any).ensureDatabaseSync = origSupportedAreasSync;
    (launcherCampaignService as any).getConfig = origLauncherGetConfig;
    (SocketService as any).get = origSocketGet;
    (prisma.taxConfiguration as any).findUnique = origTaxConfigFindUnique;
    (prisma.taxConfiguration as any).create = origTaxConfigCreate;
    (prisma.taxRule as any).findFirst = origTaxRuleFindFirst;
    (prisma.taxRule as any).create = origTaxRuleCreate;
    (TaxRuleResolver as any).resolve = origTaxRuleResolve;
    (svc as any).isInitialized = origIsInitialized;
    (svc as any).initPromise = origInitPromise;
    svc.invalidateCache();
  }

  console.log('\n========================================');
  console.log(`Feature Flag Defaults Verification: ${passed} Passed, ${failed} Failed`);
  console.log('========================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('Fatal error running verification suite:', err);
  process.exit(1);
});

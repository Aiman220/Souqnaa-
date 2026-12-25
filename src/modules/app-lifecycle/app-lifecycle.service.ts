import {
  AppTypeEnum,
  AppPlatformEnum,
  AppDeviceTypeEnum,
  ReleaseStatusEnum,
  ReleaseChannelEnum,
  Prisma,
} from '@prisma/client';
import { config } from '../../config';
import { prisma } from '../../database/prisma';
import { AppError } from '../../middleware/error.middleware';
import { compareAppVersions, parseAppVersion } from '../../utils/version-comparator.util';
import { remoteConfigService } from '../remote-config/remote-config.service';
import {
  AppConfigQuery,
  AppConfigResponseData,
  CreateReleaseDto,
  UpdateReleaseDto,
  UpdateVersionPolicyDto,
  UpdateStoreLinkDto,
  UpdateMaintenanceRuleDto,
  RatingPolicyConfig,
  UpdateRatingConfigDto,
  UpdateCheckRequestDto,
  UpdateCheckResponseData,
  UpdateConfigFields,
  ManagedUpdateConfigRecord,
  UpdateConfigValidationResult,
  PublishedUpdateConfig,
} from './app-lifecycle.types';

export const UPDATE_CONFIGS_SETTING_KEY = 'app_update_configs_v1';

const MANAGED_TARGETS: Array<{ appType: 'CUSTOMER' | 'SELLER'; platform: 'ANDROID' | 'IOS' }> = [
  { appType: 'CUSTOMER', platform: 'ANDROID' },
  { appType: 'CUSTOMER', platform: 'IOS' },
  { appType: 'SELLER', platform: 'ANDROID' },
  { appType: 'SELLER', platform: 'IOS' },
];

const DEFAULT_UPDATE_TITLE_AR = 'يتوفر تحديث جديد لتطبيق سوقناا';
const DEFAULT_UPDATE_TITLE_EN = 'A new SOUQNAA update is available';
const DEFAULT_UPDATE_MESSAGE_AR =
  'يتوفر إصدار أحدث يتضمن تحسينات مهمة في الأداء والأمان والاستقرار. يُرجى التحديث للحصول على أفضل تجربة.';
const DEFAULT_UPDATE_MESSAGE_EN =
  'A newer version is available with important performance, security, and stability improvements.';

/**
 * Pure, deterministic, backend-authoritative update eligibility evaluator.
 * Strictly compares installed version/build against published update policy.
 */
export function evaluateUpdateEligibility(params: {
  appType: string;
  platform: string;
  installedVersion: string;
  installedBuildNumber: number;
  locale?: string;
  policy: PublishedUpdateConfig | null;
}): UpdateCheckResponseData {
  const isEn = (params.locale || 'ar').toLowerCase().startsWith('en');
  const platformUpper = params.platform.toUpperCase();
  const policy = params.policy;

  if (!policy || !policy.enabled) {
    return {
      appType: params.appType.toLowerCase(),
      platform: params.platform.toLowerCase(),
      installedVersion: params.installedVersion,
      installedBuildNumber: params.installedBuildNumber,
      updateAvailable: false,
      forceUpdate: false,
      enabled: policy?.enabled ?? false,
      updateType: 'NONE',
      minimumSupportedVersion: policy?.minimumSupportedVersion ?? params.installedVersion,
      minimumSupportedBuildNumber: policy?.minimumSupportedBuildNumber ?? params.installedBuildNumber,
      latestVersion: policy?.latestVersion ?? params.installedVersion,
      latestBuildNumber: policy?.latestBuildNumber ?? params.installedBuildNumber,
      updateTitle: '',
      updateTitleAr: '',
      updateTitleEn: '',
      updateMessage: '',
      updateMessageAr: '',
      updateMessageEn: '',
      releaseNotes: '',
      releaseNotesAr: '',
      releaseNotesEn: '',
      updateUrl: '',
      updateUrlAndroid: policy?.updateUrlAndroid ?? '',
      updateUrlIOS: policy?.updateUrlIOS ?? '',
      configVersion: policy?.configVersion ?? 0,
    };
  }

  const cmpLatest = compareAppVersions(
    params.installedVersion,
    policy.latestVersion,
    params.installedBuildNumber,
    policy.latestBuildNumber
  );
  const cmpMin = compareAppVersions(
    params.installedVersion,
    policy.minimumSupportedVersion,
    params.installedBuildNumber,
    policy.minimumSupportedBuildNumber
  );

  const isBelowLatest = cmpLatest < 0;
  const isBelowMinimum = cmpMin < 0;
  const forceUpdate = Boolean(policy.forceUpdate) && isBelowMinimum;
  const updateAvailable = isBelowLatest || forceUpdate;
  const updateType: 'NONE' | 'OPTIONAL' | 'MANDATORY' = forceUpdate
    ? 'MANDATORY'
    : updateAvailable
      ? 'OPTIONAL'
      : 'NONE';

  const updateUrl =
    platformUpper === 'IOS'
      ? (policy.updateUrlIOS || '')
      : (policy.updateUrlAndroid || '');

  const titleAr = policy.updateTitleAr || DEFAULT_UPDATE_TITLE_AR;
  const titleEn = policy.updateTitleEn || DEFAULT_UPDATE_TITLE_EN;
  const msgAr = policy.updateMessageAr || DEFAULT_UPDATE_MESSAGE_AR;
  const msgEn = policy.updateMessageEn || DEFAULT_UPDATE_MESSAGE_EN;
  const notesAr = policy.releaseNotesAr || '';
  const notesEn = policy.releaseNotesEn || '';

  return {
    appType: params.appType.toLowerCase(),
    platform: params.platform.toLowerCase(),
    installedVersion: params.installedVersion,
    installedBuildNumber: params.installedBuildNumber,
    updateAvailable,
    forceUpdate,
    enabled: policy.enabled,
    updateType,
    minimumSupportedVersion: policy.minimumSupportedVersion,
    minimumSupportedBuildNumber: policy.minimumSupportedBuildNumber,
    latestVersion: policy.latestVersion,
    latestBuildNumber: policy.latestBuildNumber,
    updateTitle: isEn ? titleEn : titleAr,
    updateTitleAr: titleAr,
    updateTitleEn: titleEn,
    updateMessage: isEn ? msgEn : msgAr,
    updateMessageAr: msgAr,
    updateMessageEn: msgEn,
    releaseNotes: isEn ? (notesEn || notesAr) : (notesAr || notesEn),
    releaseNotesAr: notesAr,
    releaseNotesEn: notesEn,
    updateUrl,
    updateUrlAndroid: policy.updateUrlAndroid || '',
    updateUrlIOS: policy.updateUrlIOS || '',
    configVersion: policy.configVersion,
  };
}

/**
 * Validates an update configuration draft before saving or publishing.
 */
export function validateUpdateConfigFields(
  fields: Partial<UpdateConfigFields>
): UpdateConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const latestVersion = String(fields.latestVersion ?? '').trim();
  const minVersion = String(fields.minimumSupportedVersion ?? '').trim();
  const latestBuild = Number(fields.latestBuildNumber);
  const minBuild = Number(fields.minimumSupportedBuildNumber);

  const parsedLatest = parseAppVersion(latestVersion);
  const parsedMin = parseAppVersion(minVersion);

  if (!parsedLatest) {
    errors.push('أحدث إصدار (latestVersion) غير صالح — استخدم صيغة SemVer مثل 1.80.37.');
  }
  if (!parsedMin) {
    errors.push('الحد الأدنى المدعوم (minimumSupportedVersion) غير صالح — استخدم صيغة SemVer مثل 1.0.0.');
  }
  if (!Number.isInteger(latestBuild) || latestBuild <= 0) {
    errors.push('رقم بناء أحدث إصدار (latestBuildNumber) يجب أن يكون عدداً صحيحاً موجباً.');
  }
  if (!Number.isInteger(minBuild) || minBuild <= 0) {
    errors.push('رقم بناء الحد الأدنى (minimumSupportedBuildNumber) يجب أن يكون عدداً صحيحاً موجباً.');
  }

  if (parsedLatest && parsedMin && Number.isInteger(latestBuild) && latestBuild > 0 && Number.isInteger(minBuild) && minBuild > 0) {
    if (compareAppVersions(minVersion, latestVersion, minBuild, latestBuild) > 0) {
      errors.push('الحد الأدنى للإصدار المدعوم لا يمكن أن يكون أحدث من أحدث إصدار متاح.');
    }
  }

  const androidUrl = String(fields.updateUrlAndroid ?? '').trim();
  const iosUrl = String(fields.updateUrlIOS ?? '').trim();

  if (androidUrl && !/^(https?:\/\/|market:\/\/)/i.test(androidUrl)) {
    errors.push('رابط Google Play غير صالح (يجب أن يبدأ بـ https:// أو market://).');
  }
  if (iosUrl && !/^(https?:\/\/|itms-apps:\/\/)/i.test(iosUrl)) {
    errors.push('رابط Apple App Store غير صالح (يجب أن يبدأ بـ https:// أو itms-apps://).');
  }
  if (!androidUrl) {
    warnings.push('رابط متجر Google Play فارغ — سيظهر للمستخدمين رسالة تواصل مع الدعم عند غيابه.');
  }
  if (!iosUrl) {
    warnings.push('رابط متجر Apple App Store فارغ — سيظهر للمستخدمين رسالة تواصل مع الدعم عند غيابه.');
  }
  if (iosUrl.includes('1680000001') || iosUrl.includes('1680000002') || iosUrl.includes('1680000003')) {
    warnings.push('رابط App Store يستخدم معرّفاً مؤقتاً (placeholder) — يرجى تحديثه بالمعرّف الحقيقي قبل الإطلاق.');
  }
  if (parsedLatest && compareAppVersions(latestVersion, '1.80.37', latestBuild, 202610) < 0) {
    warnings.push(
      `ملاحظة SemVer: الإصدار ${latestVersion} (+${latestBuild}) أقدم رقمياً من خط الأساس الحالي 1.80.37 (+202610) لأن ${parsedLatest.minor} < 80 — لن يظهر كتحديث للتطبيقات المثبتة على 1.80.37.`
    );
  }

  let classification: 'NONE' | 'OPTIONAL' | 'MANDATORY' = 'NONE';
  if (fields.enabled !== false && parsedLatest && parsedMin) {
    classification = fields.forceUpdate ? 'MANDATORY' : 'OPTIONAL';
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    classification,
  };
}

const ALLOWED_UPDATE_EVENT_TYPES = new Set([
  'CHECKED',
  'CURRENT',
  'OPTIONAL_UPDATE_AVAILABLE',
  'MANDATORY_UPDATE',
  'PROMPT_SHOWN',
  'UPDATE_ACCEPTED',
  'UPDATE_DISMISSED',
  'UPDATE_STARTED',
  'UPDATE_COMPLETED',
  'UPDATE_FAILED',
  'STORE_OPENED',
]);

const ALLOWED_RATING_EVENT_TYPES = new Set([
  'ELIGIBILITY_CHECKED',
  'PROMPT_SHOWN',
  'PROMPT_ACCEPTED',
  'PROMPT_DISMISSED',
  'REQUEST_STARTED',
  'REQUEST_COMPLETED',
  'REQUEST_SKIPPED',
]);

const DEFAULT_RATING_CONFIG: RatingPolicyConfig = {
  minimumSessions: 5,
  minimumDaysSinceInstall: 7,
  minimumDaysBetweenPrompts: 30,
  minimumSuccessfulActions: 2,
  androidInAppReviewEnabled: true,
  iosInAppReviewEnabled: true,
  windowsReviewEnabled: true,
};

export class AppLifecycleService {
  // ==========================================
  // RESOLVE CENTRAL CLIENT APP CONFIG (§18, §19)
  // ==========================================
  async resolveAppConfig(query: AppConfigQuery): Promise<AppConfigResponseData> {
    const appType = this.normalizeAppType(query.appType);
    const platform = this.normalizePlatform(query.platform);
    const deviceType = this.normalizeDeviceType(query.deviceType);
    const environment = this.normalizeEnvironment(query.environment);

    // 1. Fetch Version Policy from DB with graceful fallback defaults
    const policy = await prisma.appVersionPolicy.findFirst({
      where: {
        appType,
        platform,
        environment,
        active: true,
        OR: [{ deviceType }, { deviceType: null }],
      },
      orderBy: { createdAt: 'desc' },
    });

    let defaultLatestVersion = '1.80.37';
    let defaultLatestBuild = 202610;
    const defaultMinVersion = '1.0.0';
    const defaultMinBuild = 100;

    // Check published managed update config (never read from app_branding_config!)
    const managedMap = await this.loadUpdateConfigsMap();
    const managedKey = `${appType}:${platform}`;
    const publishedConfig = managedMap[managedKey]?.published ?? null;

    const versionPolicyData = {
      latestVersion: publishedConfig?.latestVersion ?? policy?.latestVersion ?? defaultLatestVersion,
      latestBuild: publishedConfig?.latestBuildNumber ?? policy?.latestBuild ?? defaultLatestBuild,
      minimumSupportedVersion:
        publishedConfig?.minimumSupportedVersion ??
        policy?.minimumSupportedVersion ??
        defaultMinVersion,
      minimumSupportedBuild:
        publishedConfig?.minimumSupportedBuildNumber ??
        policy?.minimumSupportedBuild ??
        defaultMinBuild,
      forceUpdateEnabled: publishedConfig
        ? publishedConfig.forceUpdate
        : (policy?.forceUpdateEnabled ?? false),
      optionalUpdateEnabled: publishedConfig
        ? publishedConfig.enabled
        : (policy?.optionalUpdateEnabled ?? true),
      enabled: publishedConfig ? publishedConfig.enabled : (policy?.active ?? true),
      configVersion: publishedConfig?.configVersion ?? 1,
    };

    // 2. Fetch Store Link from DB with official platform default fallbacks
    const storeLink = await prisma.appStoreLink.findFirst({
      where: {
        appType,
        platform,
        active: true,
      },
    });

    const fallbackStore = this.getDefaultStoreLink(appType, platform);
    const managedAndroidUrl =
      publishedConfig?.updateUrlAndroid ||
      (platform === AppPlatformEnum.ANDROID ? storeLink?.storeUrl : null) ||
      this.getDefaultStoreLink(appType, AppPlatformEnum.ANDROID).url;
    const managedIosUrl =
      publishedConfig?.updateUrlIOS ||
      (platform === AppPlatformEnum.IOS ? storeLink?.storeUrl : null) ||
      this.getDefaultStoreLink(appType, AppPlatformEnum.IOS).url;
    const storeData = {
      name: storeLink?.storeName ?? fallbackStore.name,
      url:
        (platform === AppPlatformEnum.IOS && publishedConfig?.updateUrlIOS)
          ? publishedConfig.updateUrlIOS
          : (platform === AppPlatformEnum.ANDROID && publishedConfig?.updateUrlAndroid)
            ? publishedConfig.updateUrlAndroid
            : (storeLink?.storeUrl ?? fallbackStore.url),
      packageIdentifier: storeLink?.packageIdentifier ?? fallbackStore.packageIdentifier,
      bundleIdentifier: storeLink?.bundleIdentifier ?? fallbackStore.bundleIdentifier,
      windowsAppIdentifier: storeLink?.windowsAppIdentifier ?? fallbackStore.windowsAppIdentifier,
      updateUrlAndroid: managedAndroidUrl,
      updateUrlIOS: managedIosUrl,
    };

    // 3. Fetch Latest Published Release Notes
    const latestRelease = await prisma.appRelease.findFirst({
      where: {
        appType,
        platform,
        status: ReleaseStatusEnum.PUBLISHED,
        releaseChannel: environment,
      },
      orderBy: [{ buildNumber: 'desc' }, { releaseDate: 'desc' }],
    });

    const releaseData = publishedConfig
      ? {
          version: publishedConfig.latestVersion,
          buildNumber: publishedConfig.latestBuildNumber,
          updateTitleAr: publishedConfig.updateTitleAr || DEFAULT_UPDATE_TITLE_AR,
          updateTitleEn: publishedConfig.updateTitleEn || DEFAULT_UPDATE_TITLE_EN,
          updateMessageAr: publishedConfig.updateMessageAr || DEFAULT_UPDATE_MESSAGE_AR,
          updateMessageEn: publishedConfig.updateMessageEn || DEFAULT_UPDATE_MESSAGE_EN,
          releaseNotesAr:
            publishedConfig.releaseNotesAr ||
            latestRelease?.releaseNotesAr ||
            'تحسينات عامة في الأداء واستقرار التطبيق.',
          releaseNotesEn:
            publishedConfig.releaseNotesEn ||
            latestRelease?.releaseNotesEn ||
            'General performance improvements and system stability enhancements.',
          releaseDate: publishedConfig.publishedAt,
        }
      : latestRelease
        ? {
            version: latestRelease.version,
            buildNumber: latestRelease.buildNumber,
            updateTitleAr: DEFAULT_UPDATE_TITLE_AR,
            updateTitleEn: DEFAULT_UPDATE_TITLE_EN,
            updateMessageAr: DEFAULT_UPDATE_MESSAGE_AR,
            updateMessageEn: DEFAULT_UPDATE_MESSAGE_EN,
            releaseNotesAr: latestRelease.releaseNotesAr,
            releaseNotesEn: latestRelease.releaseNotesEn,
            releaseDate: latestRelease.releaseDate.toISOString(),
          }
        : {
            version: versionPolicyData.latestVersion,
            buildNumber: versionPolicyData.latestBuild,
            updateTitleAr: DEFAULT_UPDATE_TITLE_AR,
            updateTitleEn: DEFAULT_UPDATE_TITLE_EN,
            updateMessageAr: DEFAULT_UPDATE_MESSAGE_AR,
            updateMessageEn: DEFAULT_UPDATE_MESSAGE_EN,
            releaseNotesAr: 'تحسينات عامة في الأداء واستقرار التطبيق.',
            releaseNotesEn: 'General performance improvements and system stability enhancements.',
          };

    // 4. Evaluate Maintenance Mode (§20) — respect scope, deviceType, and active time window
    const now = new Date();
    const maintenanceRule = await prisma.appMaintenanceRule.findFirst({
      where: {
        enabled: true,
        AND: [
          {
            OR: [
              // Global maintenance
              { appType: null, platform: null },
              // App-specific
              { appType, platform: null },
              // Platform-specific across all apps
              { appType: null, platform },
              // App + Platform specific
              { appType, platform },
            ],
          },
          {
            OR: [{ deviceType }, { deviceType: null }],
          },
          {
            OR: [{ maintenanceStart: null }, { maintenanceStart: { lte: now } }],
          },
          {
            OR: [{ maintenanceEnd: null }, { maintenanceEnd: { gte: now } }],
          },
        ],
      },
      orderBy: [{ isEmergency: 'desc' }, { updatedAt: 'desc' }],
    });

    const maintenanceData = maintenanceRule
      ? {
          enabled: true,
          isEmergency: maintenanceRule.isEmergency,
          maintenanceStart: maintenanceRule.maintenanceStart?.toISOString() ?? null,
          maintenanceEnd: maintenanceRule.maintenanceEnd?.toISOString() ?? null,
          messageAr:
            maintenanceRule.maintenanceMessageAr ||
            'سوقنا تحت الصيانة المجدولة لتحسين تجربتكم. سنعود قريباً!',
          messageEn:
            maintenanceRule.maintenanceMessageEn ||
            'SOUQNA is currently undergoing scheduled maintenance. We will be back shortly.',
          allowBrowsing: maintenanceRule.allowBrowsing,
        }
      : {
          enabled: false,
          allowBrowsing: false,
        };

    // 5. Fetch configurable rating policy thresholds
    const ratingConfig = await this.getRatingConfig();

    return {
      app: {
        appType: appType.toLowerCase(),
        platform: platform.toLowerCase(),
        deviceType: deviceType.toLowerCase(),
      },
      versionPolicy: versionPolicyData,
      store: storeData,
      release: releaseData,
      maintenance: maintenanceData,
      ratingConfig,
    };
  }

  // ==========================================
  // RELEASES MANAGEMENT (§14, §31, §32)
  // ==========================================
  async listReleases(params: {
    appType?: string;
    platform?: string;
    channel?: string;
    status?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 20));
    const skip = (page - 1) * limit;

    const where: Prisma.AppReleaseWhereInput = {};
    if (params.appType) where.appType = this.normalizeAppType(params.appType);
    if (params.platform) where.platform = this.normalizePlatform(params.platform);
    if (params.channel) where.releaseChannel = this.normalizeEnvironment(params.channel);
    if (params.status) where.status = params.status as ReleaseStatusEnum;

    const [total, releases] = await Promise.all([
      prisma.appRelease.count({ where }),
      prisma.appRelease.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ releaseDate: 'desc' }, { buildNumber: 'desc' }],
      }),
    ]);

    return { total, page, limit, releases };
  }

  async createRelease(dto: CreateReleaseDto, adminId: string, requestId?: string) {
    if (!parseAppVersion(dto.version)) {
      throw new AppError('صيغة رقم الإصدار غير صحيحة (مثال: 1.80.37).', 400);
    }
    if (!Number.isInteger(Number(dto.buildNumber)) || Number(dto.buildNumber) <= 0) {
      throw new AppError('رقم البناء (buildNumber) يجب أن يكون عدداً صحيحاً موجباً.', 400);
    }

    const appType = this.normalizeAppType(dto.appType);
    const platform = this.normalizePlatform(dto.platform);
    const deviceType = dto.deviceType ? this.normalizeDeviceType(dto.deviceType) : null;
    const channel = dto.releaseChannel || ReleaseChannelEnum.PRODUCTION;
    const status = dto.status || ReleaseStatusEnum.DRAFT;

    // Check if duplicate version/build exists
    const existing = await prisma.appRelease.findFirst({
      where: {
        appType,
        platform,
        version: dto.version,
        buildNumber: dto.buildNumber,
        releaseChannel: channel,
      },
    });

    if (existing) {
      throw new AppError(
        `الإصدار ${dto.version} (+${dto.buildNumber}) مسجل مسبقاً لهذه المنصة والقناة.`,
        400
      );
    }

    const release = await prisma.appRelease.create({
      data: {
        appType,
        platform,
        deviceType,
        version: dto.version,
        buildNumber: dto.buildNumber,
        releaseDate: dto.releaseDate ? new Date(dto.releaseDate) : new Date(),
        releaseNotesAr: dto.releaseNotesAr,
        releaseNotesEn: dto.releaseNotesEn,
        status,
        isLatest: dto.isLatest ?? false,
        isRecommended: dto.isRecommended ?? true,
        minimumSupported: dto.minimumSupported ?? false,
        storeUrl: dto.storeUrl,
        releaseChannel: channel,
      },
    });

    // If marked as latest and published, update active version policy
    if (release.isLatest && release.status === ReleaseStatusEnum.PUBLISHED) {
      await this.syncPolicyWithLatestRelease(release);
    }

    await this.recordAuditLog(
      adminId,
      'release creation',
      release.id,
      null,
      JSON.stringify(release),
      requestId
    );

    return release;
  }

  async updateRelease(
    id: string,
    dto: UpdateReleaseDto,
    adminId: string,
    requestId?: string
  ) {
    const existing = await prisma.appRelease.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError('الإصدار المطلوب غير موجود.', 404);
    }
    if (dto.version !== undefined && !parseAppVersion(dto.version)) {
      throw new AppError('صيغة رقم الإصدار غير صحيحة (مثال: 1.80.37).', 400);
    }
    if (
      dto.buildNumber !== undefined &&
      (!Number.isInteger(Number(dto.buildNumber)) || Number(dto.buildNumber) <= 0)
    ) {
      throw new AppError('رقم البناء (buildNumber) يجب أن يكون عدداً صحيحاً موجباً.', 400);
    }

    const updated = await prisma.appRelease.update({
      where: { id },
      data: {
        ...(dto.version && { version: dto.version }),
        ...(dto.buildNumber && { buildNumber: dto.buildNumber }),
        ...(dto.releaseNotesAr !== undefined && { releaseNotesAr: dto.releaseNotesAr }),
        ...(dto.releaseNotesEn !== undefined && { releaseNotesEn: dto.releaseNotesEn }),
        ...(dto.status && { status: dto.status }),
        ...(dto.isLatest !== undefined && { isLatest: dto.isLatest }),
        ...(dto.isRecommended !== undefined && { isRecommended: dto.isRecommended }),
        ...(dto.minimumSupported !== undefined && { minimumSupported: dto.minimumSupported }),
        ...(dto.storeUrl !== undefined && { storeUrl: dto.storeUrl }),
        ...(dto.releaseChannel && { releaseChannel: dto.releaseChannel }),
      },
    });

    if (updated.isLatest && updated.status === ReleaseStatusEnum.PUBLISHED) {
      await this.syncPolicyWithLatestRelease(updated);
    }

    await this.recordAuditLog(
      adminId,
      updated.status === ReleaseStatusEnum.ROLLED_BACK ? 'release rollback' : 'release update',
      updated.id,
      JSON.stringify(existing),
      JSON.stringify(updated),
      requestId
    );

    return updated;
  }

  private async syncPolicyWithLatestRelease(release: any) {
    // Unset other latest releases
    await prisma.appRelease.updateMany({
      where: {
        appType: release.appType,
        platform: release.platform,
        releaseChannel: release.releaseChannel,
        id: { not: release.id },
      },
      data: { isLatest: false },
    });

    // Upsert version policy
    const policy = await prisma.appVersionPolicy.findFirst({
      where: {
        appType: release.appType,
        platform: release.platform,
        environment: release.releaseChannel,
      },
    });

    if (policy) {
      await prisma.appVersionPolicy.update({
        where: { id: policy.id },
        data: {
          latestVersion: release.version,
          latestBuild: release.buildNumber,
          active: true,
        },
      });
    } else {
      await prisma.appVersionPolicy.create({
        data: {
          appType: release.appType,
          platform: release.platform,
          latestVersion: release.version,
          latestBuild: release.buildNumber,
          minimumSupportedVersion: release.version,
          minimumSupportedBuild: release.buildNumber,
          forceUpdateEnabled: true,
          optionalUpdateEnabled: true,
          releaseNotesEnabled: true,
          active: true,
          environment: release.releaseChannel,
        },
      });
    }

    // IMPORTANT: Never overwrite app_branding_config.appVersion here.
    // Published update config must stay strictly separated from installed app version.

    // Keep app_update_configs_v1 in sync so Releases tab and Update Configs tab never diverge.
    await this.syncManagedUpdateConfig(release.appType, release.platform, {
      latestVersion: release.version,
      latestBuildNumber: release.buildNumber,
      releaseNotesAr: release.releaseNotesAr ?? undefined,
      releaseNotesEn: release.releaseNotesEn ?? undefined,
    }, 'release-sync');

    // Invalidate version gate policy cache & update config cache immediately
    this.clearPolicyCache();
    this.clearUpdateConfigCache();

    // Real-time broadcast to all connected apps (Customer, Seller, Admin) via WebSocket
    try {
      remoteConfigService.broadcastConfigUpdate({
        key: 'app_version',
        action: 'RELEASE_PUBLISHED',
      });
    } catch (_) {}
  }

  // ==========================================
  // VERSION POLICIES (§15, §39, §40)
  // ==========================================
  async listVersionPolicies(environment?: string) {
    const env = environment ? this.normalizeEnvironment(environment) : ReleaseChannelEnum.PRODUCTION;
    let policies = await prisma.appVersionPolicy.findMany({
      where: { environment: env },
      orderBy: [{ appType: 'asc' }, { platform: 'asc' }],
    });

    // If empty in DB, auto-seed defaults so admin dashboard and clients always have values
    if (policies.length === 0) {
      await this.seedDefaultPoliciesAndStoreLinks();
      policies = await prisma.appVersionPolicy.findMany({
        where: { environment: env },
        orderBy: [{ appType: 'asc' }, { platform: 'asc' }],
      });
    }

    return policies;
  }

  async updateVersionPolicy(
    id: string,
    dto: UpdateVersionPolicyDto,
    adminId: string,
    requestId?: string
  ) {
    const existing = await prisma.appVersionPolicy.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError('سياسة التحديث غير موجودة.', 404);
    }

    const nextLatestVersion = dto.latestVersion ?? existing.latestVersion;
    const nextLatestBuild =
      dto.latestBuild !== undefined ? Number(dto.latestBuild) : existing.latestBuild;
    const nextMinVersion =
      dto.minimumSupportedVersion ?? existing.minimumSupportedVersion;
    const nextMinBuild =
      dto.minimumSupportedBuild !== undefined
        ? Number(dto.minimumSupportedBuild)
        : existing.minimumSupportedBuild;

    if (!parseAppVersion(nextLatestVersion) || !parseAppVersion(nextMinVersion)) {
      throw new AppError('صيغة رقم الإصدار غير صحيحة (مثال: 1.80.37).', 400);
    }
    if (
      !Number.isInteger(nextLatestBuild) ||
      nextLatestBuild <= 0 ||
      !Number.isInteger(nextMinBuild) ||
      nextMinBuild <= 0
    ) {
      throw new AppError('أرقام البناء يجب أن تكون أعداداً صحيحة موجبة.', 400);
    }
    if (compareAppVersions(nextMinVersion, nextLatestVersion, nextMinBuild, nextLatestBuild) > 0) {
      throw new AppError(
        'الحد الأدنى للإصدار المدعوم لا يمكن أن يكون أحدث من آخر إصدار متاح.',
        400
      );
    }

    const updated = await prisma.appVersionPolicy.update({
      where: { id },
      data: {
        ...(dto.latestVersion !== undefined && { latestVersion: dto.latestVersion }),
        ...(dto.latestBuild !== undefined && { latestBuild: Number(dto.latestBuild) }),
        ...(dto.minimumSupportedVersion !== undefined && {
          minimumSupportedVersion: dto.minimumSupportedVersion,
        }),
        ...(dto.minimumSupportedBuild !== undefined && {
          minimumSupportedBuild: Number(dto.minimumSupportedBuild),
        }),
        ...(dto.forceUpdateEnabled !== undefined && { forceUpdateEnabled: dto.forceUpdateEnabled }),
        ...(dto.optionalUpdateEnabled !== undefined && { optionalUpdateEnabled: dto.optionalUpdateEnabled }),
        ...(dto.releaseNotesEnabled !== undefined && { releaseNotesEnabled: dto.releaseNotesEnabled }),
        ...(dto.active !== undefined && { active: dto.active }),
      },
    });

    const isMinVersionChange =
      dto.minimumSupportedVersion !== undefined &&
      dto.minimumSupportedVersion !== existing.minimumSupportedVersion;

    await this.recordAuditLog(
      adminId,
      isMinVersionChange ? 'minimum version change' : 'version policy update',
      updated.id,
      JSON.stringify(existing),
      JSON.stringify(updated),
      requestId
    );

    // Keep app_update_configs_v1 in sync when edited via the legacy Version Policies tab
    await this.syncManagedUpdateConfig(updated.appType, updated.platform, {
      latestVersion: updated.latestVersion,
      latestBuildNumber: updated.latestBuild,
      minimumSupportedVersion: updated.minimumSupportedVersion,
      minimumSupportedBuildNumber: updated.minimumSupportedBuild,
      forceUpdate: updated.forceUpdateEnabled,
      enabled: updated.active,
    }, adminId);

    this.clearPolicyCache();
    this.clearUpdateConfigCache();

    // IMPORTANT: Never overwrite app_branding_config.appVersion when updating a version policy.
    try {
      remoteConfigService.broadcastConfigUpdate({
        key: 'app_version',
        action: 'POLICY_UPDATED',
      });
    } catch (_) {}

    return updated;
  }

  // ==========================================
  // STORE LINKS (§16)
  // ==========================================
  async listStoreLinks() {
    let links = await prisma.appStoreLink.findMany({
      orderBy: [{ appType: 'asc' }, { platform: 'asc' }],
    });

    if (links.length === 0) {
      await this.seedDefaultPoliciesAndStoreLinks();
      links = await prisma.appStoreLink.findMany({
        orderBy: [{ appType: 'asc' }, { platform: 'asc' }],
      });
    }

    return links;
  }

  async updateStoreLink(
    id: string,
    dto: UpdateStoreLinkDto,
    adminId: string,
    requestId?: string
  ) {
    const existing = await prisma.appStoreLink.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError('رابط المتجر غير موجود.', 404);
    }

    const updated = await prisma.appStoreLink.update({
      where: { id },
      data: {
        ...(dto.storeName && { storeName: dto.storeName }),
        ...(dto.storeUrl && { storeUrl: dto.storeUrl }),
        ...(dto.packageIdentifier !== undefined && { packageIdentifier: dto.packageIdentifier }),
        ...(dto.bundleIdentifier !== undefined && { bundleIdentifier: dto.bundleIdentifier }),
        ...(dto.windowsAppIdentifier !== undefined && { windowsAppIdentifier: dto.windowsAppIdentifier }),
        ...(dto.active !== undefined && { active: dto.active }),
      },
    });

    await this.recordAuditLog(
      adminId,
      'store URL change',
      updated.id,
      JSON.stringify(existing),
      JSON.stringify(updated),
      requestId
    );

    // Keep app_update_configs_v1 store URL in sync when edited via Store Links tab
    try {
      const appTypeUpper = String(updated.appType).toUpperCase();
      const platUpper = String(updated.platform).toUpperCase();
      if (
        (appTypeUpper === 'CUSTOMER' || appTypeUpper === 'SELLER') &&
        (platUpper === 'ANDROID' || platUpper === 'IOS')
      ) {
        const map = { ...(await this.loadUpdateConfigsMap()) };
        const urlField = platUpper === 'IOS' ? 'updateUrlIOS' : 'updateUrlAndroid';
        let changed = false;
        for (const p of ['ANDROID', 'IOS']) {
          const k = `${appTypeUpper}:${p}`;
          if (map[k]) {
            changed = true;
            map[k] = {
              ...map[k],
              draft: { ...map[k].draft, [urlField]: updated.storeUrl },
              published: map[k].published
                ? { ...map[k].published!, [urlField]: updated.storeUrl }
                : null,
            };
          }
        }
        if (changed) {
          await this.persistUpdateConfigsMap(map);
        }
      }
    } catch (_) {}

    this.clearPolicyCache();
    this.clearUpdateConfigCache();

    try {
      remoteConfigService.broadcastConfigUpdate({
        key: 'app_version',
        action: 'STORE_LINK_UPDATED',
      });
    } catch (_) {}

    return updated;
  }

  // ==========================================
  // MAINTENANCE MODE CONTROL (§20, §35)
  // ==========================================
  async getMaintenanceRules() {
    return prisma.appMaintenanceRule.findMany({
      orderBy: [{ enabled: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async updateMaintenanceRule(
    id: string | null,
    dto: UpdateMaintenanceRuleDto,
    adminId: string,
    requestId?: string
  ) {
    let rule;
    let oldVal = null;

    const appTypeVal =
      dto.appType === undefined
        ? undefined
        : dto.appType === null || String(dto.appType).trim() === ''
          ? null
          : this.normalizeAppType(String(dto.appType));
    const platformVal =
      dto.platform === undefined
        ? undefined
        : dto.platform === null || String(dto.platform).trim() === ''
          ? null
          : this.normalizePlatform(String(dto.platform));
    const deviceTypeVal =
      dto.deviceType === undefined
        ? undefined
        : dto.deviceType === null || String(dto.deviceType).trim() === ''
          ? null
          : this.normalizeDeviceType(String(dto.deviceType));

    const targetId = id || null;
    const existing = targetId
      ? await prisma.appMaintenanceRule.findUnique({ where: { id: targetId } })
      : await prisma.appMaintenanceRule.findFirst({
          where: {
            appType: appTypeVal ?? null,
            platform: platformVal ?? null,
            deviceType: deviceTypeVal ?? null,
          },
          orderBy: { updatedAt: 'desc' },
        });

    if (targetId && !existing) {
      throw new AppError('قاعدة الصيانة غير موجودة.', 404);
    }

    if (existing) {
      oldVal = JSON.stringify(existing);

      rule = await prisma.appMaintenanceRule.update({
        where: { id: existing.id },
        data: {
          ...(appTypeVal !== undefined && { appType: appTypeVal }),
          ...(platformVal !== undefined && { platform: platformVal }),
          ...(deviceTypeVal !== undefined && { deviceType: deviceTypeVal }),
          ...(dto.enabled !== undefined && { enabled: dto.enabled }),
          ...(dto.isEmergency !== undefined && { isEmergency: dto.isEmergency }),
          ...(dto.maintenanceStart !== undefined && {
            maintenanceStart: dto.maintenanceStart ? new Date(dto.maintenanceStart) : null,
          }),
          ...(dto.maintenanceEnd !== undefined && {
            maintenanceEnd: dto.maintenanceEnd ? new Date(dto.maintenanceEnd) : null,
          }),
          ...(dto.maintenanceMessageAr !== undefined && { maintenanceMessageAr: dto.maintenanceMessageAr }),
          ...(dto.maintenanceMessageEn !== undefined && { maintenanceMessageEn: dto.maintenanceMessageEn }),
          ...(dto.allowBrowsing !== undefined && { allowBrowsing: dto.allowBrowsing }),
        },
      });
    } else {
      rule = await prisma.appMaintenanceRule.create({
        data: {
          appType: appTypeVal ?? null,
          platform: platformVal ?? null,
          deviceType: deviceTypeVal ?? null,
          enabled: dto.enabled ?? true,
          isEmergency: dto.isEmergency ?? false,
          maintenanceStart: dto.maintenanceStart ? new Date(dto.maintenanceStart) : null,
          maintenanceEnd: dto.maintenanceEnd ? new Date(dto.maintenanceEnd) : null,
          maintenanceMessageAr: dto.maintenanceMessageAr,
          maintenanceMessageEn: dto.maintenanceMessageEn,
          allowBrowsing: dto.allowBrowsing ?? false,
        },
      });
    }

    this.clearMaintenanceCache();

    await this.recordAuditLog(
      adminId,
      'maintenance activation',
      rule.id,
      oldVal,
      JSON.stringify(rule),
      requestId
    );

    try {
      remoteConfigService.broadcastConfigUpdate({
        key: 'app_maintenance',
        action: 'MAINTENANCE_UPDATED',
      });
    } catch (_) {}

    return rule;
  }

  // ==========================================
  // RATING POLICY CONFIG (§25 - §27, §36)
  // ==========================================
  async getRatingConfig(): Promise<RatingPolicyConfig> {
    try {
      const setting = await prisma.systemSetting.findUnique({
        where: { key: 'app_rating_config' },
      });
      if (setting?.value) {
        const parsed = JSON.parse(setting.value) as Partial<RatingPolicyConfig>;
        return {
          minimumSessions:
            typeof parsed.minimumSessions === 'number' && parsed.minimumSessions >= 0
              ? Math.floor(parsed.minimumSessions)
              : DEFAULT_RATING_CONFIG.minimumSessions,
          minimumDaysSinceInstall:
            typeof parsed.minimumDaysSinceInstall === 'number' && parsed.minimumDaysSinceInstall >= 0
              ? Math.floor(parsed.minimumDaysSinceInstall)
              : DEFAULT_RATING_CONFIG.minimumDaysSinceInstall,
          minimumDaysBetweenPrompts:
            typeof parsed.minimumDaysBetweenPrompts === 'number' && parsed.minimumDaysBetweenPrompts >= 0
              ? Math.floor(parsed.minimumDaysBetweenPrompts)
              : DEFAULT_RATING_CONFIG.minimumDaysBetweenPrompts,
          minimumSuccessfulActions:
            typeof parsed.minimumSuccessfulActions === 'number' && parsed.minimumSuccessfulActions >= 0
              ? Math.floor(parsed.minimumSuccessfulActions)
              : DEFAULT_RATING_CONFIG.minimumSuccessfulActions,
          androidInAppReviewEnabled:
            parsed.androidInAppReviewEnabled ?? DEFAULT_RATING_CONFIG.androidInAppReviewEnabled,
          iosInAppReviewEnabled:
            parsed.iosInAppReviewEnabled ?? DEFAULT_RATING_CONFIG.iosInAppReviewEnabled,
          windowsReviewEnabled:
            parsed.windowsReviewEnabled ?? DEFAULT_RATING_CONFIG.windowsReviewEnabled,
        };
      }
    } catch (_) {}
    return { ...DEFAULT_RATING_CONFIG };
  }

  async updateRatingConfig(
    dto: UpdateRatingConfigDto,
    adminId: string,
    requestId?: string
  ): Promise<RatingPolicyConfig> {
    const existing = await this.getRatingConfig();
    const updated: RatingPolicyConfig = {
      minimumSessions:
        dto.minimumSessions !== undefined
          ? Math.max(0, Math.floor(Number(dto.minimumSessions)))
          : existing.minimumSessions,
      minimumDaysSinceInstall:
        dto.minimumDaysSinceInstall !== undefined
          ? Math.max(0, Math.floor(Number(dto.minimumDaysSinceInstall)))
          : existing.minimumDaysSinceInstall,
      minimumDaysBetweenPrompts:
        dto.minimumDaysBetweenPrompts !== undefined
          ? Math.max(0, Math.floor(Number(dto.minimumDaysBetweenPrompts)))
          : existing.minimumDaysBetweenPrompts,
      minimumSuccessfulActions:
        dto.minimumSuccessfulActions !== undefined
          ? Math.max(0, Math.floor(Number(dto.minimumSuccessfulActions)))
          : existing.minimumSuccessfulActions,
      androidInAppReviewEnabled:
        dto.androidInAppReviewEnabled !== undefined
          ? Boolean(dto.androidInAppReviewEnabled)
          : existing.androidInAppReviewEnabled,
      iosInAppReviewEnabled:
        dto.iosInAppReviewEnabled !== undefined
          ? Boolean(dto.iosInAppReviewEnabled)
          : existing.iosInAppReviewEnabled,
      windowsReviewEnabled:
        dto.windowsReviewEnabled !== undefined
          ? Boolean(dto.windowsReviewEnabled)
          : existing.windowsReviewEnabled,
    };

    await prisma.systemSetting.upsert({
      where: { key: 'app_rating_config' },
      create: {
        key: 'app_rating_config',
        value: JSON.stringify(updated),
      },
      update: {
        value: JSON.stringify(updated),
      },
    });

    await this.recordAuditLog(
      adminId,
      'rating config update',
      'app_rating_config',
      JSON.stringify(existing),
      JSON.stringify(updated),
      requestId
    );

    try {
      remoteConfigService.broadcastConfigUpdate({
        key: 'app_rating',
        action: 'RATING_CONFIG_UPDATED',
      });
    } catch (_) {}

    return updated;
  }

  // ==========================================
  // EVENT RECORDING & ANALYTICS (§29, §30, §33, §34)
  // ==========================================
  async recordUpdateEvent(event: {
    appType: string;
    platform: string;
    deviceType?: string;
    currentVersion: string;
    currentBuild: number;
    targetVersion?: string;
    targetBuild?: number;
    eventType: string;
    sessionId?: string;
    environment?: string;
  }) {
    const normalizedEventType = String(event?.eventType || '').trim().toUpperCase();
    if (!ALLOWED_UPDATE_EVENT_TYPES.has(normalizedEventType)) {
      throw new AppError('نوع حدث التحديث غير صالح.', 400);
    }
    if (!parseAppVersion(event?.currentVersion)) {
      throw new AppError('صيغة الإصدار الحالي غير صالحة.', 400);
    }
    if (event?.targetVersion && !parseAppVersion(event.targetVersion)) {
      throw new AppError('صيغة الإصدار المستهدف غير صالحة.', 400);
    }
    const currentBuild = Number(event?.currentBuild);
    if (!Number.isInteger(currentBuild) || currentBuild <= 0) {
      throw new AppError('رقم البناء الحالي غير صالح.', 400);
    }
    const targetBuild =
      event?.targetBuild !== undefined && event?.targetBuild !== null
        ? Number(event.targetBuild)
        : null;
    if (targetBuild !== null && (!Number.isInteger(targetBuild) || targetBuild <= 0)) {
      throw new AppError('رقم البناء المستهدف غير صالح.', 400);
    }
    const sessionId =
      typeof event?.sessionId === 'string' ? event.sessionId.trim().slice(0, 128) : undefined;

    return prisma.appUpdateEvent.create({
      data: {
        appType: this.normalizeAppType(event.appType),
        platform: this.normalizePlatform(event.platform),
        deviceType: event.deviceType ? this.normalizeDeviceType(event.deviceType) : null,
        currentVersion: event.currentVersion.trim(),
        currentBuild,
        targetVersion: event.targetVersion?.trim(),
        targetBuild,
        eventType: normalizedEventType,
        sessionId: sessionId || undefined,
        environment: this.normalizeEnvironment(event.environment),
      },
    });
  }

  async recordRatingEvent(event: {
    appType: string;
    platform: string;
    deviceType?: string;
    currentVersion: string;
    eventType: string;
    sessionId?: string;
    environment?: string;
  }) {
    const normalizedEventType = String(event?.eventType || '').trim().toUpperCase();
    if (!ALLOWED_RATING_EVENT_TYPES.has(normalizedEventType)) {
      throw new AppError('نوع حدث التقييم غير صالح.', 400);
    }
    if (!parseAppVersion(event?.currentVersion)) {
      throw new AppError('صيغة الإصدار الحالي غير صالحة.', 400);
    }
    const sessionId =
      typeof event?.sessionId === 'string' ? event.sessionId.trim().slice(0, 128) : undefined;

    return prisma.appRatingEvent.create({
      data: {
        appType: this.normalizeAppType(event.appType),
        platform: this.normalizePlatform(event.platform),
        deviceType: event.deviceType ? this.normalizeDeviceType(event.deviceType) : null,
        currentVersion: event.currentVersion.trim(),
        eventType: normalizedEventType,
        sessionId: sessionId || undefined,
        environment: this.normalizeEnvironment(event.environment),
      },
    });
  }

  async getAnalyticsDashboard(filters: {
    appType?: string;
    platform?: string;
    environment?: string;
    days?: number;
  }) {
    const days = filters.days || 30;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const whereUpdate: Prisma.AppUpdateEventWhereInput = {
      timestamp: { gte: since },
      ...(filters.appType && { appType: this.normalizeAppType(filters.appType) }),
      ...(filters.platform && { platform: this.normalizePlatform(filters.platform) }),
      ...(filters.environment && { environment: this.normalizeEnvironment(filters.environment) }),
    };

    const whereRating: Prisma.AppRatingEventWhereInput = {
      timestamp: { gte: since },
      ...(filters.appType && { appType: this.normalizeAppType(filters.appType) }),
      ...(filters.platform && { platform: this.normalizePlatform(filters.platform) }),
    };

    const [updateEvents, ratingEvents, totalUsersCount] = await Promise.all([
      prisma.appUpdateEvent.groupBy({
        by: ['eventType'],
        where: whereUpdate,
        _count: { id: true },
      }),
      prisma.appRatingEvent.groupBy({
        by: ['eventType'],
        where: whereRating,
        _count: { id: true },
      }),
      prisma.user.count(),
    ]);

    const updateCounts: Record<string, number> = {};
    for (const item of updateEvents) {
      updateCounts[item.eventType] = item._count.id;
    }

    const ratingCounts: Record<string, number> = {};
    for (const item of ratingEvents) {
      ratingCounts[item.eventType] = item._count.id;
    }

    // Version Distribution (§33)
    const versionDistributionRaw = await prisma.appUpdateEvent.groupBy({
      by: ['currentVersion', 'appType', 'platform'],
      where: whereUpdate,
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 15,
    });

    const checksCount = updateCounts['CHECKED'] || 0;
    const promptShown = updateCounts['PROMPT_SHOWN'] || 0;
    const updateAccepted = updateCounts['UPDATE_ACCEPTED'] || 0;
    const updateCompleted = updateCounts['UPDATE_COMPLETED'] || 0;
    const updateFailed = updateCounts['UPDATE_FAILED'] || 0;
    const storeOpened = updateCounts['STORE_OPENED'] || 0;

    const adoptionRate = promptShown > 0 ? (updateAccepted / promptShown) * 100 : 0;
    const completionRate = updateAccepted > 0 ? (updateCompleted / updateAccepted) * 100 : 0;
    const failureRate = (updateCompleted + updateFailed) > 0 ? (updateFailed / (updateCompleted + updateFailed)) * 100 : 0;
    const storeRedirectRate = promptShown > 0 ? (storeOpened / promptShown) * 100 : 0;

    return {
      periodDays: days,
      metrics: {
        totalChecks: checksCount,
        optionalUpdatePrompts: promptShown,
        mandatoryUpdateEvents: updateCounts['MANDATORY_UPDATE'] || 0,
        updateAccepted,
        updateCompleted,
        updateFailed,
        storeOpened,
        adoptionRate: Number(adoptionRate.toFixed(2)),
        completionRate: Number(completionRate.toFixed(2)),
        failureRate: Number(failureRate.toFixed(2)),
        storeRedirectRate: Number(storeRedirectRate.toFixed(2)),
      },
      ratings: {
        eligibilityChecked: ratingCounts['ELIGIBILITY_CHECKED'] || 0,
        promptsShown: ratingCounts['PROMPT_SHOWN'] || 0,
        promptsAccepted: ratingCounts['PROMPT_ACCEPTED'] || 0,
        promptsDismissed: ratingCounts['PROMPT_DISMISSED'] || 0,
        requestsCompleted: ratingCounts['REQUEST_COMPLETED'] || 0,
      },
      versionDistribution: versionDistributionRaw.map((v) => ({
        version: v.currentVersion,
        appType: v.appType.toLowerCase(),
        platform: v.platform.toLowerCase(),
        eventCount: v._count.id,
      })),
      totalMarketplaceUsers: totalUsersCount,
    };
  }

  // ==========================================
  // AUDIT LOGS (§38)
  // ==========================================
  async recordAuditLog(
    adminId: string,
    action: string,
    entityId: string | null,
    oldValue: string | null,
    newValue: string | null,
    requestId?: string
  ) {
    try {
      await prisma.appReleaseAuditLog.create({
        data: {
          adminId,
          action,
          entityId,
          oldValue,
          newValue,
          requestId,
        },
      });
    } catch (e) {
      // Non-blocking log failure
      console.error('Failed to write release audit log:', e);
    }
  }

  async listAuditLogs(page = 1, limit = 50) {
    const skip = (page - 1) * limit;
    const [total, logs] = await Promise.all([
      prisma.appReleaseAuditLog.count(),
      prisma.appReleaseAuditLog.findMany({
        skip,
        take: limit,
        orderBy: { timestamp: 'desc' },
      }),
    ]);
    return { total, page, limit, logs };
  }

  // ==========================================
  // SEED DEFAULT POLICIES AND STORE LINKS
  // ==========================================
  async seedDefaultPoliciesAndStoreLinks() {
    const appTypes = [AppTypeEnum.CUSTOMER, AppTypeEnum.SELLER, AppTypeEnum.ADMIN];
    const platforms = [
      AppPlatformEnum.ANDROID,
      AppPlatformEnum.IOS,
      AppPlatformEnum.WINDOWS,
      AppPlatformEnum.WEB,
    ];

    const defaultPolicies: Prisma.AppVersionPolicyCreateManyInput[] = [];
    for (const appType of appTypes) {
      for (const platform of platforms) {
        defaultPolicies.push({
          appType,
          platform,
          latestVersion: '1.80.37',
          latestBuild: 202610,
          minimumSupportedVersion: '1.0.0',
          minimumSupportedBuild: 100,
          forceUpdateEnabled: true,
          optionalUpdateEnabled: true,
          releaseNotesEnabled: true,
          active: true,
          environment: ReleaseChannelEnum.PRODUCTION,
        });
      }
    }

    const defaultStoreLinks: Prisma.AppStoreLinkCreateManyInput[] = [
      {
        appType: AppTypeEnum.CUSTOMER,
        platform: AppPlatformEnum.ANDROID,
        storeName: 'Google Play Store',
        storeUrl: 'https://play.google.com/store/apps/details?id=com.souqnaa.app',
        packageIdentifier: 'com.souqnaa.app',
        active: true,
      },
      {
        appType: AppTypeEnum.CUSTOMER,
        platform: AppPlatformEnum.IOS,
        storeName: 'Apple App Store',
        storeUrl: `https://apps.apple.com/app/souqna-customer/id${config.appVersion.storeIds.iosCustomer}`,
        bundleIdentifier: 'com.souqnaa.app',
        active: true,
      },
      {
        appType: AppTypeEnum.CUSTOMER,
        platform: AppPlatformEnum.WINDOWS,
        storeName: 'Microsoft Store',
        storeUrl: `ms-windows-store://pdp/?productid=${config.appVersion.storeIds.windowsCustomer}`,
        windowsAppIdentifier: config.appVersion.storeIds.windowsCustomer,
        active: true,
      },
      {
        appType: AppTypeEnum.CUSTOMER,
        platform: AppPlatformEnum.WEB,
        storeName: 'SOUQNA Web Portal',
        storeUrl: 'https://souqnaa.ye',
        active: true,
      },
      {
        appType: AppTypeEnum.SELLER,
        platform: AppPlatformEnum.ANDROID,
        storeName: 'Google Play Store',
        storeUrl: 'https://play.google.com/store/apps/details?id=com.souqnaa.seller',
        packageIdentifier: 'com.souqnaa.seller',
        active: true,
      },
      {
        appType: AppTypeEnum.SELLER,
        platform: AppPlatformEnum.IOS,
        storeName: 'Apple App Store',
        storeUrl: `https://apps.apple.com/app/souqna-seller/id${config.appVersion.storeIds.iosSeller}`,
        bundleIdentifier: 'com.souqnaa.seller',
        active: true,
      },
      {
        appType: AppTypeEnum.SELLER,
        platform: AppPlatformEnum.WINDOWS,
        storeName: 'Microsoft Store',
        storeUrl: `ms-windows-store://pdp/?productid=${config.appVersion.storeIds.windowsSeller}`,
        windowsAppIdentifier: config.appVersion.storeIds.windowsSeller,
        active: true,
      },
      {
        appType: AppTypeEnum.SELLER,
        platform: AppPlatformEnum.WEB,
        storeName: 'SOUQNA Seller Portal',
        storeUrl: 'https://seller.souqnaa.ye',
        active: true,
      },
      {
        appType: AppTypeEnum.ADMIN,
        platform: AppPlatformEnum.ANDROID,
        storeName: 'Google Play Store',
        storeUrl: 'https://play.google.com/store/apps/details?id=com.souqnaa.admin',
        packageIdentifier: 'com.souqnaa.admin',
        active: true,
      },
      {
        appType: AppTypeEnum.ADMIN,
        platform: AppPlatformEnum.IOS,
        storeName: 'Apple App Store',
        storeUrl: `https://apps.apple.com/app/souqna-admin/id${config.appVersion.storeIds.iosAdmin}`,
        bundleIdentifier: 'com.souqnaa.admin',
        active: true,
      },
      {
        appType: AppTypeEnum.ADMIN,
        platform: AppPlatformEnum.WINDOWS,
        storeName: 'Microsoft Store',
        storeUrl: `ms-windows-store://pdp/?productid=${config.appVersion.storeIds.windowsAdmin}`,
        windowsAppIdentifier: config.appVersion.storeIds.windowsAdmin,
        active: true,
      },
      {
        appType: AppTypeEnum.ADMIN,
        platform: AppPlatformEnum.WEB,
        storeName: 'SOUQNA Admin Portal',
        storeUrl: 'https://admin.souqnaa.ye',
        active: true,
      },
    ];

    try {
      const existingPolicies = await prisma.appVersionPolicy.findMany({
        select: { appType: true, platform: true, environment: true },
      });
      const existingPolicyKeys = new Set(
        existingPolicies.map((p) => `${p.appType}:${p.platform}:${p.environment}`)
      );
      const policiesToCreate = defaultPolicies.filter(
        (p) => !existingPolicyKeys.has(`${p.appType}:${p.platform}:${p.environment}`)
      );
      if (policiesToCreate.length > 0) {
        await prisma.appVersionPolicy.createMany({ data: policiesToCreate });
      }

      const existingLinks = await prisma.appStoreLink.findMany({
        select: { appType: true, platform: true },
      });
      const existingLinkKeys = new Set(
        existingLinks.map((l) => `${l.appType}:${l.platform}`)
      );
      const linksToCreate = defaultStoreLinks.filter(
        (l) => !existingLinkKeys.has(`${l.appType}:${l.platform}`)
      );
      if (linksToCreate.length > 0) {
        await prisma.appStoreLink.createMany({ data: linksToCreate });
      }
    } catch (e) {
      console.warn('Default policies/store links seed warning:', e);
    }
  }

  // ==========================================
  // HELPERS
  // ==========================================
  private normalizeAppType(type?: string): AppTypeEnum {
    const lower = (type || 'customer').toLowerCase().trim();
    if (lower === 'seller') return AppTypeEnum.SELLER;
    if (lower === 'admin') return AppTypeEnum.ADMIN;
    return AppTypeEnum.CUSTOMER;
  }

  private normalizePlatform(platform?: string): AppPlatformEnum {
    const lower = (platform || 'android').toLowerCase().trim();
    if (lower === 'ios') return AppPlatformEnum.IOS;
    if (lower === 'windows') return AppPlatformEnum.WINDOWS;
    if (lower === 'web') return AppPlatformEnum.WEB;
    return AppPlatformEnum.ANDROID;
  }

  private normalizeDeviceType(device?: string): AppDeviceTypeEnum {
    const lower = (device || 'phone').toLowerCase().trim();
    if (lower === 'tablet') return AppDeviceTypeEnum.TABLET;
    if (lower === 'desktop') return AppDeviceTypeEnum.DESKTOP;
    return AppDeviceTypeEnum.PHONE;
  }

  private normalizeEnvironment(env?: string): ReleaseChannelEnum {
    const lower = (env || 'production').toLowerCase().trim();
    if (lower === 'development' || lower === 'dev') return ReleaseChannelEnum.DEVELOPMENT;
    if (lower === 'staging') return ReleaseChannelEnum.STAGING;
    return ReleaseChannelEnum.PRODUCTION;
  }

  private getDefaultStoreLink(appType: AppTypeEnum, platform: AppPlatformEnum) {
    const isSeller = appType === AppTypeEnum.SELLER;
    switch (platform) {
      case AppPlatformEnum.ANDROID: {
        const androidPkg = isSeller
          ? 'com.souqnaa.seller'
          : (appType === AppTypeEnum.ADMIN ? 'com.souqnaa.admin' : 'com.souqnaa.app');
        return {
          name: 'Google Play Store',
          url: `https://play.google.com/store/apps/details?id=${androidPkg}`,
          packageIdentifier: androidPkg,
          bundleIdentifier: null,
          windowsAppIdentifier: null,
        };
      }
      case AppPlatformEnum.IOS: {
        const iosBundle = isSeller
          ? 'com.souqnaa.seller'
          : (appType === AppTypeEnum.ADMIN ? 'com.souqnaa.admin' : 'com.souqnaa.app');
        const iosAppId = isSeller
          ? config.appVersion.storeIds.iosSeller
          : (appType === AppTypeEnum.ADMIN
              ? config.appVersion.storeIds.iosAdmin
              : config.appVersion.storeIds.iosCustomer);
        return {
          name: 'Apple App Store',
          url: `https://apps.apple.com/app/souqna-${appType.toLowerCase()}/id${iosAppId}`,
          packageIdentifier: null,
          bundleIdentifier: iosBundle,
          windowsAppIdentifier: null,
        };
      }
      case AppPlatformEnum.WINDOWS: {
        const winId = isSeller
          ? config.appVersion.storeIds.windowsSeller
          : (appType === AppTypeEnum.ADMIN
              ? config.appVersion.storeIds.windowsAdmin
              : config.appVersion.storeIds.windowsCustomer);
        return {
          name: 'Microsoft Store',
          url: `ms-windows-store://pdp/?productid=${winId}`,
          packageIdentifier: null,
          bundleIdentifier: null,
          windowsAppIdentifier: winId,
        };
      }
      case AppPlatformEnum.WEB:
      default: {
        const webUrl = isSeller
          ? 'https://seller.souqnaa.ye'
          : (appType === AppTypeEnum.ADMIN ? 'https://admin.souqnaa.ye' : 'https://souqnaa.ye');
        return {
          name: 'SOUQNA Web',
          url: webUrl,
          packageIdentifier: null,
          bundleIdentifier: null,
          windowsAppIdentifier: null,
        };
      }
    }
  }

  // ==========================================
  // VERSION ENFORCEMENT POLICY RESOLUTION (§AR-2.4)
  // ==========================================
  private policyCache = new Map<string, { data: any; expiry: number }>();
  private maintenanceCache = new Map<string, { rule: any | null; expiry: number }>();
  private updateConfigCache: { map: Record<string, ManagedUpdateConfigRecord>; expiry: number } | null = null;

  clearUpdateConfigCache(): void {
    this.updateConfigCache = null;
  }

  private async syncManagedUpdateConfig(
    appTypeRaw: string,
    platformRaw: string,
    fields: Partial<UpdateConfigFields>,
    actorId: string
  ): Promise<void> {
    try {
      const appTypeUpper = String(appTypeRaw).toUpperCase();
      const platUpper = String(platformRaw).toUpperCase();
      if (
        (appTypeUpper !== 'CUSTOMER' && appTypeUpper !== 'SELLER') ||
        (platUpper !== 'ANDROID' && platUpper !== 'IOS')
      ) {
        return;
      }
      const key = `${appTypeUpper}:${platUpper}`;
      const map = { ...(await this.loadUpdateConfigsMap()) };
      if (!map[key]) return;
      const prev = map[key];
      const nextVer = (prev.published?.configVersion ?? 0) + 1;
      const nowIso = new Date().toISOString();
      const definedFields = Object.fromEntries(
        Object.entries(fields).filter(([, v]) => v !== undefined)
      ) as Partial<UpdateConfigFields>;
      map[key] = {
        ...prev,
        status: 'PUBLISHED',
        hasUnpublishedChanges: false,
        draft: {
          ...prev.draft,
          ...definedFields,
          updatedBy: actorId,
          updatedAt: nowIso,
        },
        published: {
          ...(prev.published ?? prev.draft),
          ...definedFields,
          configVersion: nextVer,
          publishedBy: actorId,
          publishedAt: nowIso,
        },
      };
      await this.persistUpdateConfigsMap(map);
    } catch (_) {}
  }

  private assertStrictManagedTarget(
    appTypeRaw: string,
    platformRaw: string
  ): { appType: 'CUSTOMER' | 'SELLER'; platform: 'ANDROID' | 'IOS'; key: string } {
    const appUpper = String(appTypeRaw || '').trim().toUpperCase();
    const platUpper = String(platformRaw || '').trim().toUpperCase();
    if (appUpper !== 'CUSTOMER' && appUpper !== 'SELLER') {
      throw new AppError('appType يجب أن يكون CUSTOMER أو SELLER.', 400);
    }
    if (platUpper !== 'ANDROID' && platUpper !== 'IOS') {
      throw new AppError('platform يجب أن يكون ANDROID أو IOS.', 400);
    }
    return { appType: appUpper, platform: platUpper, key: `${appUpper}:${platUpper}` };
  }

  private async buildDefaultRecordFromDb(
    appType: 'CUSTOMER' | 'SELLER',
    platform: 'ANDROID' | 'IOS'
  ): Promise<ManagedUpdateConfigRecord> {
    const appEnum = appType === 'SELLER' ? AppTypeEnum.SELLER : AppTypeEnum.CUSTOMER;
    const platEnum = platform === 'IOS' ? AppPlatformEnum.IOS : AppPlatformEnum.ANDROID;

    const [policy, androidLink, iosLink, latestRel] = await Promise.all([
      prisma.appVersionPolicy.findFirst({
        where: { appType: appEnum, platform: platEnum, environment: ReleaseChannelEnum.PRODUCTION },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.appStoreLink.findFirst({
        where: { appType: appEnum, platform: AppPlatformEnum.ANDROID, active: true },
      }),
      prisma.appStoreLink.findFirst({
        where: { appType: appEnum, platform: AppPlatformEnum.IOS, active: true },
      }),
      prisma.appRelease.findFirst({
        where: { appType: appEnum, platform: platEnum, status: ReleaseStatusEnum.PUBLISHED },
        orderBy: [{ buildNumber: 'desc' }, { releaseDate: 'desc' }],
      }),
    ]);

    const androidUrl =
      androidLink?.storeUrl ?? this.getDefaultStoreLink(appEnum, AppPlatformEnum.ANDROID).url;
    const iosUrl =
      iosLink?.storeUrl ?? this.getDefaultStoreLink(appEnum, AppPlatformEnum.IOS).url;

    const baseFields: UpdateConfigFields = {
      latestVersion: policy?.latestVersion ?? '1.80.37',
      latestBuildNumber: policy?.latestBuild ?? 202610,
      minimumSupportedVersion: policy?.minimumSupportedVersion ?? '1.0.0',
      minimumSupportedBuildNumber: policy?.minimumSupportedBuild ?? 100,
      forceUpdate: policy?.forceUpdateEnabled ?? false,
      updateTitleAr: DEFAULT_UPDATE_TITLE_AR,
      updateTitleEn: DEFAULT_UPDATE_TITLE_EN,
      updateMessageAr: DEFAULT_UPDATE_MESSAGE_AR,
      updateMessageEn: DEFAULT_UPDATE_MESSAGE_EN,
      releaseNotesAr: latestRel?.releaseNotesAr || 'تحسينات عامة في الأداء واستقرار التطبيق.',
      releaseNotesEn:
        latestRel?.releaseNotesEn || 'General performance improvements and stability enhancements.',
      updateUrlAndroid: androidUrl,
      updateUrlIOS: iosUrl,
      enabled: policy?.active ?? true,
    };

    const nowIso = new Date().toISOString();
    return {
      key: `${appType}:${platform}`,
      appType,
      platform,
      status: 'PUBLISHED',
      hasUnpublishedChanges: false,
      draft: {
        ...baseFields,
        updatedBy: 'system',
        updatedAt: nowIso,
      },
      published: {
        ...baseFields,
        configVersion: 1,
        publishedBy: 'system',
        publishedAt: policy?.updatedAt?.toISOString() ?? nowIso,
      },
    };
  }

  private async loadUpdateConfigsMap(): Promise<Record<string, ManagedUpdateConfigRecord>> {
    const nowMs = Date.now();
    if (this.updateConfigCache && this.updateConfigCache.expiry > nowMs) {
      return this.updateConfigCache.map;
    }

    let map: Record<string, ManagedUpdateConfigRecord> = {};
    try {
      const setting = await prisma.systemSetting.findUnique({
        where: { key: UPDATE_CONFIGS_SETTING_KEY },
      });
      if (setting?.value) {
        const parsed = JSON.parse(setting.value);
        if (parsed && typeof parsed === 'object') {
          map = parsed as Record<string, ManagedUpdateConfigRecord>;
        }
      }
    } catch (_) {}

    this.updateConfigCache = { map, expiry: nowMs + 30000 };
    return map;
  }

  private async persistUpdateConfigsMap(map: Record<string, ManagedUpdateConfigRecord>): Promise<void> {
    await prisma.systemSetting.upsert({
      where: { key: UPDATE_CONFIGS_SETTING_KEY },
      create: {
        key: UPDATE_CONFIGS_SETTING_KEY,
        value: JSON.stringify(map),
      },
      update: {
        value: JSON.stringify(map),
      },
    });
    this.updateConfigCache = { map, expiry: Date.now() + 30000 };
  }

  /**
   * Lists all 4 managed update configurations (Customer/Seller × Android/iOS).
   */
  async listManagedUpdateConfigs(): Promise<ManagedUpdateConfigRecord[]> {
    const map = await this.loadUpdateConfigsMap();
    const results: ManagedUpdateConfigRecord[] = [];
    for (const t of MANAGED_TARGETS) {
      const key = `${t.appType}:${t.platform}`;
      if (map[key]) {
        results.push(map[key]);
      } else {
        results.push(await this.buildDefaultRecordFromDb(t.appType, t.platform));
      }
    }
    return results;
  }

  /**
   * Validates and saves a Draft update configuration without affecting production apps.
   */
  async saveUpdateConfigDraft(
    appTypeRaw: string,
    platformRaw: string,
    fields: Partial<UpdateConfigFields>,
    adminId: string,
    requestId?: string
  ): Promise<{ record: ManagedUpdateConfigRecord; validation: UpdateConfigValidationResult }> {
    const { appType, platform, key } = this.assertStrictManagedTarget(appTypeRaw, platformRaw);
    const map = { ...(await this.loadUpdateConfigsMap()) };
    const existing = map[key] ?? (await this.buildDefaultRecordFromDb(appType, platform));

    const merged: UpdateConfigFields = {
      latestVersion: String(fields.latestVersion ?? existing.draft.latestVersion).trim(),
      latestBuildNumber: Number(fields.latestBuildNumber ?? existing.draft.latestBuildNumber),
      minimumSupportedVersion: String(
        fields.minimumSupportedVersion ?? existing.draft.minimumSupportedVersion
      ).trim(),
      minimumSupportedBuildNumber: Number(
        fields.minimumSupportedBuildNumber ?? existing.draft.minimumSupportedBuildNumber
      ),
      forceUpdate:
        fields.forceUpdate !== undefined ? Boolean(fields.forceUpdate) : existing.draft.forceUpdate,
      updateTitleAr: String(fields.updateTitleAr ?? existing.draft.updateTitleAr).trim(),
      updateTitleEn: String(fields.updateTitleEn ?? existing.draft.updateTitleEn).trim(),
      updateMessageAr: String(fields.updateMessageAr ?? existing.draft.updateMessageAr).trim(),
      updateMessageEn: String(fields.updateMessageEn ?? existing.draft.updateMessageEn).trim(),
      releaseNotesAr: String(fields.releaseNotesAr ?? existing.draft.releaseNotesAr).trim(),
      releaseNotesEn: String(fields.releaseNotesEn ?? existing.draft.releaseNotesEn).trim(),
      updateUrlAndroid: String(fields.updateUrlAndroid ?? existing.draft.updateUrlAndroid).trim(),
      updateUrlIOS: String(fields.updateUrlIOS ?? existing.draft.updateUrlIOS).trim(),
      enabled: fields.enabled !== undefined ? Boolean(fields.enabled) : existing.draft.enabled,
    };

    const validation = validateUpdateConfigFields(merged);
    if (!validation.valid) {
      throw new AppError(validation.errors.join(' '), 400);
    }

    const updatedRecord: ManagedUpdateConfigRecord = {
      ...existing,
      status: 'DRAFT',
      hasUnpublishedChanges: true,
      draft: {
        ...merged,
        updatedBy: adminId,
        updatedAt: new Date().toISOString(),
      },
    };

    map[key] = updatedRecord;
    await this.persistUpdateConfigsMap(map);

    await this.recordAuditLog(
      adminId,
      'update config draft saved',
      key,
      JSON.stringify(existing.draft),
      JSON.stringify(updatedRecord.draft),
      requestId
    );

    return { record: updatedRecord, validation };
  }

  /**
   * Validates an update config draft (or supplied candidate fields) without saving or publishing.
   */
  async validateUpdateConfig(
    appTypeRaw: string,
    platformRaw: string,
    candidate?: Partial<UpdateConfigFields>
  ): Promise<UpdateConfigValidationResult> {
    const { appType, platform, key } = this.assertStrictManagedTarget(appTypeRaw, platformRaw);
    const map = await this.loadUpdateConfigsMap();
    const existing = map[key] ?? (await this.buildDefaultRecordFromDb(appType, platform));
    const fieldsToCheck: Partial<UpdateConfigFields> = {
      ...existing.draft,
      ...(candidate || {}),
    };
    return validateUpdateConfigFields(fieldsToCheck);
  }

  /**
   * Publishes the validated draft as the active production configuration.
   * Increments configVersion, records admin identity & timestamp, syncs AppVersionPolicy/AppStoreLink,
   * clears caches, writes audit log, and broadcasts live refresh to clients.
   * NEVER alters installed application version information or app_branding_config.
   */
  async publishUpdateConfig(
    appTypeRaw: string,
    platformRaw: string,
    adminId: string,
    requestId?: string
  ): Promise<{ record: ManagedUpdateConfigRecord; validation: UpdateConfigValidationResult }> {
    const { appType, platform, key } = this.assertStrictManagedTarget(appTypeRaw, platformRaw);
    const map = { ...(await this.loadUpdateConfigsMap()) };
    const existing = map[key] ?? (await this.buildDefaultRecordFromDb(appType, platform));

    const validation = validateUpdateConfigFields(existing.draft);
    if (!validation.valid) {
      throw new AppError(validation.errors.join(' '), 400);
    }

    const nextConfigVersion = (existing.published?.configVersion ?? 0) + 1;
    const nowIso = new Date().toISOString();
    const published: PublishedUpdateConfig = {
      latestVersion: existing.draft.latestVersion,
      latestBuildNumber: existing.draft.latestBuildNumber,
      minimumSupportedVersion: existing.draft.minimumSupportedVersion,
      minimumSupportedBuildNumber: existing.draft.minimumSupportedBuildNumber,
      forceUpdate: existing.draft.forceUpdate,
      updateTitleAr: existing.draft.updateTitleAr,
      updateTitleEn: existing.draft.updateTitleEn,
      updateMessageAr: existing.draft.updateMessageAr,
      updateMessageEn: existing.draft.updateMessageEn,
      releaseNotesAr: existing.draft.releaseNotesAr,
      releaseNotesEn: existing.draft.releaseNotesEn,
      updateUrlAndroid: existing.draft.updateUrlAndroid,
      updateUrlIOS: existing.draft.updateUrlIOS,
      enabled: existing.draft.enabled,
      configVersion: nextConfigVersion,
      publishedBy: adminId,
      publishedAt: nowIso,
    };

    const updatedRecord: ManagedUpdateConfigRecord = {
      ...existing,
      status: 'PUBLISHED',
      hasUnpublishedChanges: false,
      published,
    };

    map[key] = updatedRecord;
    await this.persistUpdateConfigsMap(map);

    // Keep AppVersionPolicy & AppStoreLink in sync so HTTP 426 gate matches published config
    const appEnum = appType === 'SELLER' ? AppTypeEnum.SELLER : AppTypeEnum.CUSTOMER;
    const platEnum = platform === 'IOS' ? AppPlatformEnum.IOS : AppPlatformEnum.ANDROID;

    const existingPolicy = await prisma.appVersionPolicy.findFirst({
      where: { appType: appEnum, platform: platEnum, environment: ReleaseChannelEnum.PRODUCTION },
      orderBy: { createdAt: 'desc' },
    });
    if (existingPolicy) {
      await prisma.appVersionPolicy.update({
        where: { id: existingPolicy.id },
        data: {
          latestVersion: published.latestVersion,
          latestBuild: published.latestBuildNumber,
          minimumSupportedVersion: published.minimumSupportedVersion,
          minimumSupportedBuild: published.minimumSupportedBuildNumber,
          forceUpdateEnabled: published.forceUpdate,
          optionalUpdateEnabled: published.enabled,
          active: published.enabled,
        },
      });
    } else {
      await prisma.appVersionPolicy.create({
        data: {
          appType: appEnum,
          platform: platEnum,
          latestVersion: published.latestVersion,
          latestBuild: published.latestBuildNumber,
          minimumSupportedVersion: published.minimumSupportedVersion,
          minimumSupportedBuild: published.minimumSupportedBuildNumber,
          forceUpdateEnabled: published.forceUpdate,
          optionalUpdateEnabled: published.enabled,
          releaseNotesEnabled: true,
          active: published.enabled,
          environment: ReleaseChannelEnum.PRODUCTION,
        },
      });
    }

    // Sync store link URLs if provided
    const targetUrl = platform === 'IOS' ? published.updateUrlIOS : published.updateUrlAndroid;
    if (targetUrl) {
      const existingLink = await prisma.appStoreLink.findFirst({
        where: { appType: appEnum, platform: platEnum },
      });
      if (existingLink) {
        await prisma.appStoreLink.update({
          where: { id: existingLink.id },
          data: { storeUrl: targetUrl, active: true },
        });
      }
    }

    this.clearPolicyCache();
    this.clearUpdateConfigCache();

    await this.recordAuditLog(
      adminId,
      'update config published',
      key,
      existing.published ? JSON.stringify(existing.published) : null,
      JSON.stringify(published),
      requestId
    );

    try {
      remoteConfigService.broadcastConfigUpdate({
        key: 'app_version',
        action: 'UPDATE_CONFIG_PUBLISHED',
      });
    } catch (_) {}

    return { record: updatedRecord, validation };
  }

  /**
   * Public authoritative update check (POST /api/v1/app/updates/check).
   * Strictly compares actual installed version/build against the published configuration.
   */
  async checkForUpdates(dto: UpdateCheckRequestDto): Promise<UpdateCheckResponseData> {
    const rawApp = String(dto?.appType || '').trim().toUpperCase();
    const rawPlatform = String(dto?.platform || '').trim().toUpperCase();
    if (!['CUSTOMER', 'SELLER', 'ADMIN'].includes(rawApp)) {
      throw new AppError('قيمة appType غير صالحة (CUSTOMER | SELLER | ADMIN).', 400);
    }
    if (!['ANDROID', 'IOS', 'WINDOWS', 'WEB'].includes(rawPlatform)) {
      throw new AppError('قيمة platform غير صالحة (ANDROID | IOS | WINDOWS | WEB).', 400);
    }
    const installedVersion = String(dto?.installedVersion || '').trim();
    if (!parseAppVersion(installedVersion)) {
      throw new AppError('صيغة installedVersion غير صالحة.', 400);
    }
    const installedBuildNumber = Number(dto?.installedBuildNumber);
    if (!Number.isInteger(installedBuildNumber) || installedBuildNumber <= 0) {
      throw new AppError('installedBuildNumber يجب أن يكون عدداً صحيحاً موجباً.', 400);
    }

    const key = `${rawApp}:${rawPlatform}`;
    const map = await this.loadUpdateConfigsMap();
    let published: PublishedUpdateConfig | null = map[key]?.published ?? null;

    if (!published) {
      // Fallback safely to AppVersionPolicy / AppStoreLink in DB when managed config hasn't been published yet
      const appEnum = this.normalizeAppType(rawApp);
      const platEnum = this.normalizePlatform(rawPlatform);
      const [policy, storeLink, latestRel] = await Promise.all([
        prisma.appVersionPolicy.findFirst({
          where: { appType: appEnum, platform: platEnum, environment: ReleaseChannelEnum.PRODUCTION },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.appStoreLink.findFirst({
          where: { appType: appEnum, platform: platEnum, active: true },
        }),
        prisma.appRelease.findFirst({
          where: { appType: appEnum, platform: platEnum, status: ReleaseStatusEnum.PUBLISHED },
          orderBy: [{ buildNumber: 'desc' }, { releaseDate: 'desc' }],
        }),
      ]);

      if (policy) {
        const androidFallback = this.getDefaultStoreLink(appEnum, AppPlatformEnum.ANDROID).url;
        const iosFallback = this.getDefaultStoreLink(appEnum, AppPlatformEnum.IOS).url;
        published = {
          latestVersion: policy.latestVersion,
          latestBuildNumber: policy.latestBuild,
          minimumSupportedVersion: policy.minimumSupportedVersion,
          minimumSupportedBuildNumber: policy.minimumSupportedBuild,
          forceUpdate: policy.forceUpdateEnabled,
          updateTitleAr: DEFAULT_UPDATE_TITLE_AR,
          updateTitleEn: DEFAULT_UPDATE_TITLE_EN,
          updateMessageAr: DEFAULT_UPDATE_MESSAGE_AR,
          updateMessageEn: DEFAULT_UPDATE_MESSAGE_EN,
          releaseNotesAr: latestRel?.releaseNotesAr || '',
          releaseNotesEn: latestRel?.releaseNotesEn || '',
          updateUrlAndroid: platEnum === AppPlatformEnum.ANDROID ? (storeLink?.storeUrl ?? androidFallback) : androidFallback,
          updateUrlIOS: platEnum === AppPlatformEnum.IOS ? (storeLink?.storeUrl ?? iosFallback) : iosFallback,
          enabled: policy.active,
          configVersion: 1,
          publishedBy: 'system',
          publishedAt: policy.updatedAt.toISOString(),
        };
      }
    }

    return evaluateUpdateEligibility({
      appType: rawApp,
      platform: rawPlatform,
      installedVersion,
      installedBuildNumber,
      locale: dto?.locale,
      policy: published,
    });
  }

  async getActiveMaintenanceRule(
    appType?: AppTypeEnum | null,
    platform?: AppPlatformEnum | null
  ) {
    const cacheKey = `${appType ?? 'ANY'}:${platform ?? 'ANY'}`;
    const cached = this.maintenanceCache.get(cacheKey);
    const nowMs = Date.now();
    if (cached && cached.expiry > nowMs) {
      return cached.rule;
    }

    const now = new Date(nowMs);
    const scopeOr: Prisma.AppMaintenanceRuleWhereInput[] = [
      { appType: null, platform: null },
    ];
    if (appType) {
      scopeOr.push({ appType, platform: null });
    }
    if (platform) {
      scopeOr.push({ appType: null, platform });
    }
    if (appType && platform) {
      scopeOr.push({ appType, platform });
    }

    const rule = await prisma.appMaintenanceRule.findFirst({
      where: {
        enabled: true,
        AND: [
          { OR: scopeOr },
          { OR: [{ maintenanceStart: null }, { maintenanceStart: { lte: now } }] },
          { OR: [{ maintenanceEnd: null }, { maintenanceEnd: { gte: now } }] },
        ],
      },
      orderBy: [{ isEmergency: 'desc' }, { updatedAt: 'desc' }],
    });

    this.maintenanceCache.set(cacheKey, { rule: rule ?? null, expiry: nowMs + 10000 });
    return rule ?? null;
  }

  clearMaintenanceCache(): void {
    this.maintenanceCache.clear();
  }

  async getActiveVersionPolicy(
    appType: AppTypeEnum,
    platform: AppPlatformEnum,
    environment = ReleaseChannelEnum.PRODUCTION
  ): Promise<{
    minimumSupportedVersion: string;
    minimumSupportedBuild: number;
    latestVersion: string;
    latestBuild: number;
    forceUpdateEnabled: boolean;
    storeUrl: string;
  }> {
    const cacheKey = `${appType}:${platform}:${environment}`;
    const cached = this.policyCache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expiry > now) {
      return cached.data;
    }

    try {
      const managedMap = await this.loadUpdateConfigsMap();
      const published = managedMap[`${appType}:${platform}`]?.published ?? null;

      const policy = await prisma.appVersionPolicy.findFirst({
        where: {
          appType,
          platform,
          environment,
          active: true,
        },
        orderBy: { createdAt: 'desc' },
      });

      const storeLink = await prisma.appStoreLink.findFirst({
        where: {
          appType,
          platform,
          active: true,
        },
      });

      const fallbackStore = this.getDefaultStoreLink(appType, platform);
      const publishedUrl =
        platform === AppPlatformEnum.IOS
          ? published?.updateUrlIOS
          : platform === AppPlatformEnum.ANDROID
            ? published?.updateUrlAndroid
            : '';

      const result = {
        minimumSupportedVersion:
          published?.minimumSupportedVersion ?? policy?.minimumSupportedVersion ?? '1.0.0',
        minimumSupportedBuild:
          published?.minimumSupportedBuildNumber ?? policy?.minimumSupportedBuild ?? 100,
        latestVersion: published?.latestVersion ?? policy?.latestVersion ?? '1.80.37',
        latestBuild: published?.latestBuildNumber ?? policy?.latestBuild ?? 202610,
        forceUpdateEnabled: published
          ? Boolean(published.enabled && published.forceUpdate)
          : (policy?.forceUpdateEnabled ?? false),
        storeUrl: publishedUrl || storeLink?.storeUrl || fallbackStore.url,
      };

      this.policyCache.set(cacheKey, { data: result, expiry: now + 30000 });
      return result;
    } catch {
      const fallbackStore = this.getDefaultStoreLink(appType, platform);
      return {
        minimumSupportedVersion: '1.0.0',
        minimumSupportedBuild: 100,
        latestVersion: '1.80.37',
        latestBuild: 202610,
        forceUpdateEnabled: true,
        storeUrl: fallbackStore.url,
      };
    }
  }

  clearPolicyCache(): void {
    this.policyCache.clear();
  }
}

export const appLifecycleService = new AppLifecycleService();

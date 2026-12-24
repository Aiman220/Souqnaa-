import {
  AppTypeEnum,
  AppPlatformEnum,
  AppDeviceTypeEnum,
  ReleaseStatusEnum,
  ReleaseChannelEnum,
} from '@prisma/client';

export interface AppConfigQuery {
  appType?: string;
  platform?: string;
  deviceType?: string;
  version?: string;
  build?: number | string;
  environment?: string;
}

export interface RatingPolicyConfig {
  minimumSessions: number;
  minimumDaysSinceInstall: number;
  minimumDaysBetweenPrompts: number;
  minimumSuccessfulActions: number;
  androidInAppReviewEnabled: boolean;
  iosInAppReviewEnabled: boolean;
  windowsReviewEnabled: boolean;
}

export interface AppConfigResponseData {
  app: {
    appType: string;
    platform: string;
    deviceType: string;
  };
  versionPolicy: {
    latestVersion: string;
    latestBuild: number;
    minimumSupportedVersion: string;
    minimumSupportedBuild: number;
    forceUpdateEnabled: boolean;
    optionalUpdateEnabled: boolean;
    enabled?: boolean;
    configVersion?: number;
  };
  store: {
    name: string;
    url: string;
    packageIdentifier?: string | null;
    bundleIdentifier?: string | null;
    windowsAppIdentifier?: string | null;
    updateUrlAndroid?: string | null;
    updateUrlIOS?: string | null;
  };
  release?: {
    version: string;
    buildNumber?: number;
    updateTitleAr?: string | null;
    updateTitleEn?: string | null;
    updateMessageAr?: string | null;
    updateMessageEn?: string | null;
    releaseNotesAr?: string | null;
    releaseNotesEn?: string | null;
    releaseDate?: string;
  } | null;
  maintenance?: {
    enabled: boolean;
    isEmergency?: boolean;
    maintenanceStart?: string | null;
    maintenanceEnd?: string | null;
    messageAr?: string | null;
    messageEn?: string | null;
    allowBrowsing?: boolean;
  };
  ratingConfig?: RatingPolicyConfig;
}

export interface UpdateCheckRequestDto {
  appType: string;
  platform: string;
  installedVersion: string;
  installedBuildNumber: number;
  locale?: string;
}

export interface UpdateCheckResponseData {
  appType: string;
  platform: string;
  installedVersion: string;
  installedBuildNumber: number;
  updateAvailable: boolean;
  forceUpdate: boolean;
  enabled: boolean;
  updateType: 'NONE' | 'OPTIONAL' | 'MANDATORY';
  minimumSupportedVersion: string;
  minimumSupportedBuildNumber: number;
  latestVersion: string;
  latestBuildNumber: number;
  updateTitle: string;
  updateTitleAr: string;
  updateTitleEn: string;
  updateMessage: string;
  updateMessageAr: string;
  updateMessageEn: string;
  releaseNotes: string;
  releaseNotesAr: string;
  releaseNotesEn: string;
  updateUrl: string;
  updateUrlAndroid: string;
  updateUrlIOS: string;
  configVersion: number;
}

export interface UpdateConfigFields {
  latestVersion: string;
  latestBuildNumber: number;
  minimumSupportedVersion: string;
  minimumSupportedBuildNumber: number;
  forceUpdate: boolean;
  updateTitleAr: string;
  updateTitleEn: string;
  updateMessageAr: string;
  updateMessageEn: string;
  releaseNotesAr: string;
  releaseNotesEn: string;
  updateUrlAndroid: string;
  updateUrlIOS: string;
  enabled: boolean;
}

export interface PublishedUpdateConfig extends UpdateConfigFields {
  configVersion: number;
  publishedBy: string;
  publishedAt: string;
}

export interface DraftUpdateConfig extends UpdateConfigFields {
  updatedBy: string;
  updatedAt: string;
}

export interface ManagedUpdateConfigRecord {
  key: string; // e.g. CUSTOMER:ANDROID
  appType: 'CUSTOMER' | 'SELLER';
  platform: 'ANDROID' | 'IOS';
  status: 'DRAFT' | 'PUBLISHED';
  hasUnpublishedChanges: boolean;
  draft: DraftUpdateConfig;
  published: PublishedUpdateConfig | null;
}

export interface UpdateConfigValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  classification: 'NONE' | 'OPTIONAL' | 'MANDATORY';
}

export interface CreateReleaseDto {
  appType: AppTypeEnum;
  platform: AppPlatformEnum;
  deviceType?: AppDeviceTypeEnum | null;
  version: string;
  buildNumber: number;
  releaseDate?: string;
  releaseNotesAr?: string;
  releaseNotesEn?: string;
  status?: ReleaseStatusEnum;
  isLatest?: boolean;
  isRecommended?: boolean;
  minimumSupported?: boolean;
  storeUrl?: string;
  releaseChannel?: ReleaseChannelEnum;
}

export interface UpdateReleaseDto {
  version?: string;
  buildNumber?: number;
  releaseNotesAr?: string;
  releaseNotesEn?: string;
  status?: ReleaseStatusEnum;
  isLatest?: boolean;
  isRecommended?: boolean;
  minimumSupported?: boolean;
  storeUrl?: string;
  releaseChannel?: ReleaseChannelEnum;
}

export interface UpdateVersionPolicyDto {
  latestVersion?: string;
  latestBuild?: number;
  minimumSupportedVersion?: string;
  minimumSupportedBuild?: number;
  forceUpdateEnabled?: boolean;
  optionalUpdateEnabled?: boolean;
  releaseNotesEnabled?: boolean;
  active?: boolean;
}

export interface UpdateStoreLinkDto {
  storeName?: string;
  storeUrl?: string;
  packageIdentifier?: string;
  bundleIdentifier?: string;
  windowsAppIdentifier?: string;
  active?: boolean;
}

export interface UpdateMaintenanceRuleDto {
  appType?: AppTypeEnum | string | null;
  platform?: AppPlatformEnum | string | null;
  deviceType?: AppDeviceTypeEnum | string | null;
  enabled?: boolean;
  isEmergency?: boolean;
  maintenanceStart?: string | null;
  maintenanceEnd?: string | null;
  maintenanceMessageAr?: string;
  maintenanceMessageEn?: string;
  allowBrowsing?: boolean;
}

export interface UpdateRatingConfigDto {
  minimumSessions?: number;
  minimumDaysSinceInstall?: number;
  minimumDaysBetweenPrompts?: number;
  minimumSuccessfulActions?: number;
  androidInAppReviewEnabled?: boolean;
  iosInAppReviewEnabled?: boolean;
  windowsReviewEnabled?: boolean;
}

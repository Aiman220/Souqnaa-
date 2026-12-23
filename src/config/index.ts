
const googleOAuth = {
  clientId: '',
  clientSecret: '',
  androidClientId: '',
  androidCustomerClientId: '',
  androidSellerClientId: '',
  iosClientId: '',
  iosCustomerClientId: '',
  iosSellerClientId: '',
  serverClientId: '',
};
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

/**
 * Validates and retrieves mandatory cryptographic secrets from environment variables.
 * Fails safely without printing secret values to logs or console.
 */
export function resolveMandatoryJwtSecret(envVarName: string, minLength = 32): string {
  const secret = process.env[envVarName]?.trim();
  if (!secret) {
    throw new Error(`[Configuration Error] Mandatory secret ${envVarName} is not set in environment.`);
  }
  const disallowedInsecureDefaults = [
    'souqna_super_jwt_secret_2026',
    'souqna_super_refresh_secret_2026',
    'your_jwt_secret_min_32_characters_here',
    'your_jwt_refresh_secret_min_32_characters_here',
    'change_me',
  ];
  if (disallowedInsecureDefaults.includes(secret)) {
    throw new Error(`[Configuration Error] Secret ${envVarName} contains an insecure default placeholder.`);
  }
  if (secret.length < minLength) {
    throw new Error(`[Configuration Error] Secret ${envVarName} must be at least ${minLength} characters for cryptographic security.`);
  }
  return secret;
}

export const config = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '4000', 10),
  apiPrefix: process.env.API_PREFIX || '/api/v1',
  corsOrigin: process.env.CORS_ORIGIN || (process.env.NODE_ENV === 'production' ? '' : '*'),

  domains: {
    backendPublicUrl:
      process.env.BACKEND_PUBLIC_URL ||
      process.env.API_BASE_URL ||
      process.env.RENDER_EXTERNAL_URL ||
      'https://souqnaa.onrender.com',
    apiBaseUrl:
      process.env.API_BASE_URL ||
      (process.env.RENDER_EXTERNAL_URL
        ? `${process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, '')}${process.env.API_PREFIX || '/api/v1'}`
        : 'https://souqnaa.onrender.com/api/v1'),
    webBaseUrl:
      process.env.WEB_BASE_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'https://www.souqnaa.com'
        : 'https://dev.souqnaa.com'),
    adminBaseUrl:
      process.env.ADMIN_BASE_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'https://admin.souqnaa.com'
        : 'https://dev-admin.souqnaa.com'),
    sellerBaseUrl:
      process.env.SELLER_BASE_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'https://seller.souqnaa.com'
        : 'https://dev-seller.souqnaa.com'),

    // Explicit subdomain registries
    production: {
      api: 'https://api.souqnaa.com',
      web: 'https://www.souqnaa.com',
      admin: 'https://admin.souqnaa.com',
      seller: 'https://seller.souqnaa.com',
      assets:
        process.env.ASSETS_BASE_URL ||
        (process.env.RENDER_EXTERNAL_URL
          ? `${process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, '')}/api/v1/storage/file`
          : process.env.BACKEND_PUBLIC_URL
            ? `${process.env.BACKEND_PUBLIC_URL.replace(/\/+$/, '')}/api/v1/storage/file`
            : 'https://souqnaa.onrender.com/api/v1/storage/file'),
    },
    development: {
      api: 'https://dev-api.souqnaa.com',
      web: 'https://dev.souqnaa.com',
      admin: 'https://dev-admin.souqnaa.com',
      seller: 'https://dev-seller.souqnaa.com',
      assets:
        process.env.ASSETS_BASE_URL ||
        'https://souqnaa.onrender.com/api/v1/storage/file',
    },
    staging: {
      api: 'https://staging-api.souqnaa.com',
      web: 'https://staging.souqnaa.com',
      admin: 'https://staging-admin.souqnaa.com',
      seller: 'https://staging-seller.souqnaa.com',
      assets:
        process.env.ASSETS_BASE_URL ||
        'https://souqnaa.onrender.com/api/v1/storage/file',
    },
  },

  cloudflare: {
    enabled: process.env.CLOUDFLARE_PROTECTION_ENABLED === 'true' || process.env.NODE_ENV === 'production',
    hstsEnabled: process.env.CLOUDFLARE_HSTS_ENABLED === 'true' || process.env.NODE_ENV === 'production',
  },

  database: {
    url: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/souqna_db?schema=public',
  },

  redis: (() => {
    const explicitUrl = process.env.REDIS_URL?.trim() || process.env.UPSTASH_REDIS_URL?.trim() || undefined;
    const explicitHost = process.env.REDIS_HOST?.trim() || undefined;
    const isProd = (process.env.NODE_ENV || 'development') === 'production';
    const configured = Boolean(explicitUrl || explicitHost);
    const enabled = process.env.REDIS_ENABLED === 'false' ? false : (configured || !isProd);
    return {
      enabled,
      configured,
      url: explicitUrl,
      // Never silently fall back to localhost:6379 in production when Redis is unconfigured
      host: explicitHost || (isProd ? '' : 'localhost'),
      port: parseInt(process.env.REDIS_PORT || '6379', 10),
      password: process.env.REDIS_PASSWORD || process.env.REDIS_TOKEN || process.env.UPSTASH_REDIS_TOKEN || undefined,
      tls: process.env.REDIS_TLS === 'true' ||
        ((explicitUrl || '').startsWith('rediss://')) ||
        ((explicitHost || '').includes('upstash.io')),
      keyPrefix: process.env.REDIS_KEY_PREFIX || `souqna:${process.env.NODE_ENV || 'development'}:`,
    };
  })(),

  jwt: {
    get secret(): string {
      return resolveMandatoryJwtSecret('JWT_SECRET');
    },
    expiresIn: process.env.JWT_EXPIRES_IN || '30d',
    get refreshSecret(): string {
      return resolveMandatoryJwtSecret('JWT_REFRESH_SECRET');
    },
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '90d',
  },

  oauth: {
    google: ((): typeof googleOAuth => {
      const webClientId = process.env.GOOGLE_CLIENT_ID_WEB || process.env.GOOGLE_CLIENT_ID || '';
      // Safety guard: reject placeholder values that would silently accept fake tokens
      const isPlaceholder = webClientId.includes('iuuiofake') || webClientId.startsWith('REPLACE_') || webClientId.startsWith('your-') || webClientId.includes('example');
      if (isPlaceholder) {
        console.error('[Config] [CRITICAL] GOOGLE_CLIENT_ID_WEB contains a placeholder value. Google Sign-In will not work until a real Web OAuth client ID from Google Cloud Console is set in environment variables.');
      } else if (!webClientId && process.env.NODE_ENV === 'production') {
        console.error('[Config] [CRITICAL] GOOGLE_CLIENT_ID_WEB is not set. Native Google Sign-In token verification will not validate the audience in production.');
      }
      const resolvedClientId = isPlaceholder ? '' : webClientId;
      return {
        clientId: resolvedClientId,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
        androidClientId: process.env.GOOGLE_ANDROID_CLIENT_ID || process.env.GOOGLE_CLIENT_ID_ANDROID || '',
        androidCustomerClientId: process.env.GOOGLE_CLIENT_ID_ANDROID_CUSTOMER || '',
        androidSellerClientId: process.env.GOOGLE_CLIENT_ID_ANDROID_SELLER || '',
        iosClientId: process.env.GOOGLE_IOS_CLIENT_ID || process.env.GOOGLE_CLIENT_ID_IOS || '',
        iosCustomerClientId: process.env.GOOGLE_CLIENT_ID_IOS_CUSTOMER || '',
        iosSellerClientId: process.env.GOOGLE_CLIENT_ID_IOS_SELLER || '',
        serverClientId: process.env.GOOGLE_SERVER_CLIENT_ID || '',
      };
    })(),
    facebook: {
      appId: process.env.FACEBOOK_APP_ID || '',
      appSecret: process.env.FACEBOOK_APP_SECRET || '',
      clientToken: process.env.FACEBOOK_CLIENT_TOKEN || '',
    },
  },

  storage: {
    provider: (process.env.STORAGE_PROVIDER || 's3') as 'local' | 's3',
    uploadDir: process.env.UPLOAD_DIR || './uploads',
    s3: {
      endpoint: process.env.S3_ENDPOINT || process.env.AWS_S3_ENDPOINT || 'https://49cfa6aa0b990dada1989f72df796a7f.eu.r2.cloudflarestorage.com',
      accessKeyId: process.env.AWS_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY || '',
      region: process.env.AWS_REGION || 'auto',
      bucket: process.env.AWS_S3_BUCKET || process.env.R2_BUCKET || 'sogana',
      publicUrl: process.env.S3_PUBLIC_URL || process.env.R2_PUBLIC_URL || 'https://49cfa6aa0b990dada1989f72df796a7f.eu.r2.cloudflarestorage.com/sogana',
    },
  },

  marketplace: {
    currency: process.env.DEFAULT_CURRENCY || 'YER',
    currencySymbol: process.env.DEFAULT_CURRENCY_SYMBOL || '﷼',
    currencyPrecision: parseInt(process.env.DEFAULT_CURRENCY_PRECISION || '2', 10),
    country: process.env.DEFAULT_COUNTRY || 'YE',
    taxJurisdiction: process.env.DEFAULT_TAX_JURISDICTION || 'YEMEN_GENERAL',
    timezone: process.env.DEFAULT_TIMEZONE || 'Asia/Aden',
    baseDeliveryFee: parseFloat(process.env.BASE_DELIVERY_FEE || '400'),
    freeDeliveryThreshold: parseFloat(process.env.FREE_DELIVERY_THRESHOLD || '10000'),
    defaultCommissionRate: parseFloat(process.env.DEFAULT_COMMISSION_RATE || '0.10'),
    maxDeliveryRadiusKm: parseFloat(process.env.MAX_DELIVERY_RADIUS_KM || '50'),
    expressFeeFixed: parseFloat(process.env.EXPRESS_FEE_FIXED || '500'),
    multiVendorPolicy: (process.env.MULTI_VENDOR_POLICY || 'PER_SELLER') as
      'PER_SELLER' | 'MAXIMUM_FEE' | 'COMBINED' | 'FREE_ABOVE_ORDER_VALUE',
  },

  geo: {
    geocodingProvider: process.env.GEOCODING_PROVIDER || 'geoapify',
    routingProvider: process.env.ROUTING_PROVIDER || 'geoapify',
    // Never hardcode or log this key. Derived strictly from environment variables.
    geoapifyApiKey: process.env.GEOAPIFY_API_KEY || process.env.GEOAPIF_API_KEY || '',
    // Tile URL template returned to Flutter for rendering — defaults to open OSM when no key is set
    geoapifyTileUrl: process.env.GEOAPIFY_TILE_URL ||
      process.env.GEOAPIF_TILE_URL ||
      (process.env.GEOAPIFY_API_KEY || process.env.GEOAPIF_API_KEY
        ? `https://maps.geoapify.com/v1/tile/osm-bright/{z}/{x}/{y}.png?apiKey=${process.env.GEOAPIFY_API_KEY || process.env.GEOAPIF_API_KEY}`
        : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'),
  },

  rateLimits: {
    chatMessagesPerMinute: parseInt(process.env.CHAT_RATE_LIMIT_MESSAGES_PER_MIN || '60', 10),
    conversationsPerHour: parseInt(process.env.CHAT_RATE_LIMIT_CONVERSATIONS_PER_HOUR || '30', 10),
    uploadsPerHour: parseInt(process.env.CHAT_RATE_LIMIT_UPLOADS_PER_HOUR || '300', 10),
    reportsPerHour: parseInt(process.env.CHAT_RATE_LIMIT_REPORTS_PER_HOUR || '15', 10),
    uploadFilesPer10Min: parseInt(process.env.UPLOAD_RATE_LIMIT_PER_10_MIN || '300', 10),
    uploadUrlsPer10Min: parseInt(process.env.UPLOAD_BY_URL_RATE_LIMIT_PER_10_MIN || '120', 10),
    globalWindowSeconds: parseInt(process.env.GLOBAL_RATE_LIMIT_WINDOW_SECONDS || '900', 10),
    globalMax: parseInt(process.env.GLOBAL_RATE_LIMIT_MAX || '5000', 10),
    // Tuned for shared mobile carrier IPs (CGNAT in Yemen) while per-account lockout stays strict
    authWindowSeconds: parseInt(process.env.AUTH_RATE_LIMIT_WINDOW_SECONDS || '600', 10),
    authIpMax: parseInt(process.env.AUTH_RATE_LIMIT_IP_MAX || '60', 10),
    authAccountMax: parseInt(process.env.AUTH_RATE_LIMIT_ACCOUNT_MAX || '15', 10),
    otpVerifyWindowSeconds: parseInt(process.env.OTP_VERIFY_RATE_LIMIT_WINDOW_SECONDS || '900', 10),
    otpVerifyIpMax: parseInt(process.env.OTP_VERIFY_RATE_LIMIT_IP_MAX || '80', 10),
    otpVerifyTargetMax: parseInt(process.env.OTP_VERIFY_RATE_LIMIT_TARGET_MAX || '15', 10),
    guestPerMinute: parseInt(process.env.GUEST_RATE_LIMIT_PER_MIN || '180', 10),
    flashSaleReservationPer15Sec: parseInt(process.env.FLASH_SALE_RESERVATION_RATE_LIMIT || '15', 10),
    visualSearchPerMinute: parseInt(process.env.VISUAL_SEARCH_RATE_LIMIT_PER_MIN || '30', 10),
  },

  appVersion: {
    enforcementMode: (process.env.APP_VERSION_ENFORCEMENT_MODE || 'enforcing') as
      'enforcing' | 'observe_only' | 'disabled',
    allowLegacyWithoutVersion: process.env.ALLOW_LEGACY_WITHOUT_VERSION !== 'false',
    storeIds: {
      iosCustomer: process.env.IOS_CUSTOMER_APP_STORE_ID || '1680000001',
      iosSeller: process.env.IOS_SELLER_APP_STORE_ID || '1680000002',
      iosAdmin: process.env.IOS_ADMIN_APP_STORE_ID || '1680000003',
      windowsCustomer: process.env.WINDOWS_CUSTOMER_PRODUCT_ID || '9NBLGGH4SOUQ1',
      windowsSeller: process.env.WINDOWS_SELLER_PRODUCT_ID || '9NBLGGH4SOUQ2',
      windowsAdmin: process.env.WINDOWS_ADMIN_PRODUCT_ID || '9NBLGGH4SOUQ3',
    },
  },

  appIntegrity: {
    enabled: process.env.APP_INTEGRITY_ENABLED === 'true',
    enforcementMode: (process.env.APP_INTEGRITY_ENFORCEMENT_MODE || 'observe_only') as
      'enforcing' | 'observe_only' | 'disabled',
    challengeTtlSeconds: parseInt(process.env.APP_INTEGRITY_CHALLENGE_TTL || '300', 10),
    googlePlay: {
      enabled: process.env.PLAY_INTEGRITY_ENABLED === 'true',
      packageNames: (process.env.PLAY_INTEGRITY_PACKAGES || 'com.souqnaa.app,com.souqnaa.seller,com.souqnaa.admin').split(','),
      cloudProjectNumber: process.env.PLAY_INTEGRITY_PROJECT_NUMBER || '',
    },
    appleAppAttest: {
      enabled: process.env.APP_ATTEST_ENABLED === 'true',
      appIds: (process.env.APP_ATTEST_APP_IDS || 'com.souqnaa.app,com.souqnaa.seller,com.souqnaa.admin').split(','),
      production: process.env.APP_ATTEST_ENVIRONMENT === 'production',
    },
  },

  email: {
    get resolved() {
      return resolveEmailConfig();
    },
  },

  sms: {
    get resolved() {
      return resolveSmsConfig();
    },
  },
};

export type SmsProviderId = 'ALAWAEL' | 'TWILIO';
export type SmsProviderSelectionMode =
  | 'ALAWAEL_ONLY'
  | 'ALAWAEL_PRIMARY_TWILIO_FALLBACK'
  | 'TWILIO_ONLY'
  | 'TWILIO_PRIMARY_ALAWAEL_FALLBACK'
  | 'SANDBOX'
  | 'LOG';

export type AlawaelRequestFormat = 'json' | 'form' | 'query' | '';
export type AlawaelAuthMode = 'body_fields' | 'basic' | 'bearer' | 'api_key_header' | 'query_params' | '';

export interface SmsPricingConfig {
  alawaelUnitCostPerSegment: number;
  alawaelCurrency: string;
  twilioUnitCostPerSegment: number;
  twilioCurrency: string;
  dailySpendingThreshold: number;
  monthlySpendingThreshold: number;
  thresholdCurrency: string;
}

export interface SmsAlertThresholdsConfig {
  failureRateWarnPct: number;
  failureRateCriticalPct: number;
  slowDeliveryMs: number;
  abnormalHourlyVolume: number;
  webhookFailureBurstCount: number;
  cooldownMinutes: number;
}

export interface SmsEngineConfig {
  otpOnly: boolean;
  mode: SmsProviderSelectionMode;
  primaryProvider: SmsProviderId;
  fallbackProvider: SmsProviderId | null;
  alawaelEnabled: boolean;
  twilioEnabled: boolean;
  failoverEnabled: boolean;
  sandboxEnabled: boolean;
  configVersion?: number;
  effectiveAt?: string | null;
  alawael: {
    enabled: boolean;
    apiUrl: string;
    statusUrl: string;
    httpMethod: 'POST' | 'GET';
    requestFormat: AlawaelRequestFormat;
    authMode: AlawaelAuthMode;
    orgName: string;
    username: string;
    password: string;
    apiKey: string;
    apiKeyHeader: string;
    senderId: string;
    webhookSecret: string;
    webhookSignatureHeader: string;
    fieldMap: {
      orgName: string;
      username: string;
      password: string;
      sender: string;
      to: string;
      message: string;
      correlationId: string;
      dlrUrl: string;
    };
    responseMap: {
      messageIdPath: string;
      statusPath: string;
      errorCodePath: string;
      errorMessagePath: string;
      successValues: string[];
    };
    dlrCallbackUrl: string;
    timeoutMs: number;
    maxRetries: number;
    maxSendRate: number;
    costPerSmsUsd: number;
  };
  twilio: {
    enabled: boolean;
    accountSid: string;
    authToken: string;
    fromNumber: string;
    messagingServiceSid: string;
    apiBaseUrl: string;
    statusCallbackUrl: string;
    webhookAuthToken: string;
    validityPeriodSeconds: number;
    timeoutMs: number;
    maxRetries: number;
    maxSendRate: number;
    estimatedCostPerSegmentUsd: number;
  };
  otp: {
    expirySeconds: number;
    cooldownSeconds: number;
    maxAttempts: number;
    codeLength: number;
    dailySendingLimit: number;
    hashSecret: string;
    rateLimits: {
      perPhoneWindowSeconds: number;
      perPhoneMaxRequests: number;
      perIpWindowSeconds: number;
      perIpMaxRequests: number;
    };
  };
  failover: {
    unknownStateGraceMs: number;
    minPendingWaitSeconds: number;
    circuitFailureThreshold: number;
    circuitCooldownMs: number;
    failOnRejected: boolean;
    failOnApiOutage: boolean;
    failOnDefinitiveDeliveryFailure: boolean;
    holdOnUnknownOrPending: boolean;
    preserveOtpChallenge: boolean;
    preventDuplicateOtpSend: boolean;
  };
  pricing: SmsPricingConfig;
  alerts: SmsAlertThresholdsConfig;
}

export interface SmsRuntimeOverrides {
  configVersion?: number;
  effectiveAt?: string;
  primaryProvider?: SmsProviderId;
  fallbackProvider?: SmsProviderId | null;
  alawaelEnabled?: boolean;
  twilioEnabled?: boolean;
  failoverEnabled?: boolean;
  otp?: {
    codeLength?: number;
    expirySeconds?: number;
    cooldownSeconds?: number;
    maxAttempts?: number;
    dailySendingLimit?: number;
    perPhoneWindowSeconds?: number;
    perPhoneMaxRequests?: number;
    perIpWindowSeconds?: number;
    perIpMaxRequests?: number;
  };
  failover?: {
    unknownStateGraceMs?: number;
    minPendingWaitSeconds?: number;
    circuitFailureThreshold?: number;
    circuitCooldownMs?: number;
    failOnRejected?: boolean;
    failOnApiOutage?: boolean;
    failOnDefinitiveDeliveryFailure?: boolean;
    holdOnUnknownOrPending?: boolean;
    preserveOtpChallenge?: boolean;
    preventDuplicateOtpSend?: boolean;
  };
  pricing?: Partial<SmsPricingConfig>;
  alerts?: Partial<SmsAlertThresholdsConfig>;
  updatedAt?: string;
  updatedBy?: string;
}

let activeSmsRuntimeOverrides: SmsRuntimeOverrides | null = null;

export function setSmsRuntimeOverrides(overrides: SmsRuntimeOverrides | null): void {
  activeSmsRuntimeOverrides = overrides ? JSON.parse(JSON.stringify(overrides)) : null;
}

export function getSmsRuntimeOverrides(): SmsRuntimeOverrides | null {
  return activeSmsRuntimeOverrides ? JSON.parse(JSON.stringify(activeSmsRuntimeOverrides)) : null;
}

function parseBoundedFloat(raw: string | undefined, fallback: number, min: number): number {
  if (raw === undefined || raw === null || raw.trim() === '') return fallback;
  const parsed = parseFloat(raw.trim());
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

/**
 * Resolves authoritative backend-only SMS & OTP gateway configuration.
 * - Alawael is strictly the default primary provider.
 * - Twilio is never used unless SMS_TWILIO_ENABLED=true is explicitly set.
 * - No Alawael API endpoints, credentials, sender IDs, or request field mappings are invented.
 */
export function resolveSmsConfig(): SmsEngineConfig {
  const rawProvider = (process.env.SMS_PROVIDER || '').toUpperCase().trim();
  const rawMode = (process.env.SMS_PROVIDER_MODE || '').toUpperCase().trim();
  const otpOnly = process.env.SMS_OTP_ONLY !== 'false';
  const twilioEnabled = process.env.SMS_TWILIO_ENABLED === 'true';
  const failoverRequested = process.env.SMS_FAILOVER_ENABLED === 'true';
  const sandboxFlag = process.env.SMS_SANDBOX === 'true';

  let mode: SmsProviderSelectionMode;
  if (sandboxFlag || rawMode === 'SANDBOX' || rawProvider === 'SANDBOX') {
    mode = 'SANDBOX';
  } else if (rawMode === 'LOG' || rawProvider === 'LOG') {
    mode = 'LOG';
  } else if (
    twilioEnabled &&
    (failoverRequested || rawMode === 'ALAWAEL_PRIMARY_TWILIO_FALLBACK')
  ) {
    mode = 'ALAWAEL_PRIMARY_TWILIO_FALLBACK';
  } else {
    mode = 'ALAWAEL_ONLY';
  }

  const failoverEnabled = mode === 'ALAWAEL_PRIMARY_TWILIO_FALLBACK' && twilioEnabled;
  const fallbackProvider: SmsProviderId | null = failoverEnabled ? 'TWILIO' : null;
  const sandboxEnabled = mode === 'SANDBOX' || (mode === 'LOG' && process.env.NODE_ENV !== 'production');

  const alawaelApiUrl = isPlaceholderConfigValue(process.env.ALAWAEL_API_URL)
    ? ''
    : (process.env.ALAWAEL_API_URL || '').trim();
  const alawaelStatusUrl = isPlaceholderConfigValue(process.env.ALAWAEL_STATUS_URL)
    ? ''
    : (process.env.ALAWAEL_STATUS_URL || '').trim();
  const alawaelHttpMethod =
    (process.env.ALAWAEL_HTTP_METHOD || 'POST').toUpperCase().trim() === 'GET' ? 'GET' : 'POST';

  const rawRequestFormat = (process.env.ALAWAEL_REQUEST_FORMAT || '').toLowerCase().trim();
  const alawaelRequestFormat: AlawaelRequestFormat =
    rawRequestFormat === 'json' || rawRequestFormat === 'form' || rawRequestFormat === 'query'
      ? rawRequestFormat
      : '';

  const rawAuthMode = (process.env.ALAWAEL_AUTH_MODE || '').toLowerCase().trim();
  const alawaelAuthMode: AlawaelAuthMode =
    rawAuthMode === 'body_fields' ||
    rawAuthMode === 'basic' ||
    rawAuthMode === 'bearer' ||
    rawAuthMode === 'api_key_header' ||
    rawAuthMode === 'query_params'
      ? rawAuthMode
      : '';

  const alawaelSenderRaw = process.env.ALAWAEL_SENDER_ID || process.env.SMS_SENDER_ID || '';
  const alawaelSenderId = isPlaceholderConfigValue(alawaelSenderRaw) ? '' : alawaelSenderRaw.trim();

  const backendBase = (
    process.env.BACKEND_PUBLIC_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    ''
  ).replace(/\/+$/, '');
  const apiPrefix = process.env.API_PREFIX || '/api/v1';

  const twilioStatusCallbackUrl = (
    process.env.TWILIO_STATUS_CALLBACK_URL ||
    (process.env.TWILIO_STATUS_CALLBACK_ENABLED === 'true' && backendBase
      ? `${backendBase}${apiPrefix}/notifications/webhooks/sms/twilio`
      : '')
  ).trim();

  const alawaelDlrUrl = (
    process.env.ALAWAEL_DLR_CALLBACK_URL ||
    (process.env.ALAWAEL_DLR_CALLBACK_ENABLED === 'true' && backendBase
      ? `${backendBase}${apiPrefix}/notifications/webhooks/sms/alawael`
      : '')
  ).trim();

  const successValuesRaw = (process.env.ALAWAEL_RESPONSE_SUCCESS_VALUES || '').trim();
  const successValues = successValuesRaw
    ? successValuesRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  const ov = activeSmsRuntimeOverrides;
  const alawaelEnabled =
    typeof ov?.alawaelEnabled === 'boolean'
      ? ov.alawaelEnabled
      : process.env.SMS_ALAWAEL_ENABLED !== 'false';
  const effectiveTwilioEnabled =
    typeof ov?.twilioEnabled === 'boolean' ? ov.twilioEnabled : twilioEnabled;
  const effectivePrimary: SmsProviderId =
    ov?.primaryProvider === 'TWILIO' && effectiveTwilioEnabled
      ? 'TWILIO'
      : ov?.primaryProvider === 'ALAWAEL'
        ? 'ALAWAEL'
        : 'ALAWAEL';

  let effectiveFailoverEnabled =
    typeof ov?.failoverEnabled === 'boolean' ? ov.failoverEnabled : failoverEnabled;
  let effectiveFallback: SmsProviderId | null =
    ov?.fallbackProvider !== undefined ? ov.fallbackProvider : fallbackProvider;

  if (effectiveFailoverEnabled) {
    if (!effectiveFallback || effectiveFallback === effectivePrimary) {
      effectiveFallback = effectivePrimary === 'ALAWAEL' ? 'TWILIO' : 'ALAWAEL';
    }
    if (effectiveFallback === 'TWILIO' && !effectiveTwilioEnabled) {
      effectiveFailoverEnabled = false;
      effectiveFallback = null;
    }
    if (effectiveFallback === 'ALAWAEL' && !alawaelEnabled) {
      effectiveFailoverEnabled = false;
      effectiveFallback = null;
    }
  } else {
    effectiveFallback = null;
  }

  let finalMode: SmsProviderSelectionMode = mode;
  if (!sandboxEnabled && mode !== 'LOG') {
    if (effectivePrimary === 'ALAWAEL' && effectiveFailoverEnabled && effectiveFallback === 'TWILIO') {
      finalMode = 'ALAWAEL_PRIMARY_TWILIO_FALLBACK';
    } else if (effectivePrimary === 'TWILIO' && effectiveFailoverEnabled && effectiveFallback === 'ALAWAEL') {
      finalMode = 'TWILIO_PRIMARY_ALAWAEL_FALLBACK';
    } else if (effectivePrimary === 'TWILIO') {
      finalMode = 'TWILIO_ONLY';
    } else {
      finalMode = 'ALAWAEL_ONLY';
    }
  }

  const alawaelDefaultCost = parseBoundedFloat(process.env.ALAWAEL_COST_PER_SMS_USD, 0, 0);
  const twilioDefaultCost = parseBoundedFloat(process.env.TWILIO_YEMEN_COST_PER_SEGMENT_USD, 0.2929, 0);
  const alawaelCurrency = (ov?.pricing?.alawaelCurrency || process.env.ALAWAEL_COST_CURRENCY || 'USD').toUpperCase().trim();
  const twilioCurrency = (ov?.pricing?.twilioCurrency || process.env.TWILIO_COST_CURRENCY || 'USD').toUpperCase().trim();
  const thresholdCurrency = (ov?.pricing?.thresholdCurrency || process.env.SMS_THRESHOLD_CURRENCY || 'USD').toUpperCase().trim();

  return {
    otpOnly,
    mode: finalMode,
    primaryProvider: effectivePrimary,
    fallbackProvider: effectiveFallback,
    alawaelEnabled,
    twilioEnabled: effectiveTwilioEnabled,
    failoverEnabled: effectiveFailoverEnabled,
    sandboxEnabled,
    configVersion: ov?.configVersion,
    effectiveAt: ov?.effectiveAt || null,
    alawael: {
      enabled: alawaelEnabled,
      apiUrl: alawaelApiUrl,
      statusUrl: alawaelStatusUrl,
      httpMethod: alawaelHttpMethod,
      requestFormat: alawaelRequestFormat,
      authMode: alawaelAuthMode,
      orgName: isPlaceholderConfigValue(process.env.ALAWAEL_ORG_NAME) ? '' : (process.env.ALAWAEL_ORG_NAME || '').trim(),
      username: isPlaceholderConfigValue(process.env.ALAWAEL_USERNAME) ? '' : (process.env.ALAWAEL_USERNAME || '').trim(),
      password: isPlaceholderConfigValue(process.env.ALAWAEL_PASSWORD) ? '' : (process.env.ALAWAEL_PASSWORD || '').trim(),
      apiKey: isPlaceholderConfigValue(process.env.ALAWAEL_API_KEY) ? '' : (process.env.ALAWAEL_API_KEY || '').trim(),
      apiKeyHeader: (process.env.ALAWAEL_API_KEY_HEADER || 'Authorization').trim(),
      senderId: alawaelSenderId,
      webhookSecret: (process.env.ALAWAEL_WEBHOOK_SECRET || '').trim(),
      webhookSignatureHeader: (process.env.ALAWAEL_WEBHOOK_SIGNATURE_HEADER || 'x-alawael-signature').toLowerCase().trim(),
      fieldMap: {
        orgName: (process.env.ALAWAEL_FIELD_ORG || '').trim(),
        username: (process.env.ALAWAEL_FIELD_USER || '').trim(),
        password: (process.env.ALAWAEL_FIELD_PASS || '').trim(),
        sender: (process.env.ALAWAEL_FIELD_SENDER || '').trim(),
        to: (process.env.ALAWAEL_FIELD_TO || '').trim(),
        message: (process.env.ALAWAEL_FIELD_MESSAGE || '').trim(),
        correlationId: (process.env.ALAWAEL_FIELD_CORRELATION || '').trim(),
        dlrUrl: (process.env.ALAWAEL_FIELD_DLR_URL || '').trim(),
      },
      responseMap: {
        messageIdPath: (process.env.ALAWAEL_RESPONSE_MESSAGE_ID_PATH || '').trim(),
        statusPath: (process.env.ALAWAEL_RESPONSE_STATUS_PATH || '').trim(),
        errorCodePath: (process.env.ALAWAEL_RESPONSE_ERROR_CODE_PATH || '').trim(),
        errorMessagePath: (process.env.ALAWAEL_RESPONSE_ERROR_MESSAGE_PATH || '').trim(),
        successValues,
      },
      dlrCallbackUrl: alawaelDlrUrl,
      timeoutMs: parseBoundedInt(process.env.ALAWAEL_TIMEOUT_MS, 8000, 500, 30000),
      maxRetries: parseBoundedInt(process.env.ALAWAEL_MAX_RETRIES, 1, 0, 2),
      maxSendRate: parseBoundedInt(process.env.ALAWAEL_MAX_SEND_RATE, 10, 1, 200),
      costPerSmsUsd:
        typeof ov?.pricing?.alawaelUnitCostPerSegment === 'number'
          ? Math.max(0, ov.pricing.alawaelUnitCostPerSegment)
          : alawaelDefaultCost,
    },
    twilio: {
      enabled: effectiveTwilioEnabled,
      accountSid: isPlaceholderConfigValue(process.env.TWILIO_ACCOUNT_SID) ? '' : (process.env.TWILIO_ACCOUNT_SID || '').trim(),
      authToken: isPlaceholderConfigValue(process.env.TWILIO_AUTH_TOKEN) ? '' : (process.env.TWILIO_AUTH_TOKEN || '').trim(),
      fromNumber: isPlaceholderConfigValue(process.env.TWILIO_FROM_NUMBER) ? '' : (process.env.TWILIO_FROM_NUMBER || '').trim(),
      messagingServiceSid: isPlaceholderConfigValue(process.env.TWILIO_MESSAGING_SERVICE_SID) ? '' : (process.env.TWILIO_MESSAGING_SERVICE_SID || '').trim(),
      apiBaseUrl: (process.env.TWILIO_API_BASE_URL || 'https://api.twilio.com/2010-04-01').replace(/\/+$/, ''),
      statusCallbackUrl: twilioStatusCallbackUrl,
      webhookAuthToken: isPlaceholderConfigValue(process.env.TWILIO_WEBHOOK_AUTH_TOKEN || process.env.TWILIO_AUTH_TOKEN)
        ? ''
        : (process.env.TWILIO_WEBHOOK_AUTH_TOKEN || process.env.TWILIO_AUTH_TOKEN || '').trim(),
      validityPeriodSeconds: parseBoundedInt(process.env.TWILIO_VALIDITY_PERIOD_SECONDS, 300, 1, 14400),
      timeoutMs: parseBoundedInt(process.env.TWILIO_TIMEOUT_MS, 8000, 500, 30000),
      maxRetries: parseBoundedInt(process.env.TWILIO_MAX_RETRIES, 1, 0, 2),
      maxSendRate: parseBoundedInt(process.env.TWILIO_MAX_SEND_RATE, 10, 1, 200),
      estimatedCostPerSegmentUsd:
        typeof ov?.pricing?.twilioUnitCostPerSegment === 'number'
          ? Math.max(0, ov.pricing.twilioUnitCostPerSegment)
          : twilioDefaultCost,
    },
    otp: {
      expirySeconds:
        typeof ov?.otp?.expirySeconds === 'number'
          ? Math.min(1800, Math.max(60, Math.floor(ov.otp.expirySeconds)))
          : parseBoundedInt(process.env.OTP_EXPIRY_SECONDS, 300, 60, 1800),
      cooldownSeconds:
        typeof ov?.otp?.cooldownSeconds === 'number'
          ? Math.min(600, Math.max(15, Math.floor(ov.otp.cooldownSeconds)))
          : parseBoundedInt(process.env.OTP_COOLDOWN_SECONDS, 60, 15, 600),
      maxAttempts:
        typeof ov?.otp?.maxAttempts === 'number'
          ? Math.min(10, Math.max(1, Math.floor(ov.otp.maxAttempts)))
          : parseBoundedInt(process.env.OTP_MAX_ATTEMPTS, 5, 1, 10),
      codeLength:
        typeof ov?.otp?.codeLength === 'number'
          ? Math.min(8, Math.max(4, Math.floor(ov.otp.codeLength)))
          : parseBoundedInt(process.env.OTP_CODE_LENGTH, 6, 4, 8),
      dailySendingLimit:
        typeof ov?.otp?.dailySendingLimit === 'number'
          ? Math.min(1000000, Math.max(0, Math.floor(ov.otp.dailySendingLimit)))
          : parseBoundedInt(process.env.OTP_DAILY_SENDING_LIMIT, 0, 0, 1000000),
      hashSecret: (process.env.OTP_HASH_SECRET || process.env.JWT_SECRET || '').trim(),
      rateLimits: {
        perPhoneWindowSeconds:
          typeof ov?.otp?.perPhoneWindowSeconds === 'number'
            ? Math.min(86400, Math.max(60, Math.floor(ov.otp.perPhoneWindowSeconds)))
            : parseBoundedInt(process.env.OTP_RATE_LIMIT_PHONE_WINDOW_SECONDS, 3600, 60, 86400),
        perPhoneMaxRequests:
          typeof ov?.otp?.perPhoneMaxRequests === 'number'
            ? Math.min(100, Math.max(1, Math.floor(ov.otp.perPhoneMaxRequests)))
            : parseBoundedInt(process.env.OTP_RATE_LIMIT_PHONE_MAX, 5, 1, 100),
        perIpWindowSeconds:
          typeof ov?.otp?.perIpWindowSeconds === 'number'
            ? Math.min(86400, Math.max(60, Math.floor(ov.otp.perIpWindowSeconds)))
            : parseBoundedInt(process.env.OTP_RATE_LIMIT_IP_WINDOW_SECONDS, 900, 60, 86400),
        perIpMaxRequests:
          typeof ov?.otp?.perIpMaxRequests === 'number'
            ? Math.min(500, Math.max(1, Math.floor(ov.otp.perIpMaxRequests)))
            : parseBoundedInt(process.env.OTP_RATE_LIMIT_IP_MAX, 60, 1, 500),
      },
    },
    failover: {
      unknownStateGraceMs:
        typeof ov?.failover?.unknownStateGraceMs === 'number'
          ? Math.min(120000, Math.max(0, Math.floor(ov.failover.unknownStateGraceMs)))
          : parseBoundedInt(process.env.SMS_UNKNOWN_STATE_GRACE_MS, 15000, 0, 120000),
      minPendingWaitSeconds:
        typeof ov?.failover?.minPendingWaitSeconds === 'number'
          ? Math.min(600, Math.max(5, Math.floor(ov.failover.minPendingWaitSeconds)))
          : parseBoundedInt(process.env.SMS_MIN_PENDING_WAIT_SECONDS, 30, 5, 600),
      circuitFailureThreshold:
        typeof ov?.failover?.circuitFailureThreshold === 'number'
          ? Math.min(20, Math.max(2, Math.floor(ov.failover.circuitFailureThreshold)))
          : parseBoundedInt(process.env.SMS_CIRCUIT_FAILURE_THRESHOLD, 5, 2, 20),
      circuitCooldownMs:
        typeof ov?.failover?.circuitCooldownMs === 'number'
          ? Math.min(600000, Math.max(5000, Math.floor(ov.failover.circuitCooldownMs)))
          : parseBoundedInt(process.env.SMS_CIRCUIT_COOLDOWN_MS, 60000, 5000, 600000),
      failOnRejected: ov?.failover?.failOnRejected ?? true,
      failOnApiOutage: ov?.failover?.failOnApiOutage ?? true,
      failOnDefinitiveDeliveryFailure: ov?.failover?.failOnDefinitiveDeliveryFailure ?? true,
      holdOnUnknownOrPending: ov?.failover?.holdOnUnknownOrPending ?? true,
      preserveOtpChallenge: ov?.failover?.preserveOtpChallenge ?? true,
      preventDuplicateOtpSend: ov?.failover?.preventDuplicateOtpSend ?? true,
    },
    pricing: {
      alawaelUnitCostPerSegment:
        typeof ov?.pricing?.alawaelUnitCostPerSegment === 'number'
          ? Math.max(0, ov.pricing.alawaelUnitCostPerSegment)
          : alawaelDefaultCost,
      alawaelCurrency: alawaelCurrency || 'USD',
      twilioUnitCostPerSegment:
        typeof ov?.pricing?.twilioUnitCostPerSegment === 'number'
          ? Math.max(0, ov.pricing.twilioUnitCostPerSegment)
          : twilioDefaultCost,
      twilioCurrency: twilioCurrency || 'USD',
      dailySpendingThreshold:
        typeof ov?.pricing?.dailySpendingThreshold === 'number'
          ? Math.max(0, ov.pricing.dailySpendingThreshold)
          : parseBoundedFloat(process.env.SMS_DAILY_SPENDING_THRESHOLD, 25, 0),
      monthlySpendingThreshold:
        typeof ov?.pricing?.monthlySpendingThreshold === 'number'
          ? Math.max(0, ov.pricing.monthlySpendingThreshold)
          : parseBoundedFloat(process.env.SMS_MONTHLY_SPENDING_THRESHOLD, 500, 0),
      thresholdCurrency: thresholdCurrency || 'USD',
    },
    alerts: {
      failureRateWarnPct:
        typeof ov?.alerts?.failureRateWarnPct === 'number'
          ? Math.min(100, Math.max(0.5, ov.alerts.failureRateWarnPct))
          : parseBoundedFloat(process.env.SMS_ALERT_FAILURE_WARN_PCT, 10, 0.5),
      failureRateCriticalPct:
        typeof ov?.alerts?.failureRateCriticalPct === 'number'
          ? Math.min(100, Math.max(1, ov.alerts.failureRateCriticalPct))
          : parseBoundedFloat(process.env.SMS_ALERT_FAILURE_CRITICAL_PCT, 25, 1),
      slowDeliveryMs:
        typeof ov?.alerts?.slowDeliveryMs === 'number'
          ? Math.min(60000, Math.max(500, Math.floor(ov.alerts.slowDeliveryMs)))
          : parseBoundedInt(process.env.SMS_ALERT_SLOW_DELIVERY_MS, 5000, 500, 60000),
      abnormalHourlyVolume:
        typeof ov?.alerts?.abnormalHourlyVolume === 'number'
          ? Math.min(1000000, Math.max(10, Math.floor(ov.alerts.abnormalHourlyVolume)))
          : parseBoundedInt(process.env.SMS_ALERT_ABNORMAL_HOURLY_VOLUME, 500, 10, 1000000),
      webhookFailureBurstCount:
        typeof ov?.alerts?.webhookFailureBurstCount === 'number'
          ? Math.min(1000, Math.max(2, Math.floor(ov.alerts.webhookFailureBurstCount)))
          : parseBoundedInt(process.env.SMS_ALERT_WEBHOOK_FAILURE_BURST, 5, 2, 1000),
      cooldownMinutes:
        typeof ov?.alerts?.cooldownMinutes === 'number'
          ? Math.min(1440, Math.max(1, Math.floor(ov.alerts.cooldownMinutes)))
          : parseBoundedInt(process.env.SMS_ALERT_COOLDOWN_MINUTES, 15, 1, 1440),
    },
  };
}

export type EmailProviderId = 'RESEND' | 'SES' | 'SMTP';
export type EmailProviderSelectionMode =
  | 'RESEND_ONLY'
  | 'SES_ONLY'
  | 'RESEND_PRIMARY_SES_FALLBACK'
  | 'SES_PRIMARY_RESEND_FALLBACK'
  | 'SMTP_ONLY'
  | 'SANDBOX';

export interface EmailEngineConfig {
  mode: EmailProviderSelectionMode;
  primaryProvider: EmailProviderId;
  fallbackProvider: EmailProviderId | null;
  failoverEnabled: boolean;
  sandboxEnabled: boolean;
  fromName: string;
  fromAddress: string;
  replyTo?: string;
  brandLogoUrl: string;
  inlineLogoCid: boolean;
  resend: {
    apiKey: string;
    fromEmail: string;
    apiBaseUrl: string;
    webhookSecret: string;
    useSmtp: boolean;
    maxSendRate: number;
    timeoutMs: number;
    maxRetries: number;
  };
  ses: {
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken: string;
    useIamRole: boolean;
    fromEmail: string;
    configurationSet: string;
    snsTopicArn: string;
    autoConfirmSns: boolean;
    webhookSecret: string;
    useSmtp: boolean;
    smtpHost: string;
    smtpPort: number;
    smtpUser: string;
    smtpPass: string;
    maxSendRate: number;
    timeoutMs: number;
    maxRetries: number;
  };
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    timeoutMs: number;
    maxRetries: number;
  };
  queue: {
    concurrency: number;
    campaignBatchSize: number;
    campaignDelayMs: number;
    circuitFailureThreshold: number;
    circuitCooldownMs: number;
    ambiguousReconcileWaitMs: number;
    nonessentialPaused: boolean;
  };
}

export interface EmailRuntimeOverrides {
  mode?: EmailProviderSelectionMode;
  primaryProvider?: EmailProviderId;
  fallbackProvider?: EmailProviderId | null;
  failoverEnabled?: boolean;
  resendMaxSendRate?: number;
  sesMaxSendRate?: number;
  nonessentialQueuePaused?: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

let activeEmailRuntimeOverrides: EmailRuntimeOverrides | null = null;

export function setEmailRuntimeOverrides(overrides: EmailRuntimeOverrides | null): void {
  activeEmailRuntimeOverrides = overrides ? { ...overrides } : null;
}

export function getEmailRuntimeOverrides(): EmailRuntimeOverrides | null {
  return activeEmailRuntimeOverrides ? { ...activeEmailRuntimeOverrides } : null;
}

function isPlaceholderConfigValue(val?: string): boolean {
  if (!val) return true;
  const v = val.trim().toLowerCase();
  return (
    v === '' ||
    v.includes('your_') ||
    v.includes('placeholder') ||
    v.includes('changeme') ||
    v.includes('change_me') ||
    v === 'xxxx'
  );
}

function parseBoundedInt(raw: string | undefined, fallback: number, min: number, max?: number): number {
  if (raw === undefined || raw === null || raw.trim() === '') return fallback;
  const parsed = parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  let bounded = Math.max(min, parsed);
  if (max !== undefined) bounded = Math.min(max, bounded);
  return bounded;
}

export const DEFAULT_EMAIL_LOGO_OBJECT_KEY = 'branding/souqnaa_email_logo.png';
export const DEFAULT_PUBLIC_EMAIL_LOGO_URL = `https://souqnaa.onrender.com/api/v1/storage/file/${DEFAULT_EMAIL_LOGO_OBJECT_KEY}`;

/**
 * Validates that a candidate email logo URL is a safe, publicly reachable absolute HTTPS URL.
 * Rejects cid:, data:, http://, relative paths, localhost/private hosts, private R2 S3 endpoints,
 * and presigned URLs so transactional emails never leak credentials or render broken logos.
 */
export function isSafePublicHttpsLogoUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const candidate = rawUrl.trim();
  if (!candidate || !/^https:\/\//i.test(candidate)) return false;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return false;

    const host = parsed.hostname.toLowerCase();
    // Reject private R2 API/storage endpoints (require SigV4 auth; never publicly readable)
    if (host.endsWith('.r2.cloudflarestorage.com') || host === 'r2.cloudflarestorage.com') {
      return false;
    }
    // Reject local loopback hosts that external email client proxies (Gmail/Outlook) cannot fetch
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1') {
      return false;
    }
    // Reject presigned/credential-bearing URLs
    const lowerSearch = parsed.search.toLowerCase();
    if (
      lowerSearch.includes('x-amz-signature=') ||
      lowerSearch.includes('x-amz-credential=') ||
      lowerSearch.includes('x-amz-security-token=') ||
      lowerSearch.includes('awsaccesskeyid=') ||
      lowerSearch.includes('signature=')
    ) {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Centralized email branding logo resolver (EMAIL_LOGO_URL).
 * Priority:
 *  1. EMAIL_LOGO_URL (if valid public HTTPS URL)
 *  2. EMAIL_BRAND_LOGO_URL (legacy alias, if valid public HTTPS URL)
 *  3. ASSETS_BASE_URL / S3_PUBLIC_URL (only when non-private public CDN origin) + object key
 *  4. Public backend origin (BACKEND_PUBLIC_URL / RENDER_EXTERNAL_URL / API_BASE_URL)
 *     + /api/v1/storage/file/branding/souqna_app_icon.png
 *  5. Safe default HTTPS URL (DEFAULT_PUBLIC_EMAIL_LOGO_URL)
 */
export function resolveEmailLogoUrl(): string {
  const explicitCandidates = [
    process.env.EMAIL_LOGO_URL,
    process.env.EMAIL_BRAND_LOGO_URL,
  ];
  for (const candidate of explicitCandidates) {
    if (isSafePublicHttpsLogoUrl(candidate)) {
      return String(candidate).trim();
    }
  }

  const publicCdnBases = [
    process.env.ASSETS_BASE_URL,
    process.env.S3_PUBLIC_URL,
  ];
  for (const base of publicCdnBases) {
    if (typeof base === 'string' && base.trim()) {
      const derived = `${base.trim().replace(/\/+$/, '')}/${DEFAULT_EMAIL_LOGO_OBJECT_KEY}`;
      if (isSafePublicHttpsLogoUrl(derived)) {
        return derived;
      }
    }
  }

  const originCandidates = [
    process.env.BACKEND_PUBLIC_URL,
    process.env.RENDER_EXTERNAL_URL,
    process.env.API_BASE_URL,
  ];
  for (const origin of originCandidates) {
    if (typeof origin === 'string' && origin.trim()) {
      const normalizedOrigin = origin
        .trim()
        .replace(/\/api\/v1\/?$/i, '')
        .replace(/\/+$/, '');
      const derived = `${normalizedOrigin}/api/v1/storage/file/${DEFAULT_EMAIL_LOGO_OBJECT_KEY}`;
      if (isSafePublicHttpsLogoUrl(derived)) {
        return derived;
      }
    }
  }

  return DEFAULT_PUBLIC_EMAIL_LOGO_URL;
}

/**
 * Resolves authoritative backend-only email engine settings dynamically from environment variables.
 * Isolates Amazon SES credentials/region from Cloudflare R2 S3 storage variables when AWS_REGION=auto.
 */
export function resolveEmailConfig(): EmailEngineConfig {
  const fromName = (process.env.EMAIL_FROM_NAME || 'سوقناا').trim();
  const fromAddress = (process.env.EMAIL_FROM_ADDRESS || 'noreply@souqnaa.com').trim();
  const replyTo = process.env.EMAIL_REPLY_TO?.trim() || undefined;

  const resendApiKey = isPlaceholderConfigValue(process.env.RESEND_API_KEY)
    ? ''
    : (process.env.RESEND_API_KEY || '').trim();
  const resendFromEmail = (process.env.RESEND_FROM_EMAIL || fromAddress).trim();
  const resendApiBaseUrl = (process.env.RESEND_API_BASE_URL || 'https://api.resend.com').replace(/\/+$/, '');
  const resendWebhookSecret = (process.env.RESEND_WEBHOOK_SECRET || '').trim();

  const rawAwsRegion = (process.env.AWS_REGION || '').trim();
  const sesRegion = (
    process.env.AWS_SES_REGION ||
    (rawAwsRegion && rawAwsRegion.toLowerCase() !== 'auto' ? rawAwsRegion : '')
  ).trim();
  const sesUseIamRole = process.env.AWS_SES_USE_IAM_ROLE === 'true';

  const explicitSesKey = isPlaceholderConfigValue(process.env.AWS_SES_ACCESS_KEY_ID)
    ? ''
    : (process.env.AWS_SES_ACCESS_KEY_ID || '').trim();
  const explicitSesSecret = isPlaceholderConfigValue(process.env.AWS_SES_SECRET_ACCESS_KEY)
    ? ''
    : (process.env.AWS_SES_SECRET_ACCESS_KEY || '').trim();

  // Only inherit AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY if not R2's AWS_REGION=auto
  const canInheritSharedAwsCreds =
    !sesUseIamRole &&
    rawAwsRegion.toLowerCase() !== 'auto' &&
    process.env.AWS_SES_SHARE_AWS_CREDENTIALS !== 'false';
  const sharedAwsKey = canInheritSharedAwsCreds && !isPlaceholderConfigValue(process.env.AWS_ACCESS_KEY_ID)
    ? (process.env.AWS_ACCESS_KEY_ID || '').trim()
    : '';
  const sharedAwsSecret = canInheritSharedAwsCreds && !isPlaceholderConfigValue(process.env.AWS_SECRET_ACCESS_KEY)
    ? (process.env.AWS_SECRET_ACCESS_KEY || '').trim()
    : '';

  const sesAccessKeyId = explicitSesKey || sharedAwsKey;
  const sesSecretAccessKey = explicitSesSecret || sharedAwsSecret;
  const sesSessionToken = (process.env.AWS_SES_SESSION_TOKEN || process.env.AWS_SESSION_TOKEN || '').trim();
  const sesFromEmail = (process.env.AWS_SES_FROM_EMAIL || fromAddress).trim();
  const sesConfigSet = (process.env.AWS_SES_CONFIGURATION_SET || '').trim();

  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpPort = Math.max(1, parseInt(process.env.SMTP_PORT || '587', 10) || 587);
  const smtpUser = isPlaceholderConfigValue(process.env.SMTP_USER) ? '' : (process.env.SMTP_USER || '').trim();
  const smtpPass = isPlaceholderConfigValue(process.env.SMTP_PASS) ? '' : (process.env.SMTP_PASS || '').trim();
  const smtpSecure = process.env.SMTP_SECURE === 'true' || smtpPort === 465;

  const sesSmtpHost = (
    process.env.AWS_SES_SMTP_HOST ||
    (sesRegion ? `email-smtp.${sesRegion}.amazonaws.com` : '')
  ).trim();
  const sesSmtpPort = Math.max(1, parseInt(process.env.AWS_SES_SMTP_PORT || '587', 10) || 587);
  const sesSmtpUser = isPlaceholderConfigValue(process.env.AWS_SES_SMTP_USER)
    ? ''
    : (process.env.AWS_SES_SMTP_USER || '').trim();
  const sesSmtpPass = isPlaceholderConfigValue(process.env.AWS_SES_SMTP_PASS)
    ? ''
    : (process.env.AWS_SES_SMTP_PASS || '').trim();

  const resendConfigured = Boolean(resendApiKey);
  const sesConfigured = Boolean(
    sesRegion &&
    (sesUseIamRole || (sesAccessKeyId && sesSecretAccessKey) || (process.env.AWS_SES_USE_SMTP === 'true' && sesSmtpUser && sesSmtpPass))
  );
  const smtpConfigured = Boolean(smtpHost && smtpUser && smtpPass);

  const rawMode = (process.env.EMAIL_PROVIDER_MODE || '').toUpperCase().trim();
  const rawPrimary = (process.env.EMAIL_PROVIDER || '').toUpperCase().trim();
  const rawFallback = (process.env.EMAIL_FALLBACK_PROVIDER || '').toUpperCase().trim();
  const failoverFlag = process.env.EMAIL_FAILOVER_ENABLED === 'true';

  let mode: EmailProviderSelectionMode;
  let primaryProvider: EmailProviderId = 'RESEND';
  let fallbackProvider: EmailProviderId | null = null;
  let failoverEnabled = false;

  if (rawMode === 'RESEND_ONLY') {
    mode = 'RESEND_ONLY';
    primaryProvider = 'RESEND';
  } else if (rawMode === 'SES_ONLY') {
    mode = 'SES_ONLY';
    primaryProvider = 'SES';
  } else if (rawMode === 'RESEND_PRIMARY_SES_FALLBACK') {
    mode = 'RESEND_PRIMARY_SES_FALLBACK';
    primaryProvider = 'RESEND';
    fallbackProvider = 'SES';
    failoverEnabled = true;
  } else if (rawMode === 'SES_PRIMARY_RESEND_FALLBACK') {
    mode = 'SES_PRIMARY_RESEND_FALLBACK';
    primaryProvider = 'SES';
    fallbackProvider = 'RESEND';
    failoverEnabled = true;
  } else if (rawMode === 'SMTP_ONLY') {
    mode = 'SMTP_ONLY';
    primaryProvider = 'SMTP';
  } else if (rawMode === 'SANDBOX') {
    mode = 'SANDBOX';
    primaryProvider = 'RESEND';
  } else if (rawPrimary === 'RESEND' || rawPrimary === 'SES' || rawPrimary === 'SMTP') {
    primaryProvider = rawPrimary;
    if (failoverFlag && (rawFallback === 'RESEND' || rawFallback === 'SES' || rawFallback === 'SMTP') && rawFallback !== primaryProvider) {
      fallbackProvider = rawFallback;
      failoverEnabled = true;
      mode =
        primaryProvider === 'RESEND' && fallbackProvider === 'SES'
          ? 'RESEND_PRIMARY_SES_FALLBACK'
          : primaryProvider === 'SES' && fallbackProvider === 'RESEND'
            ? 'SES_PRIMARY_RESEND_FALLBACK'
            : `${primaryProvider}_ONLY` as EmailProviderSelectionMode;
    } else {
      mode = `${primaryProvider}_ONLY` as EmailProviderSelectionMode;
    }
  } else if (resendConfigured && sesConfigured) {
    mode = failoverFlag ? 'RESEND_PRIMARY_SES_FALLBACK' : 'RESEND_ONLY';
    primaryProvider = 'RESEND';
    fallbackProvider = failoverFlag ? 'SES' : null;
    failoverEnabled = failoverFlag;
  } else if (resendConfigured) {
    mode = 'RESEND_ONLY';
    primaryProvider = 'RESEND';
  } else if (sesConfigured) {
    mode = 'SES_ONLY';
    primaryProvider = 'SES';
  } else if (smtpConfigured) {
    mode = 'SMTP_ONLY';
    primaryProvider = 'SMTP';
  } else {
    mode = process.env.NODE_ENV === 'production' ? 'RESEND_ONLY' : 'SANDBOX';
    primaryProvider = 'RESEND';
  }

  const sandboxEnabled =
    mode === 'SANDBOX' ||
    process.env.EMAIL_SANDBOX === 'true' ||
    process.env.SMTP_SANDBOX === 'true';

  const brandLogoUrl = resolveEmailLogoUrl();
  const inlineLogoCid = process.env.EMAIL_INLINE_LOGO_CID === 'true';

  const baseConfig: EmailEngineConfig = {
    mode,
    primaryProvider,
    fallbackProvider,
    failoverEnabled,
    sandboxEnabled,
    fromName,
    fromAddress,
    replyTo,
    brandLogoUrl,
    inlineLogoCid,
    resend: {
      apiKey: resendApiKey,
      fromEmail: resendFromEmail,
      apiBaseUrl: resendApiBaseUrl,
      webhookSecret: resendWebhookSecret,
      useSmtp: process.env.RESEND_USE_SMTP === 'true',
      maxSendRate: parseBoundedInt(process.env.RESEND_MAX_SEND_RATE, 10, 1),
      timeoutMs: parseBoundedInt(process.env.RESEND_TIMEOUT_MS, 8000, 500),
      maxRetries: parseBoundedInt(process.env.RESEND_MAX_RETRIES, 2, 0),
    },
    ses: {
      region: sesRegion,
      accessKeyId: sesAccessKeyId,
      secretAccessKey: sesSecretAccessKey,
      sessionToken: sesSessionToken,
      useIamRole: sesUseIamRole,
      fromEmail: sesFromEmail,
      configurationSet: sesConfigSet,
      snsTopicArn: (process.env.AWS_SES_SNS_TOPIC_ARN || '').trim(),
      autoConfirmSns: process.env.AWS_SES_AUTO_CONFIRM_SNS === 'true',
      webhookSecret: (process.env.AWS_SES_WEBHOOK_SECRET || '').trim(),
      useSmtp: process.env.AWS_SES_USE_SMTP === 'true',
      smtpHost: sesSmtpHost,
      smtpPort: sesSmtpPort,
      smtpUser: sesSmtpUser,
      smtpPass: sesSmtpPass,
      maxSendRate: parseBoundedInt(process.env.AWS_SES_MAX_SEND_RATE, 14, 1),
      timeoutMs: parseBoundedInt(process.env.AWS_SES_TIMEOUT_MS, 8000, 500),
      maxRetries: parseBoundedInt(process.env.AWS_SES_MAX_RETRIES, 2, 0),
    },
    smtp: {
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      user: smtpUser,
      pass: smtpPass,
      timeoutMs: parseBoundedInt(process.env.SMTP_TIMEOUT_MS, 10000, 500),
      maxRetries: parseBoundedInt(process.env.SMTP_MAX_RETRIES, 1, 0),
    },
    queue: {
      concurrency: parseBoundedInt(process.env.EMAIL_QUEUE_CONCURRENCY, 5, 1, 50),
      campaignBatchSize: parseBoundedInt(process.env.EMAIL_CAMPAIGN_BATCH_SIZE, 50, 1, 200),
      campaignDelayMs: parseBoundedInt(process.env.EMAIL_CAMPAIGN_DELAY_MS, 250, 0),
      circuitFailureThreshold: parseBoundedInt(process.env.EMAIL_CIRCUIT_FAILURE_THRESHOLD, 5, 2),
      circuitCooldownMs: parseBoundedInt(process.env.EMAIL_CIRCUIT_COOLDOWN_MS, 60000, 5000),
      ambiguousReconcileWaitMs: parseBoundedInt(process.env.EMAIL_AMBIGUOUS_RECONCILE_WAIT_MS, 1500, 0),
      nonessentialPaused: process.env.EMAIL_NONESSENTIAL_PAUSED === 'true',
    },
  };

  if (activeEmailRuntimeOverrides) {
    const ov = activeEmailRuntimeOverrides;
    if (ov.primaryProvider) {
      baseConfig.primaryProvider = ov.primaryProvider;
    }
    if (ov.fallbackProvider !== undefined) {
      baseConfig.fallbackProvider = ov.fallbackProvider;
    }
    if (typeof ov.failoverEnabled === 'boolean') {
      baseConfig.failoverEnabled = ov.failoverEnabled;
    }
    if (ov.mode) {
      baseConfig.mode = ov.mode;
    } else if (ov.primaryProvider || ov.fallbackProvider !== undefined || typeof ov.failoverEnabled === 'boolean') {
      const p = baseConfig.primaryProvider;
      const fb = baseConfig.failoverEnabled ? baseConfig.fallbackProvider : null;
      if (p === 'RESEND' && fb === 'SES') baseConfig.mode = 'RESEND_PRIMARY_SES_FALLBACK';
      else if (p === 'SES' && fb === 'RESEND') baseConfig.mode = 'SES_PRIMARY_RESEND_FALLBACK';
      else baseConfig.mode = `${p}_ONLY` as EmailProviderSelectionMode;
    }
    if (typeof ov.resendMaxSendRate === 'number' && ov.resendMaxSendRate > 0) {
      baseConfig.resend.maxSendRate = Math.min(500, Math.max(1, Math.floor(ov.resendMaxSendRate)));
    }
    if (typeof ov.sesMaxSendRate === 'number' && ov.sesMaxSendRate > 0) {
      baseConfig.ses.maxSendRate = Math.min(500, Math.max(1, Math.floor(ov.sesMaxSendRate)));
    }
    if (typeof ov.nonessentialQueuePaused === 'boolean') {
      baseConfig.queue.nonessentialPaused = ov.nonessentialQueuePaused;
    }
  }

  return baseConfig;
}

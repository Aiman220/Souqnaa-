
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

  redis: {
    url: process.env.REDIS_URL || process.env.UPSTASH_REDIS_URL || undefined,
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || process.env.REDIS_TOKEN || process.env.UPSTASH_REDIS_TOKEN || undefined,
    tls: process.env.REDIS_TLS === 'true' ||
      ((process.env.REDIS_URL || process.env.UPSTASH_REDIS_URL || '').startsWith('rediss://')) ||
      ((process.env.REDIS_HOST || '').includes('upstash.io')),
    keyPrefix: process.env.REDIS_KEY_PREFIX || `souqna:${process.env.NODE_ENV || 'development'}:`,
  },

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
  },

  appVersion: {
    enforcementMode: (process.env.APP_VERSION_ENFORCEMENT_MODE || 'enforcing') as
      'enforcing' | 'observe_only' | 'disabled',
    allowLegacyWithoutVersion: process.env.ALLOW_LEGACY_WITHOUT_VERSION !== 'false',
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
};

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

  const baseConfig: EmailEngineConfig = {
    mode,
    primaryProvider,
    fallbackProvider,
    failoverEnabled,
    sandboxEnabled,
    fromName,
    fromAddress,
    replyTo,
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

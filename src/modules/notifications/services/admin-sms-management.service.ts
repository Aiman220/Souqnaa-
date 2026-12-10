import crypto from 'crypto';
import { prisma } from '../../../database/prisma';
import {
  SmsAlertThresholdsConfig,
  SmsPricingConfig,
  SmsProviderId,
  SmsRuntimeOverrides,
  getSmsRuntimeOverrides,
  resolveSmsConfig,
  setSmsRuntimeOverrides,
} from '../../../config';
import { AppError } from '../../../middleware/error.middleware';
import { AdminRbacService } from '../../admin/admin-rbac.service';
import { alawaelSmsProvider } from '../providers/alawael-sms.provider';
import { twilioSmsProvider } from '../providers/twilio-sms.provider';
import {
  SmsAppSource,
  SmsDeliveryState,
  YemenCarrier,
  estimateSmsSegmentDetails,
  sanitizeSmsError,
} from '../providers/sms-adapter.types';
import { smsTrackingService } from './sms-tracking.service';
import { smsFailoverService } from './sms-failover.service';

const SMS_TEMPLATES_SETTING_KEY = 'sms_engine_templates_catalog';
const SMS_ACTIVE_CONFIG_SETTING_KEY = 'sms_engine_active_config';

export type SmsAlertRuleCode =
  | 'PRIMARY_PROVIDER_OUTAGE'
  | 'FALLBACK_PROVIDER_OUTAGE'
  | 'ELEVATED_OTP_FAILURES'
  | 'ABNORMALLY_SLOW_DELIVERY'
  | 'SPENDING_THRESHOLD_REACHED'
  | 'ABNORMAL_SENDING_VOLUME'
  | 'REPEATED_WEBHOOK_FAILURES';

export interface SmsManagedConfigPayload {
  primaryProvider: SmsProviderId;
  fallbackProvider: SmsProviderId | null;
  alawaelEnabled: boolean;
  twilioEnabled: boolean;
  failoverEnabled: boolean;
  otp: {
    codeLength: number;
    expirySeconds: number;
    cooldownSeconds: number;
    maxAttempts: number;
    dailySendingLimit: number;
    perPhoneWindowSeconds: number;
    perPhoneMaxRequests: number;
    perIpWindowSeconds: number;
    perIpMaxRequests: number;
  };
  failover: {
    failOnRejected: boolean;
    failOnApiOutage: boolean;
    failOnDefinitiveDeliveryFailure: boolean;
    holdOnUnknownOrPending: boolean;
    minPendingWaitSeconds: number;
    unknownStateGraceMs: number;
    circuitFailureThreshold: number;
    circuitCooldownMs: number;
    preserveOtpChallenge: boolean;
    preventDuplicateOtpSend: boolean;
  };
  pricing: SmsPricingConfig;
  alerts: SmsAlertThresholdsConfig;
}

export interface SmsTemplateRecord {
  key: string;
  purpose: string;
  titleAr: string;
  titleEn: string;
  bodyAr: string;
  bodyEn: string;
  requiredVariables: string[];
  active: boolean;
  version: number;
  updatedAt: string;
  updatedBy?: string;
}

export interface DateRangeFilter {
  preset?: 'today' | 'yesterday' | '7d' | '30d' | 'custom';
  from?: string;
  to?: string;
}

export interface ConfigValidationIssue {
  field: string;
  code: string;
  messageAr: string;
  messageEn: string;
}

const DEFAULT_SMS_TEMPLATES: SmsTemplateRecord[] = [
  {
    key: 'OTP_VERIFICATION',
    purpose: 'PHONE_VERIFICATION',
    titleAr: 'رمز التحقق لتأكيد رقم الهاتف',
    titleEn: 'Phone Verification OTP',
    bodyAr: 'رمز التحقق الخاص بك في سوقناا هو: {{code}}. صالح لمدة {{expiresMinutes}} دقائق. لا تشاركه مع أي شخص.',
    bodyEn: 'Your SOUQNAA verification code is: {{code}}. Valid for {{expiresMinutes}} minutes. Do not share it.',
    requiredVariables: ['code', 'expiresMinutes'],
    active: true,
    version: 1,
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
  {
    key: 'LOGIN_OTP',
    purpose: 'LOGIN',
    titleAr: 'رمز تسجيل الدخول الآمن',
    titleEn: 'Secure Login OTP',
    bodyAr: 'رمز الدخول لحسابك في سوقناا: {{code}}. ينتهي خلال {{expiresMinutes}} دقائق.',
    bodyEn: 'SOUQNAA sign-in OTP: {{code}}. Expires in {{expiresMinutes}} minutes.',
    requiredVariables: ['code', 'expiresMinutes'],
    active: true,
    version: 1,
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
  {
    key: 'PASSWORD_RESET_OTP',
    purpose: 'PASSWORD_RESET',
    titleAr: 'رمز استعادة كلمة المرور',
    titleEn: 'Password Reset OTP',
    bodyAr: 'رمز إعادة تعيين كلمة المرور في سوقناا: {{code}} (صالح {{expiresMinutes}} دقائق).',
    bodyEn: 'Your SOUQNAA password reset OTP is {{code}} (valid {{expiresMinutes}} min).',
    requiredVariables: ['code', 'expiresMinutes'],
    active: true,
    version: 1,
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
  {
    key: 'SENSITIVE_ACTION_OTP',
    purpose: 'SENSITIVE_ACTION',
    titleAr: 'رمز تأكيد العمليات الحساسة',
    titleEn: 'Sensitive Action Confirmation OTP',
    bodyAr: 'لتأكيد العملية الحساسة في سوقناا أدخل الرمز: {{code}}. صالح {{expiresMinutes}} دقائق.',
    bodyEn: 'Confirm sensitive action on SOUQNAA with code {{code}}. Valid {{expiresMinutes}} minutes.',
    requiredVariables: ['code', 'expiresMinutes'],
    active: true,
    version: 1,
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
];

function isOfflineTestFallbackAllowed(): boolean {
  return process.env.NODE_ENV === 'test' && process.env.OTP_ALLOW_OFFLINE_DB_TESTS === 'true';
}

function redactSecret(text: string): string {
  return text.replace(
    /(apikey|api_key|secret|password|token|authorization)["']?\s*[:=]\s*["']?[^"'\s,}]+["']?/gi,
    '$1:"[REDACTED]"'
  );
}

export function maskCredentialHint(raw?: string | null): string | null {
  const val = String(raw || '').trim();
  if (!val) return null;
  if (val.length <= 4) return '****';
  if (val.length <= 8) return `${val.slice(0, 2)}****${val.slice(-2)}`;
  return `${val.slice(0, 4)}****${val.slice(-4)}`;
}

export function buildManagedConfigFromEnvOrOverrides(): SmsManagedConfigPayload {
  const cfg = resolveSmsConfig();
  return {
    primaryProvider: cfg.primaryProvider,
    fallbackProvider: cfg.fallbackProvider,
    alawaelEnabled: cfg.alawaelEnabled,
    twilioEnabled: cfg.twilioEnabled,
    failoverEnabled: cfg.failoverEnabled,
    otp: {
      codeLength: cfg.otp.codeLength,
      expirySeconds: cfg.otp.expirySeconds,
      cooldownSeconds: cfg.otp.cooldownSeconds,
      maxAttempts: cfg.otp.maxAttempts,
      dailySendingLimit: cfg.otp.dailySendingLimit,
      perPhoneWindowSeconds: cfg.otp.rateLimits.perPhoneWindowSeconds,
      perPhoneMaxRequests: cfg.otp.rateLimits.perPhoneMaxRequests,
      perIpWindowSeconds: cfg.otp.rateLimits.perIpWindowSeconds,
      perIpMaxRequests: cfg.otp.rateLimits.perIpMaxRequests,
    },
    failover: {
      failOnRejected: cfg.failover.failOnRejected,
      failOnApiOutage: cfg.failover.failOnApiOutage,
      failOnDefinitiveDeliveryFailure: cfg.failover.failOnDefinitiveDeliveryFailure,
      holdOnUnknownOrPending: cfg.failover.holdOnUnknownOrPending,
      minPendingWaitSeconds: cfg.failover.minPendingWaitSeconds,
      unknownStateGraceMs: cfg.failover.unknownStateGraceMs,
      circuitFailureThreshold: cfg.failover.circuitFailureThreshold,
      circuitCooldownMs: cfg.failover.circuitCooldownMs,
      preserveOtpChallenge: cfg.failover.preserveOtpChallenge,
      preventDuplicateOtpSend: cfg.failover.preventDuplicateOtpSend,
    },
    pricing: { ...cfg.pricing },
    alerts: { ...cfg.alerts },
  };
}

export class AdminSmsManagementService {
  private static instance: AdminSmsManagementService;

  private initialized = false;
  private initPromise: Promise<void> | null = null;

  // Authoritative state caches & isolated-test backing stores
  private lastHealthChecks: Record<SmsProviderId, { checkedAt: string | null; healthy: boolean; message: string; latencyMs: number }> = {
    ALAWAEL: { checkedAt: null, healthy: false, message: 'Not checked yet', latencyMs: 0 },
    TWILIO: { checkedAt: null, healthy: false, message: 'Not checked yet', latencyMs: 0 },
  };

  private memoryRevisions: Array<{
    id: string;
    version: number;
    state: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED' | 'ROLLED_BACK';
    configJson: string;
    validationPassed: boolean;
    validationErrors: string | null;
    changeSummary: string | null;
    createdBy: string | null;
    publishedBy: string | null;
    publishedAt: Date | null;
    effectiveAt: Date | null;
    rolledBackFromVersion: number | null;
    createdAt: Date;
    updatedAt: Date;
  }> = [];

  private memoryIncidents: Array<{
    id: string;
    ruleCode: SmsAlertRuleCode;
    severity: 'INFO' | 'WARNING' | 'CRITICAL';
    status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
    provider: string | null;
    titleAr: string;
    titleEn: string;
    messageAr: string;
    messageEn: string;
    metricValue: number | null;
    thresholdValue: number | null;
    metadata: string | null;
    occurrenceCount: number;
    firstTriggeredAt: Date;
    lastTriggeredAt: Date;
    acknowledgedBy: string | null;
    acknowledgedAt: Date | null;
    acknowledgeNote: string | null;
    resolvedBy: string | null;
    resolvedAt: Date | null;
    resolutionNote: string | null;
    createdAt: Date;
    updatedAt: Date;
  }> = [];

  private memoryAuditLogs: Array<{
    id: string;
    adminId: string | null;
    action: string;
    targetType: string;
    targetId: string | null;
    details: string | null;
    ipAddress: string | null;
    userAgent: string | null;
    createdAt: Date;
  }> = [];

  private memoryTemplates: SmsTemplateRecord[] | null = null;

  public static get(): AdminSmsManagementService {
    if (!AdminSmsManagementService.instance) {
      AdminSmsManagementService.instance = new AdminSmsManagementService();
    }
    return AdminSmsManagementService.instance;
  }

  public resetInMemoryStateForTests(): void {
    this.initialized = false;
    this.initPromise = null;
    this.memoryRevisions = [];
    this.memoryIncidents = [];
    this.memoryAuditLogs = [];
    this.memoryTemplates = null;
    this.lastHealthChecks = {
      ALAWAEL: { checkedAt: null, healthy: false, message: 'Not checked yet', latencyMs: 0 },
      TWILIO: { checkedAt: null, healthy: false, message: 'Not checked yet', latencyMs: 0 },
    };
    setSmsRuntimeOverrides(null);
  }

  public async ensureInitialized(forceReload = false): Promise<void> {
    if (this.initialized && !forceReload) return;
    if (this.initPromise && !forceReload) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const published = await prisma.smsEngineConfigRevision.findFirst({
          where: { state: 'PUBLISHED' },
          orderBy: { version: 'desc' },
        });

        if (published) {
          const parsed = JSON.parse(published.configJson) as SmsManagedConfigPayload;
          this.applyPublishedConfigToRuntime(parsed, published.version, published.effectiveAt || published.publishedAt || published.updatedAt, published.publishedBy || undefined);
        } else {
          const setting = await prisma.systemSetting.findUnique({ where: { key: SMS_ACTIVE_CONFIG_SETTING_KEY } });
          if (setting?.value) {
            const parsed = JSON.parse(setting.value) as SmsRuntimeOverrides;
            setSmsRuntimeOverrides(parsed);
          }
        }
      } catch (_) {
        // Offline/unmigrated DB safe fallback during isolated tests
      } finally {
        this.initialized = true;
      }
    })();

    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private applyPublishedConfigToRuntime(
    cfg: SmsManagedConfigPayload,
    version: number,
    effectiveAt: Date,
    updatedBy?: string
  ): void {
    setSmsRuntimeOverrides({
      configVersion: version,
      effectiveAt: effectiveAt.toISOString(),
      primaryProvider: cfg.primaryProvider,
      fallbackProvider: cfg.fallbackProvider,
      alawaelEnabled: cfg.alawaelEnabled,
      twilioEnabled: cfg.twilioEnabled,
      failoverEnabled: cfg.failoverEnabled,
      otp: { ...cfg.otp },
      failover: { ...cfg.failover },
      pricing: { ...cfg.pricing },
      alerts: { ...cfg.alerts },
      updatedAt: new Date().toISOString(),
      updatedBy,
    });
  }

  public async getEffectiveSmsPermissions(userId: string): Promise<string[]> {
    const perms = await AdminRbacService.getUserPermissions(userId);
    return Array.from(perms).filter((p) => p.startsWith('sms.'));
  }

  private requireConfirmation(confirmChange: unknown, operationNameAr: string, operationNameEn: string): void {
    if (confirmChange !== true) {
      throw new AppError(
        `Confirmation (confirmChange=true) is required to ${operationNameEn}.`,
        400,
        'CONFIRMATION_REQUIRED',
        undefined,
        {
          ar: `يجب تأكيد العملية صراحةً (confirmChange=true) قبل ${operationNameAr}.`,
          en: `Confirmation (confirmChange=true) is required to ${operationNameEn}.`,
        }
      );
    }
  }

  private async recordAdminAudit(params: {
    adminId: string;
    action: string;
    targetType: string;
    targetId?: string;
    previousConfig?: any;
    newConfig?: any;
    result: 'SUCCESS' | 'FAILED' | 'BLOCKED';
    details?: Record<string, any>;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<void> {
    const safePayload = {
      adminId: params.adminId,
      action: params.action,
      previousConfig: params.previousConfig,
      newConfig: params.newConfig,
      result: params.result,
      timestamp: new Date().toISOString(),
      ...(params.details || {}),
    };
    const jsonStr = redactSecret(JSON.stringify(safePayload)).slice(0, 8000);

    const entry = {
      id: crypto.randomUUID(),
      adminId: params.adminId,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId || null,
      details: jsonStr,
      ipAddress: params.ipAddress || null,
      userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
      createdAt: new Date(),
    };

    this.memoryAuditLogs.unshift(entry);
    if (this.memoryAuditLogs.length > 500) this.memoryAuditLogs.pop();

    await Promise.allSettled([
      prisma.notificationAuditLog.create({
        data: {
          adminId: params.adminId,
          action: params.action,
          targetType: params.targetType,
          targetId: params.targetId || null,
          details: jsonStr,
          ipAddress: params.ipAddress || null,
          userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
        },
      }),
      prisma.auditLog.create({
        data: {
          userId: params.adminId,
          action: params.action,
          resource: 'sms_engine',
          ipAddress: params.ipAddress || null,
          userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
          details: jsonStr,
        },
      }),
    ]);
  }

  public resolveDateRange(filter?: DateRangeFilter): {
    preset: string;
    from: Date;
    to: Date;
  } {
    const now = new Date();
    const preset = filter?.preset || '7d';

    if (preset === 'custom' && filter?.from && filter?.to) {
      const parsedFrom = new Date(filter.from);
      const parsedTo = new Date(filter.to);
      if (!Number.isNaN(parsedFrom.getTime()) && !Number.isNaN(parsedTo.getTime()) && parsedFrom <= parsedTo) {
        return { preset: 'custom', from: parsedFrom, to: parsedTo };
      }
    }

    if (preset === 'today') {
      const from = new Date(now);
      from.setUTCHours(0, 0, 0, 0);
      return { preset: 'today', from, to: now };
    }

    if (preset === 'yesterday') {
      const from = new Date(now);
      from.setUTCDate(from.getUTCDate() - 1);
      from.setUTCHours(0, 0, 0, 0);
      const to = new Date(from);
      to.setUTCHours(23, 59, 59, 999);
      return { preset: 'yesterday', from, to };
    }

    if (preset === '30d') {
      const from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      return { preset: '30d', from, to: now };
    }

    const from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    return { preset: '7d', from, to: now };
  }

  private async fetchLogsInRange(params: {
    from?: Date;
    to?: Date;
    provider?: string;
    take?: number;
  }) {
    const providerFilter =
      params.provider && params.provider !== 'ALL'
        ? params.provider.toUpperCase()
        : undefined;

    try {
      const rows = await prisma.smsDeliveryLog.findMany({
        where: {
          ...(params.from || params.to
            ? {
                createdAt: {
                  ...(params.from ? { gte: params.from } : {}),
                  ...(params.to ? { lte: params.to } : {}),
                },
              }
            : {}),
          ...(providerFilter ? { selectedProvider: providerFilter } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: params.take ?? 5000,
      });
      return rows;
    } catch (err) {
      if (!isOfflineTestFallbackAllowed()) {
        throw err;
      }
      const inMem = smsTrackingService.getRecentIdempotencyRecords();
      return inMem
        .filter((r) => (!providerFilter || r.provider === providerFilter))
        .map((r) => ({
          id: r.idempotencyKey,
          challengeId: r.challengeId || null,
          idempotencyKey: r.idempotencyKey,
          correlationId: null,
          recipientMasked: r.recipientMasked,
          recipientHash: r.recipientHash,
          appSource: r.appSource || 'CUSTOMER',
          carrier: r.carrier || 'UNKNOWN',
          carrierAttributionSource: r.carrierAttributionSource || 'UNKNOWN',
          purpose: r.purpose || 'OTP',
          primaryProvider: 'ALAWAEL',
          selectedProvider: r.provider || 'ALAWAEL',
          providerMessageId: r.providerMessageId || null,
          providerAttemptNumber: r.failoverAttempted ? 2 : 1,
          failoverTriggered: Boolean(r.failoverAttempted),
          failoverFrom: r.failoverFrom || null,
          failoverReason: r.failoverReason || null,
          providerAccepted: r.state === 'ACCEPTED' || r.state === 'SENT' || r.state === 'DELIVERED',
          deliveryState: r.state,
          rawProviderStatus: r.state,
          errorCode: r.errorCode || null,
          errorCategory: r.errorCategory || 'NONE',
          errorMessage: r.lastError || null,
          latencyMs: 0,
          costAmount: r.costAmount ?? null,
          costCurrency: r.costCurrency || 'USD',
          segments: r.segments || 1,
          webhookSignatureValid: null,
          lastWebhookAt: null,
          sentAt: null,
          deliveredAt: r.state === 'DELIVERED' ? new Date(r.updatedAt) : null,
          failedAt: ['FAILED', 'REJECTED', 'UNDELIVERED'].includes(r.state) ? new Date(r.updatedAt) : null,
          createdAt: new Date(r.updatedAt),
          updatedAt: new Date(r.updatedAt),
        }));
    }
  }

  /**
   * 1. SMS Overview — 100% backend-derived metrics, no mock data.
   */
  public async getOverview(params?: {
    preset?: DateRangeFilter['preset'];
    from?: string;
    to?: string;
    provider?: string;
  }) {
    await this.ensureInitialized();
    const range = this.resolveDateRange(params);
    const providerFilter = params?.provider ? params.provider.toUpperCase() : 'ALL';
    const cfg = resolveSmsConfig();
    const rows = await this.fetchLogsInRange({
      from: range.from,
      to: range.to,
      provider: providerFilter,
    });

    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);

    const [dailyRows, monthlyRows, openAlerts] = await Promise.all([
      this.fetchLogsInRange({ from: todayStart, to: new Date(), provider: providerFilter, take: 10000 }),
      this.fetchLogsInRange({ from: monthStart, to: new Date(), provider: providerFilter, take: 20000 }),
      this.getAlertsList({ status: 'OPEN' }),
    ]);

    const acceptedStates = new Set(['ACCEPTED', 'SENT', 'DELIVERED']);
    const failedStates = new Set(['FAILED', 'REJECTED', 'UNDELIVERED']);
    const spendByCurrency: Record<string, number> = {};
    const dailySeriesMap = new Map<string, { date: string; sent: number; delivered: number; failed: number; fallback: number }>();

    let totalSent = 0;
    let acceptedCount = 0;
    let deliveredCount = 0;
    let failedCount = 0;
    let pendingUnknownCount = 0;
    let fallbackCount = 0;
    let latencySum = 0;
    let latencySamples = 0;

    for (const row of rows) {
      totalSent++;
      const state = String(row.deliveryState || 'UNKNOWN').toUpperCase();
      if (acceptedStates.has(state) || row.providerAccepted === true) acceptedCount++;
      if (state === 'DELIVERED') deliveredCount++;
      if (failedStates.has(state)) failedCount++;
      if (state === 'PENDING' || state === 'UNKNOWN') pendingUnknownCount++;
      if (row.failoverTriggered) fallbackCount++;
      if (typeof row.latencyMs === 'number' && row.latencyMs > 0) {
        latencySum += row.latencyMs;
        latencySamples++;
      }

      if (row.costAmount !== null && row.costAmount !== undefined) {
        const cur = String(row.costCurrency || 'USD').toUpperCase();
        spendByCurrency[cur] = Number(((spendByCurrency[cur] || 0) + Number(row.costAmount)).toFixed(6));
      }

      const dayKey = new Date(row.createdAt).toISOString().slice(0, 10);
      const bucket = dailySeriesMap.get(dayKey) || { date: dayKey, sent: 0, delivered: 0, failed: 0, fallback: 0 };
      bucket.sent++;
      if (state === 'DELIVERED') bucket.delivered++;
      if (failedStates.has(state)) bucket.failed++;
      if (row.failoverTriggered) bucket.fallback++;
      dailySeriesMap.set(dayKey, bucket);
    }

    const deliverySuccessRatePct = totalSent > 0 ? Number(((deliveredCount / totalSent) * 100).toFixed(2)) : 0;
    const acceptanceRatePct = totalSent > 0 ? Number(((acceptedCount / totalSent) * 100).toFixed(2)) : 0;
    const avgLatencyMs = latencySamples > 0 ? Math.round(latencySum / latencySamples) : 0;
    const snapshot = smsTrackingService.getMetricsSnapshot();

    return {
      dateRange: {
        preset: range.preset,
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        providerFilter,
      },
      metrics: {
        totalSent,
        acceptedCount,
        deliveredCount,
        failedCount,
        pendingUnknownCount,
        deliverySuccessRatePct,
        acceptanceRatePct,
        avgLatencyMs,
        fallbackCount,
        spendByCurrency,
        dailyUsageCount: dailyRows.length,
        monthlyUsageCount: monthlyRows.length,
        dailySendingLimit: cfg.otp.dailySendingLimit,
      },
      configuration: {
        mode: cfg.mode,
        primaryProvider: cfg.primaryProvider,
        fallbackProvider: cfg.fallbackProvider,
        failoverEnabled: cfg.failoverEnabled,
        alawaelEnabled: cfg.alawaelEnabled,
        twilioEnabled: cfg.twilioEnabled,
        otpOnly: cfg.otpOnly,
        sandboxEnabled: cfg.sandboxEnabled,
        configVersion: cfg.configVersion || 1,
        effectiveAt: cfg.effectiveAt || null,
      },
      providerHealth: {
        ALAWAEL: {
          configured: alawaelSmsProvider.isConfigured(),
          enabled: cfg.alawaelEnabled,
          circuitState: snapshot.providers.ALAWAEL.circuitState,
          healthStatus: !cfg.alawaelEnabled
            ? 'DISABLED'
            : !alawaelSmsProvider.isConfigured()
              ? 'UNCONFIGURED'
              : snapshot.providers.ALAWAEL.circuitState === 'OPEN'
                ? 'DOWN'
                : 'HEALTHY',
          lastSuccessfulHealthCheckAt: this.lastHealthChecks.ALAWAEL.checkedAt,
        },
        TWILIO: {
          configured: twilioSmsProvider.isConfigured(),
          enabled: cfg.twilioEnabled,
          circuitState: snapshot.providers.TWILIO.circuitState,
          healthStatus: !cfg.twilioEnabled
            ? 'DISABLED'
            : !twilioSmsProvider.isConfigured()
              ? 'UNCONFIGURED'
              : snapshot.providers.TWILIO.circuitState === 'OPEN'
                ? 'DOWN'
                : 'HEALTHY',
          lastSuccessfulHealthCheckAt: this.lastHealthChecks.TWILIO.checkedAt,
        },
      },
      dailySeries: Array.from(dailySeriesMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
      activeAlertsCount: openAlerts.length,
      openAlerts: openAlerts.slice(0, 10),
    };
  }

  /**
   * 2. Provider Management — NEVER exposes raw API keys or tokens!
   */
  public async getProvidersPanel() {
    await this.ensureInitialized();
    const cfg = resolveSmsConfig();
    const snapshot = smsTrackingService.getMetricsSnapshot();
    const rows = await this.fetchLogsInRange({
      from: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      to: new Date(),
    });

    const buildStats = (prov: SmsProviderId) => {
      const pRows = rows.filter((r) => r.selectedProvider === prov);
      const sent = pRows.length;
      const accepted = pRows.filter((r) => ['ACCEPTED', 'SENT', 'DELIVERED'].includes(r.deliveryState)).length;
      const delivered = pRows.filter((r) => r.deliveryState === 'DELIVERED').length;
      const failed = pRows.filter((r) => ['FAILED', 'REJECTED', 'UNDELIVERED'].includes(r.deliveryState)).length;
      const pendingUnknown = pRows.filter((r) => ['PENDING', 'UNKNOWN'].includes(r.deliveryState)).length;
      const lats = pRows.map((r) => r.latencyMs).filter((v): v is number => typeof v === 'number' && v > 0);
      const avgLatencyMs = lats.length > 0 ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : 0;
      const rt = snapshot.providers[prov];

      return {
        sent30d: sent,
        accepted30d: accepted,
        delivered30d: delivered,
        failed30d: failed,
        pendingUnknown30d: pendingUnknown,
        acceptanceRatePct: sent > 0 ? Number(((accepted / sent) * 100).toFixed(2)) : rt.acceptanceRatePct,
        deliverySuccessRatePct: sent > 0 ? Number(((delivered / sent) * 100).toFixed(2)) : rt.deliverySuccessRatePct,
        avgLatencyMs: avgLatencyMs || rt.avgLatencyMs,
        consecutiveFailures: rt.consecutiveFailures,
        lastError: rt.lastError,
      };
    };

    const alawaelConfigured = alawaelSmsProvider.isConfigured();
    const alawaelMissing: string[] = [];
    if (!cfg.alawael.apiUrl) alawaelMissing.push('ALAWAEL_API_URL');
    if (!cfg.alawael.requestFormat) alawaelMissing.push('ALAWAEL_REQUEST_FORMAT');
    if (!cfg.alawael.authMode) alawaelMissing.push('ALAWAEL_AUTH_MODE');
    if (!cfg.alawael.senderId) alawaelMissing.push('ALAWAEL_SENDER_ID');
    if (!cfg.alawael.username && !cfg.alawael.apiKey) alawaelMissing.push('ALAWAEL_USERNAME / ALAWAEL_API_KEY');

    const twilioConfigured = twilioSmsProvider.isConfigured();
    const twilioMissing: string[] = [];
    if (!cfg.twilio.accountSid) twilioMissing.push('TWILIO_ACCOUNT_SID');
    if (!cfg.twilio.authToken) twilioMissing.push('TWILIO_AUTH_TOKEN');
    if (!cfg.twilio.fromNumber && !cfg.twilio.messagingServiceSid) {
      twilioMissing.push('TWILIO_FROM_NUMBER / TWILIO_MESSAGING_SERVICE_SID');
    }

    return {
      configuration: {
        mode: cfg.mode,
        primaryProvider: cfg.primaryProvider,
        fallbackProvider: cfg.fallbackProvider,
        failoverEnabled: cfg.failoverEnabled,
        alawaelEnabled: cfg.alawaelEnabled,
        twilioEnabled: cfg.twilioEnabled,
        configVersion: cfg.configVersion || 1,
        effectiveAt: cfg.effectiveAt || null,
      },
      providers: [
        {
          provider: 'ALAWAEL',
          displayNameAr: 'الأوائل (Alawael SMS)',
          displayNameEn: 'Alawael SMS Gateway',
          activeRole:
            cfg.primaryProvider === 'ALAWAEL'
              ? 'PRIMARY'
              : cfg.fallbackProvider === 'ALAWAEL' && cfg.failoverEnabled
                ? 'FALLBACK'
                : 'STANDBY',
          priority: cfg.primaryProvider === 'ALAWAEL' ? 1 : 2,
          enabled: cfg.alawaelEnabled,
          configured: alawaelConfigured,
          credentialsConfigured: Boolean(cfg.alawael.apiUrl && (cfg.alawael.apiKey || (cfg.alawael.username && cfg.alawael.password))),
          senderIdConfigured: Boolean(cfg.alawael.senderId),
          senderIdHint: maskCredentialHint(cfg.alawael.senderId),
          accountHint: maskCredentialHint(cfg.alawael.orgName || cfg.alawael.username),
          webhookSecretConfigured: Boolean(cfg.alawael.webhookSecret),
          missingEnvVars: alawaelMissing,
          healthStatus: !cfg.alawaelEnabled
            ? 'DISABLED'
            : !alawaelConfigured
              ? 'UNCONFIGURED'
              : snapshot.providers.ALAWAEL.circuitState === 'OPEN'
                ? 'DOWN'
                : 'HEALTHY',
          circuitState: snapshot.providers.ALAWAEL.circuitState,
          lastSuccessfulHealthCheckAt: this.lastHealthChecks.ALAWAEL.checkedAt,
          lastHealthCheckMessage: this.lastHealthChecks.ALAWAEL.message,
          pricing: {
            unitCostPerSegment: cfg.pricing.alawaelUnitCostPerSegment,
            currency: cfg.pricing.alawaelCurrency,
          },
          stats: buildStats('ALAWAEL'),
        },
        {
          provider: 'TWILIO',
          displayNameAr: 'تويليو الاحتياطي (Twilio)',
          displayNameEn: 'Twilio Programmable SMS',
          activeRole:
            cfg.primaryProvider === 'TWILIO'
              ? 'PRIMARY'
              : cfg.fallbackProvider === 'TWILIO' && cfg.failoverEnabled
                ? 'FALLBACK'
                : 'STANDBY',
          priority: cfg.primaryProvider === 'TWILIO' ? 1 : 2,
          enabled: cfg.twilioEnabled,
          configured: twilioConfigured,
          credentialsConfigured: Boolean(cfg.twilio.accountSid && cfg.twilio.authToken),
          senderIdConfigured: Boolean(cfg.twilio.fromNumber || cfg.twilio.messagingServiceSid),
          senderIdHint: maskCredentialHint(cfg.twilio.fromNumber || cfg.twilio.messagingServiceSid),
          accountHint: maskCredentialHint(cfg.twilio.accountSid),
          webhookSecretConfigured: Boolean(cfg.twilio.webhookAuthToken),
          missingEnvVars: twilioMissing,
          healthStatus: !cfg.twilioEnabled
            ? 'DISABLED'
            : !twilioConfigured
              ? 'UNCONFIGURED'
              : snapshot.providers.TWILIO.circuitState === 'OPEN'
                ? 'DOWN'
                : 'HEALTHY',
          circuitState: snapshot.providers.TWILIO.circuitState,
          lastSuccessfulHealthCheckAt: this.lastHealthChecks.TWILIO.checkedAt,
          lastHealthCheckMessage: this.lastHealthChecks.TWILIO.message,
          pricing: {
            unitCostPerSegment: cfg.pricing.twilioUnitCostPerSegment,
            currency: cfg.pricing.twilioCurrency,
          },
          stats: buildStats('TWILIO'),
        },
      ],
    };
  }

  /**
   * Safe diagnostic connection test (never sends real OTP SMS during test or leaks secrets).
   */
  public async testProviderConnection(params: {
    provider: string;
    adminId: string;
    confirmChange?: boolean;
    ipAddress?: string;
    userAgent?: string;
  }) {
    await this.ensureInitialized();
    this.requireConfirmation(params.confirmChange, 'اختبار اتصال المزود', 'run provider connection test');

    const prov = params.provider.toUpperCase().trim() as SmsProviderId;
    if (prov !== 'ALAWAEL' && prov !== 'TWILIO') {
      throw new AppError('Invalid provider. Must be ALAWAEL or TWILIO.', 400, 'INVALID_PROVIDER');
    }

    const startedAt = Date.now();
    const adapter = prov === 'ALAWAEL' ? alawaelSmsProvider : twilioSmsProvider;
    const result = await adapter.checkHealth();
    const latencyMs = result.latencyMs || Date.now() - startedAt;
    const safeMsg = sanitizeSmsError(result.details);

    if (result.healthy) {
      this.lastHealthChecks[prov] = {
        checkedAt: new Date().toISOString(),
        healthy: true,
        message: safeMsg,
        latencyMs,
      };
    }

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'SMS_PROVIDER_CONNECTION_TESTED',
      targetType: 'SMS_PROVIDER',
      targetId: prov,
      result: result.healthy ? 'SUCCESS' : 'FAILED',
      details: {
        provider: prov,
        healthy: result.healthy,
        configured: result.configured,
        latencyMs,
        message: safeMsg,
      },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return {
      provider: prov,
      configured: result.configured,
      healthy: result.healthy,
      latencyMs,
      checkedAt: new Date().toISOString(),
      lastSuccessfulHealthCheckAt: this.lastHealthChecks[prov].checkedAt,
      message: safeMsg,
    };
  }

  /**
   * 3. Failover Configuration & Fallback Events
   */
  public async getFailoverPanel(params?: { page?: number; limit?: number }) {
    await this.ensureInitialized();
    const cfg = resolveSmsConfig();
    const page = Math.max(1, params?.page || 1);
    const limit = Math.min(100, Math.max(1, params?.limit || 25));

    const allRows = await this.fetchLogsInRange({ take: 2000 });
    const fbRows = allRows.filter((r) => r.failoverTriggered);
    const total = fbRows.length;
    const paged = fbRows.slice((page - 1) * limit, page * limit).map((r) => this.serializeSafeLog(r));

    return {
      failover: {
        primaryProvider: cfg.primaryProvider,
        fallbackProvider: cfg.fallbackProvider,
        failoverEnabled: cfg.failoverEnabled,
        twilioEnabled: cfg.twilioEnabled,
        alawaelEnabled: cfg.alawaelEnabled,
        ...cfg.failover,
      },
      safetyInvariants: {
        preserveOtpChallenge: cfg.failover.preserveOtpChallenge,
        holdOnUnknownOrPending: cfg.failover.holdOnUnknownOrPending,
        preventDuplicateOtpSend: cfg.failover.preventDuplicateOtpSend,
        idempotencyEnforced: true,
      },
      fallbackEvents: {
        items: paged,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      },
    };
  }

  /**
   * 4 & 12. Remote Configuration (Draft, Validation, Publish, History, Rollback)
   */
  public validateManagedConfig(
    candidate: SmsManagedConfigPayload,
    permissions: Set<string>,
    previous: SmsManagedConfigPayload
  ): ConfigValidationIssue[] {
    const issues: ConfigValidationIssue[] = [];

    // Strict RBAC section enforcement
    const providerChanged =
      candidate.primaryProvider !== previous.primaryProvider ||
      candidate.alawaelEnabled !== previous.alawaelEnabled ||
      candidate.twilioEnabled !== previous.twilioEnabled;
    if (providerChanged && !permissions.has('sms.providers.manage')) {
      issues.push({
        field: 'primaryProvider',
        code: 'FORBIDDEN_PROVIDER_CHANGE',
        messageAr: 'ليست لديك صلاحية تعديل أو تبديل مزودي الخدمة (sms.providers.manage).',
        messageEn: 'Missing permission sms.providers.manage to alter providers.',
      });
    }

    const failoverChanged =
      candidate.failoverEnabled !== previous.failoverEnabled ||
      candidate.fallbackProvider !== previous.fallbackProvider ||
      JSON.stringify(candidate.failover) !== JSON.stringify(previous.failover);
    if (failoverChanged && !permissions.has('sms.failover.manage')) {
      issues.push({
        field: 'failover',
        code: 'FORBIDDEN_FAILOVER_CHANGE',
        messageAr: 'ليست لديك صلاحية تعديل سياسات التحويل التلقائي (sms.failover.manage).',
        messageEn: 'Missing permission sms.failover.manage to alter failover rules.',
      });
    }

    const otpChanged = JSON.stringify(candidate.otp) !== JSON.stringify(previous.otp);
    if (otpChanged && !permissions.has('sms.otp_config.manage')) {
      issues.push({
        field: 'otp',
        code: 'FORBIDDEN_OTP_CONFIG_CHANGE',
        messageAr: 'ليست لديك صلاحية تعديل إعدادات وحدود OTP (sms.otp_config.manage).',
        messageEn: 'Missing permission sms.otp_config.manage to alter OTP limits.',
      });
    }

    const costChanged = JSON.stringify(candidate.pricing) !== JSON.stringify(previous.pricing);
    if (costChanged && !permissions.has('sms.cost.manage')) {
      issues.push({
        field: 'pricing',
        code: 'FORBIDDEN_COST_CHANGE',
        messageAr: 'ليست لديك صلاحية تعديل التسعير أو حدود الإنفاق (sms.cost.manage).',
        messageEn: 'Missing permission sms.cost.manage to alter pricing/budget thresholds.',
      });
    }

    const alertsChanged = JSON.stringify(candidate.alerts) !== JSON.stringify(previous.alerts);
    if (alertsChanged && !permissions.has('sms.alerts.manage')) {
      issues.push({
        field: 'alerts',
        code: 'FORBIDDEN_ALERTS_CHANGE',
        messageAr: 'ليست لديك صلاحية تعديل عتبات الإنذار (sms.alerts.manage).',
        messageEn: 'Missing permission sms.alerts.manage to alter alert thresholds.',
      });
    }

    // Domain validation
    if (!['ALAWAEL', 'TWILIO'].includes(candidate.primaryProvider)) {
      issues.push({
        field: 'primaryProvider',
        code: 'INVALID_PRIMARY_PROVIDER',
        messageAr: 'المزود الأساسي يجب أن يكون ALAWAEL أو TWILIO.',
        messageEn: 'Primary provider must be ALAWAEL or TWILIO.',
      });
    }
    if (!candidate.alawaelEnabled && !candidate.twilioEnabled) {
      issues.push({
        field: 'alawaelEnabled',
        code: 'NO_ACTIVE_PROVIDER',
        messageAr: 'لا يمكن تعطيل كلا المزودين في وقت واحد.',
        messageEn: 'At least one SMS provider must remain enabled.',
      });
    }
    if (candidate.primaryProvider === 'TWILIO' && !candidate.twilioEnabled) {
      issues.push({
        field: 'twilioEnabled',
        code: 'PRIMARY_PROVIDER_DISABLED',
        messageAr: 'لا يمكن اختيار Twilio كمزود أساسي دون تفعيله صراحةً.',
        messageEn: 'Twilio cannot be set as primary while disabled.',
      });
    }
    if (candidate.primaryProvider === 'ALAWAEL' && !candidate.alawaelEnabled) {
      issues.push({
        field: 'alawaelEnabled',
        code: 'PRIMARY_PROVIDER_DISABLED',
        messageAr: 'لا يمكن اختيار الأوائل كمزود أساسي أثناء تعطيله.',
        messageEn: 'Alawael cannot be set as primary while disabled.',
      });
    }
    if (candidate.failoverEnabled) {
      if (!candidate.fallbackProvider || candidate.fallbackProvider === candidate.primaryProvider) {
        issues.push({
          field: 'fallbackProvider',
          code: 'INVALID_FALLBACK_PROVIDER',
          messageAr: 'يجب اختيار مزود احتياطي مختلف عن المزود الأساسي عند تفعيل Failover.',
          messageEn: 'Fallback provider must differ from primary provider when failover is enabled.',
        });
      }
      if (candidate.fallbackProvider === 'TWILIO' && !candidate.twilioEnabled) {
        issues.push({
          field: 'twilioEnabled',
          code: 'FALLBACK_DISABLED',
          messageAr: 'Twilio الاحتياطي يجب تفعيله صراحةً قبل تمكين التحويل التلقائي إليه.',
          messageEn: 'Twilio fallback must be explicitly enabled before activating auto-failover.',
        });
      }
    }

    // Safety invariant checks
    if (!candidate.failover.preserveOtpChallenge || !candidate.failover.preventDuplicateOtpSend) {
      issues.push({
        field: 'failover.preserveOtpChallenge',
        code: 'UNSAFE_FAILOVER_POLICY',
        messageAr: 'لا يُسمح بتعطيل الحفاظ على تحدي OTP أو منع الإرسال المكرر.',
        messageEn: 'Disabling preserveOtpChallenge or preventDuplicateOtpSend is forbidden.',
      });
    }

    // OTP validation
    if (candidate.otp.codeLength < 4 || candidate.otp.codeLength > 8) {
      issues.push({
        field: 'otp.codeLength',
        code: 'INVALID_OTP_LENGTH',
        messageAr: 'طول رمز التحقق يجب أن يكون بين 4 و 8 أرقام.',
        messageEn: 'OTP length must be between 4 and 8 digits.',
      });
    }
    if (candidate.otp.expirySeconds < 60 || candidate.otp.expirySeconds > 1800) {
      issues.push({
        field: 'otp.expirySeconds',
        code: 'INVALID_OTP_EXPIRY',
        messageAr: 'مدة صلاحية الرمز يجب أن تكون بين 60 و 1800 ثانية.',
        messageEn: 'OTP expiration must be between 60 and 1800 seconds.',
      });
    }
    if (candidate.otp.cooldownSeconds < 15 || candidate.otp.cooldownSeconds > 600) {
      issues.push({
        field: 'otp.cooldownSeconds',
        code: 'INVALID_OTP_COOLDOWN',
        messageAr: 'فترة الانتظار لإعادة الإرسال يجب أن تكون بين 15 و 600 ثانية.',
        messageEn: 'OTP resend cooldown must be between 15 and 600 seconds.',
      });
    }
    if (candidate.otp.maxAttempts < 1 || candidate.otp.maxAttempts > 10) {
      issues.push({
        field: 'otp.maxAttempts',
        code: 'INVALID_OTP_ATTEMPTS',
        messageAr: 'الحد الأقصى لمحاولات التحقق يجب أن يكون بين 1 و 10.',
        messageEn: 'Max verification attempts must be between 1 and 10.',
      });
    }
    if (
      candidate.otp.perPhoneMaxRequests < 1 ||
      candidate.otp.perIpMaxRequests < 1 ||
      candidate.otp.dailySendingLimit < 0
    ) {
      issues.push({
        field: 'otp.rateLimits',
        code: 'INVALID_RATE_LIMIT',
        messageAr: 'حدود الإرسال للرقم وللشبكة والحد اليومي يجب أن تكون قيماً صالحة موجبة.',
        messageEn: 'Per-phone, per-IP, and daily limits must be valid positive numbers.',
      });
    }

    // Pricing & Currency validation (Explicit currency required, zero implicit conversion)
    const validCurrencies = ['USD', 'YER', 'SAR', 'AED'];
    if (
      !validCurrencies.includes(candidate.pricing.alawaelCurrency) ||
      !validCurrencies.includes(candidate.pricing.twilioCurrency) ||
      !validCurrencies.includes(candidate.pricing.thresholdCurrency)
    ) {
      issues.push({
        field: 'pricing.currency',
        code: 'INVALID_CURRENCY',
        messageAr: 'العملة يجب أن تكون رمزاً صريحاً معتمداً (USD, YER, SAR, AED).',
        messageEn: 'Currency must be an explicit code (USD, YER, SAR, AED).',
      });
    }
    if (
      candidate.pricing.alawaelUnitCostPerSegment < 0 ||
      candidate.pricing.twilioUnitCostPerSegment < 0 ||
      candidate.pricing.dailySpendingThreshold < 0 ||
      candidate.pricing.monthlySpendingThreshold < 0
    ) {
      issues.push({
        field: 'pricing',
        code: 'NEGATIVE_PRICING',
        messageAr: 'تكلفة الرسالة وحدود الإنفاق لا يمكن أن تكون سالبة.',
        messageEn: 'Unit costs and spending thresholds cannot be negative.',
      });
    }

    return issues;
  }

  private mergeManagedConfig(
    base: SmsManagedConfigPayload,
    patch: Partial<SmsManagedConfigPayload>
  ): SmsManagedConfigPayload {
    return {
      primaryProvider: (patch.primaryProvider || base.primaryProvider) as SmsProviderId,
      fallbackProvider:
        patch.fallbackProvider === null ? null : ((patch.fallbackProvider || base.fallbackProvider) as SmsProviderId | null),
      alawaelEnabled: patch.alawaelEnabled ?? base.alawaelEnabled,
      twilioEnabled: patch.twilioEnabled ?? base.twilioEnabled,
      failoverEnabled: patch.failoverEnabled ?? base.failoverEnabled,
      otp: {
        ...base.otp,
        ...(patch.otp || {}),
      },
      failover: {
        ...base.failover,
        ...(patch.failover || {}),
      },
      pricing: {
        ...base.pricing,
        ...(patch.pricing || {}),
        alawaelCurrency: (patch.pricing?.alawaelCurrency || base.pricing.alawaelCurrency).toUpperCase().trim(),
        twilioCurrency: (patch.pricing?.twilioCurrency || base.pricing.twilioCurrency).toUpperCase().trim(),
        thresholdCurrency: (patch.pricing?.thresholdCurrency || base.pricing.thresholdCurrency).toUpperCase().trim(),
      },
      alerts: {
        ...base.alerts,
        ...(patch.alerts || {}),
      },
    };
  }

  private async listAllRevisions() {
    try {
      const rows = await prisma.smsEngineConfigRevision.findMany({
        orderBy: { version: 'desc' },
        take: 30,
      });
      if (rows.length > 0 || !isOfflineTestFallbackAllowed()) {
        return rows;
      }
    } catch (_) {}
    return [...this.memoryRevisions].sort((a, b) => b.version - a.version);
  }

  public async getConfigState() {
    await this.ensureInitialized();
    const currentPublished = buildManagedConfigFromEnvOrOverrides();
    const revisions = await this.listAllRevisions();
    const publishedRev = revisions.find((r) => r.state === 'PUBLISHED') || null;
    const draftRev = revisions.find((r) => r.state === 'DRAFT') || null;

    return {
      publishedVersion: publishedRev?.version || resolveSmsConfig().configVersion || 1,
      effectiveAt: publishedRev?.effectiveAt?.toISOString() || resolveSmsConfig().effectiveAt || new Date().toISOString(),
      publishedConfig: publishedRev ? JSON.parse(publishedRev.configJson) : currentPublished,
      draft: draftRev
        ? {
            version: draftRev.version,
            config: JSON.parse(draftRev.configJson),
            validationPassed: draftRev.validationPassed,
            validationErrors: draftRev.validationErrors ? JSON.parse(draftRev.validationErrors) : [],
            changeSummary: draftRev.changeSummary,
            createdBy: draftRev.createdBy,
            updatedAt: draftRev.updatedAt.toISOString(),
          }
        : null,
      history: revisions.map((r) => ({
        id: r.id,
        version: r.version,
        state: r.state,
        validationPassed: r.validationPassed,
        changeSummary: r.changeSummary,
        createdBy: r.createdBy,
        publishedBy: r.publishedBy,
        publishedAt: r.publishedAt?.toISOString() || null,
        effectiveAt: r.effectiveAt?.toISOString() || null,
        rolledBackFromVersion: r.rolledBackFromVersion,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  public async saveDraftConfig(params: {
    adminId: string;
    permissions: Set<string>;
    patch: Partial<SmsManagedConfigPayload>;
    changeSummary?: string;
    ipAddress?: string;
    userAgent?: string;
  }) {
    await this.ensureInitialized();
    const baseline = buildManagedConfigFromEnvOrOverrides();
    const merged = this.mergeManagedConfig(baseline, params.patch);
    const issues = this.validateManagedConfig(merged, params.permissions, baseline);
    if (issues.some((i) => i.code.startsWith('FORBIDDEN_'))) {
      const forbidden = issues.find((i) => i.code.startsWith('FORBIDDEN_'))!;
      throw new AppError(forbidden.messageEn, 403, forbidden.code, undefined, {
        ar: forbidden.messageAr,
        en: forbidden.messageEn,
      });
    }

    const revisions = await this.listAllRevisions();
    const existingDraft = revisions.find((r) => r.state === 'DRAFT');
    const maxVersion = revisions.reduce((max, r) => Math.max(max, r.version), 1);
    const validationPassed = issues.length === 0;
    const json = JSON.stringify(merged);
    const errorsJson = issues.length > 0 ? JSON.stringify(issues) : null;

    let savedRev: any;
    try {
      if (existingDraft) {
        savedRev = await prisma.smsEngineConfigRevision.update({
          where: { id: existingDraft.id },
          data: {
            configJson: json,
            validationPassed,
            validationErrors: errorsJson,
            changeSummary: params.changeSummary || existingDraft.changeSummary || 'Draft updated',
            createdBy: params.adminId,
          },
        });
      } else {
        savedRev = await prisma.smsEngineConfigRevision.create({
          data: {
            version: maxVersion + 1,
            state: 'DRAFT',
            configJson: json,
            validationPassed,
            validationErrors: errorsJson,
            changeSummary: params.changeSummary || 'Configuration draft',
            createdBy: params.adminId,
          },
        });
      }
    } catch (_) {
      const now = new Date();
      if (existingDraft) {
        existingDraft.configJson = json;
        existingDraft.validationPassed = validationPassed;
        existingDraft.validationErrors = errorsJson;
        existingDraft.changeSummary = params.changeSummary || existingDraft.changeSummary;
        existingDraft.updatedAt = now;
        savedRev = existingDraft;
      } else {
        savedRev = {
          id: crypto.randomUUID(),
          version: maxVersion + 1,
          state: 'DRAFT' as const,
          configJson: json,
          validationPassed,
          validationErrors: errorsJson,
          changeSummary: params.changeSummary || 'Configuration draft',
          createdBy: params.adminId,
          publishedBy: null,
          publishedAt: null,
          effectiveAt: null,
          rolledBackFromVersion: null,
          createdAt: now,
          updatedAt: now,
        };
        this.memoryRevisions.push(savedRev);
      }
    }

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'SMS_CONFIG_DRAFT_SAVED',
      targetType: 'SMS_CONFIG',
      targetId: `v${savedRev.version}`,
      previousConfig: baseline,
      newConfig: merged,
      result: validationPassed ? 'SUCCESS' : 'BLOCKED',
      details: { version: savedRev.version, validationPassed, validationErrorsCount: issues.length },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return {
      version: savedRev.version,
      state: 'DRAFT',
      validationPassed,
      validationErrors: issues,
      config: merged,
      changeSummary: savedRev.changeSummary,
    };
  }

  public async publishConfig(params: {
    adminId: string;
    permissions: Set<string>;
    patch?: Partial<SmsManagedConfigPayload>;
    confirmChange?: boolean;
    changeSummary?: string;
    ipAddress?: string;
    userAgent?: string;
  }) {
    await this.ensureInitialized();
    this.requireConfirmation(params.confirmChange, 'نشر إعدادات محرك الرسائل النصية', 'publish SMS engine configuration');

    if (!params.permissions.has('sms.config.publish')) {
      throw new AppError('Missing permission sms.config.publish', 403, 'FORBIDDEN_PERMISSION', undefined, {
        ar: 'ليست لديك صلاحية اعتماد ونشر إعدادات محرك الرسائل (sms.config.publish).',
        en: 'Missing permission: sms.config.publish',
      });
    }

    const baseline = buildManagedConfigFromEnvOrOverrides();
    const revisions = await this.listAllRevisions();
    const existingDraft = revisions.find((r) => r.state === 'DRAFT');
    const draftPayload = existingDraft ? (JSON.parse(existingDraft.configJson) as SmsManagedConfigPayload) : baseline;
    const targetConfig = params.patch ? this.mergeManagedConfig(draftPayload, params.patch) : draftPayload;

    const issues = this.validateManagedConfig(targetConfig, params.permissions, baseline);
    const forbidden = issues.find((i) => i.code.startsWith('FORBIDDEN_'));
    if (forbidden) {
      throw new AppError(forbidden.messageEn, 403, forbidden.code, undefined, {
        ar: forbidden.messageAr,
        en: forbidden.messageEn,
      });
    }
    if (issues.length > 0) {
      throw new AppError(`Configuration validation failed: ${issues[0].messageEn}`, 400, 'CONFIG_VALIDATION_FAILED', undefined, {
        ar: `فشل التحقق من صحة الإعدادات: ${issues[0].messageAr}`,
        en: `Configuration validation failed: ${issues[0].messageEn}`,
      });
    }

    const now = new Date();
    const maxVersion = revisions.reduce((max, r) => Math.max(max, r.version), 1);
    const nextVersion = existingDraft ? existingDraft.version : maxVersion + 1;
    const json = JSON.stringify(targetConfig);

    try {
      await prisma.smsEngineConfigRevision.updateMany({
        where: { state: 'PUBLISHED' },
        data: { state: 'ARCHIVED' },
      });

      if (existingDraft) {
        await prisma.smsEngineConfigRevision.update({
          where: { id: existingDraft.id },
          data: {
            state: 'PUBLISHED',
            configJson: json,
            validationPassed: true,
            validationErrors: null,
            changeSummary: params.changeSummary || existingDraft.changeSummary || 'Published configuration',
            publishedBy: params.adminId,
            publishedAt: now,
            effectiveAt: now,
          },
        });
      } else {
        await prisma.smsEngineConfigRevision.create({
          data: {
            version: nextVersion,
            state: 'PUBLISHED',
            configJson: json,
            validationPassed: true,
            changeSummary: params.changeSummary || 'Published configuration',
            createdBy: params.adminId,
            publishedBy: params.adminId,
            publishedAt: now,
            effectiveAt: now,
          },
        });
      }

      await prisma.systemSetting.upsert({
        where: { key: SMS_ACTIVE_CONFIG_SETTING_KEY },
        create: {
          key: SMS_ACTIVE_CONFIG_SETTING_KEY,
          value: JSON.stringify({
            configVersion: nextVersion,
            effectiveAt: now.toISOString(),
            ...targetConfig,
            updatedAt: now.toISOString(),
            updatedBy: params.adminId,
          }),
          type: 'JSON',
          group: 'NOTIFICATIONS',
        },
        update: {
          value: JSON.stringify({
            configVersion: nextVersion,
            effectiveAt: now.toISOString(),
            ...targetConfig,
            updatedAt: now.toISOString(),
            updatedBy: params.adminId,
          }),
        },
      });
    } catch (_) {
      for (const r of this.memoryRevisions) {
        if (r.state === 'PUBLISHED') r.state = 'ARCHIVED';
      }
      if (existingDraft) {
        existingDraft.state = 'PUBLISHED';
        existingDraft.configJson = json;
        existingDraft.publishedBy = params.adminId;
        existingDraft.publishedAt = now;
        existingDraft.effectiveAt = now;
        existingDraft.updatedAt = now;
      } else {
        this.memoryRevisions.push({
          id: crypto.randomUUID(),
          version: nextVersion,
          state: 'PUBLISHED',
          configJson: json,
          validationPassed: true,
          validationErrors: null,
          changeSummary: params.changeSummary || 'Published configuration',
          createdBy: params.adminId,
          publishedBy: params.adminId,
          publishedAt: now,
          effectiveAt: now,
          rolledBackFromVersion: null,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    this.applyPublishedConfigToRuntime(targetConfig, nextVersion, now, params.adminId);

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'SMS_CONFIG_PUBLISHED',
      targetType: 'SMS_CONFIG',
      targetId: `v${nextVersion}`,
      previousConfig: baseline,
      newConfig: targetConfig,
      result: 'SUCCESS',
      details: { version: nextVersion, effectiveAt: now.toISOString(), summary: params.changeSummary },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return {
      version: nextVersion,
      state: 'PUBLISHED',
      effectiveAt: now.toISOString(),
      publishedBy: params.adminId,
      config: targetConfig,
    };
  }

  public async rollbackConfig(params: {
    adminId: string;
    permissions: Set<string>;
    targetVersion: number;
    reason?: string;
    confirmChange?: boolean;
    ipAddress?: string;
    userAgent?: string;
  }) {
    await this.ensureInitialized();
    this.requireConfirmation(params.confirmChange, 'الرجوع إلى إصدار سابق من الإعدادات', 'rollback SMS configuration');

    if (!params.permissions.has('sms.config.rollback')) {
      throw new AppError('Missing permission sms.config.rollback', 403, 'FORBIDDEN_PERMISSION', undefined, {
        ar: 'ليست لديك صلاحية استرجاع الإصدارات السابقة لإعدادات SMS.',
        en: 'Missing permission sms.config.rollback',
      });
    }

    const revisions = await this.listAllRevisions();
    const targetRev = revisions.find((r) => r.version === Number(params.targetVersion) && r.state !== 'DRAFT');
    if (!targetRev) {
      throw new AppError(`Configuration revision v${params.targetVersion} not found.`, 404, 'REVISION_NOT_FOUND');
    }

    const prevConfig = buildManagedConfigFromEnvOrOverrides();
    const targetConfig = JSON.parse(targetRev.configJson) as SmsManagedConfigPayload;
    const now = new Date();
    const nextVersion = revisions.reduce((max, r) => Math.max(max, r.version), 1) + 1;

    try {
      await prisma.smsEngineConfigRevision.updateMany({
        where: { state: 'PUBLISHED' },
        data: { state: 'ARCHIVED' },
      });
      await prisma.smsEngineConfigRevision.create({
        data: {
          version: nextVersion,
          state: 'PUBLISHED',
          configJson: targetRev.configJson,
          validationPassed: true,
          changeSummary: params.reason || `Rollback to v${params.targetVersion}`,
          createdBy: params.adminId,
          publishedBy: params.adminId,
          publishedAt: now,
          effectiveAt: now,
          rolledBackFromVersion: targetRev.version,
        },
      });
    } catch (_) {
      for (const r of this.memoryRevisions) {
        if (r.state === 'PUBLISHED') r.state = 'ARCHIVED';
      }
      this.memoryRevisions.push({
        id: crypto.randomUUID(),
        version: nextVersion,
        state: 'PUBLISHED',
        configJson: targetRev.configJson,
        validationPassed: true,
        validationErrors: null,
        changeSummary: params.reason || `Rollback to v${params.targetVersion}`,
        createdBy: params.adminId,
        publishedBy: params.adminId,
        publishedAt: now,
        effectiveAt: now,
        rolledBackFromVersion: targetRev.version,
        createdAt: now,
        updatedAt: now,
      });
    }

    this.applyPublishedConfigToRuntime(targetConfig, nextVersion, now, params.adminId);

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'SMS_CONFIG_ROLLED_BACK',
      targetType: 'SMS_CONFIG',
      targetId: `v${nextVersion}`,
      previousConfig: prevConfig,
      newConfig: targetConfig,
      result: 'SUCCESS',
      details: {
        version: nextVersion,
        rolledBackFromVersion: targetRev.version,
        reason: params.reason || 'Admin requested rollback',
      },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return {
      version: nextVersion,
      rolledBackFromVersion: targetRev.version,
      effectiveAt: now.toISOString(),
      config: targetConfig,
    };
  }

  /**
   * 5. Delivery Logs (Masked PII, never exposes OTP codes, hashes, or credentials)
   */
  private serializeSafeLog(row: any) {
    return {
      id: row.id,
      idempotencyKey: row.idempotencyKey,
      challengeId: row.challengeId || null,
      timestamp: new Date(row.createdAt).toISOString(),
      createdAt: new Date(row.createdAt).toISOString(),
      sentAt: row.sentAt ? new Date(row.sentAt).toISOString() : null,
      deliveredAt: row.deliveredAt ? new Date(row.deliveredAt).toISOString() : null,
      failedAt: row.failedAt ? new Date(row.failedAt).toISOString() : null,
      maskedPhone: row.recipientMasked,
      appSource: row.appSource || 'CUSTOMER',
      otpPurpose: row.purpose || 'OTP',
      provider: row.selectedProvider,
      primaryProvider: row.primaryProvider || 'ALAWAEL',
      providerMessageId: row.providerMessageId || null,
      deliveryState: row.deliveryState,
      errorCategory: row.errorCategory || 'NONE',
      errorCode: row.errorCode || null,
      errorMessage: row.errorMessage ? sanitizeSmsError(row.errorMessage) : null,
      latencyMs: typeof row.latencyMs === 'number' ? row.latencyMs : 0,
      fallbackTriggered: Boolean(row.failoverTriggered),
      failoverFrom: row.failoverFrom || null,
      failoverReason: row.failoverReason || null,
      attemptNumber: row.providerAttemptNumber || 1,
      carrier: row.carrier || 'UNKNOWN',
      carrierAttributionSource: row.carrierAttributionSource || 'UNKNOWN',
      segments: row.segments || 1,
      costAmount: row.costAmount !== null && row.costAmount !== undefined ? Number(row.costAmount) : null,
      costCurrency: row.costCurrency || 'USD',
    };
  }

  public async getDeliveryLogs(params: {
    page?: number;
    limit?: number;
    search?: string;
    provider?: string;
    deliveryState?: string;
    appSource?: string;
    purpose?: string;
    carrier?: string;
    errorCategory?: string;
    fallbackOnly?: boolean;
    preset?: DateRangeFilter['preset'];
    from?: string;
    to?: string;
  }) {
    await this.ensureInitialized();
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 25));
    const range = this.resolveDateRange({
      preset: params.preset || '30d',
      from: params.from,
      to: params.to,
    });

    const where: any = {
      createdAt: { gte: range.from, lte: range.to },
    };
    if (params.provider && params.provider !== 'ALL') where.selectedProvider = params.provider.toUpperCase();
    if (params.deliveryState && params.deliveryState !== 'ALL') where.deliveryState = params.deliveryState.toUpperCase();
    if (params.appSource && params.appSource !== 'ALL') where.appSource = params.appSource.toUpperCase();
    if (params.purpose && params.purpose !== 'ALL') where.purpose = params.purpose.toUpperCase();
    if (params.carrier && params.carrier !== 'ALL') where.carrier = params.carrier.toUpperCase();
    if (params.errorCategory && params.errorCategory !== 'ALL') where.errorCategory = params.errorCategory.toUpperCase();
    if (params.fallbackOnly) where.failoverTriggered = true;

    const searchRaw = (params.search || '').trim();
    if (searchRaw) {
      where.OR = [
        { recipientMasked: { contains: searchRaw, mode: 'insensitive' } },
        { providerMessageId: { contains: searchRaw, mode: 'insensitive' } },
        { idempotencyKey: { contains: searchRaw, mode: 'insensitive' } },
        { challengeId: { contains: searchRaw, mode: 'insensitive' } },
        { errorCategory: { contains: searchRaw, mode: 'insensitive' } },
      ];
    }

    try {
      const [total, items] = await Promise.all([
        prisma.smsDeliveryLog.count({ where }),
        prisma.smsDeliveryLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]);
      return {
        items: items.map((r) => this.serializeSafeLog(r)),
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      };
    } catch (_) {
      const fallbackRows = (await this.fetchLogsInRange({ from: range.from, to: range.to, provider: params.provider }))
        .filter((r) => (!params.deliveryState || params.deliveryState === 'ALL' || r.deliveryState === params.deliveryState.toUpperCase()))
        .filter((r) => (!params.appSource || params.appSource === 'ALL' || r.appSource === params.appSource.toUpperCase()))
        .filter((r) => (!params.purpose || params.purpose === 'ALL' || r.purpose === params.purpose.toUpperCase()))
        .filter((r) => (!params.carrier || params.carrier === 'ALL' || r.carrier === params.carrier.toUpperCase()))
        .filter((r) => (!params.errorCategory || params.errorCategory === 'ALL' || r.errorCategory === params.errorCategory.toUpperCase()))
        .filter((r) => (!params.fallbackOnly || r.failoverTriggered))
        .filter((r) => {
          if (!searchRaw) return true;
          const q = searchRaw.toLowerCase();
          return (
            r.recipientMasked.toLowerCase().includes(q) ||
            String(r.providerMessageId || '').toLowerCase().includes(q) ||
            r.idempotencyKey.toLowerCase().includes(q) ||
            String(r.challengeId || '').toLowerCase().includes(q)
          );
        });

      const total = fallbackRows.length;
      return {
        items: fallbackRows.slice((page - 1) * limit, page * limit).map((r) => this.serializeSafeLog(r)),
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      };
    }
  }

  public async getDeliveryStatusById(idOrKey: string) {
    await this.ensureInitialized();
    try {
      const row = await prisma.smsDeliveryLog.findFirst({
        where: {
          OR: [{ id: idOrKey }, { idempotencyKey: idOrKey }, { providerMessageId: idOrKey }],
        },
      });
      if (row) return this.serializeSafeLog(row);
    } catch (_) {}
    const rec = await smsTrackingService.getIdempotencyRecord(idOrKey);
    if (!rec) throw new AppError('SMS delivery log not found.', 404, 'SMS_LOG_NOT_FOUND');
    return {
      id: rec.idempotencyKey,
      idempotencyKey: rec.idempotencyKey,
      challengeId: rec.challengeId || null,
      maskedPhone: rec.recipientMasked,
      appSource: rec.appSource || 'CUSTOMER',
      otpPurpose: rec.purpose || 'OTP',
      provider: rec.provider || 'ALAWAEL',
      providerMessageId: rec.providerMessageId || null,
      deliveryState: rec.state,
      errorCategory: rec.errorCategory || 'NONE',
      fallbackTriggered: Boolean(rec.failoverAttempted),
      carrier: rec.carrier,
      carrierAttributionSource: rec.carrierAttributionSource || 'UNKNOWN',
      segments: rec.segments || 1,
      costAmount: rec.costAmount ?? null,
      costCurrency: rec.costCurrency || 'USD',
      timestamp: rec.updatedAt,
    };
  }

  /**
   * 6. Usage & Cost Management (Explicit currencies only — NEVER assumes USD-to-YER conversion!)
   */
  public async getUsageAndCost(params?: { preset?: DateRangeFilter['preset']; from?: string; to?: string }) {
    await this.ensureInitialized();
    const cfg = resolveSmsConfig();
    const range = this.resolveDateRange({
      preset: params?.preset || '30d',
      from: params?.from,
      to: params?.to,
    });

    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);

    const [rangeRows, dailyRows, monthlyRows] = await Promise.all([
      this.fetchLogsInRange({ from: range.from, to: range.to }),
      this.fetchLogsInRange({ from: todayStart, to: new Date() }),
      this.fetchLogsInRange({ from: monthStart, to: new Date() }),
    ]);

    const aggregateSpend = (rows: any[]) => {
      const byCurrency: Record<string, number> = {};
      const byProvider: Record<string, { messages: number; segments: number; spendByCurrency: Record<string, number> }> = {
        ALAWAEL: { messages: 0, segments: 0, spendByCurrency: {} },
        TWILIO: { messages: 0, segments: 0, spendByCurrency: {} },
      };

      for (const r of rows) {
        const prov = r.selectedProvider === 'TWILIO' ? 'TWILIO' : 'ALAWAEL';
        const segs = Math.max(1, Number(r.segments || 1));
        byProvider[prov].messages++;
        byProvider[prov].segments += segs;

        const explicitCost =
          r.costAmount !== null && r.costAmount !== undefined
            ? Number(r.costAmount)
            : prov === 'ALAWAEL'
              ? Number((cfg.pricing.alawaelUnitCostPerSegment * segs).toFixed(6))
              : Number((cfg.pricing.twilioUnitCostPerSegment * segs).toFixed(6));
        const cur = String(
          r.costCurrency || (prov === 'ALAWAEL' ? cfg.pricing.alawaelCurrency : cfg.pricing.twilioCurrency)
        ).toUpperCase();

        byCurrency[cur] = Number(((byCurrency[cur] || 0) + explicitCost).toFixed(6));
        byProvider[prov].spendByCurrency[cur] = Number(
          ((byProvider[prov].spendByCurrency[cur] || 0) + explicitCost).toFixed(6)
        );
      }

      return { totalMessages: rows.length, byCurrency, byProvider };
    };

    const dailyAgg = aggregateSpend(dailyRows);
    const monthlyAgg = aggregateSpend(monthlyRows);
    const rangeAgg = aggregateSpend(rangeRows);

    const thCurrency = cfg.pricing.thresholdCurrency;
    const dailyInThresholdCurrency = dailyAgg.byCurrency[thCurrency] || 0;
    const monthlyInThresholdCurrency = monthlyAgg.byCurrency[thCurrency] || 0;

    const dailyThresholdReached =
      cfg.pricing.dailySpendingThreshold > 0 && dailyInThresholdCurrency >= cfg.pricing.dailySpendingThreshold;
    const monthlyThresholdReached =
      cfg.pricing.monthlySpendingThreshold > 0 && monthlyInThresholdCurrency >= cfg.pricing.monthlySpendingThreshold;

    const uncomparedCurrencies = Object.keys(monthlyAgg.byCurrency).filter((c) => c !== thCurrency);

    return {
      dateRange: {
        preset: range.preset,
        from: range.from.toISOString(),
        to: range.to.toISOString(),
      },
      pricingConfig: cfg.pricing,
      fxPolicyNote:
        'Currency amounts are tracked natively per provider without implicit or fixed USD-to-YER FX conversion.',
      daily: {
        messages: dailyAgg.totalMessages,
        spendByCurrency: dailyAgg.byCurrency,
        byProvider: dailyAgg.byProvider,
        thresholdCurrency: thCurrency,
        thresholdAmount: cfg.pricing.dailySpendingThreshold,
        thresholdSpend: dailyInThresholdCurrency,
        utilizationPct:
          cfg.pricing.dailySpendingThreshold > 0
            ? Number(((dailyInThresholdCurrency / cfg.pricing.dailySpendingThreshold) * 100).toFixed(2))
            : 0,
        thresholdReached: dailyThresholdReached,
      },
      monthly: {
        messages: monthlyAgg.totalMessages,
        spendByCurrency: monthlyAgg.byCurrency,
        byProvider: monthlyAgg.byProvider,
        thresholdCurrency: thCurrency,
        thresholdAmount: cfg.pricing.monthlySpendingThreshold,
        thresholdSpend: monthlyInThresholdCurrency,
        utilizationPct:
          cfg.pricing.monthlySpendingThreshold > 0
            ? Number(((monthlyInThresholdCurrency / cfg.pricing.monthlySpendingThreshold) * 100).toFixed(2))
            : 0,
        thresholdReached: monthlyThresholdReached,
      },
      selectedRange: rangeAgg,
      uncomparedNativeCurrencies: uncomparedCurrencies,
    };
  }

  public async exportUsageReport(params: {
    adminId: string;
    format?: 'csv' | 'json';
    preset?: DateRangeFilter['preset'];
    from?: string;
    to?: string;
    ipAddress?: string;
    userAgent?: string;
  }) {
    await this.ensureInitialized();
    const usage = await this.getUsageAndCost({
      preset: params.preset || '30d',
      from: params.from,
      to: params.to,
    });
    const logs = await this.getDeliveryLogs({
      preset: params.preset || '30d',
      from: params.from,
      to: params.to,
      page: 1,
      limit: 100,
    });

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'SMS_USAGE_EXPORTED',
      targetType: 'SMS_COST_REPORT',
      result: 'SUCCESS',
      details: {
        format: params.format || 'csv',
        preset: usage.dateRange.preset,
        rowCount: logs.items.length,
      },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    if ((params.format || 'csv').toLowerCase() === 'json') {
      return {
        format: 'json' as const,
        filename: `souqnaa-sms-usage-${new Date().toISOString().slice(0, 10)}.json`,
        usage,
        rows: logs.items,
      };
    }

    const header = [
      'timestamp',
      'maskedPhone',
      'appSource',
      'purpose',
      'provider',
      'deliveryState',
      'segments',
      'costAmount',
      'costCurrency',
      'fallbackTriggered',
      'carrier',
    ].join(',');

    const escapeCsv = (v: unknown) => {
      const s = String(v ?? '');
      if (s.includes(',') || s.includes('"') || s.includes('\n')) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };

    const lines = logs.items.map((item) =>
      [
        item.timestamp,
        item.maskedPhone,
        item.appSource,
        item.otpPurpose,
        item.provider,
        item.deliveryState,
        item.segments,
        item.costAmount ?? 0,
        item.costCurrency,
        item.fallbackTriggered,
        item.carrier,
      ]
        .map(escapeCsv)
        .join(',')
    );

    return {
      format: 'csv' as const,
      filename: `souqnaa-sms-usage-${new Date().toISOString().slice(0, 10)}.csv`,
      csv: [header, ...lines].join('\n'),
      rowCount: logs.items.length,
    };
  }

  /**
   * 7. Yemen Network Analytics — Displays UNKNOWN carrier when verified attribution is unavailable.
   */
  public async getNetworkAnalytics(params?: { preset?: DateRangeFilter['preset']; from?: string; to?: string }) {
    await this.ensureInitialized();
    const range = this.resolveDateRange({
      preset: params?.preset || '30d',
      from: params?.from,
      to: params?.to,
    });
    const rows = await this.fetchLogsInRange({ from: range.from, to: range.to });

    const networks: Array<{
      code: YemenCarrier;
      labelAr: string;
      labelEn: string;
    }> = [
      { code: 'YEMEN_MOBILE', labelAr: 'يمن موبايل (Yemen Mobile)', labelEn: 'Yemen Mobile' },
      { code: 'YOU', labelAr: 'يو (YOU)', labelEn: 'YOU' },
      { code: 'SABAFON', labelAr: 'سبأفون (Sabafon)', labelEn: 'Sabafon' },
      { code: 'Y_TELECOM', labelAr: 'واي (Y Telecom)', labelEn: 'Y' },
      { code: 'UNKNOWN', labelAr: 'مشغل غير معروف (بدون إسناد موثق)', labelEn: 'Unknown Carrier (Unverified)' },
    ];

    const buckets = new Map<
      YemenCarrier,
      {
        carrier: YemenCarrier;
        labelAr: string;
        labelEn: string;
        sent: number;
        accepted: number;
        delivered: number;
        failed: number;
        unknownPending: number;
        fallbackCount: number;
        verifiedAttributedCount: number;
        latencySum: number;
        latencySamples: number;
      }
    >();

    for (const net of networks) {
      buckets.set(net.code, {
        carrier: net.code,
        labelAr: net.labelAr,
        labelEn: net.labelEn,
        sent: 0,
        accepted: 0,
        delivered: 0,
        failed: 0,
        unknownPending: 0,
        fallbackCount: 0,
        verifiedAttributedCount: 0,
        latencySum: 0,
        latencySamples: 0,
      });
    }

    for (const r of rows) {
      // Enforce strictly: never display prefix-guessed carrier if attributionSource is UNKNOWN/unverified
      const isVerified = r.carrierAttributionSource === 'PROVIDER_DLR' || r.carrierAttributionSource === 'MNP_VERIFIED';
      const rawCarrier = String(r.carrier || 'UNKNOWN').toUpperCase();
      const targetCode: YemenCarrier =
        isVerified && (rawCarrier === 'YEMEN_MOBILE' || rawCarrier === 'YOU' || rawCarrier === 'SABAFON' || rawCarrier === 'Y_TELECOM')
          ? (rawCarrier as YemenCarrier)
          : 'UNKNOWN';

      const b = buckets.get(targetCode)!;
      b.sent++;
      if (isVerified) b.verifiedAttributedCount++;
      const state = String(r.deliveryState || 'UNKNOWN').toUpperCase();
      if (['ACCEPTED', 'SENT', 'DELIVERED'].includes(state)) b.accepted++;
      if (state === 'DELIVERED') b.delivered++;
      if (['FAILED', 'REJECTED', 'UNDELIVERED'].includes(state)) b.failed++;
      if (['PENDING', 'UNKNOWN'].includes(state)) b.unknownPending++;
      if (r.failoverTriggered) b.fallbackCount++;
      if (typeof r.latencyMs === 'number' && r.latencyMs > 0) {
        b.latencySum += r.latencyMs;
        b.latencySamples++;
      }
    }

    const items = Array.from(buckets.values()).map((b) => ({
      carrier: b.carrier,
      labelAr: b.labelAr,
      labelEn: b.labelEn,
      sent: b.sent,
      accepted: b.accepted,
      delivered: b.delivered,
      failed: b.failed,
      unknownPending: b.unknownPending,
      fallbackCount: b.fallbackCount,
      verifiedAttributedCount: b.verifiedAttributedCount,
      deliverySuccessRatePct: b.sent > 0 ? Number(((b.delivered / b.sent) * 100).toFixed(2)) : 0,
      acceptanceRatePct: b.sent > 0 ? Number(((b.accepted / b.sent) * 100).toFixed(2)) : 0,
      avgLatencyMs: b.latencySamples > 0 ? Math.round(b.latencySum / b.latencySamples) : 0,
    }));

    return {
      dateRange: {
        preset: range.preset,
        from: range.from.toISOString(),
        to: range.to.toISOString(),
      },
      attributionPolicy: {
        strictVerifiedAttribution: true,
        noteAr:
          'لا يتم تخمين المشغل من بادئة الرقم بسبب قابلية نقل الأرقام (MNP). تظهر القيم تحت "مشغل غير معروف" ما لم يتوفر إسناد موثق من تقرير التسليم.',
        noteEn:
          'Carrier identity is never inferred from phone prefixes when number portability makes attribution uncertain; UNKNOWN is reported unless verified DLR/MNP attribution exists.',
      },
      networks: items,
    };
  }

  /**
   * 8. SMS Templates & Segment Calculator
   */
  public async getTemplates(): Promise<SmsTemplateRecord[]> {
    await this.ensureInitialized();
    try {
      const setting = await prisma.systemSetting.findUnique({ where: { key: SMS_TEMPLATES_SETTING_KEY } });
      if (setting?.value) {
        const parsed = JSON.parse(setting.value) as SmsTemplateRecord[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          this.memoryTemplates = parsed;
          return parsed;
        }
      }
    } catch (_) {}

    if (this.memoryTemplates) return this.memoryTemplates;
    this.memoryTemplates = DEFAULT_SMS_TEMPLATES.map((t) => ({ ...t }));
    return this.memoryTemplates;
  }

  public async updateTemplate(params: {
    adminId: string;
    key: string;
    bodyAr?: string;
    bodyEn?: string;
    active?: boolean;
    confirmChange?: boolean;
    ipAddress?: string;
    userAgent?: string;
  }) {
    await this.ensureInitialized();
    this.requireConfirmation(params.confirmChange, 'تعديل قالب الرسالة النصية', 'update SMS template');

    const templates = await this.getTemplates();
    const idx = templates.findIndex((t) => t.key === params.key);
    if (idx < 0) {
      throw new AppError(`SMS template [${params.key}] not found.`, 404, 'TEMPLATE_NOT_FOUND');
    }

    const prev = { ...templates[idx] };
    const nextAr = params.bodyAr !== undefined ? params.bodyAr.trim() : prev.bodyAr;
    const nextEn = params.bodyEn !== undefined ? params.bodyEn.trim() : prev.bodyEn;
    if (!nextAr.includes('{{code}}') || !nextEn.includes('{{code}}')) {
      throw new AppError(
        'Both Arabic and English OTP templates must include the {{code}} placeholder.',
        400,
        'MISSING_CODE_PLACEHOLDER'
      );
    }

    const next: SmsTemplateRecord = {
      ...prev,
      bodyAr: nextAr,
      bodyEn: nextEn,
      active: params.active ?? prev.active,
      version: prev.version + 1,
      updatedAt: new Date().toISOString(),
      updatedBy: params.adminId,
    };

    const updatedList = [...templates];
    updatedList[idx] = next;
    this.memoryTemplates = updatedList;

    try {
      await prisma.systemSetting.upsert({
        where: { key: SMS_TEMPLATES_SETTING_KEY },
        create: {
          key: SMS_TEMPLATES_SETTING_KEY,
          value: JSON.stringify(updatedList),
          type: 'JSON',
          group: 'NOTIFICATIONS',
        },
        update: { value: JSON.stringify(updatedList) },
      });
    } catch (_) {}

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'SMS_TEMPLATE_UPDATED',
      targetType: 'SMS_TEMPLATE',
      targetId: params.key,
      previousConfig: { version: prev.version, active: prev.active },
      newConfig: { version: next.version, active: next.active },
      result: 'SUCCESS',
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return {
      template: next,
      segmentsAr: estimateSmsSegmentDetails(nextAr.replace(/\{\{code\}\}/g, '123456').replace(/\{\{expiresMinutes\}\}/g, '5')),
      segmentsEn: estimateSmsSegmentDetails(nextEn.replace(/\{\{code\}\}/g, '123456').replace(/\{\{expiresMinutes\}\}/g, '5')),
    };
  }

  public async previewTemplate(params: { key: string; locale?: 'ar' | 'en'; expiresMinutes?: number }) {
    const templates = await this.getTemplates();
    const tpl = templates.find((t) => t.key === params.key);
    if (!tpl) {
      throw new AppError(`SMS template [${params.key}] not found.`, 404, 'TEMPLATE_NOT_FOUND');
    }
    const loc = params.locale === 'en' ? 'en' : 'ar';
    const rawBody = loc === 'en' ? tpl.bodyEn : tpl.bodyAr;
    const maskedCode = '******';
    const rendered = rawBody
      .replace(/\{\{code\}\}/g, maskedCode)
      .replace(/\{\{expiresMinutes\}\}/g, String(params.expiresMinutes || 5));

    return {
      key: tpl.key,
      locale: loc,
      renderedText: rendered,
      segmentDetails: estimateSmsSegmentDetails(rendered),
    };
  }

  /**
   * 9. Alerts & Incidents (7 rules + Severity + Acknowledge + Resolve)
   */
  public async getAlertsList(filter?: { status?: string }) {
    await this.ensureInitialized();
    const statusFilter = filter?.status && filter.status !== 'ALL' ? filter.status.toUpperCase() : undefined;

    try {
      const rows = await prisma.smsAlertIncident.findMany({
        where: statusFilter ? { status: statusFilter } : undefined,
        orderBy: [{ lastTriggeredAt: 'desc' }],
        take: 100,
      });
      if (rows.length > 0 || !isOfflineTestFallbackAllowed()) {
        return rows.map((r) => ({
          ...r,
          metadata: r.metadata ? JSON.parse(r.metadata) : null,
          firstTriggeredAt: r.firstTriggeredAt.toISOString(),
          lastTriggeredAt: r.lastTriggeredAt.toISOString(),
          acknowledgedAt: r.acknowledgedAt?.toISOString() || null,
          resolvedAt: r.resolvedAt?.toISOString() || null,
          createdAt: r.createdAt.toISOString(),
        }));
      }
    } catch (_) {}

    return this.memoryIncidents
      .filter((i) => !statusFilter || i.status === statusFilter)
      .sort((a, b) => b.lastTriggeredAt.getTime() - a.lastTriggeredAt.getTime())
      .map((r) => ({
        ...r,
        metadata: r.metadata ? JSON.parse(r.metadata) : null,
        firstTriggeredAt: r.firstTriggeredAt.toISOString(),
        lastTriggeredAt: r.lastTriggeredAt.toISOString(),
        acknowledgedAt: r.acknowledgedAt?.toISOString() || null,
        resolvedAt: r.resolvedAt?.toISOString() || null,
        createdAt: r.createdAt.toISOString(),
      }));
  }

  private async upsertIncident(input: {
    ruleCode: SmsAlertRuleCode;
    severity: 'INFO' | 'WARNING' | 'CRITICAL';
    provider: string;
    titleAr: string;
    titleEn: string;
    messageAr: string;
    messageEn: string;
    metricValue: number;
    thresholdValue: number;
    metadata?: Record<string, any>;
  }) {
    const now = new Date();
    const metaJson = input.metadata ? JSON.stringify(input.metadata) : null;

    try {
      const existing = await prisma.smsAlertIncident.findFirst({
        where: { ruleCode: input.ruleCode, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
      });
      if (existing) {
        return await prisma.smsAlertIncident.update({
          where: { id: existing.id },
          data: {
            severity: input.severity,
            messageAr: input.messageAr,
            messageEn: input.messageEn,
            metricValue: input.metricValue,
            thresholdValue: input.thresholdValue,
            metadata: metaJson,
            occurrenceCount: existing.occurrenceCount + 1,
            lastTriggeredAt: now,
          },
        });
      }
      return await prisma.smsAlertIncident.create({
        data: {
          ruleCode: input.ruleCode,
          severity: input.severity,
          status: 'OPEN',
          provider: input.provider,
          titleAr: input.titleAr,
          titleEn: input.titleEn,
          messageAr: input.messageAr,
          messageEn: input.messageEn,
          metricValue: input.metricValue,
          thresholdValue: input.thresholdValue,
          metadata: metaJson,
          occurrenceCount: 1,
          firstTriggeredAt: now,
          lastTriggeredAt: now,
        },
      });
    } catch (_) {
      const existing = this.memoryIncidents.find(
        (i) => i.ruleCode === input.ruleCode && (i.status === 'OPEN' || i.status === 'ACKNOWLEDGED')
      );
      if (existing) {
        existing.severity = input.severity;
        existing.messageAr = input.messageAr;
        existing.messageEn = input.messageEn;
        existing.metricValue = input.metricValue;
        existing.thresholdValue = input.thresholdValue;
        existing.metadata = metaJson;
        existing.occurrenceCount++;
        existing.lastTriggeredAt = now;
        existing.updatedAt = now;
        return existing;
      }
      const created = {
        id: crypto.randomUUID(),
        ruleCode: input.ruleCode,
        severity: input.severity,
        status: 'OPEN' as const,
        provider: input.provider,
        titleAr: input.titleAr,
        titleEn: input.titleEn,
        messageAr: input.messageAr,
        messageEn: input.messageEn,
        metricValue: input.metricValue,
        thresholdValue: input.thresholdValue,
        metadata: metaJson,
        occurrenceCount: 1,
        firstTriggeredAt: now,
        lastTriggeredAt: now,
        acknowledgedBy: null,
        acknowledgedAt: null,
        acknowledgeNote: null,
        resolvedBy: null,
        resolvedAt: null,
        resolutionNote: null,
        createdAt: now,
        updatedAt: now,
      };
      this.memoryIncidents.unshift(created);
      return created;
    }
  }

  public async evaluateAlerts(params?: { adminId?: string; ipAddress?: string; userAgent?: string }) {
    await this.ensureInitialized();
    const cfg = resolveSmsConfig();
    const snap = smsTrackingService.getMetricsSnapshot();
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const [hourRows, usage] = await Promise.all([
      this.fetchLogsInRange({ from: hourAgo, to: new Date(), take: 5000 }),
      this.getUsageAndCost({ preset: '30d' }),
    ]);

    const triggered: SmsAlertRuleCode[] = [];

    // 1. Primary provider outage
    const primarySnap = snap.providers[cfg.primaryProvider];
    if (primarySnap.circuitState === 'OPEN') {
      triggered.push('PRIMARY_PROVIDER_OUTAGE');
      await this.upsertIncident({
        ruleCode: 'PRIMARY_PROVIDER_OUTAGE',
        severity: 'CRITICAL',
        provider: cfg.primaryProvider,
        titleAr: 'انقطاع المزود الأساسي للرسائل النصية',
        titleEn: 'Primary SMS Provider Outage',
        messageAr: `قاطع الدائرة للمزود الأساسي (${cfg.primaryProvider}) مفتوح بسبب ${primarySnap.consecutiveFailures} إخفاقات متتالية.`,
        messageEn: `Primary provider (${cfg.primaryProvider}) circuit breaker is OPEN after ${primarySnap.consecutiveFailures} consecutive failures.`,
        metricValue: primarySnap.consecutiveFailures,
        thresholdValue: cfg.failover.circuitFailureThreshold,
      });
    }

    // 2. Fallback provider outage
    if (cfg.failoverEnabled && cfg.fallbackProvider) {
      const fbSnap = snap.providers[cfg.fallbackProvider];
      if (fbSnap.circuitState === 'OPEN') {
        triggered.push('FALLBACK_PROVIDER_OUTAGE');
        await this.upsertIncident({
          ruleCode: 'FALLBACK_PROVIDER_OUTAGE',
          severity: 'CRITICAL',
          provider: cfg.fallbackProvider,
          titleAr: 'انقطاع المزود الاحتياطي للرسائل النصية',
          titleEn: 'Fallback SMS Provider Outage',
          messageAr: `قاطع الدائرة للمزود الاحتياطي (${cfg.fallbackProvider}) مفتوح.`,
          messageEn: `Fallback provider (${cfg.fallbackProvider}) circuit breaker is OPEN.`,
          metricValue: fbSnap.consecutiveFailures,
          thresholdValue: cfg.failover.circuitFailureThreshold,
        });
      }
    }

    // 3. Elevated OTP delivery failures
    const totalAttempts = snap.providers.ALAWAEL.attempts + snap.providers.TWILIO.attempts;
    const totalFailed = snap.counters.totalFailed;
    const failurePct = totalAttempts >= 5 ? Number(((totalFailed / totalAttempts) * 100).toFixed(2)) : 0;
    if (failurePct >= cfg.alerts.failureRateWarnPct) {
      triggered.push('ELEVATED_OTP_FAILURES');
      await this.upsertIncident({
        ruleCode: 'ELEVATED_OTP_FAILURES',
        severity: failurePct >= cfg.alerts.failureRateCriticalPct ? 'CRITICAL' : 'WARNING',
        provider: 'SYSTEM',
        titleAr: 'ارتفاع معدل فشل تسليم رموز التحقق (OTP)',
        titleEn: 'Elevated OTP Delivery Failure Rate',
        messageAr: `معدل فشل تسليم OTP بلغ ${failurePct}% (الحد المسموح ${cfg.alerts.failureRateWarnPct}%).`,
        messageEn: `OTP delivery failure rate reached ${failurePct}% (threshold ${cfg.alerts.failureRateWarnPct}%).`,
        metricValue: failurePct,
        thresholdValue: cfg.alerts.failureRateWarnPct,
      });
    }

    // 4. Abnormally slow delivery
    const slowLatency = Math.max(snap.providers.ALAWAEL.avgLatencyMs, snap.providers.TWILIO.avgLatencyMs);
    if (slowLatency > cfg.alerts.slowDeliveryMs) {
      triggered.push('ABNORMALLY_SLOW_DELIVERY');
      await this.upsertIncident({
        ruleCode: 'ABNORMALLY_SLOW_DELIVERY',
        severity: 'WARNING',
        provider: 'SYSTEM',
        titleAr: 'بطء غير معتاد في تسليم الرسائل النصية',
        titleEn: 'Abnormally Slow SMS Delivery Latency',
        messageAr: `متوسط زمن استجابة المزود وصل إلى ${slowLatency} مللي ثانية (الحد: ${cfg.alerts.slowDeliveryMs} مللي ثانية).`,
        messageEn: `Average provider latency reached ${slowLatency}ms (threshold: ${cfg.alerts.slowDeliveryMs}ms).`,
        metricValue: slowLatency,
        thresholdValue: cfg.alerts.slowDeliveryMs,
      });
    }

    // 5. Spending threshold reached (explicit matching currency)
    if (usage.daily.thresholdReached || usage.monthly.thresholdReached) {
      triggered.push('SPENDING_THRESHOLD_REACHED');
      const metricSpend = usage.monthly.thresholdReached
        ? usage.monthly.thresholdSpend
        : usage.daily.thresholdSpend;
      const thSpend = usage.monthly.thresholdReached
        ? usage.monthly.thresholdAmount
        : usage.daily.thresholdAmount;
      await this.upsertIncident({
        ruleCode: 'SPENDING_THRESHOLD_REACHED',
        severity: usage.monthly.thresholdReached ? 'CRITICAL' : 'WARNING',
        provider: 'SYSTEM',
        titleAr: 'بلوغ حد الإنفاق المالي لرسائل SMS',
        titleEn: 'SMS Spending Threshold Reached',
        messageAr: `الإنفاق وصل إلى ${metricSpend} ${cfg.pricing.thresholdCurrency} مقابل الحد ${thSpend} ${cfg.pricing.thresholdCurrency}.`,
        messageEn: `Spend reached ${metricSpend} ${cfg.pricing.thresholdCurrency} (threshold ${thSpend} ${cfg.pricing.thresholdCurrency}).`,
        metricValue: metricSpend,
        thresholdValue: thSpend,
      });
    }

    // 6. Abnormal sending volume
    const hourlyVolume = Math.max(hourRows.length, snap.counters.totalOtpRequests);
    if (hourRows.length > cfg.alerts.abnormalHourlyVolume) {
      triggered.push('ABNORMAL_SENDING_VOLUME');
      await this.upsertIncident({
        ruleCode: 'ABNORMAL_SENDING_VOLUME',
        severity: 'WARNING',
        provider: 'SYSTEM',
        titleAr: 'ارتفاع غير طبيعي في حجم إرسال OTP',
        titleEn: 'Abnormal OTP Sending Volume Spike',
        messageAr: `عدد طلبات الإرسال في آخر ساعة بلغ ${hourRows.length} (الحد: ${cfg.alerts.abnormalHourlyVolume}).`,
        messageEn: `Last-hour OTP volume reached ${hourRows.length} requests (threshold ${cfg.alerts.abnormalHourlyVolume}).`,
        metricValue: hourlyVolume,
        thresholdValue: cfg.alerts.abnormalHourlyVolume,
      });
    }

    // 7. Repeated webhook failures
    if (snap.counters.webhookSignatureFailures >= cfg.alerts.webhookFailureBurstCount) {
      triggered.push('REPEATED_WEBHOOK_FAILURES');
      await this.upsertIncident({
        ruleCode: 'REPEATED_WEBHOOK_FAILURES',
        severity: 'CRITICAL',
        provider: 'SYSTEM',
        titleAr: 'تكرار فشل التحقق من إشعارات التسليم (Webhooks)',
        titleEn: 'Repeated SMS Webhook Failures',
        messageAr: `تم رصد ${snap.counters.webhookSignatureFailures} حالات فشل في تواقيع Webhooks.`,
        messageEn: `Detected ${snap.counters.webhookSignatureFailures} webhook verification failures.`,
        metricValue: snap.counters.webhookSignatureFailures,
        thresholdValue: cfg.alerts.webhookFailureBurstCount,
      });
    }

    if (params?.adminId) {
      await this.recordAdminAudit({
        adminId: params.adminId,
        action: 'SMS_ALERTS_EVALUATED',
        targetType: 'SMS_ALERTS',
        result: 'SUCCESS',
        details: { triggeredRules: triggered },
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      });
    }

    const alerts = await this.getAlertsList();
    return {
      evaluatedAt: new Date().toISOString(),
      triggeredRules: triggered,
      thresholds: cfg.alerts,
      alerts,
    };
  }

  public async acknowledgeAlert(params: {
    id: string;
    adminId: string;
    note?: string;
    confirmChange?: boolean;
    ipAddress?: string;
    userAgent?: string;
  }) {
    await this.ensureInitialized();
    this.requireConfirmation(params.confirmChange, 'إقرار التنبيه', 'acknowledge SMS alert');
    const now = new Date();
    let updated: any;

    try {
      updated = await prisma.smsAlertIncident.update({
        where: { id: params.id },
        data: {
          status: 'ACKNOWLEDGED',
          acknowledgedBy: params.adminId,
          acknowledgedAt: now,
          acknowledgeNote: params.note || null,
        },
      });
    } catch (_) {
      const mem = this.memoryIncidents.find((i) => i.id === params.id);
      if (!mem) throw new AppError('Alert incident not found.', 404, 'ALERT_NOT_FOUND');
      mem.status = 'ACKNOWLEDGED';
      mem.acknowledgedBy = params.adminId;
      mem.acknowledgedAt = now;
      mem.acknowledgeNote = params.note || null;
      mem.updatedAt = now;
      updated = mem;
    }

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'SMS_ALERT_ACKNOWLEDGED',
      targetType: 'SMS_ALERT',
      targetId: params.id,
      result: 'SUCCESS',
      details: { note: params.note || '' },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return updated;
  }

  public async resolveAlert(params: {
    id: string;
    adminId: string;
    note?: string;
    confirmChange?: boolean;
    ipAddress?: string;
    userAgent?: string;
  }) {
    await this.ensureInitialized();
    this.requireConfirmation(params.confirmChange, 'إغلاق وحل التنبيه', 'resolve SMS alert');
    const now = new Date();
    let updated: any;

    try {
      updated = await prisma.smsAlertIncident.update({
        where: { id: params.id },
        data: {
          status: 'RESOLVED',
          resolvedBy: params.adminId,
          resolvedAt: now,
          resolutionNote: params.note || null,
        },
      });
    } catch (_) {
      const mem = this.memoryIncidents.find((i) => i.id === params.id);
      if (!mem) throw new AppError('Alert incident not found.', 404, 'ALERT_NOT_FOUND');
      mem.status = 'RESOLVED';
      mem.resolvedBy = params.adminId;
      mem.resolvedAt = now;
      mem.resolutionNote = params.note || null;
      mem.updatedAt = now;
      updated = mem;
    }

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'SMS_ALERT_RESOLVED',
      targetType: 'SMS_ALERT',
      targetId: params.id,
      result: 'SUCCESS',
      details: { note: params.note || '' },
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return updated;
  }

  /**
   * 10. SMS Audit Logs
   */
  public async getAuditLogs(params?: { page?: number; limit?: number; action?: string }) {
    await this.ensureInitialized();
    const page = Math.max(1, params?.page || 1);
    const limit = Math.min(100, Math.max(1, params?.limit || 25));
    const actionFilter = params?.action && params.action !== 'ALL' ? params.action : undefined;

    try {
      const where: any = {
        action: actionFilter ? actionFilter : { startsWith: 'SMS_' },
      };
      const [total, rows] = await Promise.all([
        prisma.notificationAuditLog.count({ where }),
        prisma.notificationAuditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]);
      if (rows.length > 0 || !isOfflineTestFallbackAllowed()) {
        return {
          items: rows.map((r) => ({
            id: r.id,
            adminId: r.adminId,
            action: r.action,
            targetType: r.targetType,
            targetId: r.targetId,
            details: r.details ? JSON.parse(redactSecret(r.details)) : null,
            ipAddress: r.ipAddress,
            createdAt: r.createdAt.toISOString(),
          })),
          pagination: {
            total,
            page,
            limit,
            totalPages: Math.max(1, Math.ceil(total / limit)),
          },
        };
      }
    } catch (_) {}

    const filtered = this.memoryAuditLogs.filter((l) => !actionFilter || l.action === actionFilter);
    const total = filtered.length;
    return {
      items: filtered.slice((page - 1) * limit, page * limit).map((r) => ({
        id: r.id,
        adminId: r.adminId,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        details: r.details ? JSON.parse(redactSecret(r.details)) : null,
        ipAddress: r.ipAddress,
        createdAt: r.createdAt.toISOString(),
      })),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }
}

export const adminSmsManagementService = AdminSmsManagementService.get();

import { Request } from 'express';
import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { AppError } from '../../middleware/error.middleware';
import { SocketService } from '../../services/websocket/socket.service';
import { normalizeArabic } from '../search/utils/arabic-normalizer.util';
import { supportedAreasService } from '../locations/supported-areas.service';
import {
  CRITICAL_EMERGENCY_MODULES,
  EMERGENCY_MODULE_DEFINITIONS,
  EmergencyDisplayMode,
  EmergencyEvaluationResult,
  EmergencyGeoContext,
  EmergencyModuleKey,
  EmergencyModuleStatus,
  EmergencyOperationMode,
  EmergencyRegionalScope,
  EmergencyScheduleAction,
  ResolvedEmergencyPayload,
  getEmergencyModuleDefinition,
  isValidEmergencyModuleKey,
} from './emergency-operations.types';

export interface AdminActorContext {
  id: string;
  email?: string;
  role?: string;
}

interface CachedEmergencyState {
  globalConfig: any;
  modules: any[];
  regionalRestrictions: any[];
  schedules: any[];
  resolved: ResolvedEmergencyPayload;
  cachedAt: number;
}

export class EmergencyOperationsService {
  private static instance: EmergencyOperationsService;
  private memoryCache: CachedEmergencyState | null = null;
  private readonly CACHE_TTL_MS = 15000;
  private initPromise: Promise<void> | null = null;
  private isInitialized = false;
  private dbTablesMissing = false;

  public static getInstance(): EmergencyOperationsService {
    if (!EmergencyOperationsService.instance) {
      EmergencyOperationsService.instance = new EmergencyOperationsService();
    }
    return EmergencyOperationsService.instance;
  }

  private isMissingTableError(err: any): boolean {
    const code = err?.code;
    const msg = String(err?.message || '').toLowerCase();
    return (
      code === 'P2021' ||
      code === 'P2022' ||
      msg.includes('does not exist') ||
      msg.includes('emergency_global_configs') ||
      msg.includes('emergency_module_configs')
    );
  }

  private buildDefaultGlobalConfig() {
    return {
      id: 'global',
      mode: 'NORMAL' as EmergencyOperationMode,
      fullScreenNotice: false,
      bannerEnabled: true,
      titleAr: 'تنبيه عمليات الطوارئ',
      titleEn: 'Emergency Operations Notice',
      messageAr:
        'نعتذر، بعض خدمات سوقناا تخضع حالياً لتقييد طارئ بسبب الظروف الحالية. الطلبات القائمة والأرصدة محفوظة بالكامل.',
      messageEn:
        'We apologize. Selected SOUQNAA services are temporarily restricted due to current circumstances. Existing orders and balances remain safe.',
      reason: null,
      expectedRestorationAt: null,
      supportContactLabelAr: 'تواصل مع الدعم',
      supportContactLabelEn: 'Contact Support',
      supportUrl: '/support',
      supportPhone: null,
      affectedModules: '[]',
      configVersion: 1,
      version: 1,
      updatedBy: 'SYSTEM_DEFAULT',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
  }

  private buildDefaultModuleRows() {
    const now = new Date(0);
    return EMERGENCY_MODULE_DEFINITIONS.map((def) => ({
      id: `default-${def.key}`,
      moduleKey: def.key,
      displayNameAr: def.displayNameAr,
      displayNameEn: def.displayNameEn,
      status: 'ENABLED' as EmergencyModuleStatus,
      displayMode: 'BANNER' as EmergencyDisplayMode,
      fullScreenNotice: false,
      bannerEnabled: true,
      messageAr: def.defaultMessageAr,
      messageEn: def.defaultMessageEn,
      reason: null,
      expectedRestorationAt: null,
      scheduledSuspendAt: null,
      scheduledRestoreAt: null,
      autoRestore: true,
      allowSupportContact: true,
      supportLabelAr: 'تواصل مع الدعم',
      supportLabelEn: 'Contact Support',
      version: 1,
      updatedBy: 'SYSTEM_DEFAULT',
      createdAt: now,
      updatedAt: now,
    }));
  }

  public async ensureInitialized(): Promise<void> {
    if (this.isInitialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.runInitialization().finally(() => {
      if (!this.isInitialized) {
        this.initPromise = null;
      }
    });
    return this.initPromise;
  }

  private async runInitialization(): Promise<void> {
    try {
      const existingGlobal = await prisma.emergencyGlobalConfig.findUnique({
        where: { id: 'global' },
      });

      if (!existingGlobal) {
        await prisma.emergencyGlobalConfig
          .create({
            data: {
              id: 'global',
              mode: 'NORMAL',
              fullScreenNotice: false,
              bannerEnabled: true,
              titleAr: 'تنبيه عمليات الطوارئ',
              titleEn: 'Emergency Operations Notice',
              messageAr:
                'نعتذر، بعض خدمات سوقناا متوقفة مؤقتاً بسبب الظروف الحالية. سيتم استئناف الخدمة فور تحسن الأوضاع.',
              messageEn:
                'We apologize. Selected SOUQNAA services are temporarily unavailable due to current circumstances.',
              supportContactLabelAr: 'تواصل مع الدعم',
              supportContactLabelEn: 'Contact Support',
              supportUrl: '/support',
              affectedModules: '[]',
              configVersion: 1,
              version: 1,
              updatedBy: 'SYSTEM_BOOTSTRAP',
            },
          })
          .catch((e: any) => {
            if (e?.code !== 'P2002') throw e;
          });
      }

      const existingModules = await prisma.emergencyModuleConfig.findMany({
        select: { moduleKey: true },
      });
      const existingSet = new Set(existingModules.map((m) => m.moduleKey));
      const missingPayloads = EMERGENCY_MODULE_DEFINITIONS.filter((def) => !existingSet.has(def.key)).map(
        (def) => ({
          moduleKey: def.key,
          displayNameAr: def.displayNameAr,
          displayNameEn: def.displayNameEn,
          status: 'ENABLED' as const,
          displayMode: 'BANNER' as const,
          fullScreenNotice: false,
          bannerEnabled: true,
          messageAr: def.defaultMessageAr,
          messageEn: def.defaultMessageEn,
          allowSupportContact: true,
          supportLabelAr: 'تواصل مع الدعم',
          supportLabelEn: 'Contact Support',
          version: 1,
          updatedBy: 'SYSTEM_BOOTSTRAP',
        })
      );

      if (missingPayloads.length > 0) {
        if (typeof (prisma.emergencyModuleConfig as any).createMany === 'function') {
          await prisma.emergencyModuleConfig.createMany({
            data: missingPayloads,
            skipDuplicates: true,
          });
        } else {
          for (const data of missingPayloads) {
            await prisma.emergencyModuleConfig.create({ data }).catch((e: any) => {
              if (e?.code !== 'P2002') throw e;
            });
          }
        }
      }

      this.dbTablesMissing = false;
      this.isInitialized = true;
    } catch (error: any) {
      if (this.isMissingTableError(error)) {
        this.dbTablesMissing = true;
        this.isInitialized = true;
        console.warn(
          '[EmergencyOperationsService] Emergency tables not yet migrated; running in safe fail-open NORMAL defaults.'
        );
        return;
      }
      console.warn('[EmergencyOperationsService] Initialization warning:', error?.message || error);
    }
  }

  public invalidateCache(): void {
    this.memoryCache = null;
    try {
      redis.delMany('emergency_operations_snapshot').catch(() => {});
      redis.bumpCacheVersion('remote_config').catch(() => {});
      redis.bumpCacheVersion('emergency_ops').catch(() => {});
    } catch (_) {}
  }

  private async syncRemoteConfigAndBroadcast(action: string, targetKey: string): Promise<number> {
    this.invalidateCache();
    let globalVersion = 1;
    try {
      const { remoteConfigService } = await import('../remote-config/remote-config.service');
      globalVersion = await remoteConfigService.bumpConfigVersion();
      remoteConfigService.invalidateCache();
      const snapshot = await this.getResolvedSnapshot(true);
      remoteConfigService.broadcastConfigUpdate({
        key: 'emergency_operations',
        action,
        targetKey,
        version: globalVersion,
        emergency: snapshot,
      });
      const socketSvc = SocketService.get();
      if (socketSvc) {
        socketSvc.emitGlobal('emergency:updated', {
          action,
          targetKey,
          version: globalVersion,
          timestamp: new Date().toISOString(),
          emergency: snapshot,
        });
      }
    } catch (err) {
      console.warn('[EmergencyOperationsService] Broadcast warning:', err);
    }
    return globalVersion;
  }

  private parseAffectedModules(raw: unknown): EmergencyModuleKey[] {
    if (Array.isArray(raw)) {
      return raw.map(String).filter(isValidEmergencyModuleKey);
    }
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.map(String).filter(isValidEmergencyModuleKey);
        }
      } catch (_) {}
    }
    return [];
  }

  private requireMandatoryReason(reason: unknown): string {
    const clean = typeof reason === 'string' ? reason.trim() : '';
    if (clean.length < 5) {
      throw new AppError(
        'يجب إدخال سبب واضح ومفصل (5 أحرف على الأقل) لأي تغيير في حالة الطوارئ.',
        400,
        'EMERGENCY_REASON_REQUIRED'
      );
    }
    return clean;
  }

  private requireCriticalConfirmation(confirmCritical: unknown, actionLabel: string): void {
    if (confirmCritical !== true) {
      throw new AppError(
        `يتطلب تنفيذ "${actionLabel}" تأكيداً صريحاً للعملية الحرجة (confirmCritical: true).`,
        400,
        'CRITICAL_CONFIRMATION_REQUIRED'
      );
    }
  }

  private async writeAuditRecord(params: {
    actor: AdminActorContext;
    action: string;
    targetType: 'GLOBAL' | 'MODULE' | 'REGIONAL' | 'SCHEDULE';
    targetKey: string;
    previousState: unknown;
    newState: unknown;
    reason: string;
    configVersion: number;
    req?: Request;
  }): Promise<void> {
    if (this.dbTablesMissing) return;
    const prevStr = JSON.stringify(params.previousState ?? {});
    const nextStr = JSON.stringify(params.newState ?? {});
    const ipAddress = params.req?.ip || params.req?.socket?.remoteAddress || null;
    const userAgent = params.req?.headers['user-agent'] || null;

    await Promise.all([
      prisma.emergencyAuditLog.create({
        data: {
          adminId: params.actor.id,
          adminEmail: params.actor.email || null,
          adminRole: params.actor.role || 'ADMIN',
          action: params.action,
          targetType: params.targetType,
          targetKey: params.targetKey,
          previousState: prevStr,
          newState: nextStr,
          reason: params.reason,
          configVersion: params.configVersion,
          ipAddress,
          userAgent,
        },
      }),
      prisma.auditLog
        .create({
          data: {
            userId: params.actor.id === 'SYSTEM_SCHEDULER' ? null : params.actor.id,
            action: `EMERGENCY_${params.action}`,
            resource: 'emergency_operations',
            ipAddress,
            userAgent,
            details: JSON.stringify({
              targetType: params.targetType,
              targetKey: params.targetKey,
              reason: params.reason,
              configVersion: params.configVersion,
              previousState: params.previousState,
              newState: params.newState,
            }),
          },
        })
        .catch(() => {}),
    ]);
  }

  private async loadRawState(forceRefresh = false): Promise<CachedEmergencyState> {
    const now = Date.now();
    if (!forceRefresh && this.memoryCache && now - this.memoryCache.cachedAt < this.CACHE_TTL_MS) {
      return this.memoryCache;
    }

    await this.ensureInitialized();

    if (this.dbTablesMissing) {
      const globalConfig = this.buildDefaultGlobalConfig();
      const modules = this.buildDefaultModuleRows();
      const resolved = this.buildResolvedPayload(globalConfig, modules, []);
      this.memoryCache = {
        globalConfig,
        modules,
        regionalRestrictions: [],
        schedules: [],
        resolved,
        cachedAt: now,
      };
      return this.memoryCache;
    }

    try {
      const [globalConfigRaw, modulesRaw, regionalRestrictions, schedules] = await Promise.all([
        prisma.emergencyGlobalConfig.findUnique({ where: { id: 'global' } }),
        prisma.emergencyModuleConfig.findMany({ orderBy: { moduleKey: 'asc' } }),
        prisma.emergencyRegionalRestriction.findMany({
          where: { isActive: true },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.emergencySchedule.findMany({
          where: { status: 'PENDING' },
          orderBy: { executeAt: 'asc' },
          take: 100,
        }),
      ]);

      const globalConfig = globalConfigRaw || this.buildDefaultGlobalConfig();
      const existingMap = new Map(modulesRaw.map((m) => [m.moduleKey, m]));
      const modules = EMERGENCY_MODULE_DEFINITIONS.map((def) => {
        return (
          existingMap.get(def.key) || {
            id: `default-${def.key}`,
            moduleKey: def.key,
            displayNameAr: def.displayNameAr,
            displayNameEn: def.displayNameEn,
            status: 'ENABLED' as EmergencyModuleStatus,
            displayMode: 'BANNER' as EmergencyDisplayMode,
            fullScreenNotice: false,
            bannerEnabled: true,
            messageAr: def.defaultMessageAr,
            messageEn: def.defaultMessageEn,
            reason: null,
            expectedRestorationAt: null,
            scheduledSuspendAt: null,
            scheduledRestoreAt: null,
            autoRestore: true,
            allowSupportContact: true,
            supportLabelAr: 'تواصل مع الدعم',
            supportLabelEn: 'Contact Support',
            version: 1,
            updatedBy: 'SYSTEM_DEFAULT',
            createdAt: new Date(0),
            updatedAt: new Date(0),
          }
        );
      });

      const resolved = this.buildResolvedPayload(globalConfig, modules, regionalRestrictions);
      this.memoryCache = {
        globalConfig,
        modules,
        regionalRestrictions,
        schedules,
        resolved,
        cachedAt: now,
      };
      return this.memoryCache;
    } catch (error: any) {
      if (this.isMissingTableError(error)) {
        this.dbTablesMissing = true;
        const globalConfig = this.buildDefaultGlobalConfig();
        const modules = this.buildDefaultModuleRows();
        const resolved = this.buildResolvedPayload(globalConfig, modules, []);
        this.memoryCache = {
          globalConfig,
          modules,
          regionalRestrictions: [],
          schedules: [],
          resolved,
          cachedAt: now,
        };
        return this.memoryCache;
      }
      throw error;
    }
  }

  private buildResolvedPayload(
    globalConfig: any,
    modules: any[],
    regionalRestrictions: any[]
  ): ResolvedEmergencyPayload {
    const mode = (globalConfig?.mode || 'NORMAL') as EmergencyOperationMode;
    const affectedModules = this.parseAffectedModules(globalConfig?.affectedModules);
    const affectedSet = new Set(affectedModules);

    const modulesMap: ResolvedEmergencyPayload['modules'] = {};
    for (const m of modules) {
      const key = m.moduleKey as EmergencyModuleKey;
      const def = getEmergencyModuleDefinition(key);
      const status = (m.status || 'ENABLED') as EmergencyModuleStatus;
      const isIncludedInGlobalMode = mode !== 'NORMAL' && affectedSet.has(key);
      const isModuleRestricted = status !== 'ENABLED';
      const operational = !isIncludedInGlobalMode && !isModuleRestricted;

      const effectiveDisplayMode: EmergencyDisplayMode =
        m.fullScreenNotice || m.displayMode === 'FULL_SCREEN' || (isIncludedInGlobalMode && globalConfig.fullScreenNotice)
          ? 'FULL_SCREEN'
          : 'BANNER';

      modulesMap[key] = {
        key,
        status: isIncludedInGlobalMode && status === 'ENABLED' ? 'TEMPORARILY_PAUSED' : status,
        operational,
        displayMode: effectiveDisplayMode,
        fullScreenNotice: effectiveDisplayMode === 'FULL_SCREEN',
        bannerEnabled: m.bannerEnabled !== false,
        messageAr: (m.messageAr && String(m.messageAr).trim()) || def.defaultMessageAr,
        messageEn: (m.messageEn && String(m.messageEn).trim()) || def.defaultMessageEn,
        expectedRestorationAt: m.expectedRestorationAt
          ? new Date(m.expectedRestorationAt).toISOString()
          : (globalConfig?.expectedRestorationAt ? new Date(globalConfig.expectedRestorationAt).toISOString() : null),
        scheduledSuspendAt: m.scheduledSuspendAt ? new Date(m.scheduledSuspendAt).toISOString() : null,
        scheduledRestoreAt: m.scheduledRestoreAt ? new Date(m.scheduledRestoreAt).toISOString() : null,
        allowSupportContact: m.allowSupportContact !== false,
        supportLabelAr: m.supportLabelAr || globalConfig?.supportContactLabelAr || 'تواصل مع الدعم',
        supportLabelEn: m.supportLabelEn || globalConfig?.supportContactLabelEn || 'Contact Support',
      };
    }

    const now = new Date();
    const activeRegional = regionalRestrictions
      .filter((r) => {
        if (!r.isActive || r.status === 'ENABLED') return false;
        if (r.startsAt && now < new Date(r.startsAt)) return false;
        return true;
      })
      .map((r) => {
        const modDef = r.moduleKey && isValidEmergencyModuleKey(r.moduleKey)
          ? getEmergencyModuleDefinition(r.moduleKey)
          : null;
        return {
          id: r.id,
          moduleKey: r.moduleKey || null,
          scopeType: r.scopeType as EmergencyRegionalScope,
          countryId: r.countryId || null,
          governorateId: r.governorateId || null,
          cityId: r.cityId || null,
          deliveryAreaId: r.deliveryAreaId || null,
          regionNameAr: r.regionNameAr || null,
          regionNameEn: r.regionNameEn || null,
          status: r.status as EmergencyModuleStatus,
          displayMode: (r.displayMode || 'BANNER') as EmergencyDisplayMode,
          messageAr:
            (r.messageAr && String(r.messageAr).trim()) ||
            modDef?.defaultMessageAr ||
            'نعتذر، هذه الخدمة متوقفة مؤقتاً في منطقتك بسبب الظروف الحالية.',
          messageEn:
            (r.messageEn && String(r.messageEn).trim()) ||
            modDef?.defaultMessageEn ||
            'We apologize. This service is temporarily suspended in your area due to current circumstances.',
          expectedRestorationAt: r.expectedRestorationAt ? new Date(r.expectedRestorationAt).toISOString() : null,
          scheduledRestoreAt: r.scheduledRestoreAt ? new Date(r.scheduledRestoreAt).toISOString() : null,
        };
      });

    return {
      mode,
      fullScreenNotice: Boolean(globalConfig?.fullScreenNotice),
      bannerEnabled: globalConfig?.bannerEnabled !== false,
      titleAr: globalConfig?.titleAr || 'تنبيه عمليات الطوارئ',
      titleEn: globalConfig?.titleEn || 'Emergency Operations Notice',
      messageAr: globalConfig?.messageAr || null,
      messageEn: globalConfig?.messageEn || null,
      reason: globalConfig?.reason || null,
      expectedRestorationAt: globalConfig?.expectedRestorationAt
        ? new Date(globalConfig.expectedRestorationAt).toISOString()
        : null,
      supportContactLabelAr: globalConfig?.supportContactLabelAr || 'تواصل مع الدعم',
      supportContactLabelEn: globalConfig?.supportContactLabelEn || 'Contact Support',
      supportUrl: globalConfig?.supportUrl || '/support',
      supportPhone: globalConfig?.supportPhone || null,
      affectedModules,
      configVersion: Number(globalConfig?.configVersion || 1),
      updatedAt: globalConfig?.updatedAt ? new Date(globalConfig.updatedAt).toISOString() : new Date(0).toISOString(),
      modules: modulesMap,
      regionalRestrictions: activeRegional,
    };
  }

  public async getResolvedSnapshot(forceRefresh = false): Promise<ResolvedEmergencyPayload> {
    const state = await this.loadRawState(forceRefresh);
    return state.resolved;
  }

  private normalizeGeoToken(value?: string | null): string {
    if (!value) return '';
    return normalizeArabic(String(value)).toLowerCase().trim();
  }

  private doesRegionalRuleMatch(rule: ResolvedEmergencyPayload['regionalRestrictions'][number], geo: EmergencyGeoContext): boolean {
    if (rule.scopeType === 'COUNTRY') {
      return Boolean(rule.countryId && geo.countryId && rule.countryId === geo.countryId);
    }
    if (rule.scopeType === 'GOVERNORATE') {
      if (rule.governorateId && geo.governorateId && rule.governorateId === geo.governorateId) {
        return true;
      }
      const ruleGovNorm = this.normalizeGeoToken(rule.regionNameAr || rule.regionNameEn);
      const ctxGovNorm = this.normalizeGeoToken(geo.governorateName);
      if (ruleGovNorm && ctxGovNorm && ruleGovNorm === ctxGovNorm) return true;
      // Fallback: match against supported area canonical governorate if cityName matches
      const ctxCityNorm = this.normalizeGeoToken(geo.cityName);
      if (ruleGovNorm && ctxCityNorm) {
        const match = supportedAreasService.matchSupportedArea(geo.cityName || '');
        const area = match.area;
        if (
          area &&
          (this.normalizeGeoToken(area.governorateAr) === ruleGovNorm ||
            this.normalizeGeoToken(area.governorateEn) === ruleGovNorm)
        ) {
          return true;
        }
      }
      return false;
    }
    if (rule.scopeType === 'CITY') {
      if (rule.cityId && geo.cityId && rule.cityId === geo.cityId) return true;
      const ruleCityNorm = this.normalizeGeoToken(rule.regionNameAr || rule.regionNameEn);
      const ctxCityNorm = this.normalizeGeoToken(geo.cityName);
      if (ruleCityNorm && ctxCityNorm && ruleCityNorm === ctxCityNorm) return true;
      if (rule.deliveryAreaId && geo.deliveryAreaId && rule.deliveryAreaId === geo.deliveryAreaId) return true;
      const ruleMatch = supportedAreasService.matchSupportedArea(rule.deliveryAreaId || rule.regionNameAr || rule.regionNameEn);
      const ctxMatch = supportedAreasService.matchSupportedArea(geo.deliveryAreaId || geo.cityName);
      if (ruleMatch.area && ctxMatch.area && ruleMatch.area.canonicalId === ctxMatch.area.canonicalId) return true;
      return false;
    }
    if (rule.scopeType === 'DELIVERY_AREA') {
      const areaCandidates = [geo.deliveryAreaId, geo.deliveryZoneId, geo.districtId, geo.cityId].filter(Boolean) as string[];
      if (rule.deliveryAreaId && areaCandidates.includes(rule.deliveryAreaId)) return true;
      if (rule.cityId && geo.cityId && rule.cityId === geo.cityId) return true;
      const ruleNorm = this.normalizeGeoToken(rule.regionNameAr || rule.regionNameEn);
      const ctxNorm = this.normalizeGeoToken(geo.cityName || geo.governorateName);
      if (ruleNorm && ctxNorm && ruleNorm === ctxNorm) return true;
      const ruleMatch = supportedAreasService.matchSupportedArea(rule.deliveryAreaId || rule.regionNameAr || rule.regionNameEn);
      const ctxMatch = supportedAreasService.matchSupportedArea(geo.deliveryAreaId || geo.cityName || geo.governorateName);
      if (ruleMatch.area && ctxMatch.area && ruleMatch.area.canonicalId === ctxMatch.area.canonicalId) return true;
      return false;
    }
    return false;
  }

  /**
   * Authoritative backend evaluation for any module + optional regional context.
   */
  public async evaluateAccess(
    moduleKey: EmergencyModuleKey,
    geo?: EmergencyGeoContext
  ): Promise<EmergencyEvaluationResult> {
    const resolved = await this.getResolvedSnapshot();
    const def = getEmergencyModuleDefinition(moduleKey);
    const mod = resolved.modules[moduleKey];

    const isSelectedInGlobalMode =
      resolved.mode !== 'NORMAL' && resolved.affectedModules.includes(moduleKey);

    // 1. Check module-level or global-selected suspension
    if (!mod?.operational || isSelectedInGlobalMode) {
      const isModeDriven = isSelectedInGlobalMode && (!mod || mod.status === 'ENABLED' || mod.status === 'TEMPORARILY_PAUSED');
      const displayMode = mod?.displayMode || (resolved.fullScreenNotice ? 'FULL_SCREEN' : 'BANNER');
      return {
        allowed: false,
        moduleKey,
        effectiveStatus: mod?.status || 'TEMPORARILY_PAUSED',
        mode: resolved.mode,
        reasonCode: isModeDriven ? 'EMERGENCY_MODE_SUSPENSION' : 'EMERGENCY_MODULE_SUSPENDED',
        displayMode,
        fullScreenNotice: displayMode === 'FULL_SCREEN' || resolved.fullScreenNotice,
        bannerEnabled: mod?.bannerEnabled ?? resolved.bannerEnabled,
        messageAr: mod?.messageAr || resolved.messageAr || def.defaultMessageAr,
        messageEn: mod?.messageEn || resolved.messageEn || def.defaultMessageEn,
        reason: resolved.reason,
        expectedRestorationAt: mod?.expectedRestorationAt || resolved.expectedRestorationAt || null,
        allowSupportContact: mod?.allowSupportContact ?? true,
        supportContactLabelAr: mod?.supportLabelAr || resolved.supportContactLabelAr,
        supportContactLabelEn: mod?.supportLabelEn || resolved.supportContactLabelEn,
        supportUrl: resolved.supportUrl,
        supportPhone: resolved.supportPhone,
        matchedRegionalRestriction: null,
      };
    }

    // 2. Check regional restrictions if geographic context is provided
    if (geo) {
      const matchingRule = resolved.regionalRestrictions.find(
        (r) =>
          (!r.moduleKey || r.moduleKey === 'ALL' || r.moduleKey === moduleKey) &&
          this.doesRegionalRuleMatch(r, geo)
      );

      if (matchingRule) {
        return {
          allowed: false,
          moduleKey,
          effectiveStatus: matchingRule.status,
          mode: resolved.mode,
          reasonCode: 'EMERGENCY_REGIONAL_RESTRICTION',
          displayMode: matchingRule.displayMode,
          fullScreenNotice: matchingRule.displayMode === 'FULL_SCREEN',
          bannerEnabled: true,
          messageAr: matchingRule.messageAr,
          messageEn: matchingRule.messageEn,
          reason: resolved.reason,
          expectedRestorationAt: matchingRule.expectedRestorationAt || null,
          allowSupportContact: true,
          supportContactLabelAr: resolved.supportContactLabelAr,
          supportContactLabelEn: resolved.supportContactLabelEn,
          supportUrl: resolved.supportUrl,
          supportPhone: resolved.supportPhone,
          matchedRegionalRestriction: {
            id: matchingRule.id,
            scopeType: matchingRule.scopeType,
            regionNameAr: matchingRule.regionNameAr,
            regionNameEn: matchingRule.regionNameEn,
          },
        };
      }
    }

    return {
      allowed: true,
      moduleKey,
      effectiveStatus: 'ENABLED',
      mode: resolved.mode,
      reasonCode: 'OPERATIONAL',
      displayMode: 'BANNER',
      fullScreenNotice: false,
      bannerEnabled: resolved.bannerEnabled,
      messageAr: mod?.messageAr || def.defaultMessageAr,
      messageEn: mod?.messageEn || def.defaultMessageEn,
      expectedRestorationAt: null,
      allowSupportContact: true,
      supportContactLabelAr: resolved.supportContactLabelAr,
      supportContactLabelEn: resolved.supportContactLabelEn,
      supportUrl: resolved.supportUrl,
      supportPhone: resolved.supportPhone,
      matchedRegionalRestriction: null,
    };
  }

  public async getAdminDashboardState() {
    await this.ensureInitialized();
    const state = await this.loadRawState(true);

    const [auditLogs, geoHierarchy] = await Promise.all([
      this.dbTablesMissing
        ? Promise.resolve([])
        : prisma.emergencyAuditLog.findMany({
            orderBy: { createdAt: 'desc' },
            take: 50,
          }),
      this.getGeographicOptions(),
    ]);

    return {
      globalConfig: {
        ...state.globalConfig,
        affectedModules: this.parseAffectedModules(state.globalConfig?.affectedModules),
      },
      modules: state.modules.map((m) => {
        const def = getEmergencyModuleDefinition(m.moduleKey as EmergencyModuleKey);
        return {
          ...m,
          category: def.category,
          isCritical: def.isCritical,
          surfaces: def.surfaces,
          descriptionAr: def.descriptionAr,
          descriptionEn: def.descriptionEn,
        };
      }),
      regionalRestrictions: state.regionalRestrictions,
      schedules: state.schedules,
      auditLogs,
      geoHierarchy,
      resolved: state.resolved,
    };
  }

  public async getGeographicOptions() {
    await supportedAreasService.ensureDatabaseSync().catch(() => {});
    const [countries, governorates, cities, deliveryZones] = await Promise.all([
      prisma.country.findMany({ where: { isActive: true }, orderBy: { nameEn: 'asc' } }).catch(() => []),
      prisma.governorate.findMany({ where: { isActive: true }, orderBy: { nameEn: 'asc' } }).catch(() => []),
      prisma.city
        .findMany({
          where: { isActive: true },
          include: { districts: { where: { isActive: true } } },
          orderBy: { nameEn: 'asc' },
        })
        .catch(() => []),
      prisma.deliveryZone.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }).catch(() => []),
    ]);
    const supportedAreas = supportedAreasService.getSupportedAreasList();
    return {
      countries,
      governorates,
      cities,
      deliveryZones,
      supportedAreas,
    };
  }

  /**
   * Update Global Emergency Mode WITHOUT automatically disabling unselected modules.
   * Requires Super Admin + mandatory reason + confirmCritical for emergency activation.
   */
  public async updateEmergencyMode(
    input: {
      mode: EmergencyOperationMode;
      affectedModules: EmergencyModuleKey[];
      fullScreenNotice?: boolean;
      bannerEnabled?: boolean;
      titleAr?: string;
      titleEn?: string;
      messageAr?: string;
      messageEn?: string;
      expectedRestorationAt?: string | null;
      supportContactLabelAr?: string;
      supportContactLabelEn?: string;
      supportUrl?: string;
      supportPhone?: string;
      reason: string;
      confirmCritical?: boolean;
      expectedVersion?: number;
      restoreSelectedModulesOnNormal?: boolean;
    },
    actor: AdminActorContext,
    req?: Request
  ) {
    await this.ensureInitialized();
    const cleanReason = this.requireMandatoryReason(input.reason);
    const validModes: EmergencyOperationMode[] = ['NORMAL', 'PARTIAL_EMERGENCY', 'FULL_SUSPENSION'];
    if (!validModes.includes(input.mode)) {
      throw new AppError('وضع الطوارئ غير صالح.', 400, 'INVALID_EMERGENCY_MODE');
    }

    const selectedModules = Array.from(new Set((input.affectedModules || []).filter(isValidEmergencyModuleKey)));

    if (input.mode === 'FULL_SUSPENSION' || (input.mode === 'PARTIAL_EMERGENCY' && selectedModules.some((k) => CRITICAL_EMERGENCY_MODULES.has(k)))) {
      this.requireCriticalConfirmation(
        input.confirmCritical,
        input.mode === 'FULL_SUSPENSION' ? 'تفعيل التعليق الشامل للمنصة' : 'تفعيل وضع الطوارئ لوحدات حرجة'
      );
    }

    if (input.mode !== 'NORMAL' && selectedModules.length === 0) {
      throw new AppError(
        'يجب اختيار وحدة واحدة على الأقل عند تفعيل وضع الطوارئ؛ لا يتم تعطيل جميع الوحدات تلقائياً.',
        400,
        'MODULES_SELECTION_REQUIRED'
      );
    }

    const current = await prisma.emergencyGlobalConfig.findUnique({ where: { id: 'global' } });
    if (!current) {
      throw new AppError('إعدادات الطوارئ غير مهيأة.', 500);
    }

    if (input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
      throw new AppError(
        'تم تعديل إعدادات الطوارئ من قبل مشرف آخر بالتزامن. يرجى تحديث الصفحة والمحاولة مجدداً.',
        409,
        'CONFLICT_CONCURRENT_MODIFICATION'
      );
    }

    const nextConfigVersion = current.configVersion + 1;
    const expectedRestorationDate =
      input.expectedRestorationAt !== undefined
        ? (input.expectedRestorationAt ? new Date(input.expectedRestorationAt) : null)
        : current.expectedRestorationAt;

    const result = await prisma.$transaction(async (tx) => {
      const claim = await tx.emergencyGlobalConfig.updateMany({
        where: { id: 'global', version: current.version },
        data: {
          mode: input.mode,
          affectedModules: JSON.stringify(input.mode === 'NORMAL' ? [] : selectedModules),
          fullScreenNotice:
            input.fullScreenNotice !== undefined ? input.fullScreenNotice : current.fullScreenNotice,
          bannerEnabled:
            input.bannerEnabled !== undefined ? input.bannerEnabled : current.bannerEnabled,
          titleAr: input.titleAr !== undefined ? input.titleAr : current.titleAr,
          titleEn: input.titleEn !== undefined ? input.titleEn : current.titleEn,
          messageAr: input.messageAr !== undefined ? input.messageAr : current.messageAr,
          messageEn: input.messageEn !== undefined ? input.messageEn : current.messageEn,
          reason: cleanReason,
          expectedRestorationAt: expectedRestorationDate,
          supportContactLabelAr:
            input.supportContactLabelAr !== undefined ? input.supportContactLabelAr : current.supportContactLabelAr,
          supportContactLabelEn:
            input.supportContactLabelEn !== undefined ? input.supportContactLabelEn : current.supportContactLabelEn,
          supportUrl: input.supportUrl !== undefined ? input.supportUrl : current.supportUrl,
          supportPhone: input.supportPhone !== undefined ? input.supportPhone : current.supportPhone,
          configVersion: nextConfigVersion,
          version: current.version + 1,
          updatedBy: actor.email || actor.id,
        },
      });

      if (claim.count !== 1) {
        throw new AppError(
          'تعارض في التحديث المتزامن لإعدادات الطوارئ. يرجى إعادة التحميل.',
          409,
          'CONFLICT_CONCURRENT_MODIFICATION'
        );
      }

      if (input.mode === 'NORMAL' && input.restoreSelectedModulesOnNormal === true) {
        const prevAffected = this.parseAffectedModules(current.affectedModules);
        const targets = selectedModules.length > 0 ? selectedModules : prevAffected;
        if (targets.length > 0) {
          await tx.emergencyModuleConfig.updateMany({
            where: { moduleKey: { in: targets } },
            data: {
              status: 'ENABLED',
              scheduledRestoreAt: null,
              scheduledSuspendAt: null,
              reason: cleanReason,
              updatedBy: actor.email || actor.id,
              version: { increment: 1 },
            },
          });
        }
      }

      return tx.emergencyGlobalConfig.findUnique({ where: { id: 'global' } });
    });

    await this.writeAuditRecord({
      actor,
      action: 'EMERGENCY_MODE_CHANGED',
      targetType: 'GLOBAL',
      targetKey: 'global',
      previousState: {
        mode: current.mode,
        affectedModules: this.parseAffectedModules(current.affectedModules),
        fullScreenNotice: current.fullScreenNotice,
        version: current.version,
      },
      newState: {
        mode: result?.mode,
        affectedModules: this.parseAffectedModules(result?.affectedModules),
        fullScreenNotice: result?.fullScreenNotice,
        version: result?.version,
      },
      reason: cleanReason,
      configVersion: nextConfigVersion,
      req,
    });

    await this.syncRemoteConfigAndBroadcast('EMERGENCY_MODE_CHANGED', 'global');
    return result;
  }

  /**
   * Update an individual marketplace module state, messages, display mode, and restoration expectation.
   */
  public async updateModuleControl(
    moduleKeyRaw: string,
    input: {
      status: EmergencyModuleStatus;
      displayMode?: EmergencyDisplayMode;
      fullScreenNotice?: boolean;
      bannerEnabled?: boolean;
      messageAr?: string;
      messageEn?: string;
      expectedRestorationAt?: string | null;
      scheduledRestoreAt?: string | null;
      scheduledSuspendAt?: string | null;
      autoRestore?: boolean;
      allowSupportContact?: boolean;
      supportLabelAr?: string;
      supportLabelEn?: string;
      reason: string;
      confirmCritical?: boolean;
      expectedVersion?: number;
    },
    actor: AdminActorContext,
    req?: Request
  ) {
    await this.ensureInitialized();
    if (!isValidEmergencyModuleKey(moduleKeyRaw)) {
      throw new AppError(`وحدة غير صالحة: ${moduleKeyRaw}`, 400, 'INVALID_MODULE_KEY');
    }
    const moduleKey = moduleKeyRaw;
    const cleanReason = this.requireMandatoryReason(input.reason);
    const validStatuses: EmergencyModuleStatus[] = [
      'ENABLED',
      'TEMPORARILY_PAUSED',
      'DISABLED',
      'SCHEDULED_RESTORATION',
    ];
    if (!validStatuses.includes(input.status)) {
      throw new AppError('حالة الوحدة غير صالحة.', 400, 'INVALID_MODULE_STATUS');
    }

    if (
      input.status !== 'ENABLED' &&
      CRITICAL_EMERGENCY_MODULES.has(moduleKey)
    ) {
      this.requireCriticalConfirmation(
        input.confirmCritical,
        `تعليق/تعطيل الوحدة الحرجة [${getEmergencyModuleDefinition(moduleKey).displayNameAr}]`
      );
    }

    if (input.status === 'SCHEDULED_RESTORATION' && !input.scheduledRestoreAt) {
      throw new AppError(
        'يجب تحديد موعد الاستعادة المجدولة (scheduledRestoreAt) عند اختيار حالة الاستعادة المجدولة.',
        400,
        'SCHEDULED_RESTORE_TIME_REQUIRED'
      );
    }

    const existing = await prisma.emergencyModuleConfig.findUnique({ where: { moduleKey } });
    if (!existing) {
      throw new AppError(`إعدادات الوحدة غير موجودة: ${moduleKey}`, 404);
    }

    if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
      throw new AppError(
        'تعارض في التحديث المتزامن: تم تعديل هذه الوحدة من قبل مشرف آخر.',
        409,
        'CONFLICT_CONCURRENT_MODIFICATION'
      );
    }

    const scheduledRestoreDate =
      input.scheduledRestoreAt !== undefined
        ? (input.scheduledRestoreAt ? new Date(input.scheduledRestoreAt) : null)
        : (input.status === 'ENABLED' ? null : existing.scheduledRestoreAt);
    const expectedRestoreDate =
      input.expectedRestorationAt !== undefined
        ? (input.expectedRestorationAt ? new Date(input.expectedRestorationAt) : null)
        : (scheduledRestoreDate || (input.status === 'ENABLED' ? null : existing.expectedRestorationAt));

    const nextDisplayMode: EmergencyDisplayMode =
      input.displayMode || (input.fullScreenNotice ? 'FULL_SCREEN' : existing.displayMode);

    const updated = await prisma.$transaction(async (tx) => {
      const claim = await tx.emergencyModuleConfig.updateMany({
        where: { moduleKey, version: existing.version },
        data: {
          status: input.status,
          displayMode: nextDisplayMode,
          fullScreenNotice:
            input.fullScreenNotice !== undefined
              ? input.fullScreenNotice
              : nextDisplayMode === 'FULL_SCREEN',
          bannerEnabled:
            input.bannerEnabled !== undefined ? input.bannerEnabled : existing.bannerEnabled,
          messageAr: input.messageAr !== undefined ? input.messageAr : existing.messageAr,
          messageEn: input.messageEn !== undefined ? input.messageEn : existing.messageEn,
          reason: cleanReason,
          expectedRestorationAt: expectedRestoreDate,
          scheduledRestoreAt: scheduledRestoreDate,
          scheduledSuspendAt:
            input.scheduledSuspendAt !== undefined
              ? (input.scheduledSuspendAt ? new Date(input.scheduledSuspendAt) : null)
              : existing.scheduledSuspendAt,
          autoRestore: input.autoRestore !== undefined ? input.autoRestore : existing.autoRestore,
          allowSupportContact:
            input.allowSupportContact !== undefined
              ? input.allowSupportContact
              : existing.allowSupportContact,
          supportLabelAr:
            input.supportLabelAr !== undefined ? input.supportLabelAr : existing.supportLabelAr,
          supportLabelEn:
            input.supportLabelEn !== undefined ? input.supportLabelEn : existing.supportLabelEn,
          version: existing.version + 1,
          updatedBy: actor.email || actor.id,
        },
      });

      if (claim.count !== 1) {
        throw new AppError(
          'تعارض في التحديث المتزامن للوحدة. يرجى تحديث الحالة والمحاولة مجدداً.',
          409,
          'CONFLICT_CONCURRENT_MODIFICATION'
        );
      }

      // If scheduling restoration, register pending schedule row if autoRestore is true
      if (input.status === 'SCHEDULED_RESTORATION' && scheduledRestoreDate && (input.autoRestore !== false)) {
        await tx.emergencySchedule.updateMany({
          where: {
            targetType: 'MODULE',
            targetKey: moduleKey,
            action: 'RESTORE',
            status: 'PENDING',
          },
          data: { status: 'CANCELLED', skipReason: 'Superseded by newer scheduled restoration' },
        });
        await tx.emergencySchedule.create({
          data: {
            targetType: 'MODULE',
            targetKey: moduleKey,
            action: 'RESTORE',
            targetStatus: 'ENABLED',
            executeAt: scheduledRestoreDate,
            status: 'PENDING',
            reason: cleanReason,
            expectedRestorationAt: scheduledRestoreDate,
            createdBy: actor.email || actor.id,
          },
        });
      }

      // If manually restored to ENABLED, cancel pending module restore schedules and remove from global affectedModules
      if (input.status === 'ENABLED') {
        await tx.emergencySchedule.updateMany({
          where: {
            targetType: 'MODULE',
            targetKey: moduleKey,
            action: 'RESTORE',
            status: 'PENDING',
          },
          data: { status: 'CANCELLED', skipReason: 'Manually restored by administrator' },
        });

        const globalCfg = await tx.emergencyGlobalConfig.findUnique({ where: { id: 'global' } });
        if (globalCfg) {
          const affected = this.parseAffectedModules(globalCfg.affectedModules);
          if (affected.includes(moduleKey)) {
            const remaining = affected.filter((k) => k !== moduleKey);
            await tx.emergencyGlobalConfig.update({
              where: { id: 'global' },
              data: {
                affectedModules: JSON.stringify(remaining),
                configVersion: { increment: 1 },
                version: { increment: 1 },
                updatedBy: actor.email || actor.id,
              },
            });
          }
        }
      }

      await tx.emergencyGlobalConfig.updateMany({
        where: { id: 'global' },
        data: { configVersion: { increment: 1 } },
      });

      return tx.emergencyModuleConfig.findUnique({ where: { moduleKey } });
    });

    const globalCfgAfter = await prisma.emergencyGlobalConfig.findUnique({ where: { id: 'global' } });

    await this.writeAuditRecord({
      actor,
      action: input.status === 'ENABLED' ? 'MODULE_RESTORED' : 'MODULE_STATE_CHANGED',
      targetType: 'MODULE',
      targetKey: moduleKey,
      previousState: {
        status: existing.status,
        displayMode: existing.displayMode,
        messageAr: existing.messageAr,
        messageEn: existing.messageEn,
        expectedRestorationAt: existing.expectedRestorationAt,
        version: existing.version,
      },
      newState: {
        status: updated?.status,
        displayMode: updated?.displayMode,
        messageAr: updated?.messageAr,
        messageEn: updated?.messageEn,
        expectedRestorationAt: updated?.expectedRestorationAt,
        version: updated?.version,
      },
      reason: cleanReason,
      configVersion: Number(globalCfgAfter?.configVersion || 1),
      req,
    });

    await this.syncRemoteConfigAndBroadcast('MODULE_STATE_CHANGED', moduleKey);
    return updated;
  }

  /**
   * Create a regional restriction by Country, Governorate, City, or Delivery Area.
   */
  public async createRegionalRestriction(
    input: {
      moduleKey?: string | null;
      scopeType: EmergencyRegionalScope;
      countryId?: string | null;
      governorateId?: string | null;
      cityId?: string | null;
      deliveryAreaId?: string | null;
      regionNameAr?: string | null;
      regionNameEn?: string | null;
      status?: EmergencyModuleStatus;
      displayMode?: EmergencyDisplayMode;
      messageAr?: string;
      messageEn?: string;
      reason: string;
      startsAt?: string | null;
      expectedRestorationAt?: string | null;
      scheduledRestoreAt?: string | null;
      autoRestore?: boolean;
      confirmCritical?: boolean;
    },
    actor: AdminActorContext,
    req?: Request
  ) {
    await this.ensureInitialized();
    const cleanReason = this.requireMandatoryReason(input.reason);
    const validScopes: EmergencyRegionalScope[] = ['COUNTRY', 'GOVERNORATE', 'CITY', 'DELIVERY_AREA'];
    if (!validScopes.includes(input.scopeType)) {
      throw new AppError('نطاق التقييد الجغرافي غير صالح.', 400, 'INVALID_REGIONAL_SCOPE');
    }

    if (input.moduleKey && input.moduleKey !== 'ALL' && !isValidEmergencyModuleKey(input.moduleKey)) {
      throw new AppError(`وحدة غير صالحة للتقييد الجغرافي: ${input.moduleKey}`, 400, 'INVALID_MODULE_KEY');
    }

    if (!input.countryId && !input.governorateId && !input.cityId && !input.deliveryAreaId) {
      throw new AppError('يجب تحديد المنطقة الجغرافية المستهدفة للتقييد.', 400, 'REGION_TARGET_REQUIRED');
    }

    if (
      !input.moduleKey ||
      input.moduleKey === 'ALL' ||
      CRITICAL_EMERGENCY_MODULES.has(input.moduleKey as EmergencyModuleKey)
    ) {
      this.requireCriticalConfirmation(input.confirmCritical, 'تفعيل تقييد إقليمي لوحدة حرجة');
    }

    // Resolve authoritative region display names from DB/supported areas when omitted
    let regionNameAr = input.regionNameAr || null;
    let regionNameEn = input.regionNameEn || null;
    if (!regionNameAr || !regionNameEn) {
      if (input.cityId) {
        const city = await prisma.city.findUnique({ where: { id: input.cityId } }).catch(() => null);
        if (city) {
          regionNameAr = regionNameAr || city.nameAr;
          regionNameEn = regionNameEn || city.nameEn;
        }
      } else if (input.governorateId) {
        const gov = await prisma.governorate.findUnique({ where: { id: input.governorateId } }).catch(() => null);
        if (gov) {
          regionNameAr = regionNameAr || gov.nameAr;
          regionNameEn = regionNameEn || gov.nameEn;
        }
      } else if (input.countryId) {
        const country = await prisma.country.findUnique({ where: { id: input.countryId } }).catch(() => null);
        if (country) {
          regionNameAr = regionNameAr || country.nameAr;
          regionNameEn = regionNameEn || country.nameEn;
        }
      } else if (input.deliveryAreaId) {
        const area = supportedAreasService.getSupportedAreasList().find((a) => a.canonicalId === input.deliveryAreaId);
        if (area) {
          regionNameAr = regionNameAr || area.nameAr;
          regionNameEn = regionNameEn || area.nameEn;
        } else {
          const zone = await prisma.deliveryZone.findUnique({ where: { id: input.deliveryAreaId } }).catch(() => null);
          if (zone) {
            regionNameAr = regionNameAr || zone.name;
            regionNameEn = regionNameEn || zone.name;
          }
        }
      }
    }

    const scheduledRestoreDate = input.scheduledRestoreAt ? new Date(input.scheduledRestoreAt) : null;
    const expectedRestoreDate = input.expectedRestorationAt
      ? new Date(input.expectedRestorationAt)
      : scheduledRestoreDate;

    const created = await prisma.$transaction(async (tx) => {
      const rule = await tx.emergencyRegionalRestriction.create({
        data: {
          moduleKey: input.moduleKey && input.moduleKey !== 'ALL' ? input.moduleKey : null,
          scopeType: input.scopeType,
          countryId: input.countryId || null,
          governorateId: input.governorateId || null,
          cityId: input.cityId || null,
          deliveryAreaId: input.deliveryAreaId || null,
          regionNameAr,
          regionNameEn,
          status: input.status || 'TEMPORARILY_PAUSED',
          displayMode: input.displayMode || 'BANNER',
          messageAr: input.messageAr || null,
          messageEn: input.messageEn || null,
          reason: cleanReason,
          startsAt: input.startsAt ? new Date(input.startsAt) : null,
          expectedRestorationAt: expectedRestoreDate,
          scheduledRestoreAt: scheduledRestoreDate,
          autoRestore: input.autoRestore !== false,
          isActive: true,
          createdBy: actor.email || actor.id,
          updatedBy: actor.email || actor.id,
        },
      });

      if (scheduledRestoreDate && input.autoRestore !== false) {
        await tx.emergencySchedule.create({
          data: {
            targetType: 'REGIONAL',
            targetKey: rule.id,
            action: 'RESTORE',
            targetStatus: 'ENABLED',
            executeAt: scheduledRestoreDate,
            status: 'PENDING',
            reason: cleanReason,
            expectedRestorationAt: scheduledRestoreDate,
            createdBy: actor.email || actor.id,
          },
        });
      }

      await tx.emergencyGlobalConfig.updateMany({
        where: { id: 'global' },
        data: { configVersion: { increment: 1 } },
      });

      return rule;
    });

    const globalCfg = await prisma.emergencyGlobalConfig.findUnique({ where: { id: 'global' } });

    await this.writeAuditRecord({
      actor,
      action: 'REGIONAL_RESTRICTION_CREATED',
      targetType: 'REGIONAL',
      targetKey: created.id,
      previousState: null,
      newState: created,
      reason: cleanReason,
      configVersion: Number(globalCfg?.configVersion || 1),
      req,
    });

    await this.syncRemoteConfigAndBroadcast('REGIONAL_RESTRICTION_CREATED', created.id);
    return created;
  }

  public async restoreRegionalRestriction(
    id: string,
    reason: string,
    actor: AdminActorContext,
    req?: Request
  ) {
    await this.ensureInitialized();
    const cleanReason = this.requireMandatoryReason(reason);

    const existing = await prisma.emergencyRegionalRestriction.findUnique({ where: { id } });
    if (!existing) {
      throw new AppError('التقييد الجغرافي غير موجود.', 404);
    }

    const updated = await prisma.$transaction(async (tx) => {
      const claim = await tx.emergencyRegionalRestriction.updateMany({
        where: { id, version: existing.version },
        data: {
          isActive: false,
          status: 'ENABLED',
          updatedBy: actor.email || actor.id,
          version: existing.version + 1,
        },
      });
      if (claim.count !== 1) {
        throw new AppError('تعارض في التحديث المتزامن للتقييد الجغرافي.', 409, 'CONFLICT_CONCURRENT_MODIFICATION');
      }

      await tx.emergencySchedule.updateMany({
        where: { targetType: 'REGIONAL', targetKey: id, status: 'PENDING' },
        data: { status: 'CANCELLED', skipReason: 'Manually restored by administrator' },
      });

      await tx.emergencyGlobalConfig.updateMany({
        where: { id: 'global' },
        data: { configVersion: { increment: 1 } },
      });

      return tx.emergencyRegionalRestriction.findUnique({ where: { id } });
    });

    const globalCfg = await prisma.emergencyGlobalConfig.findUnique({ where: { id: 'global' } });

    await this.writeAuditRecord({
      actor,
      action: 'REGIONAL_RESTRICTION_RESTORED',
      targetType: 'REGIONAL',
      targetKey: id,
      previousState: existing,
      newState: updated,
      reason: cleanReason,
      configVersion: Number(globalCfg?.configVersion || 1),
      req,
    });

    await this.syncRemoteConfigAndBroadcast('REGIONAL_RESTRICTION_RESTORED', id);
    return updated;
  }

  public async createSchedule(
    input: {
      targetType: 'GLOBAL' | 'MODULE' | 'REGIONAL';
      targetKey: string;
      action: EmergencyScheduleAction;
      targetStatus?: EmergencyModuleStatus;
      targetMode?: EmergencyOperationMode;
      executeAt: string;
      reason: string;
      messageAr?: string;
      messageEn?: string;
      expectedRestorationAt?: string | null;
      confirmCritical?: boolean;
    },
    actor: AdminActorContext,
    req?: Request
  ) {
    await this.ensureInitialized();
    const cleanReason = this.requireMandatoryReason(input.reason);
    const executeDate = new Date(input.executeAt);
    if (Number.isNaN(executeDate.getTime())) {
      throw new AppError('تاريخ ووقت التنفيذ المجدول غير صالح.', 400, 'INVALID_SCHEDULE_TIME');
    }

    if (input.targetType === 'MODULE' && !isValidEmergencyModuleKey(input.targetKey)) {
      throw new AppError(`وحدة غير صالحة للجدولة: ${input.targetKey}`, 400, 'INVALID_MODULE_KEY');
    }

    if (
      input.action === 'SUSPEND' &&
      (input.targetType === 'GLOBAL' || CRITICAL_EMERGENCY_MODULES.has(input.targetKey as EmergencyModuleKey))
    ) {
      this.requireCriticalConfirmation(input.confirmCritical, 'جدولة تعليق طوارئ لعملية حرجة');
    }

    const schedule = await prisma.emergencySchedule.create({
      data: {
        targetType: input.targetType,
        targetKey: input.targetKey,
        action: input.action,
        targetStatus:
          input.targetStatus || (input.action === 'RESTORE' ? 'ENABLED' : 'TEMPORARILY_PAUSED'),
        targetMode: input.targetMode || null,
        executeAt: executeDate,
        status: 'PENDING',
        reason: cleanReason,
        messageAr: input.messageAr || null,
        messageEn: input.messageEn || null,
        expectedRestorationAt: input.expectedRestorationAt ? new Date(input.expectedRestorationAt) : null,
        createdBy: actor.email || actor.id,
      },
    });

    if (input.targetType === 'MODULE') {
      await prisma.emergencyModuleConfig.updateMany({
        where: { moduleKey: input.targetKey },
        data:
          input.action === 'SUSPEND'
            ? { scheduledSuspendAt: executeDate }
            : { scheduledRestoreAt: executeDate },
      });
    }

    const globalCfg = await prisma.emergencyGlobalConfig.findUnique({ where: { id: 'global' } });

    await this.writeAuditRecord({
      actor,
      action: 'SCHEDULE_CREATED',
      targetType: 'SCHEDULE',
      targetKey: schedule.id,
      previousState: null,
      newState: schedule,
      reason: cleanReason,
      configVersion: Number(globalCfg?.configVersion || 1),
      req,
    });

    await this.syncRemoteConfigAndBroadcast('SCHEDULE_CREATED', schedule.id);
    return schedule;
  }

  public async cancelSchedule(
    scheduleId: string,
    reason: string,
    actor: AdminActorContext,
    req?: Request
  ) {
    await this.ensureInitialized();
    const cleanReason = this.requireMandatoryReason(reason);

    const existing = await prisma.emergencySchedule.findUnique({ where: { id: scheduleId } });
    if (!existing) throw new AppError('الجدولة المطلوبة غير موجودة.', 404);
    if (existing.status !== 'PENDING') {
      throw new AppError('لا يمكن إلغاء جدولة تم تنفيذها أو إلغاؤها مسبقاً.', 400);
    }

    const updated = await prisma.emergencySchedule.update({
      where: { id: scheduleId },
      data: { status: 'CANCELLED', skipReason: cleanReason },
    });

    const globalCfg = await prisma.emergencyGlobalConfig.findUnique({ where: { id: 'global' } });

    await this.writeAuditRecord({
      actor,
      action: 'SCHEDULE_CANCELLED',
      targetType: 'SCHEDULE',
      targetKey: scheduleId,
      previousState: existing,
      newState: updated,
      reason: cleanReason,
      configVersion: Number(globalCfg?.configVersion || 1),
      req,
    });

    await this.syncRemoteConfigAndBroadcast('SCHEDULE_CANCELLED', scheduleId);
    return updated;
  }

  /**
   * Reconciles due scheduled suspensions and automatic restorations.
   * CRITICAL SAFETY INVARIANT:
   * Automatic restoration NEVER overrides another active emergency restriction!
   */
  public async reconcileSchedules(now: Date = new Date()): Promise<{
    executedCount: number;
    skippedCount: number;
    actions: Array<{ id: string; status: string; targetType: string; targetKey: string }>;
  }> {
    await this.ensureInitialized();
    if (this.dbTablesMissing) {
      return { executedCount: 0, skippedCount: 0, actions: [] };
    }

    const dueSchedules = await prisma.emergencySchedule.findMany({
      where: {
        status: 'PENDING',
        executeAt: { lte: now },
      },
      orderBy: { executeAt: 'asc' },
      take: 50,
    });

    if (dueSchedules.length === 0) {
      return { executedCount: 0, skippedCount: 0, actions: [] };
    }

    let executedCount = 0;
    let skippedCount = 0;
    const actions: Array<{ id: string; status: string; targetType: string; targetKey: string }> = [];

    for (const sched of dueSchedules) {
      const systemActor: AdminActorContext = {
        id: 'SYSTEM_SCHEDULER',
        email: 'scheduler@souqnaa.system',
        role: 'SYSTEM',
      };

      try {
        if (sched.action === 'SUSPEND') {
          if (sched.targetType === 'MODULE' && isValidEmergencyModuleKey(sched.targetKey)) {
            const mod = await prisma.emergencyModuleConfig.findUnique({
              where: { moduleKey: sched.targetKey },
            });
            if (mod) {
              await prisma.emergencyModuleConfig.update({
                where: { moduleKey: sched.targetKey },
                data: {
                  status: sched.targetStatus || 'TEMPORARILY_PAUSED',
                  ...(sched.messageAr ? { messageAr: sched.messageAr } : {}),
                  ...(sched.messageEn ? { messageEn: sched.messageEn } : {}),
                  ...(sched.expectedRestorationAt ? { expectedRestorationAt: sched.expectedRestorationAt } : {}),
                  scheduledSuspendAt: null,
                  reason: sched.reason,
                  updatedBy: 'SYSTEM_SCHEDULER',
                  version: { increment: 1 },
                },
              });
              await this.writeAuditRecord({
                actor: systemActor,
                action: 'AUTO_SUSPEND_EXECUTED',
                targetType: 'MODULE',
                targetKey: sched.targetKey,
                previousState: { status: mod.status },
                newState: { status: sched.targetStatus || 'TEMPORARILY_PAUSED' },
                reason: sched.reason,
                configVersion: mod.version + 1,
              });
            }
          } else if (sched.targetType === 'GLOBAL' && sched.targetMode) {
            const globalCfg = await prisma.emergencyGlobalConfig.findUnique({ where: { id: 'global' } });
            if (globalCfg) {
              await prisma.emergencyGlobalConfig.update({
                where: { id: 'global' },
                data: {
                  mode: sched.targetMode,
                  reason: sched.reason,
                  updatedBy: 'SYSTEM_SCHEDULER',
                  configVersion: { increment: 1 },
                  version: { increment: 1 },
                },
              });
            }
          }

          await prisma.emergencySchedule.update({
            where: { id: sched.id },
            data: { status: 'EXECUTED', executedAt: now },
          });
          executedCount++;
          actions.push({ id: sched.id, status: 'EXECUTED', targetType: sched.targetType, targetKey: sched.targetKey });
        } else if (sched.action === 'RESTORE') {
          const globalCfg = await prisma.emergencyGlobalConfig.findUnique({ where: { id: 'global' } });
          const affectedGlobal = this.parseAffectedModules(globalCfg?.affectedModules);

          if (sched.targetType === 'MODULE' && isValidEmergencyModuleKey(sched.targetKey)) {
            const mod = await prisma.emergencyModuleConfig.findUnique({
              where: { moduleKey: sched.targetKey },
            });

            // Check if another active emergency restriction overrides automatic restoration
            const isOverriddenByGlobalMode =
              globalCfg &&
              globalCfg.mode !== 'NORMAL' &&
              affectedGlobal.includes(sched.targetKey);

            const hasActiveManualDisable =
              mod &&
              (mod.status === 'DISABLED' || (mod.status === 'TEMPORARILY_PAUSED' && !mod.autoRestore));

            const hasActiveRegionalOverride = await prisma.emergencyRegionalRestriction.findFirst({
              where: {
                isActive: true,
                OR: [{ moduleKey: sched.targetKey }, { moduleKey: null }],
              },
            });

            if (isOverriddenByGlobalMode || hasActiveManualDisable) {
              const skipReason = isOverriddenByGlobalMode
                ? `Auto-restoration skipped: module ${sched.targetKey} is still held by active global mode ${globalCfg?.mode}.`
                : `Auto-restoration skipped: module ${sched.targetKey} has an active manual emergency restriction (${mod?.status}).`;

              await prisma.emergencySchedule.update({
                where: { id: sched.id },
                data: { status: 'SKIPPED', executedAt: now, skipReason },
              });
              await this.writeAuditRecord({
                actor: systemActor,
                action: 'AUTO_RESTORE_SKIPPED',
                targetType: 'MODULE',
                targetKey: sched.targetKey,
                previousState: { status: mod?.status, globalMode: globalCfg?.mode },
                newState: { status: mod?.status, skipped: true },
                reason: skipReason,
                configVersion: Number(globalCfg?.configVersion || 1),
              });
              skippedCount++;
              actions.push({ id: sched.id, status: 'SKIPPED', targetType: sched.targetType, targetKey: sched.targetKey });
              continue;
            }

            if (mod) {
              await prisma.emergencyModuleConfig.update({
                where: { moduleKey: sched.targetKey },
                data: {
                  status: 'ENABLED',
                  scheduledRestoreAt: null,
                  expectedRestorationAt: null,
                  updatedBy: 'SYSTEM_SCHEDULER',
                  version: { increment: 1 },
                },
              });
              await this.writeAuditRecord({
                actor: systemActor,
                action: 'AUTO_RESTORE_EXECUTED',
                targetType: 'MODULE',
                targetKey: sched.targetKey,
                previousState: { status: mod.status },
                newState: {
                  status: 'ENABLED',
                  regionalRestrictionsPreserved: Boolean(hasActiveRegionalOverride),
                },
                reason: sched.reason,
                configVersion: Number(globalCfg?.configVersion || 1) + 1,
              });
            }

            await prisma.emergencySchedule.update({
              where: { id: sched.id },
              data: { status: 'EXECUTED', executedAt: now },
            });
            executedCount++;
            actions.push({ id: sched.id, status: 'EXECUTED', targetType: sched.targetType, targetKey: sched.targetKey });
          } else if (sched.targetType === 'REGIONAL') {
            const rule = await prisma.emergencyRegionalRestriction.findUnique({
              where: { id: sched.targetKey },
            });

            if (rule) {
              const parentModule = rule.moduleKey as EmergencyModuleKey | null;
              const parentModConfig =
                parentModule && isValidEmergencyModuleKey(parentModule)
                  ? await prisma.emergencyModuleConfig.findUnique({ where: { moduleKey: parentModule } })
                  : null;

              const isBlockedByParentOrGlobal =
                (globalCfg &&
                  globalCfg.mode !== 'NORMAL' &&
                  (!parentModule || affectedGlobal.includes(parentModule))) ||
                (parentModConfig && parentModConfig.status !== 'ENABLED');

              // Check broader active regional restriction (e.g., COUNTRY > GOVERNORATE > CITY > DELIVERY_AREA)
              const broaderOrSibling = await prisma.emergencyRegionalRestriction.findFirst({
                where: {
                  id: { not: rule.id },
                  isActive: true,
                  OR: [
                    ...(rule.countryId ? [{ scopeType: 'COUNTRY' as const, countryId: rule.countryId }] : []),
                    ...(rule.governorateId ? [{ scopeType: 'GOVERNORATE' as const, governorateId: rule.governorateId }] : []),
                    ...(rule.cityId ? [{ scopeType: 'CITY' as const, cityId: rule.cityId }] : []),
                  ],
                },
              });

              if (isBlockedByParentOrGlobal || broaderOrSibling) {
                const skipReason = isBlockedByParentOrGlobal
                  ? 'Auto-restoration skipped: broader global or module emergency restriction remains active.'
                  : `Auto-restoration skipped: overlapping regional restriction (${broaderOrSibling?.id}) remains active.`;

                await prisma.emergencySchedule.update({
                  where: { id: sched.id },
                  data: { status: 'SKIPPED', executedAt: now, skipReason },
                });
                await this.writeAuditRecord({
                  actor: systemActor,
                  action: 'AUTO_RESTORE_SKIPPED',
                  targetType: 'REGIONAL',
                  targetKey: rule.id,
                  previousState: { isActive: rule.isActive, status: rule.status },
                  newState: { isActive: rule.isActive, skipped: true },
                  reason: skipReason,
                  configVersion: Number(globalCfg?.configVersion || 1),
                });
                skippedCount++;
                actions.push({ id: sched.id, status: 'SKIPPED', targetType: sched.targetType, targetKey: sched.targetKey });
                continue;
              }

              await prisma.emergencyRegionalRestriction.update({
                where: { id: rule.id },
                data: {
                  isActive: false,
                  status: 'ENABLED',
                  updatedBy: 'SYSTEM_SCHEDULER',
                  version: { increment: 1 },
                },
              });
              await this.writeAuditRecord({
                actor: systemActor,
                action: 'AUTO_RESTORE_EXECUTED',
                targetType: 'REGIONAL',
                targetKey: rule.id,
                previousState: { isActive: true, status: rule.status },
                newState: { isActive: false, status: 'ENABLED' },
                reason: sched.reason,
                configVersion: Number(globalCfg?.configVersion || 1) + 1,
              });
            }

            await prisma.emergencySchedule.update({
              where: { id: sched.id },
              data: { status: 'EXECUTED', executedAt: now },
            });
            executedCount++;
            actions.push({ id: sched.id, status: 'EXECUTED', targetType: sched.targetType, targetKey: sched.targetKey });
          }
        }
      } catch (err: any) {
        console.warn(`[EmergencyOperationsService] Schedule ${sched.id} reconciliation warning:`, err?.message);
      }
    }

    if (executedCount > 0 || skippedCount > 0) {
      await prisma.emergencyGlobalConfig
        .updateMany({
          where: { id: 'global' },
          data: { configVersion: { increment: 1 } },
        })
        .catch(() => {});
      await this.syncRemoteConfigAndBroadcast('SCHEDULER_RECONCILED', 'schedules');
    }

    return { executedCount, skippedCount, actions };
  }

  public async getAuditLogs(params: {
    page?: number;
    limit?: number;
    targetType?: string;
    targetKey?: string;
    action?: string;
  }) {
    await this.ensureInitialized();
    if (this.dbTablesMissing) {
      return { logs: [], total: 0, page: 1, limit: 50 };
    }
    const page = Math.max(1, params.page || 1);
    const limit = Math.max(1, Math.min(100, params.limit || 50));
    const skip = (page - 1) * limit;

    const where: any = {};
    if (params.targetType) where.targetType = params.targetType;
    if (params.targetKey) where.targetKey = params.targetKey;
    if (params.action) where.action = { contains: params.action };

    const [total, logs] = await Promise.all([
      prisma.emergencyAuditLog.count({ where }),
      prisma.emergencyAuditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
    ]);

    return { logs, total, page, limit };
  }
}

export const emergencyOperationsService = EmergencyOperationsService.getInstance();

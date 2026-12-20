import { prisma } from '../../../database/prisma';
import { redis } from '../../../database/redis';
import {
  NotificationCategory,
  NotificationChannel,
  DomainNotificationEvent,
  AdminNotificationPreferences,
  normalizePriority,
  AppType,
} from '../notification.types';

export interface UserPreferencesMap {
  [category: string]: {
    pushEnabled: boolean;
    emailEnabled: boolean;
    smsEnabled: boolean;
    inAppEnabled: boolean;
    quietHoursEnabled: boolean;
    quietHoursStart?: string;
    quietHoursEnd?: string;
    timezone?: string;
  };
}

export class NotificationPreferenceService {
  private static instance: NotificationPreferenceService;

  static get(): NotificationPreferenceService {
    if (!NotificationPreferenceService.instance) {
      NotificationPreferenceService.instance = new NotificationPreferenceService();
    }
    return NotificationPreferenceService.instance;
  }

  /**
   * Non-modifiable categories where policy forbids user from opting out.
   */
  private mandatoryCategories: Set<string> = new Set([
    NotificationCategory.SECURITY,
    NotificationCategory.SYSTEM,
  ]);

  private static readonly VALID_CATEGORIES = new Set<string>(
    Object.values(NotificationCategory)
  );

  private static readonly HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

  public static isValidCategory(category: string): category is NotificationCategory {
    return NotificationPreferenceService.VALID_CATEGORIES.has(category);
  }

  public static normalizeCategory(raw: unknown): NotificationCategory | null {
    if (typeof raw !== 'string') return null;
    const upper = raw.trim().toUpperCase();
    if (!NotificationPreferenceService.VALID_CATEGORIES.has(upper)) {
      return null;
    }
    return upper as NotificationCategory;
  }

  public static isValidTimeHHmm(value: unknown): value is string {
    return typeof value === 'string' && NotificationPreferenceService.HHMM_REGEX.test(value.trim());
  }

  private getAllowedCategoriesForRole(userRole: string): NotificationCategory[] {
    return Object.values(NotificationCategory).filter((cat) => {
      if (userRole === 'CUSTOMER' && (cat === NotificationCategory.ADMIN || cat === NotificationCategory.SELLER)) {
        return false;
      }
      if (userRole === 'SELLER' && cat === NotificationCategory.ADMIN) {
        return false;
      }
      return true;
    });
  }

  public getDefaultCategoryPreference(cat: NotificationCategory) {
    const isMarketing =
      cat === NotificationCategory.PROMOTION ||
      cat === NotificationCategory.FLASH_SALE ||
      cat === NotificationCategory.MEGA_CAMPAIGN ||
      cat === NotificationCategory.CART_ABANDONMENT ||
      cat === NotificationCategory.CHAT;

    return {
      pushEnabled: true,
      emailEnabled: !isMarketing,
      smsEnabled: false,
      inAppEnabled: true,
      quietHoursEnabled: isMarketing,
      quietHoursStart: '22:00',
      quietHoursEnd: '08:00',
      timezone: 'Asia/Riyadh',
    };
  }

  /**
   * Get all preferences for a user, filling in defaults for any missing category.
   */
  async getUserPreferences(userId: string): Promise<UserPreferencesMap> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    const userRole = user?.role || 'CUSTOMER';
    const allowedCategories = new Set<string>(this.getAllowedCategoriesForRole(userRole));

    const records = await prisma.notificationPreference.findMany({
      where: { userId },
    });

    const map: UserPreferencesMap = {};
    for (const r of records) {
      const normalized = r.category.trim().toUpperCase();
      if (!allowedCategories.has(normalized)) {
        continue;
      }

      map[normalized] = {
        pushEnabled: r.pushEnabled,
        emailEnabled: r.emailEnabled,
        smsEnabled: r.smsEnabled,
        inAppEnabled: r.inAppEnabled,
        quietHoursEnabled: r.quietHoursEnabled,
        quietHoursStart: r.quietHoursStart || '22:00',
        quietHoursEnd: r.quietHoursEnd || '08:00',
        timezone: r.timezone || 'Asia/Riyadh',
      };
    }

    // Default for categories not yet saved
    for (const cat of allowedCategories) {
      if (!map[cat]) {
        map[cat] = this.getDefaultCategoryPreference(cat as NotificationCategory);
      }
    }

    return map;
  }

  /**
   * Update preferences for a user for a specific category.
   */
  async updateCategoryPreference(
    userId: string,
    category: NotificationCategory,
    data: {
      pushEnabled?: boolean;
      emailEnabled?: boolean;
      smsEnabled?: boolean;
      inAppEnabled?: boolean;
      quietHoursEnabled?: boolean;
      quietHoursStart?: string;
      quietHoursEnd?: string;
      timezone?: string;
    }
  ) {
    const normalizedCategory = NotificationPreferenceService.normalizeCategory(category);
    if (!normalizedCategory) {
      throw new Error(`Invalid notification category: ${String(category)}`);
    }

    const sanitizedData: {
      pushEnabled?: boolean;
      emailEnabled?: boolean;
      smsEnabled?: boolean;
      inAppEnabled?: boolean;
      quietHoursEnabled?: boolean;
      quietHoursStart?: string;
      quietHoursEnd?: string;
      timezone?: string;
    } = {};

    if (typeof data.pushEnabled === 'boolean') sanitizedData.pushEnabled = data.pushEnabled;
    if (typeof data.emailEnabled === 'boolean') sanitizedData.emailEnabled = data.emailEnabled;
    if (typeof data.smsEnabled === 'boolean') sanitizedData.smsEnabled = data.smsEnabled;
    if (typeof data.inAppEnabled === 'boolean') sanitizedData.inAppEnabled = data.inAppEnabled;
    if (typeof data.quietHoursEnabled === 'boolean') sanitizedData.quietHoursEnabled = data.quietHoursEnabled;
    if (NotificationPreferenceService.isValidTimeHHmm(data.quietHoursStart)) {
      sanitizedData.quietHoursStart = data.quietHoursStart.trim();
    }
    if (NotificationPreferenceService.isValidTimeHHmm(data.quietHoursEnd)) {
      sanitizedData.quietHoursEnd = data.quietHoursEnd.trim();
    }
    if (typeof data.timezone === 'string' && data.timezone.trim().length > 0) {
      sanitizedData.timezone = data.timezone.trim();
    }

    // If mandatory, push & in-app cannot be disabled
    if (this.mandatoryCategories.has(normalizedCategory)) {
      if (sanitizedData.pushEnabled === false) sanitizedData.pushEnabled = true;
      if (sanitizedData.inAppEnabled === false) sanitizedData.inAppEnabled = true;
    }

    const defaults = this.getDefaultCategoryPreference(normalizedCategory);

    return prisma.notificationPreference.upsert({
      where: {
        userId_category: {
          userId,
          category: normalizedCategory,
        },
      },
      update: sanitizedData,
      create: {
        userId,
        category: normalizedCategory,
        pushEnabled: sanitizedData.pushEnabled ?? defaults.pushEnabled,
        emailEnabled: sanitizedData.emailEnabled ?? defaults.emailEnabled,
        smsEnabled: sanitizedData.smsEnabled ?? defaults.smsEnabled,
        inAppEnabled: sanitizedData.inAppEnabled ?? defaults.inAppEnabled,
        quietHoursEnabled: sanitizedData.quietHoursEnabled ?? defaults.quietHoursEnabled,
        quietHoursStart: sanitizedData.quietHoursStart || defaults.quietHoursStart,
        quietHoursEnd: sanitizedData.quietHoursEnd || defaults.quietHoursEnd,
        timezone: sanitizedData.timezone || defaults.timezone,
      },
    });
  }

  /**
   * Atomically update quiet hours settings across all allowed categories for a user.
   */
  async updateQuietHoursForAllCategories(
    userId: string,
    data: {
      quietHoursEnabled?: boolean;
      quietHoursStart?: string;
      quietHoursEnd?: string;
      timezone?: string;
    }
  ): Promise<UserPreferencesMap> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    const userRole = user?.role || 'CUSTOMER';
    const categories = this.getAllowedCategoriesForRole(userRole);

    const sanitized: {
      quietHoursEnabled?: boolean;
      quietHoursStart?: string;
      quietHoursEnd?: string;
      timezone?: string;
    } = {};

    if (typeof data.quietHoursEnabled === 'boolean') {
      sanitized.quietHoursEnabled = data.quietHoursEnabled;
    }
    if (NotificationPreferenceService.isValidTimeHHmm(data.quietHoursStart)) {
      sanitized.quietHoursStart = data.quietHoursStart.trim();
    }
    if (NotificationPreferenceService.isValidTimeHHmm(data.quietHoursEnd)) {
      sanitized.quietHoursEnd = data.quietHoursEnd.trim();
    }
    if (typeof data.timezone === 'string' && data.timezone.trim().length > 0) {
      sanitized.timezone = data.timezone.trim();
    }

    if (Object.keys(sanitized).length > 0) {
      await prisma.$transaction(
        categories.map((category) => {
          const defaults = this.getDefaultCategoryPreference(category);
          return prisma.notificationPreference.upsert({
            where: {
              userId_category: {
                userId,
                category,
              },
            },
            update: sanitized,
            create: {
              userId,
              category,
              pushEnabled: defaults.pushEnabled,
              emailEnabled: defaults.emailEnabled,
              smsEnabled: defaults.smsEnabled,
              inAppEnabled: defaults.inAppEnabled,
              quietHoursEnabled: sanitized.quietHoursEnabled ?? defaults.quietHoursEnabled,
              quietHoursStart: sanitized.quietHoursStart || defaults.quietHoursStart,
              quietHoursEnd: sanitized.quietHoursEnd || defaults.quietHoursEnd,
              timezone: sanitized.timezone || defaults.timezone,
            },
          });
        })
      );
    }

    return this.getUserPreferences(userId);
  }

  /**
   * Sync quick-toggle notification flags from user settings into canonical NotificationPreference rows.
   */
  async syncQuickSettings(
    userId: string,
    incoming: Record<string, any>
  ): Promise<void> {
    const updates: Array<{ categories: NotificationCategory[]; enabled: boolean }> = [];

    if (typeof incoming.notifyOrderUpdates === 'boolean') {
      updates.push({
        categories: [NotificationCategory.ORDER, NotificationCategory.DELIVERY],
        enabled: incoming.notifyOrderUpdates,
      });
    }
    if (typeof incoming.notifyPromotions === 'boolean') {
      updates.push({
        categories: [
          NotificationCategory.PROMOTION,
          NotificationCategory.FLASH_SALE,
          NotificationCategory.COUPON,
        ],
        enabled: incoming.notifyPromotions,
      });
    }
    if (typeof incoming.notifyChatMessages === 'boolean') {
      updates.push({
        categories: [NotificationCategory.CHAT],
        enabled: incoming.notifyChatMessages,
      });
    }
    if (typeof incoming.notifyRewards === 'boolean') {
      updates.push({
        categories: [NotificationCategory.REWARDS],
        enabled: incoming.notifyRewards,
      });
    }

    for (const group of updates) {
      for (const category of group.categories) {
        await this.updateCategoryPreference(userId, category, {
          pushEnabled: group.enabled,
          inAppEnabled: group.enabled,
        });
      }
    }
  }

  /**
   * Default preferences tailored specifically for System Administrators (§3, §4)
   */
  public static readonly DEFAULT_ADMIN_PREFERENCES: AdminNotificationPreferences = {
    p0PushEnabled: true,
    p0SoundEnabled: true,
    p0VibrationEnabled: true,
    p1PushEnabled: true,
    p1SoundEnabled: false, // Silent push by default to prevent fatigue
    p2DigestEnabled: true, // Aggregated 30-min summary by default
    p2DigestIntervalMinutes: 30,
    p2InstantPush: false,
    p3NotificationCenterOnly: true,
    p3PushEnabled: false,
    quietHoursEnabled: true,
    quietHoursStart: '22:00',
    quietHoursEnd: '08:00',
    timezone: 'Asia/Riyadh',
    mutedUntil: null,
    subscribedCategories: [
      'FINANCE',
      'SECURITY',
      'ORDERS',
      'SELLERS',
      'SYSTEM',
      'REFUND',
      'DISPUTE',
      'PAYMENT',
      'ADMIN',
    ],
  };

  private static readonly ADMIN_PREF_SETTING_PREFIX = 'admin.notif_prefs.';

  /**
   * Normalizes category aliases so UI/backend subscriptions match consistently
   * (e.g. ORDERS <-> ORDER, SELLERS <-> SELLER, DISPUTE <-> REFUND, FINANCE <-> PAYMENT/WALLET).
   */
  public isAdminSubscribedToCategory(subscribedCategories: string[] | undefined, category: string): boolean {
    if (!subscribedCategories || subscribedCategories.length === 0) return true;
    const set = new Set(subscribedCategories.map((c) => c.toString().toUpperCase().trim()));
    if (set.has('ALL') || set.has(NotificationCategory.ADMIN)) return true;

    const cat = category.toString().toUpperCase().trim();
    if (set.has(cat)) return true;

    if ((cat === 'ORDER' || cat === 'ORDERS' || cat === 'DELIVERY') && (set.has('ORDER') || set.has('ORDERS'))) {
      return true;
    }
    if ((cat === 'SELLER' || cat === 'SELLERS') && (set.has('SELLER') || set.has('SELLERS'))) {
      return true;
    }
    if ((cat === 'DISPUTE' || cat === 'REFUND') && (set.has('DISPUTE') || set.has('REFUND'))) {
      return true;
    }
    if ((cat === 'FINANCE' || cat === 'PAYMENT' || cat === 'WALLET') &&
        (set.has('FINANCE') || set.has('PAYMENT') || set.has('WALLET'))) {
      return true;
    }
    return false;
  }

  /**
   * Normalizes either canonical flat AdminNotificationPreferences or legacy nested payload shapes.
   */
  private normalizeAdminPreferencesPatch(data: any): Partial<AdminNotificationPreferences> {
    if (!data || typeof data !== 'object') return {};
    const out: Partial<AdminNotificationPreferences> = {};

    const directKeys: Array<keyof AdminNotificationPreferences> = [
      'p0PushEnabled', 'p0SoundEnabled', 'p0VibrationEnabled',
      'p1PushEnabled', 'p1SoundEnabled',
      'p2DigestEnabled', 'p2DigestIntervalMinutes', 'p2InstantPush',
      'p3NotificationCenterOnly', 'p3PushEnabled',
      'quietHoursEnabled', 'quietHoursStart', 'quietHoursEnd', 'timezone',
      'mutedUntil', 'emailEnabled', 'subscribedCategories',
    ];
    for (const k of directKeys) {
      if (data[k] !== undefined) {
        (out as any)[k] = data[k];
      }
    }

    // Legacy nested shape compatibility
    if (data.priorities && typeof data.priorities === 'object') {
      const p0 = data.priorities.P0;
      const p1 = data.priorities.P1;
      const p2 = data.priorities.P2;
      const p3 = data.priorities.P3;
      if (p0) {
        if (p0.sound !== undefined && out.p0SoundEnabled === undefined) out.p0SoundEnabled = Boolean(p0.sound);
        if (p0.vibration !== undefined && out.p0VibrationEnabled === undefined) out.p0VibrationEnabled = Boolean(p0.vibration);
      }
      if (p1) {
        if (p1.push !== undefined && out.p1PushEnabled === undefined) out.p1PushEnabled = Boolean(p1.push);
        if (p1.sound !== undefined && out.p1SoundEnabled === undefined) out.p1SoundEnabled = Boolean(p1.sound);
      }
      if (p2) {
        if (p2.digest !== undefined && out.p2DigestEnabled === undefined) out.p2DigestEnabled = Boolean(p2.digest);
        if (p2.push !== undefined && out.p2InstantPush === undefined) out.p2InstantPush = Boolean(p2.push);
      }
      if (p3) {
        if (p3.push !== undefined && out.p3PushEnabled === undefined) {
          out.p3PushEnabled = Boolean(p3.push);
          if (out.p3NotificationCenterOnly === undefined) {
            out.p3NotificationCenterOnly = !Boolean(p3.push);
          }
        }
      }
    }
    if (data.quietHours && typeof data.quietHours === 'object') {
      if (data.quietHours.enabled !== undefined && out.quietHoursEnabled === undefined) {
        out.quietHoursEnabled = Boolean(data.quietHours.enabled);
      }
      if (data.quietHours.startTime && out.quietHoursStart === undefined) {
        out.quietHoursStart = String(data.quietHours.startTime);
      }
      if (data.quietHours.endTime && out.quietHoursEnd === undefined) {
        out.quietHoursEnd = String(data.quietHours.endTime);
      }
      if (data.quietHours.timezone && out.timezone === undefined) {
        out.timezone = String(data.quietHours.timezone);
      }
    }
    if (data.routineDigestIntervalMinutes !== undefined && out.p2DigestIntervalMinutes === undefined) {
      out.p2DigestIntervalMinutes = Number(data.routineDigestIntervalMinutes) || 30;
    }
    if (Array.isArray(out.subscribedCategories)) {
      out.subscribedCategories = out.subscribedCategories.map((c) => String(c).toUpperCase().trim());
    }

    return out;
  }

  /**
   * Fetch admin notification preferences (Redis cache -> SystemSetting durable JSON -> NotificationPreference row).
   */
  async getAdminPreferences(userId: string): Promise<AdminNotificationPreferences> {
    const redisKey = `admin:pref:${userId}`;
    try {
      const cached = await redis.get(redisKey);
      if (cached) {
        return {
          ...NotificationPreferenceService.DEFAULT_ADMIN_PREFERENCES,
          ...JSON.parse(cached),
          p0PushEnabled: true,
        };
      }
    } catch (_) {}

    // Durable PostgreSQL SystemSetting store (survives server restarts & Redis unavailability)
    let storedJson: Partial<AdminNotificationPreferences> = {};
    try {
      const setting = await prisma.systemSetting.findUnique({
        where: { key: `${NotificationPreferenceService.ADMIN_PREF_SETTING_PREFIX}${userId}` },
      });
      if (setting?.value) {
        storedJson = JSON.parse(setting.value);
      }
    } catch (_) {}

    // Fallback to database record for category ADMIN
    let dbRecord: any = null;
    try {
      dbRecord = await prisma.notificationPreference.findUnique({
        where: {
          userId_category: {
            userId,
            category: NotificationCategory.ADMIN,
          },
        },
      });
    } catch (_) {}

    const prefs: AdminNotificationPreferences = {
      ...NotificationPreferenceService.DEFAULT_ADMIN_PREFERENCES,
      ...(dbRecord
        ? {
            quietHoursEnabled: dbRecord.quietHoursEnabled,
            quietHoursStart: dbRecord.quietHoursStart || '22:00',
            quietHoursEnd: dbRecord.quietHoursEnd || '08:00',
            timezone: dbRecord.timezone || 'Asia/Riyadh',
            p1PushEnabled: dbRecord.pushEnabled,
          }
        : {}),
      ...storedJson,
      p0PushEnabled: true,
    };

    // Cache in Redis for fast repeated access (1 hour TTL)
    try {
      await redis.set(redisKey, JSON.stringify(prefs), 3600);
    } catch (_) {}

    return prefs;
  }

  /**
   * Update admin notification preferences with durable PostgreSQL persistence, cache sync, and audit logging.
   */
  async updateAdminPreferences(
    userId: string,
    data: Partial<AdminNotificationPreferences> | Record<string, any>
  ): Promise<AdminNotificationPreferences> {
    const current = await this.getAdminPreferences(userId);
    const normalizedPatch = this.normalizeAdminPreferencesPatch(data);
    const updated: AdminNotificationPreferences = {
      ...current,
      ...normalizedPatch,
      // P0 critical alerts push cannot be disabled by policy
      p0PushEnabled: true,
    };

    // 1. Update in Redis cache
    const redisKey = `admin:pref:${userId}`;
    try {
      await redis.set(redisKey, JSON.stringify(updated), 3600);
    } catch (_) {}

    // 2. Persist full preferences JSON durably in SystemSetting
    try {
      await prisma.systemSetting.upsert({
        where: { key: `${NotificationPreferenceService.ADMIN_PREF_SETTING_PREFIX}${userId}` },
        update: {
          value: JSON.stringify(updated),
          type: 'json',
          group: 'notifications',
        },
        create: {
          key: `${NotificationPreferenceService.ADMIN_PREF_SETTING_PREFIX}${userId}`,
          value: JSON.stringify(updated),
          type: 'json',
          group: 'notifications',
        },
      });
    } catch (_) {}

    // 3. Persist core fields in NotificationPreference
    try {
      await prisma.notificationPreference.upsert({
        where: {
          userId_category: {
            userId,
            category: NotificationCategory.ADMIN,
          },
        },
        update: {
          pushEnabled: updated.p1PushEnabled,
          quietHoursEnabled: updated.quietHoursEnabled,
          quietHoursStart: updated.quietHoursStart,
          quietHoursEnd: updated.quietHoursEnd,
          timezone: updated.timezone,
        },
        create: {
          userId,
          category: NotificationCategory.ADMIN,
          pushEnabled: updated.p1PushEnabled,
          emailEnabled: true,
          smsEnabled: false,
          inAppEnabled: true,
          quietHoursEnabled: updated.quietHoursEnabled,
          quietHoursStart: updated.quietHoursStart,
          quietHoursEnd: updated.quietHoursEnd,
          timezone: updated.timezone,
        },
      });
    } catch (_) {}

    // 4. Write immutable audit log
    try {
      await prisma.notificationAuditLog.create({
        data: {
          adminId: userId,
          action: 'PREFERENCE_CHANGED',
          targetType: 'USER',
          targetId: userId,
          details: JSON.stringify(normalizedPatch),
        },
      });
    } catch (_) {}

    return updated;
  }

  /**
   * Temporarily mute admin notifications for N hours (P0 critical incidents bypass).
   */
  async muteAdminNotifications(userId: string, hours: number): Promise<{ mutedUntil: string | null }> {
    const mutedUntil = hours > 0 ? new Date(Date.now() + hours * 3600 * 1000).toISOString() : null;
    await this.updateAdminPreferences(userId, { mutedUntil });
    return { mutedUntil };
  }

  /**
   * Evaluates which channels are allowed for an event based on user preferences and quiet hours.
   */
  async evaluateAllowedChannels(
    event: DomainNotificationEvent
  ): Promise<{
    allowedChannels: NotificationChannel[];
    suppressedChannels: NotificationChannel[];
    isQuietHoursSuppressed: boolean;
  }> {
    const allowedChannels: NotificationChannel[] = [];
    const suppressedChannels: NotificationChannel[] = [];

    // In-App & Realtime are always allowed so events remain visible in Notification Center
    allowedChannels.push(NotificationChannel.IN_APP);
    allowedChannels.push(NotificationChannel.REAL_TIME);

    // If event explicitly specifies channel overrides, respect them
    if (event.channelsOverride && event.channelsOverride.length > 0) {
      return {
        allowedChannels: event.channelsOverride,
        suppressedChannels: [],
        isQuietHoursSuppressed: false,
      };
    }

    // =========================================================================
    // A. ADMIN NOTIFICATION PRIORITY ROUTING & FATIGUE MITIGATION
    // =========================================================================
    if (event.recipientType === AppType.ADMIN) {
      const adminPrefs = await this.getAdminPreferences(event.recipientId);
      const priority = normalizePriority(event.priority);

      // Check temporary muting
      const isMuted = Boolean(
        adminPrefs.mutedUntil && new Date(adminPrefs.mutedUntil) > new Date()
      );

      // Check quiet hours
      const isQuiet =
        !event.bypassQuietHours &&
        priority !== 'P0' &&
        this.isQuietHoursActive(adminPrefs);

      // ── P0: Critical Incidents ──────────────────────────────────────────────
      if (priority === 'P0') {
        // Critical alerts ALWAYS deliver immediate push; also send email unless explicitly skipped (e.g. email provider outage loop guard)
        allowedChannels.push(NotificationChannel.PUSH);
        if (!event.data?.skipEmailChannel && adminPrefs.emailEnabled !== false) {
          allowedChannels.push(NotificationChannel.EMAIL);
        }
        return {
          allowedChannels,
          suppressedChannels,
          isQuietHoursSuppressed: false,
        };
      }

      // If temporarily muted, suppress push for non-P0 alerts
      if (isMuted) {
        suppressedChannels.push(NotificationChannel.PUSH);
        return {
          allowedChannels,
          suppressedChannels,
          isQuietHoursSuppressed: false,
        };
      }

      // ── P1: High-Priority Operational Alerts ─────────────────────────────────
      if (priority === 'P1') {
        if (isQuiet) {
          suppressedChannels.push(NotificationChannel.PUSH);
          return {
            allowedChannels,
            suppressedChannels,
            isQuietHoursSuppressed: true,
          };
        }
        if (adminPrefs.p1PushEnabled) {
          allowedChannels.push(NotificationChannel.PUSH);
        } else {
          suppressedChannels.push(NotificationChannel.PUSH);
        }
        if (!event.data?.skipEmailChannel && adminPrefs.emailEnabled !== false) {
          allowedChannels.push(NotificationChannel.EMAIL);
        }
        return {
          allowedChannels,
          suppressedChannels,
          isQuietHoursSuppressed: false,
        };
      }

      // ── P2: Routine Business Notifications ──────────────────────────────────
      if (priority === 'P2') {
        if (isQuiet) {
          suppressedChannels.push(NotificationChannel.PUSH);
          return {
            allowedChannels,
            suppressedChannels,
            isQuietHoursSuppressed: true,
          };
        }
        // If admin opted for instant push, send push; otherwise defer to 30-min digest summary
        if (adminPrefs.p2InstantPush) {
          allowedChannels.push(NotificationChannel.PUSH);
        } else {
          // Defer push to digest worker to prevent notification fatigue (§3, §6)
          suppressedChannels.push(NotificationChannel.PUSH);
        }
        return {
          allowedChannels,
          suppressedChannels,
          isQuietHoursSuppressed: false,
        };
      }

      // ── P3: Informational Notifications ─────────────────────────────────────
      if (priority === 'P3') {
        if (!isQuiet && adminPrefs.p3PushEnabled && !adminPrefs.p3NotificationCenterOnly) {
          allowedChannels.push(NotificationChannel.PUSH);
        } else {
          suppressedChannels.push(NotificationChannel.PUSH);
        }
        return {
          allowedChannels,
          suppressedChannels,
          isQuietHoursSuppressed: isQuiet,
        };
      }
    }

    // =========================================================================
    // B. CUSTOMER & SELLER NOTIFICATION PREFERENCES
    // =========================================================================
    const preferences = await this.getUserPreferences(event.recipientId);
    const catPref = preferences[event.category] || this.getDefaultCategoryPreference(event.category);

    const isMandatory = this.mandatoryCategories.has(event.category);
    const isQuiet = !event.bypassQuietHours && this.isQuietHoursActive(catPref);

    // If user explicitly disabled IN_APP for a non-mandatory category, remove IN_APP & REAL_TIME
    if (!isMandatory && catPref.inAppEnabled === false) {
      const inAppIdx = allowedChannels.indexOf(NotificationChannel.IN_APP);
      if (inAppIdx !== -1) allowedChannels.splice(inAppIdx, 1);
      const rtIdx = allowedChannels.indexOf(NotificationChannel.REAL_TIME);
      if (rtIdx !== -1) allowedChannels.splice(rtIdx, 1);
      suppressedChannels.push(NotificationChannel.IN_APP, NotificationChannel.REAL_TIME);
    }

    // Push Notification
    if (isMandatory || (catPref.pushEnabled && !isQuiet)) {
      allowedChannels.push(NotificationChannel.PUSH);
    } else {
      suppressedChannels.push(NotificationChannel.PUSH);
    }

    // Email
    if (isMandatory || (catPref.emailEnabled && !isQuiet)) {
      allowedChannels.push(NotificationChannel.EMAIL);
    } else {
      suppressedChannels.push(NotificationChannel.EMAIL);
    }

    // SMS (Strict policy: only if enabled and non-marketing, or explicit urgent event)
    if (catPref.smsEnabled && !isQuiet && event.priority === 'URGENT') {
      allowedChannels.push(NotificationChannel.SMS);
    } else {
      suppressedChannels.push(NotificationChannel.SMS);
    }

    return {
      allowedChannels,
      suppressedChannels,
      isQuietHoursSuppressed: isQuiet,
    };
  }

  /**
   * Check if current time falls within user's quiet hours.
   */
  public isQuietHoursActive(pref: {
    quietHoursEnabled: boolean;
    quietHoursStart?: string | null;
    quietHoursEnd?: string | null;
    timezone?: string | null;
  }): boolean {
    if (!pref.quietHoursEnabled) return false;

    try {
      const tz = pref.timezone || 'Asia/Riyadh';
      const now = new Date();
      const userTimeString = now.toLocaleTimeString('en-US', {
        timeZone: tz,
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
      });

      const [rawCurrentHour, currentMin] = userTimeString.split(':').map(Number);
      const currentHour = rawCurrentHour % 24;
      const currentMinutes = currentHour * 60 + currentMin;

      const [startHour, startMin] = (pref.quietHoursStart || '22:00').split(':').map(Number);
      const startMinutes = startHour * 60 + startMin;

      const [endHour, endMin] = (pref.quietHoursEnd || '08:00').split(':').map(Number);
      const endMinutes = endHour * 60 + endMin;

      if (startMinutes <= endMinutes) {
        // e.g. 01:00 to 07:00
        return currentMinutes >= startMinutes && currentMinutes <= endMinutes;
      } else {
        // e.g. 22:00 to 08:00 (spans midnight)
        return currentMinutes >= startMinutes || currentMinutes <= endMinutes;
      }
    } catch (_) {
      return false;
    }
  }
}

export const notificationPreferenceService = NotificationPreferenceService.get();

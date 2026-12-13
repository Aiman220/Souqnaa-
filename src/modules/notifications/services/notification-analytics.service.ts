import { prisma } from '../../../database/prisma';
import { resolveEmailConfig, resolveSmsConfig } from '../../../config';
import { SocketService } from '../../../services/websocket/socket.service';
import { fcmPushProvider } from '../providers/push.provider';
import { notificationDispatcher } from './notification-dispatcher';
import { notificationPreferenceService } from './notification-preference.service';
import { emailTrackingService } from './email-tracking.service';
import { smsTrackingService } from './sms-tracking.service';

export class NotificationAnalyticsService {
  private static instance: NotificationAnalyticsService;
  public static readonly WEB_PUSH_VAPID_SETTING_KEY = 'notification.web_push_vapid_key';

  static get(): NotificationAnalyticsService {
    if (!NotificationAnalyticsService.instance) {
      NotificationAnalyticsService.instance = new NotificationAnalyticsService();
    }
    return NotificationAnalyticsService.instance;
  }

  public async getPublicWebPushVapidKey(): Promise<string | null> {
    const envKey = (process.env.FCM_VAPID_KEY || process.env.WEB_PUSH_VAPID_KEY || '').trim();
    if (envKey) return envKey;
    try {
      const setting = await prisma.systemSetting.findUnique({
        where: { key: NotificationAnalyticsService.WEB_PUSH_VAPID_SETTING_KEY },
      });
      const val = (setting?.value || '').trim();
      return val || null;
    } catch (_) {
      return null;
    }
  }

  public async getChannelCapabilities() {
    const emailCfg = resolveEmailConfig();
    const smsCfg = resolveSmsConfig();
    const fcmCreds = fcmPushProvider.getGoogleCredentials();
    const vapidKey = await this.getPublicWebPushVapidKey();

    const emailConfigured =
      emailCfg.sandboxEnabled ||
      (emailCfg.primaryProvider === 'RESEND' && Boolean(emailCfg.resend.apiKey)) ||
      (emailCfg.primaryProvider === 'SES' && Boolean(emailCfg.ses.region)) ||
      (emailCfg.primaryProvider === 'SMTP' && Boolean(emailCfg.smtp.host && emailCfg.smtp.user && emailCfg.smtp.pass)) ||
      (emailCfg.fallbackProvider === 'RESEND' && Boolean(emailCfg.resend.apiKey)) ||
      (emailCfg.fallbackProvider === 'SES' && Boolean(emailCfg.ses.region));

    const smsConfigured =
      smsCfg.sandboxEnabled ||
      smsCfg.mode === 'LOG' ||
      (smsCfg.alawaelEnabled && Boolean(smsCfg.alawael.apiUrl)) ||
      (smsCfg.twilioEnabled && Boolean(smsCfg.twilio.accountSid && smsCfg.twilio.authToken));

    const socketSvc = SocketService.get();
    const onlineSocketsCount = socketSvc ? socketSvc.getOnlineUsersCount() : 0;

    return {
      pushConfigured: Boolean(fcmCreds || process.env.FCM_SERVER_KEY),
      webPushConfigured: Boolean(fcmCreds || process.env.FCM_SERVER_KEY),
      webPushVapidConfigured: Boolean(vapidKey),
      emailConfigured,
      emailMode: emailCfg.mode,
      emailSandbox: emailCfg.sandboxEnabled,
      smsConfigured,
      smsMode: smsCfg.mode,
      smsOtpOnly: smsCfg.otpOnly,
      smsMarketingAllowed: !smsCfg.otpOnly,
      onlineSocketsCount,
    };
  }

  /**
   * High-level overview statistics for Admin Notification Dashboard.
   */
  async getOverviewStats() {
    await notificationDispatcher.syncEmergencyKillSwitchFromStore();
    const inAppWhere = { OR: [{ channels: null }, { channels: { contains: 'IN_APP' } }] };

    const [
      totalNotifications,
      totalUnread,
      readInApp,
      totalDeliveries,
      successfulDeliveries,
      failedDeliveries,
      permanentlyFailedOutbox,
      activeDevices,
      totalCampaigns,
      totalTemplates,
      channelCapabilities,
    ] = await Promise.all([
      prisma.notification.count({ where: inAppWhere }),
      prisma.notification.count({ where: { ...inAppWhere, isRead: false } }),
      prisma.notification.count({ where: { ...inAppWhere, isRead: true } }),
      prisma.notificationDelivery.count(),
      prisma.notificationDelivery.count({
        where: { status: { in: ['SENT', 'DELIVERED', 'OPENED', 'CLICKED'] } },
      }),
      prisma.notificationDelivery.count({ where: { status: 'FAILED' } }),
      prisma.notification.count({ where: { status: 'PERMANENT_FAILED' } }),
      prisma.notificationDevice.count({ where: { isActive: true } }),
      prisma.broadcastCampaign.count(),
      prisma.notificationTemplate.count(),
      this.getChannelCapabilities(),
    ]);

    // Active devices by platform breakdown
    const devicesByPlatform = await prisma.notificationDevice.groupBy({
      by: ['platform'],
      where: { isActive: true },
      _count: { id: true },
    });

    const activeDevicesByPlatform: Record<string, number> = {
      ANDROID: 0,
      IOS: 0,
      WEB: 0,
      WINDOWS: 0,
      MACOS: 0,
      LINUX: 0,
    };

    for (const d of devicesByPlatform) {
      const plat = (d.platform || '').toUpperCase();
      activeDevicesByPlatform[plat] = (activeDevicesByPlatform[plat] || 0) + d._count.id;
    }

    // Deliveries by channel breakdown
    const deliveriesByChannel = await prisma.notificationDelivery.groupBy({
      by: ['channel'],
      _count: { id: true },
    });

    const deliverySuccessRate =
      totalDeliveries > 0
        ? Math.round((successfulDeliveries / totalDeliveries) * 100)
        : 100;

    return {
      totalNotifications,
      totalUnread,
      readInApp,
      totalDeliveries,
      successfulDeliveries,
      failedDeliveries,
      permanentlyFailedOutbox,
      deliverySuccessRate,
      activeDevices,
      totalCampaigns,
      campaignsCount: totalCampaigns,
      templatesCount: totalTemplates,
      isEmergencyKillSwitchActive: notificationDispatcher.getEmergencyKillSwitch(),
      activeDevicesByPlatform,
      devicesByPlatform: devicesByPlatform.map((d) => ({
        platform: d.platform,
        count: d._count.id,
      })),
      deliveriesByChannel: deliveriesByChannel.map((c) => ({
        channel: c.channel,
        count: c._count.id,
      })),
      channelCapabilities,
      emailEngine: emailTrackingService.getMetricsSnapshot(),
      smsEngine: smsTrackingService.getMetricsSnapshot(),
    };
  }

  /**
   * Live DB-derived audience preview before sending broadcast (zero mock values).
   */
  async getAudiencePreview(target: string, options?: { respectQuietHours?: boolean }) {
    let roleFilter: any = { role: { in: ['CUSTOMER', 'SELLER'] }, isActive: true };
    if (target === 'CUSTOMERS') roleFilter = { role: 'CUSTOMER', isActive: true };
    if (target === 'SELLERS') roleFilter = { role: 'SELLER', isActive: true };

    const [
      targetUsers,
      activeCustomers,
      activeSellers,
      activeDevices,
      promotionPrefs,
      channelCapabilities,
    ] = await Promise.all([
      prisma.user.findMany({
        where: roleFilter,
        select: { id: true, email: true, phone: true },
      }),
      prisma.user.count({ where: { role: 'CUSTOMER', isActive: true } }),
      prisma.user.count({ where: { role: 'SELLER', isActive: true } }),
      prisma.notificationDevice.findMany({
        where: {
          isActive: true,
          user: roleFilter,
        },
        select: {
          userId: true,
          platform: true,
          pushProvider: true,
          deviceToken: true,
        },
      }),
      prisma.notificationPreference.findMany({
        where: {
          category: 'PROMOTION',
          user: roleFilter,
        },
        select: {
          userId: true,
          pushEnabled: true,
          emailEnabled: true,
          smsEnabled: true,
          inAppEnabled: true,
          quietHoursEnabled: true,
          quietHoursStart: true,
          quietHoursEnd: true,
          timezone: true,
        },
      }),
      this.getChannelCapabilities(),
    ]);

    const prefByUser = new Map(promotionPrefs.map((p) => [p.userId, p]));

    let mobilePushDevices = 0;
    let webPushDevices = 0;
    let desktopDevices = 0;
    const pushUserIds = new Set<string>();
    const webPushUserIds = new Set<string>();

    for (const dev of activeDevices) {
      const plat = (dev.platform || '').toUpperCase();
      const token = dev.deviceToken || '';
      const isRealFcm = Boolean(token && !token.startsWith('local_') && !token.startsWith('desktop_ws_') && dev.pushProvider !== 'DESKTOP_SOCKET');

      if (plat === 'ANDROID' || plat === 'IOS') {
        if (isRealFcm) {
          mobilePushDevices++;
          if (prefByUser.get(dev.userId)?.pushEnabled !== false) {
            pushUserIds.add(dev.userId);
          }
        }
      } else if (plat === 'WEB') {
        if (isRealFcm) {
          webPushDevices++;
          if (prefByUser.get(dev.userId)?.pushEnabled !== false) {
            webPushUserIds.add(dev.userId);
          }
        }
      } else if (plat === 'WINDOWS' || plat === 'MACOS' || plat === 'LINUX') {
        desktopDevices++;
      }
    }

    let inAppEnabledUsers = 0;
    let emailEnabledUsers = 0;
    let smsEnabledUsers = 0;
    let usersInQuietHoursNow = 0;

    for (const u of targetUsers) {
      const pref = prefByUser.get(u.id);
      if (pref?.inAppEnabled !== false) inAppEnabledUsers++;
      if (u.email && !u.email.endsWith('@social.souqna.ye') && pref?.emailEnabled !== false) {
        emailEnabledUsers++;
      }
      if (u.phone && u.phone.trim().length >= 6 && pref?.smsEnabled !== false) {
        smsEnabledUsers++;
      }
      if (pref?.quietHoursEnabled && notificationPreferenceService.isQuietHoursActive(pref)) {
        usersInQuietHoursNow++;
      }
    }

    const respectQuietHours = Boolean(options?.respectQuietHours);
    const totalPushDevices = mobilePushDevices + webPushDevices;

    return {
      estimatedRecipients: targetUsers.length,
      pushEnabledUsers: pushUserIds.size,
      webPushEnabledUsers: webPushUserIds.size,
      activePushDevices: mobilePushDevices,
      activeWebPushDevices: webPushDevices,
      activeTotalPushDevices: totalPushDevices,
      activeDesktopDevices: desktopDevices,
      inAppEnabledUsers,
      emailEnabledUsers,
      smsEnabledUsers,
      usersInQuietHoursNow,
      quietHoursDelayedCount: respectQuietHours ? usersInQuietHoursNow : 0,
      channelCapabilities,
      breakdown: {
        customers: activeCustomers,
        sellers: activeSellers,
      },
    };
  }

  /**
   * DLQ / Failed notifications inspector
   */
  async getFailedDeliveries(limit = 50) {
    const list = await prisma.notificationDelivery.findMany({
      where: { status: 'FAILED' },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        notification: {
          select: {
            titleAr: true,
            titleEn: true,
            category: true,
            createdAt: true,
          },
        },
      },
    });

    return list.map((item) => ({
      ...item,
      error: item.lastError || 'خطأ غير معروف في قناة الإرسال',
      attempts: item.attemptCount || 1,
    }));
  }

  /**
   * Delivery logs
   */
  async getDeliveryLogs(limit = 100) {
    return prisma.notificationDelivery.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        notification: {
          select: {
            titleAr: true,
            titleEn: true,
            category: true,
          },
        },
      },
    });
  }
}

export const notificationAnalyticsService = NotificationAnalyticsService.get();

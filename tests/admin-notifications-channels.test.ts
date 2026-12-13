import { prisma } from '../src/database/prisma';
import { notificationAnalyticsService } from '../src/modules/notifications/services/notification-analytics.service';
import { notificationPreferenceService } from '../src/modules/notifications/services/notification-preference.service';
import { notificationDispatcher } from '../src/modules/notifications/services/notification-dispatcher';
import { notificationScheduler } from '../src/modules/notifications/services/notification-scheduler';
import { desktopNotificationProvider } from '../src/modules/notifications/providers/desktop.provider';
import { NotificationEventFactory } from '../src/modules/notifications/events/domain-events';
import { SocketService } from '../src/services/websocket/socket.service';
import {
  AppType,
  NotificationCategory,
  NotificationChannel,
  NotificationPriority,
} from '../src/modules/notifications/notification.types';

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, details?: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${label}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${label}${details ? ` (${details})` : ''}`);
    failed++;
  }
}

async function runTests() {
  console.log('\n========================================================================');
  console.log('🧪 ADMIN NOTIFICATIONS CHANNELS, PREFS & REAL ANALYTICS VERIFICATION');
  console.log('========================================================================\n');

  const testCampaignId = '__test_meta_campaign_verify__';
  const originalKillSwitch = await prisma.systemSetting.findUnique({
    where: { key: 'notification.emergency_kill_switch' },
  });

  try {
    // 1. Live Channel Capabilities & DB-derived Audience Preview
    console.log('1. Channel Capabilities & Audience Preview (Zero Mock Data):');
    const caps = await notificationAnalyticsService.getChannelCapabilities();
    assert(typeof caps.pushConfigured === 'boolean', 'pushConfigured is a boolean');
    assert(typeof caps.webPushVapidConfigured === 'boolean', 'webPushVapidConfigured is a boolean');
    assert(typeof caps.emailConfigured === 'boolean', 'emailConfigured is a boolean');
    assert(typeof caps.smsOtpOnly === 'boolean', 'smsOtpOnly is a boolean');
    assert(typeof caps.onlineSocketsCount === 'number', 'onlineSocketsCount is numeric');

    const previewNoQuiet = await notificationAnalyticsService.getAudiencePreview('CUSTOMERS', {
      respectQuietHours: false,
    });
    const previewQuiet = await notificationAnalyticsService.getAudiencePreview('CUSTOMERS', {
      respectQuietHours: true,
    });
    assert(typeof previewNoQuiet.estimatedRecipients === 'number', 'estimatedRecipients is numeric');
    assert(typeof previewNoQuiet.activeWebPushDevices === 'number', 'activeWebPushDevices is numeric');
    assert(typeof previewNoQuiet.activeDesktopDevices === 'number', 'activeDesktopDevices is numeric');
    assert(
      previewNoQuiet.quietHoursDelayedCount === 0,
      'quietHoursDelayedCount is 0 when respectQuietHours=false'
    );
    assert(
      previewQuiet.quietHoursDelayedCount === previewQuiet.usersInQuietHoursNow,
      'quietHoursDelayedCount matches usersInQuietHoursNow when respectQuietHours=true'
    );

    // 2. Overview Stats Real Counts
    console.log('\n2. Overview Stats Truthful Metrics:');
    const overview = await notificationAnalyticsService.getOverviewStats();
    assert(
      typeof overview.successfulDeliveries === 'number',
      'overview includes explicit successfulDeliveries count'
    );
    assert(
      Boolean(overview.channelCapabilities),
      'overview embeds channelCapabilities snapshot'
    );

    // 3. Preference Normalization (Flat & Legacy Nested Compatibility)
    console.log('\n3. Admin Preferences Normalization & Category Matching:');
    const normalizedNested = (notificationPreferenceService as any).normalizeAdminPreferencesPatch({
      priorities: {
        P0: { push: false, sound: false, vibration: false },
        P1: { push: true, sound: true },
        P2: { push: true, digest: false },
        P3: { push: true },
      },
      quietHours: {
        enabled: true,
        startTime: '22:30',
        endTime: '06:30',
        timezone: 'Asia/Riyadh',
      },
      routineDigestIntervalMinutes: 60,
      subscribedCategories: ['SECURITY', 'FINANCE'],
    });
    assert(normalizedNested.p0PushEnabled === true, 'P0 push stays locked enabled even if patched false');
    assert(normalizedNested.p0SoundEnabled === false, 'P0 sound maps from nested patch');
    assert(normalizedNested.p1SoundEnabled === true, 'P1 sound maps from nested patch');
    assert(normalizedNested.p2InstantPush === true, 'P2 instant push maps from nested patch');
    assert(normalizedNested.p2DigestIntervalMinutes === 60, 'digest interval maps from routineDigestIntervalMinutes');
    assert(normalizedNested.quietHoursStart === '22:30', 'quietHoursStart maps accurately');

    const subscribedCats = ['SECURITY', 'FINANCE'];
    assert(
      notificationPreferenceService.isAdminSubscribedToCategory(subscribedCats, NotificationCategory.PAYMENT),
      'PAYMENT matches FINANCE admin subscription'
    );
    assert(
      !notificationPreferenceService.isAdminSubscribedToCategory(subscribedCats, NotificationCategory.ORDER),
      'Unsubscribed ORDER category returns false'
    );

    // 4. Broadcast Metadata Roundtrip
    console.log('\n4. Broadcast Campaign Metadata Persistence:');
    await notificationScheduler.saveBroadcastMetadata(testCampaignId, {
      channels: ['PUSH', 'WEB_PUSH', 'EMAIL'],
      deepLink: 'souqnaa://campaigns/flash-sale',
      respectQuietHours: true,
    });
    const meta = await notificationScheduler.getBroadcastMetadata(testCampaignId);
    assert(
      Array.isArray(meta.channels) &&
        meta.channels.includes(NotificationChannel.WEB_PUSH) &&
        meta.channels.includes(NotificationChannel.EMAIL),
      'Broadcast metadata preserves multi-channel selection'
    );
    assert(
      meta.deepLink === 'souqnaa://campaigns/flash-sale',
      'Broadcast metadata preserves custom deepLink'
    );
    assert(meta.respectQuietHours === true, 'Broadcast metadata preserves respectQuietHours flag');

    // 5. Desktop Provider Honest Offline Check & Socket Service Count
    console.log('\n5. Desktop Offline Truthfulness & SocketService:');
    const desktopOfflineRes = await desktopNotificationProvider.send({
      recipientId: '__offline_admin_test__',
      channel: NotificationChannel.DESKTOP,
      content: {
        titleAr: 'اختبار',
        titleEn: 'Test',
        bodyAr: 'رسالة',
        bodyEn: 'Message',
      },
      category: 'ADMIN',
      priority: 'HIGH',
    });
    assert(
      desktopOfflineRes.success === false && desktopOfflineRes.errorCode === 'NO_ACTIVE_DESKTOP_SESSION',
      'Desktop provider reports NO_ACTIVE_DESKTOP_SESSION instead of fake success when offline'
    );
    assert(
      typeof new SocketService().getOnlineUsersCount() === 'number',
      'SocketService.getOnlineUsersCount returns numeric count'
    );

    // 6. Kill Switch Bypass & Scoping Rules
    console.log('\n6. Emergency Kill Switch Scoped Suppression & Bypass:');
    await notificationDispatcher.setEmergencyKillSwitch(true);
    const marketingBlocked = await notificationDispatcher.dispatch({
      eventId: 'evt_test_kill_marketing',
      idempotencyKey: 'kill_test_marketing_1',
      recipientId: '__nonexistent_target__',
      recipientType: AppType.CUSTOMER,
      eventType: 'BROADCAST_CAMPAIGN',
      category: NotificationCategory.PROMOTION,
      priority: NotificationPriority.NORMAL,
      data: { titleAr: 'عرض', titleEn: 'Promo', bodyAr: 'خصم', bodyEn: 'Sale' },
      createdAt: new Date(),
    });
    assert(
      marketingBlocked.status === 'SUPPRESSED' &&
        marketingBlocked.reason === 'Emergency kill switch active',
      'Kill switch suppresses marketing broadcasts'
    );

    const testSendEvent = NotificationEventFactory.adminAlertEvent({
      eventType: 'ADMIN_ALERT',
      recipientId: '__nonexistent_target__',
      titleAr: 'اختبار',
      titleEn: 'Test',
      messageAr: 'اختبار',
      messageEn: 'Test',
      priority: 'HIGH',
      idempotencyKey: 'kill_test_admin_send_1',
      data: { isTestSend: true },
    });
    testSendEvent.channelsOverride = [NotificationChannel.DESKTOP];
    const testSendAllowedWhileKillSwitch = await notificationDispatcher.dispatch(testSendEvent);
    assert(
      testSendAllowedWhileKillSwitch.reason !== 'Emergency kill switch active',
      'Admin test-send is not blocked by marketing emergency kill switch'
    );
  } finally {
    // Cleanup synthetic test settings & restore original kill switch
    await prisma.systemSetting.deleteMany({
      where: {
        key: `${notificationScheduler.constructor ? 'broadcast.meta.' : 'broadcast.meta.'}${testCampaignId}`,
      },
    }).catch(() => {});

    if (originalKillSwitch) {
      await prisma.systemSetting.upsert({
        where: { key: 'notification.emergency_kill_switch' },
        update: { value: originalKillSwitch.value },
        create: {
          key: 'notification.emergency_kill_switch',
          value: originalKillSwitch.value,
          type: originalKillSwitch.type,
          group: originalKillSwitch.group,
        },
      }).catch(() => {});
      await notificationDispatcher.setEmergencyKillSwitch(originalKillSwitch.value === 'true').catch(() => {});
    } else {
      await notificationDispatcher.setEmergencyKillSwitch(false).catch(() => {});
    }

    await prisma.$disconnect().catch(() => {});
  }

  console.log('\n========================================================================');
  console.log(`📊 RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('========================================================================\n');
  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

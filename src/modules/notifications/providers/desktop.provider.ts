import { SocketService } from '../../../services/websocket/socket.service';
import { NotificationChannel } from '../notification.types';
import {
  NotificationProvider,
  ProviderSendParams,
  ProviderSendResult,
} from './notification-provider.interface';

export class DesktopNotificationProvider implements NotificationProvider {
  channel = NotificationChannel.DESKTOP;
  providerName = 'DESKTOP_NATIVE';

  async send(params: ProviderSendParams): Promise<ProviderSendResult> {
    try {
      const socketSvc = SocketService.get();
      if (!socketSvc || !socketSvc.isUserOnline(params.recipientId)) {
        return {
          success: false,
          provider: this.providerName,
          channel: this.channel,
          suppressed: true,
          permanentError: true,
          errorCode: 'NO_ACTIVE_DESKTOP_SESSION',
          error: 'Recipient has no active online desktop session',
        };
      }

      const locale = params.data?.locale || (params as any).locale;
      const isEn = locale === 'en';
      const title = isEn && params.content.titleEn
        ? params.content.titleEn
        : (params.content.titleAr || params.content.titleEn || '');
      const body = isEn && params.content.bodyEn
        ? params.content.bodyEn
        : (params.content.bodyAr || params.content.bodyEn || '');

      socketSvc.emitToUser(params.recipientId, 'desktop:notification', {
        id: params.notificationId,
        notificationId: params.notificationId,
        title,
        body,
        titleAr: params.content.titleAr || title,
        titleEn: params.content.titleEn || title,
        bodyAr: params.content.bodyAr || body,
        bodyEn: params.content.bodyEn || body,
        deepLink: params.content.deepLink,
        imageUrl: params.content.imageUrl,
        category: params.category,
        priority: params.priority,
        entityType: params.entityType,
        entityId: params.entityId,
        eventType: params.data?.eventType,
        data: params.data || {},
        createdAt: new Date().toISOString(),
      });

      return {
        success: true,
        provider: this.providerName,
        channel: this.channel,
        messageId: `desktop_${Date.now()}`,
      };
    } catch (err: any) {
      return {
        success: false,
        provider: this.providerName,
        channel: this.channel,
        error: err.message,
      };
    }
  }
}

export const desktopNotificationProvider = new DesktopNotificationProvider();

import { prisma } from '../../../database/prisma';
import {
  NotificationChannel,
  NotificationDeliveryStatus,
  RenderedNotificationContent,
} from '../notification.types';
import {
  NotificationProvider,
  ProviderSendParams,
  ProviderSendResult,
} from '../providers/notification-provider.interface';
import { fcmPushProvider } from '../providers/push.provider';
import { realtimeWebSocketProvider } from '../providers/realtime.provider';
import { smtpEmailProvider } from '../providers/email.provider';
import { yemeniSmsProvider } from '../providers/sms.provider';
import { desktopNotificationProvider } from '../providers/desktop.provider';
import { notificationTokenService } from './notification-token.service';

export class NotificationDeliveryService {
  private static instance: NotificationDeliveryService;
  private providers = new Map<NotificationChannel, NotificationProvider>();

  private constructor() {
    this.providers.set(NotificationChannel.PUSH, fcmPushProvider);
    this.providers.set(NotificationChannel.REAL_TIME, realtimeWebSocketProvider);
    this.providers.set(NotificationChannel.EMAIL, smtpEmailProvider);
    this.providers.set(NotificationChannel.SMS, yemeniSmsProvider);
    this.providers.set(NotificationChannel.DESKTOP, desktopNotificationProvider);
  }

  static get(): NotificationDeliveryService {
    if (!NotificationDeliveryService.instance) {
      NotificationDeliveryService.instance = new NotificationDeliveryService();
    }
    return NotificationDeliveryService.instance;
  }

  /**
   * Dispatches delivery across the specified channels.
   */
  async deliverChannels(params: {
    notificationId?: string;
    recipientId: string;
    recipientType?: string;
    idempotencyKey?: string;
    correlationId?: string;
    channels: NotificationChannel[];
    content: RenderedNotificationContent;
    category: string;
    priority: string;
    entityType?: string;
    entityId?: string;
    data?: Record<string, any>;
  }): Promise<
    Array<{
      channel: NotificationChannel;
      provider: string;
      success: boolean;
      error?: string;
      errorCode?: string;
      ambiguous?: boolean;
      permanentError?: boolean;
      suppressed?: boolean;
      deduplicated?: boolean;
    }>
  > {
    const results: Array<{
      channel: NotificationChannel;
      provider: string;
      success: boolean;
      error?: string;
      errorCode?: string;
      ambiguous?: boolean;
      permanentError?: boolean;
      suppressed?: boolean;
      deduplicated?: boolean;
    }> = [];

    // Fetch active device tokens once if push channel is requested
    let deviceTokens: string[] = [];
    const deviceLocales: Record<string, string> = {};
    if (params.channels.includes(NotificationChannel.PUSH)) {
      const recipientType = params.recipientType || params.data?.recipientType;
      const devices = await notificationTokenService.getActiveDevices(params.recipientId, recipientType);
      deviceTokens = Array.from(new Set(devices.map((d) => d.deviceToken).filter(Boolean)));
      for (const d of devices) {
        if (d.deviceToken && d.locale) {
          deviceLocales[d.deviceToken] = d.locale;
        }
      }
    }

    for (const channel of params.channels) {
      if (channel === NotificationChannel.IN_APP) {
        // IN_APP is represented by the persisted Notification record itself
        results.push({
          channel: NotificationChannel.IN_APP,
          provider: 'DATABASE',
          success: true,
        });
        continue;
      }

      const provider = this.providers.get(channel);
      if (!provider) continue;

      // 1. Create Delivery Record in DB
      let deliveryRecordId: string | undefined = undefined;
      try {
        const del = await prisma.notificationDelivery.create({
          data: {
            notificationId: params.notificationId,
            recipientId: params.recipientId,
            channel,
            provider: provider.providerName,
            status: NotificationDeliveryStatus.PROCESSING,
            attemptCount: 1,
          },
        });
        deliveryRecordId = del.id;
      } catch (_) {}

      // 2. Execute Provider Send (email engine manages its own per-provider retries, backoff & reconciliation)
      const sendParams: ProviderSendParams = {
        recipientId: params.recipientId,
        recipientEmail: params.data?.recipientEmail,
        recipientPhone: params.data?.recipientPhone,
        deviceTokens,
        deviceLocales,
        content: params.content,
        category: params.category,
        priority: params.priority,
        notificationId: params.notificationId,
        deliveryId: deliveryRecordId,
        idempotencyKey: params.idempotencyKey || params.data?.idempotencyKey,
        correlationId: params.correlationId || params.data?.correlationId,
        entityType: params.entityType,
        entityId: params.entityId,
        data: params.data,
        metadata: params.data,
      };

      const maxAttempts = (channel === NotificationChannel.EMAIL || channel === NotificationChannel.SMS) ? 1 : 2;
      const sendResult = await this.executeWithRetry(provider, sendParams, maxAttempts);

      // 3. Handle invalid tokens cleanup
      if (sendResult.invalidTokens && sendResult.invalidTokens.length > 0) {
        for (const token of sendResult.invalidTokens) {
          await notificationTokenService.markTokenInactive(token);
        }
      }

      // Check for push pseudo-token / empty token no-op
      const isPushNoop =
        channel === NotificationChannel.PUSH &&
        (sendResult.messageId === 'no_tokens_noop' || sendResult.messageId === 'local_tokens_noop');

      const isActuallySent = sendResult.success && !isPushNoop;
      const actualError = isPushNoop
        ? (sendResult.messageId === 'local_tokens_noop'
            ? 'Recipient has only local pseudo-tokens (no real push token registered)'
            : 'Recipient has no registered device tokens')
        : sendResult.error;
      const actualProvider = sendResult.provider || provider.providerName;

      // 4. Update Delivery Record
      if (deliveryRecordId) {
        try {
          await prisma.notificationDelivery.update({
            where: { id: deliveryRecordId },
            data: {
              provider: actualProvider,
              status: isActuallySent
                ? NotificationDeliveryStatus.SENT
                : NotificationDeliveryStatus.FAILED,
              sentAt: isActuallySent ? new Date() : undefined,
              lastError: actualError || undefined,
            },
          });
        } catch (_) {}
      }

      results.push({
        channel,
        provider: actualProvider,
        success: isActuallySent,
        error: actualError,
        errorCode: isPushNoop ? 'NO_DEVICE_TOKENS' : sendResult.errorCode,
        ambiguous: sendResult.ambiguous,
        permanentError: sendResult.permanentError,
        suppressed: isPushNoop ? true : sendResult.suppressed,
        deduplicated: sendResult.deduplicated,
      });
    }

    return results;
  }

  /**
   * Executes provider send with retry on retryable failure and immediate stop on ambiguous/permanent failures.
   */
  private async executeWithRetry(
    provider: NotificationProvider,
    params: ProviderSendParams,
    maxAttempts = 2
  ): Promise<ProviderSendResult> {
    let lastResult: ProviderSendResult | undefined;
    let lastError: string | undefined = undefined;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await provider.send(params);
        if (res.success) return res;
        lastResult = res;
        lastError = res.error;
        if (res.ambiguous || res.permanentError || res.retryable === false || res.suppressed) {
          return res;
        }
      } catch (err: any) {
        lastError = err.message;
      }

      // Short delay before retry
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    return lastResult || {
      success: false,
      provider: provider.providerName,
      channel: provider.channel,
      error: lastError || 'Delivery failed after retries',
    };
  }
}

export const notificationDeliveryService = NotificationDeliveryService.get();

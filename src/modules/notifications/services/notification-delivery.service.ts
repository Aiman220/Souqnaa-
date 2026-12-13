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

    // Fetch active device tokens lazily per push channel flavor (mobile PUSH vs WEB_PUSH)
    const explicitSelection = Boolean(params.data?.explicitChannelSelection);
    const recipientType = params.recipientType || params.data?.recipientType;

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

      if (channel === NotificationChannel.PUSH || channel === NotificationChannel.WEB_PUSH) {
        const pushOutcome = await this.deliverPushChannel({
          channel,
          recipientType,
          explicitSelection,
          params,
        });
        results.push(pushOutcome);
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
        deviceTokens: [],
        deviceLocales: {},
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
      const actualProvider = sendResult.provider || provider.providerName;

      // 3. Update Delivery Record
      if (deliveryRecordId) {
        try {
          await prisma.notificationDelivery.update({
            where: { id: deliveryRecordId },
            data: {
              provider: actualProvider,
              status: sendResult.success
                ? NotificationDeliveryStatus.SENT
                : NotificationDeliveryStatus.FAILED,
              sentAt: sendResult.success ? new Date() : undefined,
              lastError: sendResult.error || undefined,
            },
          });
        } catch (_) {}
      }

      results.push({
        channel,
        provider: actualProvider,
        success: sendResult.success,
        error: sendResult.error,
        errorCode: sendResult.errorCode,
        ambiguous: sendResult.ambiguous,
        permanentError: sendResult.permanentError,
        suppressed: sendResult.suppressed,
        deduplicated: sendResult.deduplicated,
      });
    }

    return results;
  }

  /**
   * Shared delivery path for mobile PUSH (FCM/APNs) and browser WEB_PUSH.
   * Respects explicit channel selection while keeping backward-compatible multi-platform PUSH for transactional events.
   */
  private async deliverPushChannel(args: {
    channel: NotificationChannel.PUSH | NotificationChannel.WEB_PUSH;
    recipientType?: string;
    explicitSelection: boolean;
    params: {
      notificationId?: string;
      recipientId: string;
      idempotencyKey?: string;
      correlationId?: string;
      content: RenderedNotificationContent;
      category: string;
      priority: string;
      entityType?: string;
      entityId?: string;
      data?: Record<string, any>;
    };
  }) {
    const { channel, recipientType, explicitSelection, params } = args;
    const isWebPush = channel === NotificationChannel.WEB_PUSH;
    const providerLabel = isWebPush ? 'FCM_WEB_PUSH' : 'FCM';
    const platforms = isWebPush
      ? ['WEB']
      : (explicitSelection ? ['ANDROID', 'IOS'] : undefined);

    const devices = await notificationTokenService.getActiveDevices(params.recipientId, recipientType, {
      platforms,
      excludePushProviders: ['DESKTOP_SOCKET'],
    });

    const deviceTokens = Array.from(new Set(devices.map((d) => d.deviceToken).filter(Boolean)));
    const deviceLocales: Record<string, string> = {};
    for (const d of devices) {
      if (d.deviceToken && d.locale) {
        deviceLocales[d.deviceToken] = d.locale;
      }
    }

    let deliveryRecordId: string | undefined = undefined;
    try {
      const del = await prisma.notificationDelivery.create({
        data: {
          notificationId: params.notificationId,
          recipientId: params.recipientId,
          channel,
          provider: providerLabel,
          status: NotificationDeliveryStatus.PROCESSING,
          attemptCount: 1,
        },
      });
      deliveryRecordId = del.id;
    } catch (_) {}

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

    const sendResult = await this.executeWithRetry(fcmPushProvider, sendParams, 2);

    if (sendResult.invalidTokens && sendResult.invalidTokens.length > 0) {
      for (const token of sendResult.invalidTokens) {
        await notificationTokenService.markTokenInactive(token);
      }
    }

    const isPushNoop =
      sendResult.messageId === 'no_tokens_noop' || sendResult.messageId === 'local_tokens_noop';
    const isActuallySent = sendResult.success && !isPushNoop;

    const noTokenMsg = isWebPush
      ? 'Recipient has no registered Web Push browser tokens'
      : (explicitSelection
          ? 'Recipient has no registered Android/iOS push devices'
          : 'Recipient has no registered device tokens');

    const actualError = isPushNoop
      ? (sendResult.messageId === 'local_tokens_noop'
          ? 'Recipient has only local pseudo-tokens (no real push token registered)'
          : noTokenMsg)
      : sendResult.error;

    if (deliveryRecordId) {
      try {
        await prisma.notificationDelivery.update({
          where: { id: deliveryRecordId },
          data: {
            provider: providerLabel,
            status: isActuallySent
              ? NotificationDeliveryStatus.SENT
              : NotificationDeliveryStatus.FAILED,
            sentAt: isActuallySent ? new Date() : undefined,
            lastError: actualError || undefined,
          },
        });
      } catch (_) {}
    }

    return {
      channel,
      provider: providerLabel,
      success: isActuallySent,
      error: actualError,
      errorCode: isPushNoop ? (isWebPush ? 'NO_WEB_PUSH_TOKENS' : 'NO_DEVICE_TOKENS') : sendResult.errorCode,
      ambiguous: sendResult.ambiguous,
      permanentError: sendResult.permanentError,
      suppressed: isPushNoop ? true : sendResult.suppressed,
      deduplicated: sendResult.deduplicated,
    };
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

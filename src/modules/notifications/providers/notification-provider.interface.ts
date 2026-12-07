import {
  NotificationChannel,
  RenderedNotificationContent,
} from '../notification.types';

export interface ProviderSendParams {
  recipientId: string;
  deviceTokens?: string[];
  deviceLocales?: Record<string, string>;
  recipientEmail?: string;
  recipientPhone?: string;
  content: RenderedNotificationContent;
  category?: string;
  priority?: string;
  notificationId?: string;
  deliveryId?: string;
  entityType?: string;
  entityId?: string;
  idempotencyKey?: string;
  correlationId?: string;
  replyTo?: string;
  tags?: Record<string, string>;
  data?: Record<string, any>;
  metadata?: Record<string, any>;
}

export interface ProviderSendResult {
  success: boolean;
  provider: string;
  channel: NotificationChannel;
  messageId?: string;
  invalidTokens?: string[];
  error?: string;
  errorCode?: string;
  statusCode?: number;
  correlationId?: string;
  ambiguous?: boolean;
  retryable?: boolean;
  permanentError?: boolean;
  rateLimited?: boolean;
  retryAfterMs?: number;
  providerAccepted?: boolean;
  failoverAttempted?: boolean;
  failoverFrom?: string;
  deliveryId?: string;
  suppressed?: boolean;
  deduplicated?: boolean;
  rawStatus?: string;
}

export interface NotificationProvider {
  channel: NotificationChannel;
  providerName: string;
  send(params: ProviderSendParams): Promise<ProviderSendResult>;
}

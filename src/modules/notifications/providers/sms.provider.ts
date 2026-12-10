import { prisma } from '../../../database/prisma';
import { resolveSmsConfig } from '../../../config';
import { NotificationChannel } from '../notification.types';
import {
  NotificationProvider,
  ProviderSendParams,
  ProviderSendResult,
} from './notification-provider.interface';
import {
  SmsAppSource,
  SmsErrorCode,
  normalizeYemenPhone,
} from './sms-adapter.types';
import {
  DispatchOtpSmsResult,
  smsFailoverService,
} from '../services/sms-failover.service';

export type SmsUseCase = 'OTP' | 'ACCOUNT_VERIFICATION' | 'ORDER_UPDATE' | 'MARKETING';

export interface SmsSendOptions {
  useCase?: SmsUseCase;
  bypassQuietHours?: boolean;
  challengeId?: string;
  idempotencyKey?: string;
  expiryMinutes?: number;
  appSource?: SmsAppSource;
}

export class SmsGatewayError extends Error {
  constructor(
    message: string,
    public readonly errorCode: 'TIMEOUT' | 'INVALID_PHONE' | 'DESTINATION_UNSUPPORTED' | 'PROVIDER_UNAVAILABLE' | 'RATE_LIMITED',
    public readonly statusCode: number = 503,
    public readonly providerRawCode?: string | number
  ) {
    super(message);
    this.name = 'SmsGatewayError';
  }
}

export class SmsNotificationProvider implements NotificationProvider {
  channel = NotificationChannel.SMS;
  providerName = 'SMS_GATEWAY';

  public isControlledTestNumber(phone: string): boolean {
    return smsFailoverService.isControlledTestNumber(phone);
  }

  public formatPhoneForGateway(phone: string): { e164: string; internationalNoPlus: string; national: string } {
    return normalizeYemenPhone(phone);
  }

  private mapErrorCodeToLegacyOtpCode(code?: SmsErrorCode): SmsGatewayError['errorCode'] {
    switch (code) {
      case 'INVALID_RECIPIENT':
        return 'INVALID_PHONE';
      case 'DESTINATION_UNSUPPORTED':
        return 'DESTINATION_UNSUPPORTED';
      case 'RATE_LIMITED':
        return 'RATE_LIMITED';
      case 'UNKNOWN_STATUS':
      case 'PENDING_DELIVERY':
      case 'AMBIGUOUS_TIMEOUT':
        return 'TIMEOUT';
      default:
        return 'PROVIDER_UNAVAILABLE';
    }
  }

  private toProviderSendResult(res: DispatchOtpSmsResult, correlationId?: string): ProviderSendResult {
    const legacyCode = this.mapErrorCodeToLegacyOtpCode(res.errorCode);
    return {
      success: res.success,
      provider: res.provider,
      channel: this.channel,
      messageId: res.messageId,
      error: res.error,
      errorCode: res.errorCode === 'OTP_ONLY_POLICY_VIOLATION' ? 'OTP_ONLY_POLICY_VIOLATION' : legacyCode,
      statusCode: res.statusCode,
      correlationId,
      ambiguous: Boolean(res.unknownStatus),
      retryable: false,
      permanentError: res.errorCode === 'INVALID_RECIPIENT' || res.errorCode === 'OTP_ONLY_POLICY_VIOLATION',
      rateLimited: res.errorCode === 'RATE_LIMITED',
      providerAccepted: res.success,
      failoverAttempted: res.failoverAttempted,
      failoverFrom: res.failoverFrom,
      deduplicated: res.deduplicated,
      rawStatus: res.deliveryState,
    };
  }

  async send(params: ProviderSendParams): Promise<ProviderSendResult> {
    const correlationId = (params.correlationId || (params.metadata?.correlationId as string)) || undefined;

    let phone = params.recipientPhone || params.data?.phone || params.metadata?.phone;
    if (!phone && params.recipientId) {
      try {
        const user = await prisma.user.findUnique({
          where: { id: params.recipientId },
          select: { phone: true },
        });
        phone = user?.phone || undefined;
      } catch (_) {}
    }

    if (!phone) {
      return {
        success: true,
        provider: this.providerName,
        channel: this.channel,
        messageId: 'no_phone_noop',
        correlationId,
      };
    }

    const eventType = String(params.metadata?.eventType || params.data?.eventType || '');
    const category = String(params.category || params.metadata?.category || params.data?.category || '');

    let useCase: SmsUseCase =
      (params.metadata?.smsUseCase as SmsUseCase) ||
      (params.metadata?.useCase as SmsUseCase) ||
      (params.data?.smsUseCase as SmsUseCase) ||
      (params.data?.useCase as SmsUseCase) ||
      ('' as SmsUseCase);

    if (!useCase) {
      if (
        category === 'PROMOTION' ||
        category === 'FLASH_SALE' ||
        category === 'MEGA_CAMPAIGN' ||
        eventType === 'BROADCAST_CAMPAIGN'
      ) {
        useCase = 'MARKETING';
      } else if (eventType.startsWith('ORDER_') || eventType.startsWith('SELLER_')) {
        useCase = 'ORDER_UPDATE';
      } else if (
        eventType.includes('VERIF') ||
        eventType.includes('PASSWORD') ||
        eventType.includes('REGISTER')
      ) {
        useCase = 'ACCOUNT_VERIFICATION';
      } else {
        useCase = 'OTP';
      }
    }

    // Strict OTP-only policy enforcement (Phase 0 / Prompt requirement: Purpose: OTP only)
    const smsCfg = resolveSmsConfig();
    if (smsCfg.otpOnly && useCase !== 'OTP') {
      return {
        success: false,
        provider: this.providerName,
        channel: this.channel,
        error: `SMS channel is configured for OTP only (rejected useCase=${useCase})`,
        errorCode: 'OTP_ONLY_POLICY_VIOLATION',
        statusCode: 400,
        permanentError: true,
        retryable: false,
        correlationId,
      };
    }

    const otpCode = String(params.metadata?.otpCode || params.data?.otpCode || '');
    const locale: 'ar' | 'en' = (params.metadata?.locale || params.data?.locale) === 'en' ? 'en' : 'ar';
    let customBody = locale === 'en'
      ? (params.content.bodyEn || params.content.bodyAr || '')
      : (params.content.bodyAr || params.content.bodyEn || '');

    if (!customBody && otpCode) {
      customBody = smsFailoverService.formatOtpSmsBody(otpCode, locale);
    }

    const res = await smsFailoverService.sendOtp({
      phone: String(phone),
      otpCode,
      locale,
      challengeId: (params.metadata?.challengeId || params.data?.challengeId) as string | undefined,
      idempotencyKey: params.idempotencyKey || (params.metadata?.idempotencyKey as string | undefined),
      correlationId,
      purpose: useCase,
      appSource: (params.metadata?.appSource || params.data?.appSource) as SmsAppSource | undefined,
      customBody: customBody || undefined,
    });

    return this.toProviderSendResult(res, correlationId);
  }

  /**
   * Dispatches an OTP SMS through Alawael primary + explicitly-enabled Twilio fallback.
   */
  async sendOtpSms(
    phone: string,
    otpCode: string,
    locale: 'ar' | 'en' = 'ar',
    correlationId?: string,
    options?: Pick<SmsSendOptions, 'challengeId' | 'idempotencyKey' | 'expiryMinutes' | 'appSource'>
  ): Promise<ProviderSendResult> {
    const res = await smsFailoverService.sendOtp({
      phone,
      otpCode,
      locale,
      correlationId,
      challengeId: options?.challengeId,
      idempotencyKey: options?.idempotencyKey,
      expiryMinutes: options?.expiryMinutes,
      appSource: options?.appSource,
      purpose: 'OTP',
    });

    return this.toProviderSendResult(res, correlationId);
  }
}

export const smsNotificationProvider = new SmsNotificationProvider();
export const yemeniSmsProvider = smsNotificationProvider;

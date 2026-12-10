import { SmsProviderId, resolveSmsConfig } from '../../../config';
import { SmsProviderAdapter } from './sms-adapter.types';
import { alawaelSmsProvider } from './alawael-sms.provider';
import { twilioSmsProvider } from './twilio-sms.provider';

export class SmsProviderFactory {
  private static instance: SmsProviderFactory;
  private adapters: Record<SmsProviderId, SmsProviderAdapter>;

  constructor(customAdapters?: Partial<Record<SmsProviderId, SmsProviderAdapter>>) {
    this.adapters = {
      ALAWAEL: customAdapters?.ALAWAEL || alawaelSmsProvider,
      TWILIO: customAdapters?.TWILIO || twilioSmsProvider,
    };
  }

  public static get(): SmsProviderFactory {
    if (!SmsProviderFactory.instance) {
      SmsProviderFactory.instance = new SmsProviderFactory();
    }
    return SmsProviderFactory.instance;
  }

  public registerAdapter(providerId: SmsProviderId, adapter: SmsProviderAdapter): void {
    this.adapters[providerId] = adapter;
  }

  public getAdapter(providerId: SmsProviderId): SmsProviderAdapter {
    return this.adapters[providerId];
  }

  /**
   * Resolves primary provider (defaults to Alawael unless admin explicitly switches primary).
   */
  public getPrimaryProvider(): SmsProviderAdapter {
    const cfg = resolveSmsConfig();
    if (cfg.primaryProvider === 'TWILIO' && cfg.twilio.enabled) {
      return this.adapters.TWILIO;
    }
    return this.adapters.ALAWAEL;
  }

  /**
   * Returns fallback provider ONLY when failover & target provider are explicitly enabled.
   */
  public getFallbackProvider(): SmsProviderAdapter | null {
    const cfg = resolveSmsConfig();
    if (!cfg.failoverEnabled || !cfg.fallbackProvider || cfg.fallbackProvider === cfg.primaryProvider) {
      return null;
    }
    if (cfg.fallbackProvider === 'TWILIO') {
      if (!cfg.twilio.enabled) return null;
      return this.adapters.TWILIO;
    }
    if (cfg.fallbackProvider === 'ALAWAEL') {
      if (!cfg.alawaelEnabled) return null;
      return this.adapters.ALAWAEL;
    }
    return null;
  }

  public isTwilioExplicitlyEnabled(): boolean {
    return resolveSmsConfig().twilio.enabled;
  }
}

export const smsProviderFactory = SmsProviderFactory.get();

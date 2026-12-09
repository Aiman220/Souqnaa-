import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  NotificationChannel,
  NotificationPriority,
  normalizePriority,
} from '../notification.types';
import {
  NotificationProvider,
  ProviderSendParams,
  ProviderSendResult,
} from './notification-provider.interface';

interface GoogleCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export class FcmPushProvider implements NotificationProvider {
  channel = NotificationChannel.PUSH;
  providerName = 'FCM';

  private cachedAccessToken: { token: string; expiresAt: number } | null = null;
  private sentCampaignTokens = new Set<string>();

  /**
   * Resolves the Android Notification Channel ID from the category.
   */
  public getAndroidChannelId(category: string): string {
    switch (category.toUpperCase()) {
      case 'ORDER':
      case 'ORDERS':
        return 'souqna_orders_channel';
      case 'PAYMENT':
      case 'PAYMENTS':
      case 'WALLET':
        return 'souqna_payments_channel';
      case 'REFUND':
      case 'REFUNDS':
      case 'DISPUTE':
      case 'DISPUTES':
      case 'REFUND_DISPUTED':
        return 'souqna_refunds_channel';
      case 'CHAT':
      case 'SUPPORT':
        return 'souqna_chat_channel';
      case 'PROMOTION':
      case 'FLASH_SALE':
      case 'MEGA_CAMPAIGN':
      case 'COUPON':
      case 'CAMPAIGN':
        return 'souqna_promotions_channel';
      case 'REWARDS':
        return 'souqna_rewards_channel';
      case 'SECURITY':
      case 'AUTH':
      case 'SELLER':
        return 'souqna_security_channel';
      default:
        return 'souqna_system_channel';
    }
  }

  /**
   * Mask device token for privacy and security audits.
   * Never logs complete device tokens.
   */
  public sanitizeToken(token: string): string {
    if (!token || token.length < 10) return '***';
    return `${token.substring(0, 6)}...${token.substring(token.length - 4)}`;
  }

  /**
   * Sanitizes and formats RSA PEM private key.
   * Strips outer quotes, expands escaped newlines, and normalizes line breaks.
   */
  private formatPrivateKey(rawKey: string): string {
    let key = rawKey.trim();
    if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
      key = key.slice(1, -1);
    }
    key = key.replace(/\\n/g, '\n').replace(/\r\n/g, '\n');
    if (!key.endsWith('\n')) {
      key += '\n';
    }
    return key;
  }

  /**
   * Resolves Google Service Account credentials from environment or config.
   */
  public credentialsOverride: GoogleCredentials | null | undefined = undefined;

  public getGoogleCredentials(): GoogleCredentials | null {
    if (this.credentialsOverride !== undefined) return this.credentialsOverride;
    let projectId = process.env.FIREBASE_PROJECT_ID || process.env.FCM_PROJECT_ID;
    let clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    let privateKey = process.env.FIREBASE_PRIVATE_KEY;

    const saEnv = process.env.FIREBASE_SERVICE_ACCOUNT || process.env.GOOGLE_APPLICATION_CREDENTIALS;
    let loadedJson: any = null;

    if (saEnv && saEnv.trim().startsWith('{') && saEnv.trim().endsWith('}')) {
      try {
        loadedJson = JSON.parse(saEnv);
      } catch (err: any) {
        console.error('[FCM Push] Failed to parse inline FIREBASE_SERVICE_ACCOUNT JSON:', err.message);
      }
    }

    if (!loadedJson) {
      const saBasename = saEnv ? path.basename(saEnv) : 'firebase-service-account.json';
      const candidatePaths = [
        saEnv,
        saEnv ? path.resolve(process.cwd(), saEnv) : null,
        path.resolve(process.cwd(), 'config', saBasename),
        path.resolve(process.cwd(), 'backend/config', saBasename),
        path.resolve(__dirname, '../../../../config', saBasename),
        path.resolve(__dirname, '../../../config', saBasename),
        path.resolve(__dirname, '../../config', saBasename),
        path.resolve(__dirname, '../config', saBasename),
      ].filter((p): p is string => Boolean(p && typeof p === 'string'));

      for (const candidate of candidatePaths) {
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            const raw = fs.readFileSync(candidate, 'utf8');
            loadedJson = JSON.parse(raw);
            break;
          }
        } catch (_) {}
      }
    }

    if (loadedJson) {
      if (loadedJson.project_id) projectId = loadedJson.project_id;
      if (loadedJson.client_email) clientEmail = loadedJson.client_email;
      if (loadedJson.private_key) privateKey = loadedJson.private_key;
    }

    // Canonical project ID normalization (guards against stale placeholder env vars)
    if (projectId === 'souqnaa-marketplace') {
      projectId = 'souqnaa';
    }

    if (projectId && clientEmail && privateKey) {
      return {
        projectId,
        clientEmail,
        privateKey: this.formatPrivateKey(privateKey),
      };
    }

    return null;
  }

  /**
   * Retrieves or refreshes Google OAuth2 access token using RS256 JWT assertion.
   */
  private async getAccessToken(creds: GoogleCredentials): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.cachedAccessToken && this.cachedAccessToken.expiresAt > now + 60) {
      return this.cachedAccessToken.token;
    }

    const header = { alg: 'RS256', typ: 'JWT' };
    const payload = {
      iss: creds.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    };

    const b64url = (input: any) =>
      Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)).toString('base64url');

    const unsignedToken = `${b64url(header)}.${b64url(payload)}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsignedToken);
    const signature = signer.sign(creds.privateKey, 'base64url');
    const assertion = `${unsignedToken}.${signature}`;

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Google OAuth2 token exchange failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as any;
    this.cachedAccessToken = {
      token: data.access_token,
      expiresAt: now + (data.expires_in || 3600),
    };

    return data.access_token;
  }

  /**
   * Builds platform-compliant FCM HTTP v1 payload with stringified data fields.
   */
  public buildFcmMessage(token: string, params: ProviderSendParams, localeOverride?: string) {
    const normPriority = normalizePriority(params.priority);
    const isP0 = normPriority === 'P0';
    const isP1 = normPriority === 'P1';
    const isHigh = isP0 || isP1;

    // Sound policy: P0 always rings; P1 is silent by default unless explicitly enabled in recipient preferences
    const playSound =
      isP0 ||
      params.data?.soundEnabled === true ||
      params.data?.soundEnabled === 'true' ||
      params.data?.p0SoundEnabled === true;

    const channelId = isP0
      ? 'souqna_security_channel'
      : this.getAndroidChannelId(params.category || 'SYSTEM');

    const resolvedDeepLink = params.content.deepLink || (params.data?.deepLink as string) || '';
    const resolvedEntityType = params.entityType || (params.data?.entityType as string) || '';
    const resolvedEntityId = params.entityId || (params.data?.entityId as string) || '';

    const dataEntries: Record<string, string> = {
      notificationId: String(params.notificationId || ''),
      category: String(params.category || 'SYSTEM'),
      priority: normPriority,
      entityType: String(resolvedEntityType),
      entityId: String(resolvedEntityId),
      deepLink: String(resolvedDeepLink),
      titleAr: String(params.content.titleAr || ''),
      titleEn: String(params.content.titleEn || ''),
      bodyAr: String(params.content.bodyAr || ''),
      bodyEn: String(params.content.bodyEn || ''),
    };

    if (params.data) {
      for (const [k, v] of Object.entries(params.data)) {
        if (v !== undefined && v !== null && (!dataEntries[k] || dataEntries[k] === '')) {
          dataEntries[k] = typeof v === 'string' ? v : JSON.stringify(v);
        }
      }
    }

    // Guarantee exact required push payload keys for refund requests (§3)
    const rawType = params.data?.type || params.data?.eventType || resolvedEntityType;
    if (rawType === 'SELLER_REFUND_REQUEST' || rawType === 'REFUND_REQUESTED') {
      dataEntries['type'] = 'REFUND_REQUESTED';
    } else if (rawType && !dataEntries['type']) {
      dataEntries['type'] = String(rawType);
    }

    if (!dataEntries['refundId']) {
      const refundId = String(params.data?.refundId || (resolvedEntityType === 'refund' ? resolvedEntityId : ''));
      if (refundId) dataEntries['refundId'] = refundId;
    }

    if (!dataEntries['orderId']) {
      const orderId = String(params.data?.orderId || '');
      if (orderId) dataEntries['orderId'] = orderId;
    }

    if (!dataEntries['notificationId'] && params.notificationId) {
      dataEntries['notificationId'] = String(params.notificationId);
    }

    // Ensure seller refund notifications contain correct seller deep link
    const isSellerRefund =
      params.data?.isSeller === true ||
      params.data?.isSeller === 'true' ||
      rawType === 'SELLER_REFUND_REQUEST' ||
      (params.category === 'REFUND' && (params.data?.recipientRole === 'SELLER' || String(params.recipientId).includes('seller')));
    if (isSellerRefund && dataEntries['refundId']) {
      if (!dataEntries['deepLink'] || dataEntries['deepLink'] === 'souqnaa://notifications' || dataEntries['deepLink'].startsWith('souqnaa://refunds/')) {
        dataEntries['deepLink'] = `souqnaa://seller/refunds/${dataEntries['refundId']}`;
      }
    }

    // Strip customer, seller KYC, and system sensitive data to prevent credential/PII/document URL leaks
    const sensitiveKeys = [
      'customerName', 'customerEmail', 'customerPhone', 'customerAddress',
      'customer_name', 'customer_email', 'customer_phone', 'customer_address',
      'buyerName', 'buyerEmail', 'buyerPhone', 'buyerAddress',
      'password', 'token', 'secret', 'creditCard', 'cardNumber', 'cvv', 'pin',
      'apiKey', 'accessToken', 'refreshToken',
      'idNumber', 'nationalId', 'crNumber', 'taxNumber',
      'idFrontUrl', 'idBackUrl', 'idSelfieUrl', 'businessDocUrl',
      'fileUrl', 'signedUrl', 'accessUrl', 'documentUrl', 'storageKey',
      'iban', 'accountNumber', 'walletNumber', 'walletNumberFull',
      'sellerEmail', 'sellerPhone', 'email', 'phone', 'address',
    ];
    for (const sKey of sensitiveKeys) {
      delete dataEntries[sKey];
    }

    const rawLocale =
      localeOverride ||
      params.deviceLocales?.[token] ||
      (params.data?.locale as string | undefined) ||
      ((params as any).locale as string | undefined) ||
      '';
    const isEn = String(rawLocale).toLowerCase().startsWith('en');
    const notifTitle = isEn && params.content.titleEn ? params.content.titleEn : (params.content.titleAr || params.content.titleEn || '');
    const notifBody = isEn && params.content.bodyEn ? params.content.bodyEn : (params.content.bodyAr || params.content.bodyEn || '');

    dataEntries['title'] = notifTitle;
    dataEntries['body'] = notifBody;

    const isVerificationEntity = resolvedEntityType === 'store_verification';
    const safeImageUrl = isVerificationEntity ? undefined : params.content.imageUrl;

    return {
      message: {
        token,
        notification: {
          title: notifTitle,
          body: notifBody,
          ...(safeImageUrl ? { image: safeImageUrl } : {}),
        },
        data: dataEntries,
        android: {
          priority: isHigh ? 'HIGH' : 'NORMAL',
          notification: {
            channel_id: channelId,
            ...(playSound ? { sound: 'default' } : {}),
            click_action: 'FLUTTER_NOTIFICATION_CLICK',
            icon: 'ic_notification',
            color: isP0 ? '#EF4444' : '#10B981',
          },
        },
        apns: {
          headers: {
            'apns-priority': isHigh ? '10' : '5',
          },
          payload: {
            aps: {
              alert: {
                title: notifTitle,
                body: notifBody,
              },
              badge: 1,
              ...(playSound ? { sound: 'default' } : {}),
              category: params.category || 'SYSTEM',
            },
          },
        },
        webpush: {
          headers: {
            Urgency: isP0 ? 'high' : 'normal',
          },
          notification: {
            title: notifTitle,
            body: notifBody,
            icon: '/icons/Icon-192.png',
            badge: '/icons/Icon-192.png',
            dir: isEn ? 'ltr' : 'rtl',
            lang: isEn ? 'en' : 'ar',
            data: {
              deepLink: params.content.deepLink || '',
            },
          },
        },
      },
    };
  }

  async send(params: ProviderSendParams): Promise<ProviderSendResult> {
    const tokens = params.deviceTokens || [];
    if (tokens.length === 0) {
      return {
        success: true,
        provider: this.providerName,
        channel: this.channel,
        messageId: 'no_tokens_noop',
      };
    }

    // Deduplicate tokens to guarantee no recipient receives multiple identical push deliveries
    const uniqueTokens = Array.from(new Set(tokens.filter((t): t is string => Boolean(t && typeof t === 'string'))));
    const fcmTokens = uniqueTokens.filter((t) => !t.startsWith('local_'));
    const localTokens = uniqueTokens.filter((t) => t.startsWith('local_'));
    if (localTokens.length > 0) {
      console.log(
        `[FCM Push] Skipped ${localTokens.length} local pseudo-token(s) for recipient ${params.recipientId}`
      );
    }

    if (fcmTokens.length === 0) {
      return {
        success: true,
        provider: this.providerName,
        channel: this.channel,
        messageId: 'local_tokens_noop',
      };
    }

    const campaignId = String(params.data?.campaignId || (params.entityType === 'campaign' ? params.entityId : '') || '');

    // Deduplicate tokens for broadcast campaigns across multiple accounts sharing a physical device
    const eligibleTokens = fcmTokens.filter((token) => {
      if (campaignId) {
        const key = `${campaignId}:${token}`;
        if (this.sentCampaignTokens.has(key)) {
          console.log(`[FCM Push] Skipped duplicate broadcast push for token ${this.sanitizeToken(token)} in campaign ${campaignId}`);
          return false;
        }
        this.sentCampaignTokens.add(key);
        if (this.sentCampaignTokens.size > 20000) {
          this.sentCampaignTokens.clear();
        }
      }
      return true;
    });

    if (eligibleTokens.length === 0) {
      return {
        success: true,
        provider: this.providerName,
        channel: this.channel,
        messageId: 'campaign_token_already_delivered_noop',
      };
    }

    const creds = this.getGoogleCredentials();
    const serverKey = process.env.FCM_SERVER_KEY;

    if (!creds && !serverKey) {
      console.warn(
        `[FCM Push] FCM credentials not configured in environment. Cannot deliver push to ${fcmTokens.length} token(s) for user ${params.recipientId}.`
      );
      return {
        success: false,
        provider: this.providerName,
        channel: this.channel,
        error: 'Push provider credentials not configured (missing FIREBASE_PROJECT_ID / FIREBASE_SERVICE_ACCOUNT / FCM_SERVER_KEY)',
        invalidTokens: [],
      };
    }

    const invalidTokens: string[] = [];
    const successfulMessageIds: string[] = [];
    const errors: string[] = [];

    // Deliver via FCM HTTP v1 API
    if (creds) {
      try {
        console.log(
          `[FCM Push] [push_delivery_started] recipientId=${params.recipientId} category=${params.category || 'SYSTEM'} tokenCount=${eligibleTokens.length}`
        );
        const accessToken = await this.getAccessToken(creds);
        const url = `https://fcm.googleapis.com/v1/projects/${creds.projectId}/messages:send`;

        for (const token of eligibleTokens) {
          const payload = this.buildFcmMessage(token, params, params.deviceLocales?.[token]);
          let tokenDelivered = false;
          let lastErrStatus: number | undefined;
          let lastErrBody: string | undefined;

          const maxTokenAttempts = 3;
          for (let attempt = 1; attempt <= maxTokenAttempts; attempt++) {
            try {
              const res = await fetch(url, {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify(payload),
              });

              if (res.ok) {
                const resJson = (await res.json()) as any;
                successfulMessageIds.push(resJson.name || `msg_${Date.now()}`);
                console.log(
                  `[FCM Push] [fcm_provider_accepted_or_rejected] status=ACCEPTED token=${this.sanitizeToken(token)} user=${params.recipientId} messageId=${resJson.name}`
                );
                tokenDelivered = true;
                break;
              }

              lastErrStatus = res.status;
              lastErrBody = await res.text();

              // Permanent client token invalidation errors - do not retry
              if (
                res.status === 404 ||
                lastErrBody.includes('UNREGISTERED') ||
                lastErrBody.includes('NOT_FOUND') ||
                lastErrBody.includes('registration-token-not-registered') ||
                lastErrBody.includes('INVALID_ARGUMENT')
              ) {
                invalidTokens.push(token);
                console.warn(`[FCM Push] Token invalid/unregistered: ${this.sanitizeToken(token)}`);
                break;
              }

              // Transient errors (HTTP 429 rate limit or 5xx server errors) - retry with exponential backoff
              if (attempt < maxTokenAttempts && (res.status === 429 || res.status >= 500)) {
                const backoffMs = 300 * Math.pow(2, attempt - 1);
                console.warn(
                  `[FCM Push] Transient error ${res.status} for token ${this.sanitizeToken(token)}. Retrying in ${backoffMs}ms (attempt ${attempt + 1}/${maxTokenAttempts})...`
                );
                await new Promise((r) => setTimeout(r, backoffMs));
                continue;
              }
              break;
            } catch (netErr: any) {
              if (attempt < maxTokenAttempts) {
                const backoffMs = 300 * Math.pow(2, attempt - 1);
                console.warn(
                  `[FCM Push] Network error for token ${this.sanitizeToken(token)}: ${netErr.message}. Retrying in ${backoffMs}ms...`
                );
                await new Promise((r) => setTimeout(r, backoffMs));
                continue;
              }
              errors.push(netErr.message);
              break;
            }
          }

          if (!tokenDelivered && lastErrStatus) {
            const sanitizedErr = (lastErrBody || '').replace(/[A-Za-z0-9_-]{20,}/g, '***');
            errors.push(`Status ${lastErrStatus}: ${sanitizedErr}`);
            console.warn(
              `[FCM Push] [fcm_provider_accepted_or_rejected] status=REJECTED token=${this.sanitizeToken(token)} httpStatus=${lastErrStatus} error=${sanitizedErr}`
            );
          }
        }
      } catch (authErr: any) {
        console.error('[FCM Push] Authentication failure:', authErr.message);
        return {
          success: false,
          provider: this.providerName,
          channel: this.channel,
          error: `Provider authentication failure: ${authErr.message}`,
        };
      }
    } else if (serverKey) {
      // Legacy FCM HTTP Send fallback
      try {
          const rawLegacyLocale =
            (fcmTokens[0] && params.deviceLocales?.[fcmTokens[0]]) ||
            (params.data?.locale as string | undefined) ||
            ((params as any).locale as string | undefined) ||
            '';
          const isEnLegacy = String(rawLegacyLocale).toLowerCase().startsWith('en');
          const notifTitleLegacy = isEnLegacy && params.content.titleEn ? params.content.titleEn : (params.content.titleAr || params.content.titleEn || '');
          const notifBodyLegacy = isEnLegacy && params.content.bodyEn ? params.content.bodyEn : (params.content.bodyAr || params.content.bodyEn || '');

          const res = await fetch('https://fcm.googleapis.com/fcm/send', {
            method: 'POST',
            headers: {
              Authorization: `key=${serverKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              registration_ids: fcmTokens,
              notification: {
                title: notifTitleLegacy,
                body: notifBodyLegacy,
              },
              data: {
                notificationId: params.notificationId || '',
                category: params.category || 'SYSTEM',
                title: notifTitleLegacy,
                body: notifBodyLegacy,
                titleAr: params.content.titleAr || '',
                titleEn: params.content.titleEn || '',
                bodyAr: params.content.bodyAr || '',
                bodyEn: params.content.bodyEn || '',
                deepLink: params.content.deepLink || '',
              },
            }),
          });

        if (res.ok) {
          const resJson = (await res.json()) as any;
          if (resJson.results && Array.isArray(resJson.results)) {
            resJson.results.forEach((r: any, idx: number) => {
              if (r.error === 'NotRegistered' || r.error === 'InvalidRegistration') {
                invalidTokens.push(fcmTokens[idx]);
              }
            });
          }
          successfulMessageIds.push(`legacy_${Date.now()}`);
        } else {
          errors.push(`Legacy FCM HTTP ${res.status}`);
        }
      } catch (err: any) {
        errors.push(err.message);
      }
    }

    if (successfulMessageIds.length > 0) {
      return {
        success: true,
        provider: this.providerName,
        channel: this.channel,
        messageId: successfulMessageIds[0],
        invalidTokens,
      };
    }

    return {
      success: false,
      provider: this.providerName,
      channel: this.channel,
      error: errors.join('; ') || 'Push transmission failed for all recipient tokens',
      invalidTokens,
    };
  }

  /**
   * Builds a silent data-only FCM HTTP v1 payload for background config/icon synchronization.
   */
  public buildSilentDataMessage(
    target: { topic?: string; token?: string },
    data: Record<string, string>
  ): {
    message: {
      topic?: string;
      token?: string;
      data: Record<string, string>;
      android: { priority: string; ttl: string };
      apns: {
        headers: { 'apns-push-type': string; 'apns-priority': string; 'apns-expiration': string };
        payload: { aps: { 'content-available': number } };
      };
    };
  } {
    const apnsExpiration = String(Math.floor(Date.now() / 1000) + 86400);
    return {
      message: {
        ...(target.topic ? { topic: target.topic } : { token: target.token }),
        data,
        android: {
          priority: 'HIGH',
          ttl: '86400s',
        },
        apns: {
          headers: {
            'apns-push-type': 'background',
            'apns-priority': '5',
            'apns-expiration': apnsExpiration,
          },
          payload: {
            aps: {
              'content-available': 1,
            },
          },
        },
      },
    };
  }

  /**
   * Dispatches a silent data-only push message to an FCM topic and/or explicit device tokens
   * so closed/backgrounded apps can synchronize launcher icons and remote configuration.
   */
  public async sendSilentDataBroadcast(params: {
    topic?: string;
    tokens?: string[];
    data: Record<string, string>;
  }): Promise<{ topicMessageId?: string; sentCount: number; invalidTokens: string[] }> {
    const creds = this.getGoogleCredentials();
    if (!creds) {
      return { sentCount: 0, invalidTokens: [] };
    }

    const sanitizedData: Record<string, string> = {};
    for (const [k, v] of Object.entries(params.data)) {
      if (v !== undefined && v !== null) {
        sanitizedData[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
    }

    const accessToken = await this.getAccessToken(creds);
    const url = `https://fcm.googleapis.com/v1/projects/${creds.projectId}/messages:send`;

    let topicMessageId: string | undefined;
    let sentCount = 0;
    const invalidTokens: string[] = [];

    if (params.topic && /^[a-zA-Z0-9-_.~%]+$/.test(params.topic)) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(this.buildSilentDataMessage({ topic: params.topic }, sanitizedData)),
        });
        if (res.ok) {
          const json = (await res.json()) as any;
          topicMessageId = json.name;
          sentCount++;
        } else {
          const errText = await res.text();
          console.warn(`[FCM Push] Silent topic broadcast warning (${params.topic}, HTTP ${res.status}): ${errText}`);
        }
      } catch (err: any) {
        console.warn(`[FCM Push] Silent topic broadcast error (${params.topic}): ${err?.message || err}`);
      }
    }

    const uniqueTokens = Array.from(
      new Set((params.tokens || []).filter((t): t is string => Boolean(t && !t.startsWith('local_'))))
    );

    // Dispatch in bounded concurrent batches for legacy/logged-in devices
    const batchSize = 20;
    for (let i = 0; i < uniqueTokens.length; i += batchSize) {
      const batch = uniqueTokens.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (token) => {
          try {
            const res = await fetch(url, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(this.buildSilentDataMessage({ token }, sanitizedData)),
            });
            if (res.ok) {
              sentCount++;
            } else {
              const errBody = await res.text();
              if (
                res.status === 404 ||
                errBody.includes('UNREGISTERED') ||
                errBody.includes('NOT_FOUND') ||
                errBody.includes('registration-token-not-registered') ||
                errBody.includes('INVALID_ARGUMENT')
              ) {
                invalidTokens.push(token);
              }
            }
          } catch (_) {}
        })
      );
    }

    return { topicMessageId, sentCount, invalidTokens };
  }
}

export const fcmPushProvider = new FcmPushProvider();

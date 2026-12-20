import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { prisma } from '../../../database/prisma';
import { config, EmailEngineConfig, EmailProviderId, EmailProviderSelectionMode, isSafePublicHttpsLogoUrl, resolveEmailConfig } from '../../../config';
import { NotificationChannel, NotificationDeliveryStatus } from '../notification.types';
import {
  NotificationProvider,
  ProviderSendParams,
  ProviderSendResult,
} from './notification-provider.interface';
import {
  EmailAdapter,
  EmailAdapterSendResult,
  EmailAttachmentPayload,
  EmailErrorCode,
  EmailSendPayload,
  ProviderIdentityHealth,
  sanitizeErrorMessage,
} from './email-adapter.types';
import { resendEmailAdapter } from './resend-email.adapter';
import { sesEmailAdapter } from './ses-email.adapter';
import { smtpEmailAdapter } from './smtp-email.adapter';
import { emailTrackingService } from '../services/email-tracking.service';
import {
  renderEmailTemplate,
  EmailTemplateKey,
  LocaleCode,
  EmailTemplateData,
} from '../templates/email-templates';

export interface EmailBatchSendItem {
  to: string;
  recipientId?: string;
  templateKey: EmailTemplateKey;
  locale?: LocaleCode;
  data?: EmailTemplateData;
  idempotencyKey?: string;
  correlationId?: string;
  category?: string;
  priority?: string;
}

export class EmailEngineProvider implements NotificationProvider {
  public channel = NotificationChannel.EMAIL;
  public providerName = 'EMAIL_ENGINE';

  private adapters: Record<EmailProviderId, EmailAdapter>;
  private cachedBrandLogoBuffer?: Buffer | null;

  private getBrandLogoAttachment(): EmailAttachmentPayload[] | undefined {
    if (this.cachedBrandLogoBuffer === undefined) {
      const candidates = [
        path.resolve(process.cwd(), 'assets', 'brand', 'souqna_app_icon.png'),
        path.resolve(__dirname, '../../../../assets/brand/souqna_app_icon.png'),
        path.resolve(process.cwd(), 'backend', 'assets', 'brand', 'souqna_app_icon.png'),
        path.resolve(process.cwd(), '../apps/customer/assets/images/souqna_app_icon.png'),
        path.resolve(process.cwd(), 'apps/customer/assets/images/souqna_app_icon.png'),
      ];
      const found = candidates.find((p) => fs.existsSync(p));
      this.cachedBrandLogoBuffer = found ? fs.readFileSync(found) : null;
    }
    if (!this.cachedBrandLogoBuffer) return undefined;
    return [
      {
        filename: 'souqna_app_icon.png',
        content: this.cachedBrandLogoBuffer,
        contentType: 'image/png',
        cid: 'souqnaa-app-icon',
        contentDisposition: 'inline',
      },
    ];
  }

  /**
   * Single source of truth for outgoing email logo rendering & optional inline attachments.
   * Defaults strictly to a publicly accessible HTTPS PNG URL (EMAIL_LOGO_URL).
   * Never emits "cid:" unless EMAIL_INLINE_LOGO_CID=true AND the matching inline attachment
   * buffer was loaded successfully.
   */
  private resolveLogoForPayload(
    cfg: EmailEngineConfig,
    explicitBrandLogoUrl?: unknown
  ): {
    brandLogoUrl: string;
    attachments?: EmailAttachmentPayload[];
    allowInlineCidLogo: boolean;
  } {
    if (typeof explicitBrandLogoUrl === 'string' && explicitBrandLogoUrl.trim()) {
      const candidate = explicitBrandLogoUrl.trim();
      if (isSafePublicHttpsLogoUrl(candidate)) {
        return {
          brandLogoUrl: candidate,
          attachments: undefined,
          allowInlineCidLogo: false,
        };
      }
    }

    if (cfg.inlineLogoCid) {
      const inlineAttachments = this.getBrandLogoAttachment();
      const logoCid = inlineAttachments?.[0]?.cid;
      if (inlineAttachments?.length && logoCid) {
        return {
          brandLogoUrl: `cid:${logoCid}`,
          attachments: inlineAttachments,
          allowInlineCidLogo: true,
        };
      }
    }

    return {
      brandLogoUrl: cfg.brandLogoUrl,
      attachments: undefined,
      allowInlineCidLogo: false,
    };
  }

  constructor(customAdapters?: Partial<Record<EmailProviderId, EmailAdapter>>) {
    this.adapters = {
      RESEND: customAdapters?.RESEND || resendEmailAdapter,
      SES: customAdapters?.SES || sesEmailAdapter,
      SMTP: customAdapters?.SMTP || smtpEmailAdapter,
    };
  }

  public setAdapter(providerId: EmailProviderId, adapter: EmailAdapter): void {
    this.adapters[providerId] = adapter;
  }

  public getAdapter(providerId: EmailProviderId): EmailAdapter {
    return this.adapters[providerId];
  }

  /**
   * Resolves deep links (including souqnaa:// mobile schemes) into universally clickable HTTPS URLs for email clients.
   */
  public resolveWebActionUrl(rawUrl?: string): string | undefined {
    if (!rawUrl || typeof rawUrl !== 'string') return undefined;
    const trimmed = rawUrl.trim();
    if (!trimmed) return undefined;

    if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
      return trimmed;
    }

    if (trimmed.startsWith('souqnaa-seller://')) {
      const pathPart = trimmed.replace('souqnaa-seller://', '').replace(/^\/+/, '');
      const base = config.domains.sellerBaseUrl.replace(/\/+$/, '');
      return `${base}/${pathPart}`;
    }

    if (trimmed.startsWith('souqnaa://')) {
      const pathPart = trimmed.replace('souqnaa://', '').replace(/^\/+/, '');
      if (pathPart.startsWith('seller/')) {
        const base = config.domains.sellerBaseUrl.replace(/\/+$/, '');
        return `${base}/${pathPart.slice('seller/'.length)}`;
      }
      if (pathPart.startsWith('admin/') || pathPart === 'admin') {
        const base = config.domains.adminBaseUrl.replace(/\/+$/, '');
        const sub = pathPart === 'admin' ? '' : pathPart.slice('admin/'.length);
        return sub ? `${base}/${sub}` : base;
      }
      const base = config.domains.webBaseUrl.replace(/\/+$/, '');
      return `${base}/${pathPart}`;
    }

    return undefined;
  }

  /**
   * Maps domain event types and categories across Customer, Seller, and Admin audiences
   * into one of the 14 canonical EmailTemplateKey templates while preserving existing mappings.
   */
  public resolveTemplateFromEvent(params: ProviderSendParams): EmailTemplateKey | undefined {
    const rawTemplate = (params.metadata?.emailTemplate || params.data?.emailTemplate) as EmailTemplateKey | undefined;
    if (rawTemplate) return rawTemplate;

    const eventType = String(params.metadata?.eventType || params.data?.eventType || '').toUpperCase();
    const category = String(params.category || params.metadata?.category || params.data?.category || '').toUpperCase();
    const recipientType = String(params.metadata?.recipientType || params.data?.recipientType || '').toUpperCase();

    // 0. Authentication & Account Lifecycle
    if (
      eventType.startsWith('EMAIL_VERIFICATION') ||
      eventType === 'ACCOUNT_VERIFICATION' ||
      eventType === 'VERIFY_EMAIL'
    ) {
      return 'EMAIL_VERIFICATION';
    }
    if (
      eventType.startsWith('PASSWORD_RESET') ||
      eventType === 'RESET_PASSWORD' ||
      eventType === 'FORGOT_PASSWORD'
    ) {
      return 'PASSWORD_RESET';
    }
    if (eventType === 'WELCOME') {
      return 'WELCOME';
    }
    if (
      eventType === 'LOGIN_SUCCESS' ||
      eventType === 'USER_LOGIN_SUCCESS' ||
      eventType === 'NEW_LOGIN'
    ) {
      return 'LOGIN_SUCCESS';
    }
    if (eventType.startsWith('MEMBERSHIP_') || eventType.startsWith('TIER_')) {
      return 'MEMBERSHIP_LEVEL';
    }

    // 1. Order Lifecycle
    if (
      eventType === 'ORDER_CREATED' ||
      eventType === 'ORDER_CONFIRMED' ||
      eventType === 'ORDER_ACCEPTED' ||
      eventType === 'ORDER_PROCESSING' ||
      eventType === 'ORDER_CANCELLED' ||
      eventType === 'DIGITAL_ORDER_FULFILLED'
    ) {
      return 'ORDER_CONFIRMATION';
    }
    if (eventType === 'ORDER_SHIPPED' || eventType === 'ORDER_READY_TO_SHIP' || eventType === 'ORDER_OUT_FOR_DELIVERY') {
      return 'ORDER_SHIPPED';
    }
    if (eventType === 'ORDER_DELIVERED') {
      return 'ORDER_DELIVERED';
    }

    // 2. Payments, Invoices & Wallets
    if (eventType === 'INVOICE_GENERATED' || eventType === 'ORDER_INVOICE') {
      return 'INVOICE';
    }
    if (
      recipientType !== 'ADMIN' &&
      category !== 'ADMIN' &&
      !eventType.includes('OUTAGE') &&
      (eventType.startsWith('PAYMENT_') || eventType.startsWith('COD_'))
    ) {
      return 'PAYMENT_RECEIPT';
    }
    if (
      recipientType !== 'SELLER' &&
      (eventType.startsWith('WALLET_') || eventType.startsWith('WITHDRAWAL_'))
    ) {
      return 'PAYMENT_RECEIPT';
    }

    // 3. Refunds & Disputes
    if (
      recipientType !== 'SELLER' &&
      recipientType !== 'ADMIN' &&
      (eventType.startsWith('REFUND_') || eventType.startsWith('DISPUTE_'))
    ) {
      return 'REFUND_COMPLETED';
    }
    if (eventType === 'REFUND_COMPLETED' || eventType === 'REFUND_ACCEPTED') {
      return 'REFUND_COMPLETED';
    }

    // 4. Coupons & Vouchers
    if (eventType.startsWith('COUPON_') || eventType === 'VOUCHER_ISSUED' || category === 'COUPON') {
      return 'VOUCHER';
    }

    // 5. Promotions, Flash Sales, Cart Recovery & Rewards
    if (
      eventType === 'REWARD_DAILY_CHECKIN' ||
      eventType === 'DAILY_CHECKIN' ||
      eventType === 'CHECK_IN_CLAIMED'
    ) {
      return 'DAILY_CHECKIN';
    }
    if (
      eventType.startsWith('REWARD_') ||
      eventType.startsWith('COINS_') ||
      category === 'REWARDS'
    ) {
      return 'COINS_REWARD';
    }
    if (
      eventType.startsWith('FLASH_SALE_') ||
      eventType === 'PRICE_DROPPED' ||
      eventType === 'BACK_IN_STOCK' ||
      eventType === 'LOW_STOCK' ||
      eventType.startsWith('CART_ABANDONMENT_')
    ) {
      return 'PROMOTION';
    }

    // 6. Broadcast Campaigns & Mega Campaigns
    if (
      eventType === 'BROADCAST_CAMPAIGN' ||
      eventType === 'MEGA_CAMPAIGN_STARTED' ||
      eventType === 'CAMPAIGN_STARTED' ||
      eventType === 'CAMPAIGN_ENDING'
    ) {
      return 'CAMPAIGN';
    }

    // 7. Seller Notifications (Orders, Verification, Settlements, Payouts, Disputes, Wallet)
    if (
      eventType.startsWith('SELLER_') ||
      eventType.startsWith('STORE_') ||
      recipientType === 'SELLER'
    ) {
      return 'SELLER_NOTIFICATION';
    }

    // 8. Security & Admin Alerts
    if (
      category === 'SECURITY' ||
      category === 'ADMIN' ||
      recipientType === 'ADMIN' ||
      eventType.startsWith('NEW_DEVICE') ||
      eventType.startsWith('PASSWORD_') ||
      eventType.startsWith('EMAIL_') ||
      eventType.startsWith('PHONE_') ||
      eventType.startsWith('SUSPICIOUS_') ||
      eventType === 'TWO_FACTOR_EVENT' ||
      eventType === 'DIGITAL_CODE_ACCESSED' ||
      eventType === 'ADMIN_ALERT' ||
      eventType === 'CRITICAL_SECURITY_INCIDENT' ||
      eventType === 'MAJOR_OUTAGE' ||
      eventType === 'PAYMENT_GATEWAY_OUTAGE' ||
      eventType === 'DATA_INTEGRITY_ALERT' ||
      eventType === 'SETTLEMENT_FAILURE' ||
      eventType === 'SELLER_DEBT_THRESHOLD' ||
      eventType === 'DEPOSIT_APPROVAL_REQUEST' ||
      eventType === 'NEW_SELLER_REGISTRATION' ||
      eventType === 'REFUND_DISPUTE' ||
      eventType === 'QUEUE_PROVIDER_FAILURE'
    ) {
      return 'SECURITY_ALERT';
    }

    return undefined;
  }

  private resolveDeterministicIdempotencyKey(
    params: ProviderSendParams,
    email: string,
    templateKey?: EmailTemplateKey
  ): string {
    const explicit =
      params.idempotencyKey ||
      params.metadata?.idempotencyKey ||
      params.data?.idempotencyKey;
    if (explicit) {
      return String(explicit).trim().slice(0, 200);
    }

    const emailHash = emailTrackingService.hashEmail(email).slice(0, 12);

    if (params.notificationId) {
      return `notif_${params.notificationId}_${emailHash}`;
    }

    if (params.correlationId) {
      return `corr_${params.correlationId}_${templateKey || 'DEFAULT'}_${emailHash}`;
    }

    const merged = { ...(params.data || {}), ...(params.metadata || {}) };
    if (merged.otpCode) {
      const otpHash = crypto.createHash('sha256').update(String(merged.otpCode)).digest('hex').slice(0, 10);
      return `otp_${templateKey || 'OTP'}_${emailHash}_${otpHash}`;
    }

    if (merged.invoiceNumber) {
      return `inv_${merged.invoiceNumber}_${emailHash}`;
    }

    return `email_${templateKey || 'DIRECT'}_${emailHash}_${crypto.randomUUID()}`;
  }

  private isPlaceholderCustomerName(val: unknown): boolean {
    if (typeof val !== 'string') return true;
    const trimmed = val.trim().toLowerCase();
    return (
      !trimmed ||
      trimmed === 'عميلنا العزيز' ||
      trimmed === 'عميل سوقناا' ||
      trimmed === 'valued customer' ||
      trimmed === 'valued user' ||
      trimmed === 'customer'
    );
  }

  private extractExplicitRecipientName(source?: Record<string, any>): string | undefined {
    if (!source || typeof source !== 'object') return undefined;
    const combined = [source.firstName, source.lastName]
      .filter((v) => typeof v === 'string' && v.trim())
      .join(' ')
      .trim();
    const candidates = [
      source.name,
      source.customerName,
      source.userName,
      source.fullName,
      source.recipientName,
      combined,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && !this.isPlaceholderCustomerName(candidate)) {
        return candidate.trim();
      }
    }
    return undefined;
  }

  private async resolveRecipient(params: ProviderSendParams): Promise<{ email?: string; name?: string }> {
    let email = params.recipientEmail || params.data?.recipientEmail || params.metadata?.recipientEmail;
    let recipientName =
      this.extractExplicitRecipientName(params.data) ||
      this.extractExplicitRecipientName(params.metadata);

    if ((!email || !recipientName) && params.recipientId && params.recipientId !== 'direct') {
      try {
        const user = await prisma.user.findUnique({
          where: { id: params.recipientId },
          select: { email: true, firstName: true, lastName: true },
        });
        if (!email && user?.email) email = user.email;
        if (!recipientName && user) {
          const fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim();
          if (!this.isPlaceholderCustomerName(fullName)) {
            recipientName = fullName;
          }
        }
      } catch (_) {}
    }

    // Fallback: when called directly with only an email (e.g., EMAIL_VERIFICATION OTP or password reset),
    // resolve the customer's real name by looking up their user profile via email.
    if (!recipientName && email) {
      const cleanEmail = String(email).trim().toLowerCase();
      try {
        let user = await prisma.user.findUnique({
          where: { email: cleanEmail },
          select: { firstName: true, lastName: true },
        });
        if (!user && typeof prisma.user.findFirst === 'function') {
          user = await prisma.user.findFirst({
            where: { email: { equals: String(email).trim(), mode: 'insensitive' } },
            select: { firstName: true, lastName: true },
          });
        }
        if (user) {
          const fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim();
          if (!this.isPlaceholderCustomerName(fullName)) {
            recipientName = fullName;
          }
        }
      } catch (_) {}
    }

    // Fallback: resolve customer name from linked order / shipping address if still missing
    if (!recipientName) {
      const orderId =
        params.data?.orderId ||
        params.metadata?.orderId ||
        (params.entityType === 'order' ? params.entityId : undefined);
      if (orderId) {
        try {
          const order = await prisma.order.findUnique({
            where: { id: String(orderId) },
            select: {
              user: { select: { firstName: true, lastName: true } },
              deliveryAddress: { select: { recipientName: true } },
            },
          });
          const orderUserName = order?.user
            ? `${order.user.firstName || ''} ${order.user.lastName || ''}`.trim()
            : '';
          const candidate =
            (!this.isPlaceholderCustomerName(orderUserName) ? orderUserName : '') ||
            (!this.isPlaceholderCustomerName(order?.deliveryAddress?.recipientName)
              ? String(order?.deliveryAddress?.recipientName).trim()
              : '');
          if (candidate) {
            recipientName = candidate;
          }
        } catch (_) {}
      }
    }

    return {
      email: email ? String(email).trim() : undefined,
      name: recipientName ? String(recipientName).trim() : undefined,
    };
  }

  private async resolveStoreContext(
    params: ProviderSendParams
  ): Promise<{ storeName?: string; items?: any[] }> {
    const mergedData = { ...(params.data || {}), ...(params.metadata || {}) };
    let storeName: string | undefined =
      typeof mergedData.storeName === 'string' && mergedData.storeName.trim()
        ? mergedData.storeName.trim()
        : typeof mergedData.sellerName === 'string' && mergedData.sellerName.trim()
          ? mergedData.sellerName.trim()
          : undefined;
    let items: any[] | undefined = Array.isArray(mergedData.items) ? mergedData.items : undefined;

    try {
      const sellerOrderId = mergedData.sellerOrderId ? String(mergedData.sellerOrderId).trim() : '';
      const orderId =
        mergedData.orderId ||
        (params.entityType === 'order' ? params.entityId : undefined);

      if ((!storeName || !items) && sellerOrderId) {
        const so = await prisma.sellerOrder.findUnique({
          where: { id: sellerOrderId },
          include: {
            seller: { include: { stores: { select: { name: true }, take: 1 } } },
            items: {
              include: {
                product: { select: { nameAr: true, nameEn: true } },
                variant: { select: { nameAr: true, nameEn: true } },
              },
            },
          },
        });
        if (!storeName && so?.seller?.stores?.[0]?.name) {
          storeName = so.seller.stores[0].name;
        }
        if (!items && so?.items?.length) {
          const soStore = so.seller?.stores?.[0]?.name;
          items = so.items.map((it: any) => ({
            name: it.product?.nameAr || it.product?.nameEn || it.productName || 'منتج',
            variant: it.variant?.nameAr || it.variant?.nameEn || undefined,
            quantity: it.quantity,
            price: Number(it.unitPrice ?? it.price ?? 0),
            total: Number(it.totalPrice ?? it.total ?? Number(it.unitPrice ?? 0) * it.quantity),
            storeName: soStore || undefined,
          }));
        }
      } else if ((!storeName || !items) && orderId) {
        const order = await prisma.order.findUnique({
          where: { id: String(orderId) },
          include: {
            sellerOrders: {
              include: {
                seller: { include: { stores: { select: { name: true }, take: 1 } } },
                items: {
                  include: {
                    product: { select: { nameAr: true, nameEn: true } },
                    variant: { select: { nameAr: true, nameEn: true } },
                  },
                },
              },
            },
          },
        });
        if (order?.sellerOrders?.length) {
          const storeNames = Array.from(
            new Set(
              order.sellerOrders
                .map((so) => so.seller?.stores?.[0]?.name?.trim())
                .filter((n): n is string => Boolean(n))
            )
          );
          if (!storeName && storeNames.length > 0) {
            storeName = storeNames.join('، ');
          }
          if (!items) {
            const collected: any[] = [];
            for (const so of order.sellerOrders) {
              const soStore = so.seller?.stores?.[0]?.name?.trim();
              for (const it of so.items || []) {
                collected.push({
                  name: it.product?.nameAr || it.product?.nameEn || 'منتج',
                  variant: it.variant?.nameAr || it.variant?.nameEn || undefined,
                  quantity: it.quantity,
                  price: Number(it.unitPrice ?? 0),
                  total: Number(it.totalPrice ?? Number(it.unitPrice ?? 0) * it.quantity),
                  storeName: soStore || undefined,
                });
              }
            }
            if (collected.length > 0) items = collected;
          }
        }
      } else if (!storeName && (mergedData.sellerId || mergedData.recipientType === 'SELLER') && params.recipientId && params.recipientId !== 'direct') {
        const store = await prisma.store.findFirst({
          where: mergedData.sellerId
            ? { sellerId: String(mergedData.sellerId) }
            : { seller: { userId: params.recipientId } },
          select: { name: true },
        });
        if (store?.name) {
          storeName = store.name;
        }
      }
    } catch (_) {}

    return { storeName, items };
  }

  private buildRenderedEmail(
    params: ProviderSendParams,
    email: string,
    recipientName?: string,
    resolvedStore?: { storeName?: string; items?: any[] },
    resolvedLogo?: { brandLogoUrl: string; allowInlineCidLogo: boolean }
  ): { templateKey?: EmailTemplateKey; locale: LocaleCode; subject: string; html: string; text: string } {
    const mergedData = { ...(params.data || {}), ...(params.metadata || {}) };
    const templateKey = this.resolveTemplateFromEvent(params);
    const locale: LocaleCode = (mergedData.locale as LocaleCode) === 'en' ? 'en' : 'ar';
    const effectiveLogo =
      resolvedLogo || this.resolveLogoForPayload(resolveEmailConfig(), mergedData.brandLogoUrl);

    const resolvedActionUrl =
      this.resolveWebActionUrl(mergedData.actionUrl || params.content.deepLink) ||
      undefined;

    const templateData: EmailTemplateData = {
      ...mergedData,
      name:
        recipientName ||
        this.extractExplicitRecipientName(mergedData) ||
        (locale === 'ar' ? 'عميلنا العزيز' : 'Valued Customer'),
      email,
      eventType: mergedData.eventType,
      orderId: mergedData.orderId || params.content.deepLink?.split('/').pop(),
      orderNumber:
        mergedData.orderNumber ||
        (mergedData.orderId ? String(mergedData.orderId).slice(0, 8).toUpperCase() : undefined),
      totalAmount:
        mergedData.totalAmount !== undefined
          ? Number(mergedData.totalAmount)
          : mergedData.amount !== undefined
            ? Number(mergedData.amount)
            : undefined,
      currency: mergedData.currency || (locale === 'ar' ? 'ر.ي' : 'YER'),
      subtotal: mergedData.subtotal !== undefined ? Number(mergedData.subtotal) : undefined,
      deliveryFee: mergedData.deliveryFee !== undefined ? Number(mergedData.deliveryFee) : undefined,
      discount: mergedData.discount !== undefined ? Number(mergedData.discount) : undefined,
      paymentMethod:
        mergedData.paymentMethod ||
        (locale === 'ar' ? 'الدفع عند الاستلام' : 'Cash on Delivery'),
      transactionId: mergedData.transactionId || mergedData.referenceId,
      paidAt:
        mergedData.paidAt ||
        (mergedData.createdAt
          ? new Date(mergedData.createdAt).toLocaleDateString(locale === 'ar' ? 'ar-YE' : 'en-US')
          : undefined),
      invoiceNumber:
        mergedData.invoiceNumber ||
        (mergedData.orderNumber ? `INV-${String(mergedData.orderNumber).replace('#', '')}` : undefined),
      storeName: resolvedStore?.storeName || mergedData.storeName || mergedData.sellerName,
      items: resolvedStore?.items || mergedData.items,
      trackingNumber: mergedData.trackingNumber,
      carrierName: mergedData.carrierName || (locale === 'ar' ? 'مندوب سوقناا' : 'Souqnaa Express'),
      shippingAddress: mergedData.shippingAddress || mergedData.deliveryAddress,
      refundAmount:
        mergedData.refundAmount !== undefined
          ? Number(mergedData.refundAmount)
          : mergedData.amount !== undefined
            ? Number(mergedData.amount)
            : undefined,
      refundReason: mergedData.refundReason || mergedData.reason || mergedData.resolution,
      refundId: mergedData.refundId || mergedData.refundNumber || mergedData.disputeId,
      voucherCode: mergedData.voucherCode || mergedData.couponCode,
      discountValue: mergedData.discountValue,
      minSpend: mergedData.minSpend,
      expiresAt: mergedData.expiresAt || mergedData.expiryDate,
      promotionTitle: mergedData.promotionTitle || (locale === 'ar' ? params.content.titleAr : params.content.titleEn),
      promotionDescription:
        mergedData.promotionDescription ||
        (locale === 'ar' ? params.content.bodyAr : params.content.bodyEn),
      campaignName:
        mergedData.campaignName ||
        (locale === 'ar' ? mergedData.campaignTitleAr || params.content.titleAr : mergedData.campaignTitleEn || params.content.titleEn),
      campaignDiscount:
        mergedData.campaignDiscount ||
        (mergedData.discountPercentage ? `${mergedData.discountPercentage}%` : undefined),
      sellerTitle:
        mergedData.sellerTitle ||
        (locale === 'ar' ? params.content.titleAr : params.content.titleEn),
      sellerMessage:
        mergedData.sellerMessage ||
        (locale === 'ar' ? params.content.bodyAr : params.content.bodyEn),
      alertType:
        mergedData.alertType ||
        (locale === 'ar' ? mergedData.titleAr || params.content.titleAr : mergedData.titleEn || params.content.titleEn) ||
        mergedData.eventType,
      alertMessage:
        mergedData.alertMessage ||
        (locale === 'ar' ? mergedData.messageAr || params.content.bodyAr : mergedData.messageEn || params.content.bodyEn),
      ipAddress: mergedData.ipAddress,
      deviceInfo: mergedData.deviceInfo,
      location: mergedData.location,
      loginMethod: mergedData.loginMethod,
      tierCode: mergedData.tierCode,
      tierLevel: mergedData.tierLevel !== undefined ? Number(mergedData.tierLevel) : undefined,
      tierName:
        mergedData.tierName ||
        (locale === 'ar' ? mergedData.tierNameAr : mergedData.tierNameEn),
      tierNameAr: mergedData.tierNameAr,
      tierNameEn: mergedData.tierNameEn,
      previousTierName:
        mergedData.previousTierName ||
        (locale === 'ar' ? mergedData.previousTierNameAr : mergedData.previousTierNameEn),
      coinsMultiplier: mergedData.coinsMultiplier,
      benefits:
        Array.isArray(mergedData.benefits)
          ? mergedData.benefits
          : (locale === 'ar' ? mergedData.benefitsAr : mergedData.benefitsEn),
      membershipStatus: mergedData.membershipStatus,
      validUntil: mergedData.validUntil,
      coins: mergedData.coins !== undefined ? Number(mergedData.coins) : undefined,
      coinsAmount: mergedData.coinsAmount !== undefined ? Number(mergedData.coinsAmount) : undefined,
      streak: mergedData.streak !== undefined ? Number(mergedData.streak) : undefined,
      longestStreak: mergedData.longestStreak !== undefined ? Number(mergedData.longestStreak) : undefined,
      dayIndex: mergedData.dayIndex !== undefined ? Number(mergedData.dayIndex) : undefined,
      coinsBalance: mergedData.coinsBalance !== undefined ? Number(mergedData.coinsBalance) : undefined,
      missionTitle: mergedData.missionTitle,
      rewardTitle:
        mergedData.rewardTitle ||
        (locale === 'ar' ? mergedData.titleAr || params.content.titleAr : mergedData.titleEn || params.content.titleEn),
      rewardMessage:
        mergedData.rewardMessage ||
        (locale === 'ar' ? mergedData.bodyAr || params.content.bodyAr : mergedData.bodyEn || params.content.bodyEn),
      expiryDays: mergedData.expiryDays !== undefined ? Number(mergedData.expiryDays) : undefined,
      discountAmount: mergedData.discountAmount !== undefined ? Number(mergedData.discountAmount) : undefined,
      actionUrl: resolvedActionUrl,
      brandLogoUrl: effectiveLogo.brandLogoUrl,
      allowInlineCidLogo: effectiveLogo.allowInlineCidLogo,
      title: locale === 'ar' ? params.content.titleAr : params.content.titleEn,
      body: locale === 'ar' ? params.content.bodyAr : params.content.bodyEn,
    };

    if (templateKey) {
      const rendered = renderEmailTemplate(templateKey, locale, templateData);
      return {
        templateKey,
        locale,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      };
    }

    const fallbackSubject =
      (locale === 'ar' ? params.content.titleAr : params.content.titleEn) || 'SOUQNAA Notification';
    const fallbackBody =
      (locale === 'ar' ? params.content.bodyAr : params.content.bodyEn) || '';
    const rendered = renderEmailTemplate('WELCOME', locale, {
      name: recipientName,
      promotionTitle: fallbackSubject,
      promotionDescription: fallbackBody,
      actionUrl: resolvedActionUrl,
      brandLogoUrl: effectiveLogo.brandLogoUrl,
      allowInlineCidLogo: effectiveLogo.allowInlineCidLogo,
    });

    return {
      templateKey: undefined,
      locale,
      subject: fallbackSubject || rendered.subject,
      html: rendered.html,
      text: fallbackBody || rendered.text,
    };
  }

  private resolveProviderChain(mode: EmailProviderSelectionMode): {
    primary: EmailProviderId;
    secondary: EmailProviderId | null;
  } {
    switch (mode) {
      case 'RESEND_ONLY':
        return { primary: 'RESEND', secondary: null };
      case 'SES_ONLY':
        return { primary: 'SES', secondary: null };
      case 'RESEND_PRIMARY_SES_FALLBACK':
        return { primary: 'RESEND', secondary: 'SES' };
      case 'SES_PRIMARY_RESEND_FALLBACK':
        return { primary: 'SES', secondary: 'RESEND' };
      case 'SMTP_ONLY':
        return { primary: 'SMTP', secondary: null };
      case 'SANDBOX':
      default:
        return { primary: 'RESEND', secondary: 'SES' };
    }
  }

  private getProviderMaxSendRate(providerId: EmailProviderId): number {
    const cfg = resolveEmailConfig();
    if (providerId === 'RESEND') return cfg.resend.maxSendRate;
    if (providerId === 'SES') return sesEmailAdapter.getEffectiveMaxSendRate();
    return 20;
  }

  private getProviderRetries(providerId: EmailProviderId): number {
    const cfg = resolveEmailConfig();
    if (providerId === 'RESEND') return cfg.resend.maxRetries;
    if (providerId === 'SES') return cfg.ses.maxRetries;
    return cfg.smtp.maxRetries;
  }

  private getProviderTimeout(providerId: EmailProviderId): number {
    const cfg = resolveEmailConfig();
    if (providerId === 'RESEND') return cfg.resend.timeoutMs;
    if (providerId === 'SES') return cfg.ses.timeoutMs;
    return cfg.smtp.timeoutMs;
  }

  private async ensureDeliveryRecord(
    params: ProviderSendParams,
    initialProvider: string
  ): Promise<string | undefined> {
    const existingId = params.metadata?.deliveryId || params.data?.deliveryId;
    if (existingId) return String(existingId);

    // Only create a standalone NotificationDelivery row when invoked directly (outside NotificationDeliveryService)
    if (params.metadata?.skipDeliveryRecord || params.data?.skipDeliveryRecord) {
      return undefined;
    }

    try {
      const created = await prisma.notificationDelivery.create({
        data: {
          notificationId: params.notificationId || null,
          recipientId: params.recipientId || 'direct',
          channel: NotificationChannel.EMAIL,
          provider: initialProvider,
          status: NotificationDeliveryStatus.PROCESSING,
          attemptCount: 1,
        },
      });
      return created.id;
    } catch (_) {
      return undefined;
    }
  }

  private async finalizeDeliveryRecord(
    deliveryId: string | undefined,
    notificationId: string | undefined,
    data: {
      provider: string;
      status: NotificationDeliveryStatus;
      error?: string;
      messageId?: string;
      idempotencyKey?: string;
      failoverFrom?: string;
    }
  ): Promise<void> {
    if (deliveryId) {
      try {
        await prisma.notificationDelivery.update({
          where: { id: deliveryId },
          data: {
            provider: data.provider,
            status: data.status,
            sentAt: data.status === NotificationDeliveryStatus.SENT ? new Date() : undefined,
            lastError: data.error ? data.error.slice(0, 500) : null,
          },
        });
      } catch (_) {}
    }

    if (notificationId && data.messageId) {
      try {
        const emailMeta = {
          provider: data.provider,
          messageId: data.messageId,
          idempotencyKey: data.idempotencyKey,
          status: data.status,
          failoverFrom: data.failoverFrom,
          updatedAt: new Date().toISOString(),
        };
        await prisma.$executeRaw`
          UPDATE "Notification"
          SET "metadata" = jsonb_set(
            CASE
              WHEN "metadata" IS NOT NULL AND LEFT(BTRIM("metadata"), 1) = '{'
                THEN "metadata"::jsonb
              ELSE '{}'::jsonb
            END,
            '{email}',
            ${JSON.stringify(emailMeta)}::jsonb,
            true
          )::text
          WHERE "id" = ${notificationId}
        `;
      } catch (_) {}
    }
  }

  private async triggerCircuitTripAdminAlert(providerId: EmailProviderId, lastError: string): Promise<void> {
    if (process.env.EMAIL_SUPPRESS_CIRCUIT_ADMIN_ALERT === 'true') {
      return;
    }
    try {
      const { adminNotificationRouter } = await import('../services/admin-notification-router.service');
      await adminNotificationRouter.routeAndDispatch({
        eventType: 'QUEUE_PROVIDER_FAILURE',
        category: 'ADMIN' as any,
        priority: 'P1',
        titleAr: `تنبيه: تعطل مزود البريد الإلكتروني (${providerId})`,
        titleEn: `Alert: Email provider circuit opened (${providerId})`,
        messageAr: `تم تفعيل قاطع الدائرة لمزود البريد ${providerId} بسبب تكرار الأخطاء: ${lastError}`,
        messageEn: `Circuit breaker opened for email provider ${providerId} due to repeated failures: ${lastError}`,
        incidentId: `email_circuit_${providerId}_${Math.floor(Date.now() / 300000)}`,
        data: {
          provider: providerId,
          skipEmailChannel: true, // Prevent recursive email dispatch while email provider is degraded
        },
      });
    } catch (_) {}
  }

  /**
   * Executes sending through a single provider with per-provider rate-limiting and retry policy.
   * Never retries permanent errors or non-idempotent ambiguous timeouts.
   */
  private async executeProviderAttempt(
    providerId: EmailProviderId,
    payload: EmailSendPayload,
    priority?: string
  ): Promise<EmailAdapterSendResult> {
    const adapter = this.adapters[providerId];
    if (!adapter) {
      return {
        success: false,
        provider: providerId,
        transport: 'REST_API',
        idempotencyKey: payload.idempotencyKey,
        error: `No adapter registered for provider ${providerId}`,
        classification: {
          code: 'PROVIDER_NOT_CONFIGURED',
          retryableSameProvider: false,
          failoverEligible: true,
          ambiguous: false,
          permanentGlobal: false,
          permanentOnProvider: true,
        },
        latencyMs: 0,
      };
    }

    if (!adapter.isConfigured()) {
      return {
        success: false,
        provider: providerId,
        transport: providerId === 'SES' ? 'AWS_SDK' : providerId === 'SMTP' ? 'SMTP' : 'REST_API',
        idempotencyKey: payload.idempotencyKey,
        error: `Email provider ${providerId} is not configured`,
        classification: {
          code: 'PROVIDER_NOT_CONFIGURED',
          retryableSameProvider: false,
          failoverEligible: true,
          ambiguous: false,
          permanentGlobal: false,
          permanentOnProvider: true,
        },
        latencyMs: 0,
      };
    }

    if (emailTrackingService.isCircuitOpen(providerId)) {
      return {
        success: false,
        provider: providerId,
        transport: providerId === 'SES' ? 'AWS_SDK' : 'REST_API',
        idempotencyKey: payload.idempotencyKey,
        error: `Circuit breaker is OPEN for ${providerId}`,
        classification: {
          code: 'CIRCUIT_OPEN',
          retryableSameProvider: false,
          failoverEligible: true,
          ambiguous: false,
          permanentGlobal: false,
          permanentOnProvider: false,
          statusCode: 503,
        },
        latencyMs: 0,
      };
    }

    // Per-provider sliding-window rate limit guard
    const maxRate = this.getProviderMaxSendRate(providerId);
    const slot = await emailTrackingService.acquireProviderSendSlot(providerId, maxRate);
    if (!slot.allowed) {
      const isUrgent = priority === 'P0' || priority === 'P1' || priority === 'URGENT' || priority === 'HIGH';
      if (!isUrgent && slot.waitMs && slot.waitMs <= 1100) {
        await new Promise((r) => setTimeout(r, slot.waitMs));
        const retrySlot = await emailTrackingService.acquireProviderSendSlot(providerId, maxRate);
        if (!retrySlot.allowed) {
          return {
            success: false,
            provider: providerId,
            transport: providerId === 'SES' ? 'AWS_SDK' : 'REST_API',
            idempotencyKey: payload.idempotencyKey,
            error: `Local send rate limit reached for ${providerId} (${maxRate}/sec)`,
            classification: {
              code: 'RATE_LIMITED',
              retryableSameProvider: false,
              failoverEligible: true,
              ambiguous: false,
              permanentGlobal: false,
              permanentOnProvider: false,
              statusCode: 429,
              retryAfterMs: retrySlot.waitMs,
            },
            latencyMs: 0,
          };
        }
      } else {
        return {
          success: false,
          provider: providerId,
          transport: providerId === 'SES' ? 'AWS_SDK' : 'REST_API',
          idempotencyKey: payload.idempotencyKey,
          error: `Local send rate limit reached for ${providerId} (${maxRate}/sec)`,
          classification: {
            code: 'RATE_LIMITED',
            retryableSameProvider: false,
            failoverEligible: true,
            ambiguous: false,
            permanentGlobal: false,
            permanentOnProvider: false,
            statusCode: 429,
            retryAfterMs: slot.waitMs,
          },
          latencyMs: 0,
        };
      }
    }

    const maxRetries =
      emailTrackingService.getCircuitState(providerId) === 'HALF_OPEN'
        ? 0
        : this.getProviderRetries(providerId);
    const timeoutMs = this.getProviderTimeout(providerId);
    let lastResult!: EmailAdapterSendResult;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      lastResult = await adapter.send(payload, { timeoutMs });

      if (lastResult.success) {
        emailTrackingService.recordProviderSuccess(providerId, lastResult.latencyMs);
        return lastResult;
      }

      const cls = lastResult.classification;
      const errCode: EmailErrorCode = cls?.code || 'UNKNOWN_ERROR';
      const { circuitTripped } = emailTrackingService.recordProviderFailure(
        providerId,
        errCode,
        lastResult.error || 'Provider error',
        lastResult.latencyMs
      );
      if (circuitTripped) {
        void this.triggerCircuitTripAdminAlert(providerId, lastResult.error || errCode);
      }

      if (!cls?.retryableSameProvider || attempt >= maxRetries) {
        break;
      }

      const baseDelay = cls.retryAfterMs
        ? Math.min(2000, cls.retryAfterMs)
        : Math.min(2000, 200 * Math.pow(2, attempt));
      const jitter = Math.floor(Math.random() * 50);
      await new Promise((r) => setTimeout(r, baseDelay + jitter));
    }

    return lastResult;
  }

  async send(params: ProviderSendParams): Promise<ProviderSendResult> {
    const cfg = resolveEmailConfig();
    const correlationId =
      params.correlationId ||
      (params.metadata?.correlationId as string) ||
      (params.data?.correlationId as string) ||
      undefined;

    // 1. Resolve recipient email & name
    const { email, name: recipientName } = await this.resolveRecipient(params);
    if (!email || email.endsWith('@social.souqna.ye')) {
      return {
        success: true,
        provider: this.providerName,
        channel: this.channel,
        messageId: email ? 'placeholder_email_noop' : 'no_email_noop',
        correlationId,
      };
    }

    // 1.5 Resolve real seller store name & items when missing from event payload
    const resolvedStore = await this.resolveStoreContext(params);

    // 2. Render provider-independent Shopee-inspired template with verified logo source
    const mergedLogoInput = (params.data?.brandLogoUrl ?? params.metadata?.brandLogoUrl);
    const resolvedLogo = this.resolveLogoForPayload(cfg, mergedLogoInput);
    const rendered = this.buildRenderedEmail(params, email, recipientName, resolvedStore, resolvedLogo);
    const idempotencyKey = this.resolveDeterministicIdempotencyKey(params, email, rendered.templateKey);

    // 3. Suppression list check (bounces & spam complaints)
    const suppressed = await emailTrackingService.isSuppressed(email);
    if (suppressed) {
      emailTrackingService.recordSuppressedSkip();
      return {
        success: false,
        provider: this.providerName,
        channel: this.channel,
        error: `Recipient suppressed (${suppressed.eventType}): ${suppressed.reason}`,
        errorCode: 'SUPPRESSED_RECIPIENT',
        statusCode: 400,
        suppressed: true,
        permanentError: true,
        retryable: false,
        correlationId,
      };
    }

    // 4. Check idempotency / duplicate prevention state
    const existingIdemp = await emailTrackingService.getIdempotencyRecord(idempotencyKey);
    if (existingIdemp && (existingIdemp.state === 'SENT' || existingIdemp.state === 'DELIVERED')) {
      emailTrackingService.recordDuplicatePrevented();
      return {
        success: true,
        provider: `EMAIL_${existingIdemp.provider || cfg.primaryProvider}`,
        channel: this.channel,
        messageId: existingIdemp.providerMessageId || `dedup_${idempotencyKey}`,
        deduplicated: true,
        providerAccepted: true,
        deliveryId: existingIdemp.deliveryId,
        correlationId,
      };
    }

    // 5. Handle Sandbox Mode when explicitly enabled OR when no providers are configured in non-production
    const { primary, secondary } = this.resolveProviderChain(cfg.mode);
    const primaryConfigured = this.adapters[primary]?.isConfigured() ?? false;
    const secondaryConfigured = secondary ? (this.adapters[secondary]?.isConfigured() ?? false) : false;

    const shouldUseSandbox =
      cfg.mode === 'SANDBOX' ||
      process.env.EMAIL_SANDBOX === 'true' ||
      process.env.SMTP_SANDBOX === 'true' ||
      (process.env.NODE_ENV !== 'production' &&
        !primaryConfigured &&
        !secondaryConfigured &&
        process.env.EMAIL_FAIL_ON_UNCONFIGURED !== 'true');

    if (shouldUseSandbox) {
      const simulatedId = `email_sim_${Date.now()}_${Math.random().toString(36).substring(7)}`;
      const deliveryId = await this.ensureDeliveryRecord(params, 'EMAIL_SANDBOX');
      await emailTrackingService.saveIdempotencyRecord({
        idempotencyKey,
        state: 'SENT',
        provider: primary,
        providerMessageId: simulatedId,
        deliveryId,
        notificationId: params.notificationId,
        recipientEmail: email,
        updatedAt: new Date().toISOString(),
      });
      await this.finalizeDeliveryRecord(deliveryId, params.notificationId, {
        provider: 'EMAIL_SANDBOX',
        status: NotificationDeliveryStatus.SENT,
        messageId: simulatedId,
        idempotencyKey,
      });
      console.log(
        `[Email Engine (Sandbox)] To: ${emailTrackingService.maskEmail(email)} | Template: ${rendered.templateKey || 'DEFAULT'} | Mode: ${cfg.mode}`
      );
      return {
        success: true,
        provider: 'EMAIL_SANDBOX',
        channel: this.channel,
        messageId: simulatedId,
        deliveryId,
        providerAccepted: true,
        correlationId,
      };
    }

    // 6. Create/resolve delivery record
    const deliveryId = await this.ensureDeliveryRecord(params, `EMAIL_${primary}`);

    // 7. Ambiguous Timeout Reconciliation Guard:
    // If a previous attempt left this email in AMBIGUOUS state, reconcile BEFORE attempting any send or failover.
    if (existingIdemp?.state === 'AMBIGUOUS' && existingIdemp.lockedProvider) {
      const reconciliation = await emailTrackingService.reconcileAmbiguousDelivery({
        idempotencyKey,
        primaryProvider: existingIdemp.lockedProvider,
        providerMessageId: existingIdemp.providerMessageId,
        waitMs: 0,
      });

      if (reconciliation.outcome === 'CONFIRMED_ACCEPTED') {
        emailTrackingService.recordDuplicatePrevented();
        await emailTrackingService.saveIdempotencyRecord({
          ...existingIdemp,
          state: 'SENT',
          providerMessageId: reconciliation.messageId || existingIdemp.providerMessageId,
          updatedAt: new Date().toISOString(),
        });
        await this.finalizeDeliveryRecord(deliveryId, params.notificationId, {
          provider: `EMAIL_${existingIdemp.lockedProvider}`,
          status: NotificationDeliveryStatus.SENT,
          messageId: reconciliation.messageId || existingIdemp.providerMessageId,
          idempotencyKey,
        });
        return {
          success: true,
          provider: `EMAIL_${existingIdemp.lockedProvider}`,
          channel: this.channel,
          messageId: reconciliation.messageId || existingIdemp.providerMessageId,
          deduplicated: true,
          providerAccepted: true,
          deliveryId,
          correlationId,
        };
      }

      if (reconciliation.outcome === 'STILL_AMBIGUOUS') {
        // Only Resend supports Idempotency-Key safe same-provider retry; cross-provider fallback remains blocked!
        if (existingIdemp.lockedProvider !== 'RESEND') {
          emailTrackingService.recordAmbiguousFallbackBlocked();
          return {
            success: false,
            provider: `EMAIL_${existingIdemp.lockedProvider}`,
            channel: this.channel,
            error: `Ambiguous timeout on ${existingIdemp.lockedProvider} unresolved; resend/failover blocked to prevent duplicate email`,
            errorCode: 'AMBIGUOUS_TIMEOUT',
            statusCode: 504,
            ambiguous: true,
            retryable: false,
            failoverAttempted: false,
            deliveryId,
            correlationId,
          };
        }
      }
    }

    const fromEmailForProvider = (pid: EmailProviderId) =>
      pid === 'RESEND'
        ? cfg.resend.fromEmail
        : pid === 'SES'
          ? cfg.ses.fromEmail
          : cfg.fromAddress;

    const categoryUpper = String(params.category || params.data?.category || 'SYSTEM').toUpperCase();
    const isMarketing = ['PROMOTION', 'FLASH_SALE', 'MEGA_CAMPAIGN', 'CART_ABANDONMENT'].includes(categoryUpper);
    const marketingHeaders: Record<string, string> = isMarketing
      ? {
          'List-Unsubscribe': `<${config.domains.webBaseUrl.replace(/\/+$/, '')}/notifications/preferences>, <mailto:unsubscribe@souqnaa.com>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        }
      : {};

    const inlineAttachments = resolvedLogo.attachments;

    const buildPayloadForProvider = (pid: EmailProviderId): EmailSendPayload => ({
      to: email,
      fromEmail: fromEmailForProvider(pid),
      fromName: cfg.fromName,
      replyTo: params.replyTo || cfg.replyTo,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      idempotencyKey,
      correlationId,
      category: categoryUpper,
      priority: params.priority || params.data?.priority,
      templateKey: rendered.templateKey,
      recipientType: String(params.metadata?.recipientType || params.data?.recipientType || 'CUSTOMER'),
      recipientId: params.recipientId,
      notificationId: params.notificationId,
      tags: params.tags,
      headers: marketingHeaders,
      ...(inlineAttachments ? { attachments: inlineAttachments } : {}),
    });

    // If locked onto Resend due to prior ambiguous timeout, ONLY attempt Resend with same Idempotency-Key
    const targetPrimary: EmailProviderId =
      existingIdemp?.state === 'AMBIGUOUS' && existingIdemp.lockedProvider
        ? existingIdemp.lockedProvider
        : primary;
    const allowSecondary =
      existingIdemp?.state === 'AMBIGUOUS'
        ? null
        : secondary;

    await emailTrackingService.saveIdempotencyRecord({
      idempotencyKey,
      state: 'PENDING',
      provider: targetPrimary,
      deliveryId,
      notificationId: params.notificationId,
      recipientEmail: email,
      updatedAt: new Date().toISOString(),
    });

    // 8. Attempt Primary Provider
    const primaryRes = await this.executeProviderAttempt(
      targetPrimary,
      buildPayloadForProvider(targetPrimary),
      params.priority
    );

    if (primaryRes.success) {
      const providerLabel = `EMAIL_${primaryRes.provider}`;
      await emailTrackingService.saveIdempotencyRecord(
        {
          idempotencyKey,
          state: 'SENT',
          provider: primaryRes.provider,
          providerMessageId: primaryRes.messageId,
          deliveryId,
          notificationId: params.notificationId,
          recipientEmail: email,
          updatedAt: new Date().toISOString(),
        },
        true
      );
      if (primaryRes.messageId) {
        const orderRef =
          params.entityType === 'ORDER'
            ? params.entityId
            : (params.data?.orderId || params.data?.orderNumber || params.metadata?.orderId || params.metadata?.orderNumber);
        await emailTrackingService.recordMessageReference({
          provider: primaryRes.provider,
          providerMessageId: primaryRes.messageId,
          idempotencyKey,
          deliveryId,
          notificationId: params.notificationId,
          recipientEmail: email,
          subject: rendered.subject,
          eventType: String(params.metadata?.eventType || params.data?.eventType || rendered.templateKey || 'CUSTOM'),
          audience: String(params.metadata?.recipientType || params.data?.recipientType || 'CUSTOMER'),
          templateKey: rendered.templateKey,
          orderId: orderRef ? String(orderRef) : undefined,
          status: 'SENT',
          createdAt: new Date().toISOString(),
        });
      }
      await this.finalizeDeliveryRecord(deliveryId, params.notificationId, {
        provider: providerLabel,
        status: NotificationDeliveryStatus.SENT,
        messageId: primaryRes.messageId,
        idempotencyKey,
      });

      return {
        success: true,
        provider: providerLabel,
        channel: this.channel,
        messageId: primaryRes.messageId,
        providerAccepted: true,
        deliveryId,
        rawStatus: primaryRes.rawStatus,
        correlationId,
      };
    }

    // 9. Handle Ambiguous Timeout on Primary Provider
    if (primaryRes.classification?.ambiguous) {
      await emailTrackingService.saveIdempotencyRecord(
        {
          idempotencyKey,
          state: 'AMBIGUOUS',
          provider: targetPrimary,
          lockedProvider: targetPrimary,
          deliveryId,
          notificationId: params.notificationId,
          recipientEmail: email,
          errorCode: 'AMBIGUOUS_TIMEOUT',
          lastError: primaryRes.error,
          updatedAt: new Date().toISOString(),
        },
        true
      );

      const reconciled = await emailTrackingService.reconcileAmbiguousDelivery({
        idempotencyKey,
        primaryProvider: targetPrimary,
        waitMs: cfg.queue.ambiguousReconcileWaitMs,
      });

      if (reconciled.outcome === 'CONFIRMED_ACCEPTED') {
        const providerLabel = `EMAIL_${targetPrimary}`;
        await emailTrackingService.saveIdempotencyRecord({
          idempotencyKey,
          state: 'SENT',
          provider: targetPrimary,
          providerMessageId: reconciled.messageId,
          deliveryId,
          notificationId: params.notificationId,
          recipientEmail: email,
          updatedAt: new Date().toISOString(),
        });
        await this.finalizeDeliveryRecord(deliveryId, params.notificationId, {
          provider: providerLabel,
          status: NotificationDeliveryStatus.SENT,
          messageId: reconciled.messageId,
          idempotencyKey,
        });
        return {
          success: true,
          provider: providerLabel,
          channel: this.channel,
          messageId: reconciled.messageId,
          providerAccepted: true,
          deliveryId,
          correlationId,
        };
      }

      if (reconciled.outcome === 'STILL_AMBIGUOUS') {
        if (allowSecondary) {
          emailTrackingService.recordAmbiguousFallbackBlocked();
        }
        await this.finalizeDeliveryRecord(deliveryId, params.notificationId, {
          provider: `EMAIL_${targetPrimary}`,
          status: NotificationDeliveryStatus.FAILED,
          error: `AMBIGUOUS_TIMEOUT: ${primaryRes.error || 'Uncertain delivery acceptance; cross-provider fallback blocked'}`,
          idempotencyKey,
        });
        return {
          success: false,
          provider: `EMAIL_${targetPrimary}`,
          channel: this.channel,
          error: primaryRes.error || 'Ambiguous provider timeout; fallback blocked to prevent duplicate delivery',
          errorCode: 'AMBIGUOUS_TIMEOUT',
          statusCode: 504,
          ambiguous: true,
          retryable: targetPrimary === 'RESEND',
          failoverAttempted: false,
          deliveryId,
          correlationId,
        };
      }
      // If reconciled === 'CONFIRMED_NOT_ACCEPTED', fall through safely to secondary failover!
    }

    // 10. Controlled Cross-Provider Failover (ONLY when primary definitively did not accept)
    const canFailover =
      Boolean(allowSecondary) &&
      Boolean(primaryRes.classification?.failoverEligible) &&
      !primaryRes.classification?.permanentGlobal;

    if (canFailover && allowSecondary) {
      const secondaryRes = await this.executeProviderAttempt(
        allowSecondary,
        buildPayloadForProvider(allowSecondary),
        params.priority
      );

      emailTrackingService.recordFailoverTriggered(secondaryRes.success);

      if (secondaryRes.success) {
        const providerLabel = `EMAIL_${secondaryRes.provider}`;
        await emailTrackingService.saveIdempotencyRecord(
          {
            idempotencyKey,
            state: 'SENT',
            provider: secondaryRes.provider,
            providerMessageId: secondaryRes.messageId,
            deliveryId,
            notificationId: params.notificationId,
            recipientEmail: email,
            updatedAt: new Date().toISOString(),
          },
          true
        );
        if (secondaryRes.messageId) {
          const orderRef =
            params.entityType === 'ORDER'
              ? params.entityId
              : (params.data?.orderId || params.data?.orderNumber || params.metadata?.orderId || params.metadata?.orderNumber);
          await emailTrackingService.recordMessageReference({
            provider: secondaryRes.provider,
            providerMessageId: secondaryRes.messageId,
            idempotencyKey,
            deliveryId,
            notificationId: params.notificationId,
            recipientEmail: email,
            subject: rendered.subject,
            eventType: String(params.metadata?.eventType || params.data?.eventType || rendered.templateKey || 'CUSTOM'),
            audience: String(params.metadata?.recipientType || params.data?.recipientType || 'CUSTOMER'),
            templateKey: rendered.templateKey,
            orderId: orderRef ? String(orderRef) : undefined,
            status: 'SENT',
            createdAt: new Date().toISOString(),
          });
        }
        await this.finalizeDeliveryRecord(deliveryId, params.notificationId, {
          provider: providerLabel,
          status: NotificationDeliveryStatus.SENT,
          messageId: secondaryRes.messageId,
          idempotencyKey,
          failoverFrom: targetPrimary,
        });

        return {
          success: true,
          provider: providerLabel,
          channel: this.channel,
          messageId: secondaryRes.messageId,
          providerAccepted: true,
          failoverAttempted: true,
          failoverFrom: targetPrimary,
          deliveryId,
          rawStatus: secondaryRes.rawStatus,
          correlationId,
        };
      }

      if (secondaryRes.classification?.ambiguous) {
        await emailTrackingService.saveIdempotencyRecord(
          {
            idempotencyKey,
            state: 'AMBIGUOUS',
            provider: allowSecondary,
            lockedProvider: allowSecondary,
            deliveryId,
            notificationId: params.notificationId,
            recipientEmail: email,
            errorCode: 'AMBIGUOUS_TIMEOUT',
            lastError: secondaryRes.error,
            updatedAt: new Date().toISOString(),
          },
          true
        );
      } else {
        await emailTrackingService.saveIdempotencyRecord({
          idempotencyKey,
          state: 'FAILED',
          provider: allowSecondary,
          deliveryId,
          notificationId: params.notificationId,
          recipientEmail: email,
          errorCode: secondaryRes.classification?.code || 'PROVIDER_UNAVAILABLE',
          lastError: secondaryRes.error,
          updatedAt: new Date().toISOString(),
        });
      }

      const combinedError = `Primary(${targetPrimary}): ${primaryRes.error}; Fallback(${allowSecondary}): ${secondaryRes.error}`;
      await this.finalizeDeliveryRecord(deliveryId, params.notificationId, {
        provider: `EMAIL_${allowSecondary}`,
        status: NotificationDeliveryStatus.FAILED,
        error: combinedError,
        idempotencyKey,
        failoverFrom: targetPrimary,
      });

      return {
        success: false,
        provider: `EMAIL_${allowSecondary}`,
        channel: this.channel,
        error: combinedError,
        errorCode: secondaryRes.classification?.code || 'PROVIDER_UNAVAILABLE',
        statusCode: secondaryRes.classification?.statusCode || 503,
        ambiguous: secondaryRes.classification?.ambiguous,
        retryable: !secondaryRes.classification?.permanentGlobal,
        permanentError: secondaryRes.classification?.permanentGlobal,
        failoverAttempted: true,
        failoverFrom: targetPrimary,
        deliveryId,
        correlationId,
      };
    }

    // 11. Single-provider failure or non-failover permanent rejection
    await emailTrackingService.saveIdempotencyRecord({
      idempotencyKey,
      state: 'FAILED',
      provider: targetPrimary,
      deliveryId,
      notificationId: params.notificationId,
      recipientEmail: email,
      errorCode: primaryRes.classification?.code || 'UNKNOWN_ERROR',
      lastError: primaryRes.error,
      updatedAt: new Date().toISOString(),
    });
    await this.finalizeDeliveryRecord(deliveryId, params.notificationId, {
      provider: `EMAIL_${targetPrimary}`,
      status: NotificationDeliveryStatus.FAILED,
      error: primaryRes.error,
      idempotencyKey,
    });

    return {
      success: false,
      provider: `EMAIL_${targetPrimary}`,
      channel: this.channel,
      error: primaryRes.error || 'Email delivery failed',
      errorCode: primaryRes.classification?.code || 'UNKNOWN_ERROR',
      statusCode: primaryRes.classification?.statusCode || 503,
      ambiguous: primaryRes.classification?.ambiguous,
      retryable: Boolean(primaryRes.classification?.retryableSameProvider || (!primaryRes.classification?.permanentGlobal && !primaryRes.classification?.permanentOnProvider)),
      permanentError: Boolean(primaryRes.classification?.permanentGlobal || primaryRes.classification?.permanentOnProvider),
      rateLimited: primaryRes.classification?.code === 'RATE_LIMITED',
      retryAfterMs: primaryRes.classification?.retryAfterMs,
      failoverAttempted: false,
      deliveryId,
      correlationId,
    };
  }

  /**
   * Sends a predefined Shopee-inspired template directly without constructing manual payloads.
   */
  async sendTemplate(
    to: string,
    templateKey: EmailTemplateKey,
    locale: LocaleCode = 'ar',
    data: EmailTemplateData = {},
    options?: {
      idempotencyKey?: string;
      correlationId?: string;
      priority?: string;
      category?: string;
    }
  ): Promise<ProviderSendResult> {
    const rendered = renderEmailTemplate(templateKey, locale, data);
    return this.send({
      recipientEmail: to,
      recipientId: data.userId || 'direct',
      priority: options?.priority,
      category: options?.category,
      idempotencyKey: options?.idempotencyKey,
      correlationId: options?.correlationId,
      content: {
        titleAr: rendered.subject,
        titleEn: rendered.subject,
        bodyAr: rendered.text,
        bodyEn: rendered.text,
        deepLink: data.actionUrl,
      },
      metadata: {
        emailTemplate: templateKey,
        locale,
        idempotencyKey: options?.idempotencyKey,
        correlationId: options?.correlationId,
        ...data,
      },
    });
  }

  /**
   * Batch processing for campaigns & high-volume notifications.
   * Uses Resend native batch API when primary is Resend and failover/suppression allow,
   * otherwise runs concurrency-bounded parallel dispatch respecting provider rate limits.
   */
  async sendBatch(items: EmailBatchSendItem[]): Promise<ProviderSendResult[]> {
    if (items.length === 0) return [];
    const cfg = resolveEmailConfig();
    const { primary } = this.resolveProviderChain(cfg.mode);
    const results: ProviderSendResult[] = new Array(items.length);

    // Filter out suppressed, placeholder, or already-deduplicated emails first
    const eligibleEntries: Array<{ idx: number; item: EmailBatchSendItem; payload: EmailSendPayload }> = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const cleanEmail = emailTrackingService.normalizeEmail(item.to);
      if (!cleanEmail || cleanEmail.endsWith('@social.souqna.ye')) {
        results[i] = {
          success: true,
          provider: this.providerName,
          channel: this.channel,
          messageId: 'placeholder_email_noop',
        };
        continue;
      }

      const suppressed = await emailTrackingService.isSuppressed(cleanEmail);
      if (suppressed) {
        emailTrackingService.recordSuppressedSkip();
        results[i] = {
          success: false,
          provider: this.providerName,
          channel: this.channel,
          suppressed: true,
          permanentError: true,
          errorCode: 'SUPPRESSED_RECIPIENT',
          error: `Recipient suppressed (${suppressed.eventType})`,
        };
        continue;
      }

      const batchLogo = this.resolveLogoForPayload(cfg, item.data?.brandLogoUrl);
      let batchRecipientName = this.extractExplicitRecipientName(item.data);
      if (!batchRecipientName) {
        try {
          let user: { firstName: string | null; lastName: string | null } | null = null;
          if (item.recipientId && item.recipientId !== 'direct') {
            user = await prisma.user.findUnique({
              where: { id: item.recipientId },
              select: { firstName: true, lastName: true },
            });
          } else {
            user = await prisma.user.findUnique({
              where: { email: cleanEmail },
              select: { firstName: true, lastName: true },
            });
          }
          if (user) {
            const fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim();
            if (!this.isPlaceholderCustomerName(fullName)) {
              batchRecipientName = fullName;
            }
          }
        } catch (_) {}
      }
      const rendered = renderEmailTemplate(item.templateKey, item.locale || 'ar', {
        ...(item.data || {}),
        ...(batchRecipientName ? { name: batchRecipientName } : {}),
        brandLogoUrl: batchLogo.brandLogoUrl,
        allowInlineCidLogo: batchLogo.allowInlineCidLogo,
      });
      const idempotencyKey =
        item.idempotencyKey ||
        `batch_${item.templateKey}_${emailTrackingService.hashEmail(cleanEmail).slice(0, 12)}_${crypto.randomUUID()}`;

      const existing = await emailTrackingService.getIdempotencyRecord(idempotencyKey);
      if (existing && (existing.state === 'SENT' || existing.state === 'DELIVERED')) {
        emailTrackingService.recordDuplicatePrevented();
        results[i] = {
          success: true,
          provider: `EMAIL_${existing.provider || primary}`,
          channel: this.channel,
          messageId: existing.providerMessageId,
          deduplicated: true,
        };
        continue;
      }

      const inlineBatchAttachments = batchLogo.attachments;

      eligibleEntries.push({
        idx: i,
        item,
        payload: {
          to: cleanEmail,
          fromEmail: primary === 'RESEND' ? cfg.resend.fromEmail : primary === 'SES' ? cfg.ses.fromEmail : cfg.fromAddress,
          fromName: cfg.fromName,
          replyTo: cfg.replyTo,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          idempotencyKey,
          correlationId: item.correlationId,
          category: item.category || 'PROMOTION',
          priority: item.priority || 'P3',
          templateKey: item.templateKey,
          recipientId: item.recipientId || 'direct',
          ...(inlineBatchAttachments ? { attachments: inlineBatchAttachments } : {}),
        },
      });
    }

    if (eligibleEntries.length === 0) {
      return results;
    }

    // Native Resend batch API fast-path when Resend is primary, configured, healthy, and not in sandbox
    const resendAdapter = this.adapters.RESEND;
    const canUseResendBatch =
      primary === 'RESEND' &&
      !cfg.sandboxEnabled &&
      cfg.mode !== 'SANDBOX' &&
      resendAdapter?.isConfigured() &&
      !cfg.resend.useSmtp &&
      !emailTrackingService.isCircuitOpen('RESEND') &&
      typeof resendAdapter.sendBatch === 'function';

    if (canUseResendBatch) {
      const batchRes = await resendAdapter.sendBatch!(eligibleEntries.map((e) => e.payload));
      for (let j = 0; j < eligibleEntries.length; j++) {
        const entry = eligibleEntries[j];
        const res = batchRes[j];
        if (res?.success) {
          emailTrackingService.recordProviderSuccess('RESEND', res.latencyMs);
          await emailTrackingService.saveIdempotencyRecord({
            idempotencyKey: entry.payload.idempotencyKey,
            state: 'SENT',
            provider: 'RESEND',
            providerMessageId: res.messageId,
            recipientEmail: entry.payload.to,
            updatedAt: new Date().toISOString(),
          });
          if (res.messageId) {
            await emailTrackingService.recordMessageReference({
              provider: 'RESEND',
              providerMessageId: res.messageId,
              idempotencyKey: entry.payload.idempotencyKey,
              recipientEmail: entry.payload.to,
              status: 'SENT',
              createdAt: new Date().toISOString(),
            });
          }
          results[entry.idx] = {
            success: true,
            provider: 'EMAIL_RESEND',
            channel: this.channel,
            messageId: res.messageId,
            providerAccepted: true,
          };
        } else {
          // Fallback individual send (allows SES failover if eligible and non-ambiguous!)
          results[entry.idx] = await this.send({
            recipientEmail: entry.item.to,
            recipientId: entry.item.recipientId || 'direct',
            priority: entry.item.priority,
            category: entry.item.category,
            idempotencyKey: entry.payload.idempotencyKey,
            correlationId: entry.item.correlationId,
            content: {
              titleAr: entry.payload.subject,
              titleEn: entry.payload.subject,
              bodyAr: entry.payload.text,
              bodyEn: entry.payload.text,
            },
            metadata: {
              emailTemplate: entry.item.templateKey,
              locale: entry.item.locale || 'ar',
              ...(entry.item.data || {}),
            },
          });
        }
      }
      return results;
    }

    // Concurrency-bounded worker pool for SES / SMTP / Sandbox
    const concurrency = cfg.queue.concurrency;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, eligibleEntries.length) }, async () => {
      while (cursor < eligibleEntries.length) {
        const current = eligibleEntries[cursor++];
        results[current.idx] = await this.sendTemplate(
          current.item.to,
          current.item.templateKey,
          current.item.locale || 'ar',
          { ...(current.item.data || {}), userId: current.item.recipientId },
          {
            idempotencyKey: current.payload.idempotencyKey,
            correlationId: current.item.correlationId,
            priority: current.item.priority,
            category: current.item.category,
          }
        );
      }
    });
    await Promise.all(workers);

    return results;
  }

  /**
   * Checks identity verification, sandbox/production status, and quotas for configured providers.
   */
  async verifyProvidersHealth(): Promise<{
    config: {
      mode: EmailProviderSelectionMode;
      primaryProvider: EmailProviderId;
      fallbackProvider: EmailProviderId | null;
      failoverEnabled: boolean;
      sandboxEnabled: boolean;
    };
    identities: ProviderIdentityHealth[];
    metrics: ReturnType<typeof emailTrackingService.getMetricsSnapshot>;
  }> {
    const cfg = resolveEmailConfig();
    const checks = await Promise.all([
      this.adapters.RESEND.verifyIdentityAndHealth
        ? this.adapters.RESEND.verifyIdentityAndHealth()
        : Promise.resolve({
            provider: 'RESEND' as const,
            configured: false,
            healthy: false,
            fromEmail: cfg.resend.fromEmail,
            domain: '',
            domainVerified: null,
            sandboxMode: null,
            productionAccessEnabled: null,
            checkedAt: new Date().toISOString(),
          }),
      this.adapters.SES.verifyIdentityAndHealth
        ? this.adapters.SES.verifyIdentityAndHealth()
        : Promise.resolve({
            provider: 'SES' as const,
            configured: false,
            healthy: false,
            fromEmail: cfg.ses.fromEmail,
            domain: '',
            domainVerified: null,
            sandboxMode: null,
            productionAccessEnabled: null,
            checkedAt: new Date().toISOString(),
          }),
    ]);

    return {
      config: {
        mode: cfg.mode,
        primaryProvider: cfg.primaryProvider,
        fallbackProvider: cfg.fallbackProvider,
        failoverEnabled: cfg.failoverEnabled,
        sandboxEnabled: cfg.sandboxEnabled,
      },
      identities: checks,
      metrics: emailTrackingService.getMetricsSnapshot(),
    };
  }
}

export class SmtpEmailProvider extends EmailEngineProvider {}

export const emailProvider = new EmailEngineProvider();
export const smtpEmailProvider = emailProvider;

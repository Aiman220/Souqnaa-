import { randomUUID } from 'crypto';
import {
  DomainNotificationEvent,
  NotificationCategory,
  NotificationPriority,
  AppType,
} from '../notification.types';
import { VERIFICATION_DOCUMENT_DEFINITIONS } from '../../sellers/seller-verification.constants';

export class NotificationEventFactory {
  // ── Orders ────────────────────────────────────────────────────────────────
  static orderEvent(params: {
    eventType:
      | 'ORDER_CREATED'
      | 'ORDER_ACCEPTED'
      | 'ORDER_CONFIRMED'
      | 'ORDER_PROCESSING'
      | 'ORDER_READY_TO_SHIP'
      | 'ORDER_SHIPPED'
      | 'ORDER_OUT_FOR_DELIVERY'
      | 'ORDER_DELIVERED'
      | 'ORDER_CANCELLED';
    recipientId: string;
    orderId: string;
    orderNumber: string;
    customerName?: string;
    sellerName?: string;
    totalAmount?: number;
    carrierName?: string;
    trackingNumber?: string;
    cancelReason?: string;
    isSeller?: boolean;
  }): DomainNotificationEvent {
    const isUrgent = params.eventType === 'ORDER_CANCELLED';
    const isHigh =
      params.eventType === 'ORDER_SHIPPED' ||
      params.eventType === 'ORDER_OUT_FOR_DELIVERY' ||
      params.eventType === 'ORDER_DELIVERED';

    return {
      eventId: randomUUID(),
      idempotencyKey: `order_${params.orderId}_${params.eventType}`,
      eventType: params.eventType,
      category: NotificationCategory.ORDER,
      priority: isUrgent
        ? NotificationPriority.URGENT
        : isHigh
        ? NotificationPriority.HIGH
        : NotificationPriority.NORMAL,
      recipientId: params.recipientId,
      recipientType: params.isSeller ? AppType.SELLER : AppType.CUSTOMER,
      entityType: 'order',
      entityId: params.orderId,
      data: {
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        customerName: params.customerName,
        sellerName: params.sellerName,
        totalAmount: params.totalAmount,
        carrierName: params.carrierName,
        trackingNumber: params.trackingNumber,
        cancelReason: params.cancelReason,
      },
      bypassQuietHours: isUrgent || isHigh,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  // ── Seller Orders ──────────────────────────────────────────────────────────
  static sellerOrderEvent(params: {
    eventType:
      | 'SELLER_NEW_ORDER'
      | 'SELLER_PAYMENT_RECEIVED'
      | 'SELLER_REFUND_REQUEST'
      | 'SELLER_ORDER_RECEIVED'
      | 'SELLER_ORDER_CANCELLED'
      | 'SELLER_CANCELLATION_REQUESTED';
    recipientId: string;
    orderId: string;
    orderNumber: string;
    totalAmount?: number;
    sellerOrderId?: string;
    refundId?: string;
    cancelReason?: string;
  }): DomainNotificationEvent {
    const isUrgent =
      params.eventType === 'SELLER_ORDER_CANCELLED' ||
      params.eventType === 'SELLER_CANCELLATION_REQUESTED';
    return {
      eventId: randomUUID(),
      idempotencyKey: `seller_order_${params.sellerOrderId || params.orderId}_${params.recipientId}_${params.eventType}`,
      eventType: params.eventType,
      category: NotificationCategory.ORDER,
      priority: isUrgent ? NotificationPriority.URGENT : NotificationPriority.HIGH,
      recipientId: params.recipientId,
      recipientType: AppType.SELLER,
      entityType: 'order',
      entityId: params.orderId,
      data: {
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        totalAmount: params.totalAmount,
        sellerOrderId: params.sellerOrderId,
        refundId: params.refundId,
        cancelReason: params.cancelReason,
        deepLink: `souqnaa://seller/orders/${params.orderId}`,
      },
      bypassQuietHours: isUrgent,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  static sellerOrderReceivedEvent(params: {
    recipientId: string;
    orderId: string;
    orderNumber: string;
    totalAmount?: number;
    sellerOrderId?: string;
  }): DomainNotificationEvent {
    return this.sellerOrderEvent({
      eventType: 'SELLER_ORDER_RECEIVED',
      recipientId: params.recipientId,
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      totalAmount: params.totalAmount,
      sellerOrderId: params.sellerOrderId,
    });
  }

  static sellerOrderCancelledEvent(params: {
    recipientId: string;
    orderId: string;
    orderNumber: string;
    sellerOrderId?: string;
    reason?: string;
  }): DomainNotificationEvent {
    return this.sellerOrderEvent({
      eventType: 'SELLER_ORDER_CANCELLED',
      recipientId: params.recipientId,
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      sellerOrderId: params.sellerOrderId,
      cancelReason: params.reason,
    });
  }

  static sellerCancellationRequestedEvent(params: {
    recipientId: string;
    orderId: string;
    orderNumber: string;
    sellerOrderId?: string;
    reason?: string;
  }): DomainNotificationEvent {
    return this.sellerOrderEvent({
      eventType: 'SELLER_CANCELLATION_REQUESTED',
      recipientId: params.recipientId,
      orderId: params.orderId,
      orderNumber: params.orderNumber,
      sellerOrderId: params.sellerOrderId,
      cancelReason: params.reason,
    });
  }

  // ── Digital Products ────────────────────────────────────────────────────────
  static digitalOrderFulfilledEvent(params: {
    recipientId: string;
    orderId: string;
    orderNumber: string;
    totalAmount?: number;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `dig_ful_${params.orderId}_${params.recipientId}`,
      eventType: 'DIGITAL_ORDER_FULFILLED',
      category: NotificationCategory.ORDER,
      priority: NotificationPriority.HIGH,
      recipientId: params.recipientId,
      recipientType: AppType.CUSTOMER,
      entityType: 'order',
      entityId: params.orderId,
      data: {
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        totalAmount: params.totalAmount,
      },
      bypassQuietHours: true,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  static digitalCodeAccessedEvent(params: {
    recipientId: string;
    orderId: string;
    orderNumber: string;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `dig_sec_${params.orderId}_${Date.now()}`,
      eventType: 'DIGITAL_CODE_ACCESSED',
      category: NotificationCategory.SECURITY,
      priority: NotificationPriority.URGENT,
      recipientId: params.recipientId,
      recipientType: AppType.CUSTOMER,
      entityType: 'order',
      entityId: params.orderId,
      data: {
        orderId: params.orderId,
        orderNumber: params.orderNumber,
      },
      bypassQuietHours: true,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  static sellerDigitalOrderFulfilledEvent(params: {
    recipientId: string;
    orderId: string;
    sellerOrderId: string;
    orderNumber: string;
    totalAmount?: number;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `seller_dig_${params.sellerOrderId}_${params.recipientId}`,
      eventType: 'SELLER_DIGITAL_ORDER_FULFILLED',
      category: NotificationCategory.SELLER,
      priority: NotificationPriority.HIGH,
      recipientId: params.recipientId,
      recipientType: AppType.SELLER,
      entityType: 'sellerOrder',
      entityId: params.sellerOrderId,
      data: {
        orderId: params.orderId,
        sellerOrderId: params.sellerOrderId,
        orderNumber: params.orderNumber,
        totalAmount: params.totalAmount,
      },
      bypassQuietHours: false,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  static sellerDigitalStockEmptyEvent(params: {
    recipientId: string;
    orderId: string;
    sellerOrderId: string;
    orderNumber: string;
    productName?: string;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `seller_dig_empty_${params.sellerOrderId}_${params.recipientId}`,
      eventType: 'SELLER_DIGITAL_STOCK_EMPTY',
      category: NotificationCategory.STOCK_ALERT,
      priority: NotificationPriority.URGENT,
      recipientId: params.recipientId,
      recipientType: AppType.SELLER,
      entityType: 'sellerOrder',
      entityId: params.sellerOrderId,
      data: {
        orderId: params.orderId,
        sellerOrderId: params.sellerOrderId,
        orderNumber: params.orderNumber,
        productName: params.productName,
      },
      bypassQuietHours: true,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  static sellerCustomerAccessedDigitalEvent(params: {
    recipientId: string;
    orderId: string;
    sellerOrderId?: string;
    orderNumber: string;
    productName?: string;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `seller_dig_access_${params.orderId}_${params.recipientId}`,
      eventType: 'SELLER_CUSTOMER_ACCESSED_DIGITAL',
      category: NotificationCategory.ORDER,
      priority: NotificationPriority.HIGH,
      recipientId: params.recipientId,
      recipientType: AppType.SELLER,
      entityType: 'sellerOrder',
      entityId: params.sellerOrderId || params.orderId,
      data: {
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        productName: params.productName || 'المنتج الرقمي',
      },
      bypassQuietHours: false,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  // ── Payments ──────────────────────────────────────────────────────────────
  static paymentEvent(params: {
    eventType:
      | 'PAYMENT_PENDING'
      | 'PAYMENT_SUCCESS'
      | 'PAYMENT_FAILED'
      | 'PAYMENT_EXPIRED';
    recipientId: string;
    orderId: string;
    orderNumber: string;
    amount: number;
    currency?: string;
    paymentMethod?: string;
    errorMessage?: string;
  }): DomainNotificationEvent {
    const isUrgent = params.eventType === 'PAYMENT_FAILED';

    return {
      eventId: randomUUID(),
      idempotencyKey: `payment_${params.orderId}_${params.eventType}`,
      eventType: params.eventType,
      category: NotificationCategory.PAYMENT,
      priority: isUrgent ? NotificationPriority.URGENT : NotificationPriority.HIGH,
      recipientId: params.recipientId,
      recipientType: AppType.CUSTOMER,
      entityType: 'payment',
      entityId: params.orderId,
      data: {
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        amount: params.amount,
        currency: params.currency || 'YER',
        paymentMethod: params.paymentMethod,
        errorMessage: params.errorMessage,
      },
      bypassQuietHours: true,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  // ── Refunds ───────────────────────────────────────────────────────────────
  static refundEvent(params: {
    eventType:
      | 'REFUND_REQUESTED'
      | 'REFUND_ACCEPTED'
      | 'REFUND_REJECTED'
      | 'REFUND_ESCALATED'
      | 'REFUND_COMPLETED'
      | 'SELLER_REFUND_REQUEST';
    recipientId: string;
    refundId: string;
    refundNumber: string;
    orderId?: string;
    orderNumber?: string;
    amount?: number;
    currency?: string;
    reason?: string;
    isSeller?: boolean;
    isAdmin?: boolean;
  }): DomainNotificationEvent {
    const isSeller = Boolean(params.isSeller || params.eventType === 'SELLER_REFUND_REQUEST');
    const effectiveEventType =
      isSeller && (params.eventType === 'REFUND_REQUESTED' || params.eventType === 'SELLER_REFUND_REQUEST')
        ? 'SELLER_REFUND_REQUEST'
        : params.eventType;

    const deepLink = params.isAdmin
      ? `souqnaa://admin/refunds/${params.refundId}`
      : isSeller
      ? `souqnaa://seller/refunds/${params.refundId}`
      : `souqnaa://refunds/${params.refundId}`;

    return {
      eventId: randomUUID(),
      idempotencyKey: `refund_${params.refundId}_${params.recipientId}_${effectiveEventType}`,
      eventType: effectiveEventType,
      category: NotificationCategory.REFUND,
      priority: NotificationPriority.HIGH,
      recipientId: params.recipientId,
      recipientType: params.isAdmin
        ? AppType.ADMIN
        : isSeller
        ? AppType.SELLER
        : AppType.CUSTOMER,
      entityType: 'refund',
      entityId: params.refundId,
      data: {
        type:
          effectiveEventType === 'SELLER_REFUND_REQUEST' || effectiveEventType === 'REFUND_REQUESTED'
            ? 'REFUND_REQUESTED'
            : effectiveEventType,
        eventType: effectiveEventType,
        refundId: params.refundId,
        refundNumber: params.refundNumber,
        orderId: params.orderId || '',
        orderNumber: params.orderNumber || '',
        amount: params.amount,
        currency: params.currency || 'YER',
        reason: params.reason || '',
        deepLink,
        isSeller,
      },
      bypassQuietHours: true,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  // ── Universal Disputes ──────────────────────────────────────────────────
  static disputeEvent(params: {
    eventType:
      | 'DISPUTE_CREATED'
      | 'DISPUTE_SELLER_NOTIFIED'
      | 'DISPUTE_SELLER_RESPONDED'
      | 'DISPUTE_ADMIN_REPLIED'
      | 'DISPUTE_EVIDENCE_SUBMITTED'
      | 'DISPUTE_INFO_REQUESTED'
      | 'DISPUTE_ESCALATED'
      | 'DISPUTE_RESOLVED'
      | 'DISPUTE_APPEALED'
      | 'DISPUTE_DEADLINE_APPROACHING';
    recipientId: string;
    disputeId: string;
    orderId?: string;
    orderNumber?: string;
    refundId?: string;
    reason?: string;
    decision?: string;
    resolution?: string;
    refundAmount?: number;
    currency?: string;
    recipientRole?: 'CUSTOMER' | 'SELLER' | 'ADMIN';
    deadline?: string;
    senderName?: string;
    note?: string;
    idempotencyKey?: string;
  }): DomainNotificationEvent {
    const isUrgent =
      params.eventType === 'DISPUTE_DEADLINE_APPROACHING' ||
      params.eventType === 'DISPUTE_ESCALATED';

    const appType =
      params.recipientRole === 'ADMIN'
        ? AppType.ADMIN
        : params.recipientRole === 'SELLER'
        ? AppType.SELLER
        : AppType.CUSTOMER;

    return {
      eventId: randomUUID(),
      idempotencyKey:
        params.idempotencyKey || `dispute_${params.disputeId}_${params.recipientId}_${params.eventType}`,
      eventType: params.eventType,
      category: NotificationCategory.REFUND,
      priority: isUrgent ? NotificationPriority.URGENT : NotificationPriority.HIGH,
      recipientId: params.recipientId,
      recipientType: appType,
      entityType: 'dispute',
      entityId: params.disputeId,
      data: {
        disputeId: params.disputeId,
        orderId: params.orderId || '',
        orderNumber: params.orderNumber || '',
        refundId: params.refundId || '',
        reason: params.reason || '',
        decision: params.decision || '',
        resolution: params.resolution || '',
        refundAmount: params.refundAmount ? String(params.refundAmount) : '',
        currency: params.currency || 'YER',
        deadline: params.deadline || '',
        senderName: params.senderName || '',
        note: params.note || '',
        deepLink:
          appType === AppType.ADMIN
            ? `souqnaa://admin/disputes/${params.disputeId}`
            : appType === AppType.SELLER
            ? `souqnaa://seller/refunds/${params.disputeId}`
            : `souqnaa://disputes/${params.disputeId}`,
      },
      bypassQuietHours: true,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  // ── Wallet ────────────────────────────────────────────────────────────────
  static walletEvent(params: {
    eventType:
      | 'WALLET_CREDITED'
      | 'WALLET_DEBITED'
      | 'WALLET_TRANSFER_COMPLETED'
      | 'WALLET_TRANSFER_FAILED'
      | 'WITHDRAWAL_COMPLETED'
      | 'WITHDRAWAL_REJECTED'
      | 'WALLET_TOPUP_APPROVED'
      | 'WALLET_TOPUP_REJECTED';
    recipientId: string;
    amount: number;
    currency?: string;
    newBalance?: number;
    referenceId?: string;
    description?: string;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `wallet_${params.recipientId}_${params.eventType}_${params.referenceId || params.amount}`,
      eventType: params.eventType,
      category: NotificationCategory.WALLET,
      priority: NotificationPriority.HIGH,
      recipientId: params.recipientId,
      recipientType: AppType.CUSTOMER,
      entityType: 'wallet',
      entityId: params.referenceId || params.recipientId,
      data: {
        amount: params.amount,
        currency: params.currency || 'YER',
        newBalance: params.newBalance,
        description: params.description,
      },
      bypassQuietHours: true,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  // ── Coins & Rewards ───────────────────────────────────────────────────────
  static rewardEvent(params: {
    eventType:
      | 'COINS_EARNED'
      | 'COINS_REDEEMED'
      | 'COINS_EXPIRING'
      | 'COINS_EXPIRED'
      | 'REWARD_COMPLETED';
    recipientId: string;
    coinsAmount: number;
    missionTitle?: string;
    expiryDays?: number;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `reward_${params.recipientId}_${params.eventType}_${params.coinsAmount}_${params.missionTitle || 'mission'}`,
      eventType: params.eventType,
      category: NotificationCategory.REWARDS,
      priority: NotificationPriority.NORMAL,
      recipientId: params.recipientId,
      recipientType: AppType.CUSTOMER,
      entityType: 'rewards',
      entityId: 'coins',
      data: {
        coinsAmount: params.coinsAmount,
        missionTitle: params.missionTitle,
        expiryDays: params.expiryDays,
      },
      bypassQuietHours: false,
      bypassRateLimit: false,
      createdAt: new Date(),
    };
  }

  // ── Coupons ───────────────────────────────────────────────────────────────
  static couponEvent(params: {
    eventType:
      | 'COUPON_AVAILABLE'
      | 'COUPON_EXPIRING'
      | 'COUPON_USED';
    recipientId: string;
    couponId: string;
    couponCode: string;
    discountValue: string;
    storeName?: string;
    expiryDate?: string;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `coupon_${params.couponId}_${params.recipientId}_${params.eventType}`,
      eventType: params.eventType,
      category: NotificationCategory.COUPON,
      priority: NotificationPriority.NORMAL,
      recipientId: params.recipientId,
      recipientType: AppType.CUSTOMER,
      entityType: 'coupon',
      entityId: params.couponId,
      data: {
        couponId: params.couponId,
        couponCode: params.couponCode,
        discountValue: params.discountValue,
        storeName: params.storeName,
        expiryDate: params.expiryDate,
      },
      bypassQuietHours: false,
      bypassRateLimit: false,
      createdAt: new Date(),
    };
  }

  // ── Flash Sales & Mega Campaigns ──────────────────────────────────────────
  static campaignEvent(params: {
    eventType:
      | 'FLASH_SALE_STARTED'
      | 'FLASH_SALE_ENDING'
      | 'FLASH_SALE_ENDED'
      | 'FLASH_SALE_STOCK_LOW'
      | 'FLASH_SALE_SUBMISSION_APPROVED'
      | 'FLASH_SALE_SUBMISSION_REJECTED'
      | 'CAMPAIGN_STARTED'
      | 'CAMPAIGN_ENDING'
      | 'MEGA_CAMPAIGN_STARTED';
    recipientId: string;
    campaignId: string;
    campaignTitleAr: string;
    campaignTitleEn?: string;
    recipientType?: AppType;
    discountPercentage?: number;
    bannerUrl?: string;
    data?: Record<string, any>;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `camp_${params.campaignId}_${params.recipientId}_${params.eventType}`,
      eventType: params.eventType,
      category:
        params.eventType.includes('FLASH_SALE')
          ? NotificationCategory.FLASH_SALE
          : NotificationCategory.MEGA_CAMPAIGN,
      priority: NotificationPriority.NORMAL,
      recipientId: params.recipientId,
      recipientType: params.recipientType || AppType.CUSTOMER,
      entityType: 'campaign',
      entityId: params.campaignId,
      data: {
        campaignId: params.campaignId,
        campaignTitleAr: params.campaignTitleAr,
        campaignTitleEn: params.campaignTitleEn,
        discountPercentage: params.discountPercentage,
        bannerUrl: params.bannerUrl,
        ...(params.data || {}),
      },
      bypassQuietHours: false,
      bypassRateLimit: false,
      createdAt: new Date(),
    };
  }

  // ── Price Alerts & Stock Alerts ───────────────────────────────────────────
  static alertEvent(params: {
    eventType: 'PRICE_DROPPED' | 'BACK_IN_STOCK' | 'LOW_STOCK';
    recipientId: string;
    productId: string;
    productNameAr: string;
    productNameEn?: string;
    oldPrice?: number;
    newPrice?: number;
    productImage?: string;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `alert_${params.productId}_${params.recipientId}_${params.eventType}_${Math.floor(Date.now() / (3600 * 1000 * 6))}`, // 6h cooldown
      eventType: params.eventType,
      category:
        params.eventType === 'PRICE_DROPPED'
          ? NotificationCategory.PRICE_ALERT
          : NotificationCategory.STOCK_ALERT,
      priority: NotificationPriority.NORMAL,
      recipientId: params.recipientId,
      recipientType: AppType.CUSTOMER,
      entityType: 'product',
      entityId: params.productId,
      data: {
        productId: params.productId,
        productNameAr: params.productNameAr,
        productNameEn: params.productNameEn,
        oldPrice: params.oldPrice,
        newPrice: params.newPrice,
        imageUrl: params.productImage,
      },
      bypassQuietHours: false,
      bypassRateLimit: false,
      createdAt: new Date(),
    };
  }

  // ── Chat ──────────────────────────────────────────────────────────────────
  static chatEvent(params: {
    eventType:
      | 'CHAT_MESSAGE_RECEIVED'
      | 'CHAT_MENTION'
      | 'CHAT_ORDER_SHARED'
      | 'CHAT_PRODUCT_SHARED';
    recipientId: string;
    conversationId: string;
    messageId?: string;
    senderId: string;
    senderName: string;
    messageText?: string;
    messageType?: string;
    productName?: string;
    orderNumber?: string;
    recipientType?: AppType;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `chat_${params.messageId || params.conversationId}_${params.recipientId}`,
      eventType: params.eventType,
      category: NotificationCategory.CHAT,
      priority: NotificationPriority.HIGH,
      recipientId: params.recipientId,
      recipientType: params.recipientType || AppType.CUSTOMER,
      entityType: 'chat',
      entityId: params.conversationId,
      data: {
        conversationId: params.conversationId,
        senderId: params.senderId,
        senderName: params.senderName,
        messageText: params.messageText,
        messageType: params.messageType || 'text',
        productName: params.productName,
        orderNumber: params.orderNumber,
      },
      bypassQuietHours: false,
      bypassRateLimit: false,
      createdAt: new Date(),
    };
  }

  // ── Security & System Alerts ──────────────────────────────────────────────
  static securityEvent(params: {
    eventType:
      | 'NEW_LOGIN'
      | 'NEW_DEVICE'
      | 'PASSWORD_CHANGED'
      | 'EMAIL_CHANGED'
      | 'PHONE_CHANGED'
      | 'SUSPICIOUS_LOGIN'
      | 'TWO_FACTOR_EVENT';
    recipientId: string;
    ipAddress?: string;
    deviceInfo?: string;
    location?: string;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `sec_${params.recipientId}_${params.eventType}_${params.ipAddress || 'event'}`,
      eventType: params.eventType,
      category: NotificationCategory.SECURITY,
      priority: NotificationPriority.URGENT,
      recipientId: params.recipientId,
      recipientType: AppType.CUSTOMER,
      entityType: 'security',
      entityId: params.recipientId,
      data: {
        ipAddress: params.ipAddress,
        deviceInfo: params.deviceInfo,
        location: params.location,
      },
      bypassQuietHours: true,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }

  // ── Admin Alerts & Incident Management ────────────────────────────────────
  static adminAlertEvent(params: {
    eventType:
      | 'ADMIN_ALERT'
      | 'NEW_SELLER_REGISTRATION'
      | 'DEPOSIT_APPROVAL_REQUEST'
      | 'ROUTINE_ORDER_ACTIVITY'
      | 'REFUND_DISPUTE'
      | 'SETTLEMENT_FAILURE'
      | 'SELLER_DEBT_THRESHOLD'
      | 'SUSPICIOUS_TRANSACTION'
      | 'DELIVERY_FAILURE_SPIKE'
      | 'HIGH_ERROR_RATE'
      | 'FRAUD_ALERT'
      | 'CRITICAL_SECURITY_INCIDENT'
      | 'MAJOR_OUTAGE'
      | 'PAYMENT_GATEWAY_OUTAGE'
      | 'DATA_INTEGRITY_ALERT'
      | 'SCHEDULED_REPORT_COMPLETED'
      | 'SYSTEM_CONFIG_CHANGED'
      | 'ROUTINE_SUMMARY_DIGEST'
      | 'INCIDENT_RESOLVED'
      | string;
    recipientId: string;
    titleAr: string;
    titleEn: string;
    messageAr: string;
    messageEn: string;
    priority?: NotificationPriority | string;
    referenceId?: string;
    incidentId?: string;
    isResolved?: boolean;
      deepLink?: string;
    digestGroupKey?: string;
    idempotencyKey?: string;
    requiredPermission?: string;
    requiredRole?: string;
    data?: Record<string, any>;
  }): DomainNotificationEvent {
    const rawPriority = params.priority || NotificationPriority.HIGH;
    const isP0 =
      rawPriority === NotificationPriority.P0_CRITICAL ||
      rawPriority === 'P0' ||
      rawPriority === NotificationPriority.URGENT ||
      params.eventType === 'CRITICAL_SECURITY_INCIDENT' ||
      params.eventType === 'MAJOR_OUTAGE' ||
      params.eventType === 'PAYMENT_GATEWAY_OUTAGE' ||
      params.eventType === 'DATA_INTEGRITY_ALERT';

    const isP1 =
      !isP0 &&
      (rawPriority === NotificationPriority.P1_HIGH ||
        rawPriority === 'P1' ||
        rawPriority === NotificationPriority.HIGH ||
        params.eventType === 'REFUND_DISPUTE' ||
        params.eventType === 'SETTLEMENT_FAILURE' ||
        params.eventType === 'SELLER_DEBT_THRESHOLD' ||
        params.eventType === 'SUSPICIOUS_TRANSACTION' ||
        params.eventType === 'DELIVERY_FAILURE_SPIKE' ||
        params.eventType === 'FRAUD_ALERT');

    const isP3 =
      !isP0 &&
      !isP1 &&
      (rawPriority === NotificationPriority.P3_INFO ||
        rawPriority === 'P3' ||
        rawPriority === NotificationPriority.LOW ||
        params.eventType === 'SCHEDULED_REPORT_COMPLETED' ||
        params.eventType === 'SYSTEM_CONFIG_CHANGED');

    const resolvedPriority = isP0
      ? NotificationPriority.P0_CRITICAL
      : isP1
      ? NotificationPriority.P1_HIGH
      : isP3
      ? NotificationPriority.P3_INFO
      : NotificationPriority.P2_ROUTINE;

    // Stable deterministic idempotency key (guarantees deduplication without false collision)
    const idempotencyKey =
      params.idempotencyKey ||
      (params.incidentId
        ? `incident_${params.incidentId}_${params.eventType}`
        : `admin_${params.recipientId}_${params.eventType}_${params.referenceId || 'general'}`);

    return {
      eventId: randomUUID(),
      idempotencyKey,
      eventType: params.eventType,
      category: NotificationCategory.ADMIN,
      priority: resolvedPriority,
      recipientId: params.recipientId,
      recipientType: AppType.ADMIN,
      entityType: params.incidentId ? 'incident' : 'admin',
      entityId: params.incidentId || params.referenceId,
      incidentId: params.incidentId,
      isResolved: params.isResolved,
      digestGroupKey: params.digestGroupKey,
      requiredPermission: params.requiredPermission,
      requiredRole: params.requiredRole,
      data: {
        ...(params.data || {}),
        titleAr: params.titleAr,
        titleEn: params.titleEn,
        messageAr: params.messageAr,
        messageEn: params.messageEn,
        referenceId: params.referenceId,
        incidentId: params.incidentId,
        isResolved: params.isResolved,
        priority: resolvedPriority,
      },
      deepLink: params.deepLink || params.data?.deepLink,
      bypassQuietHours: isP0, // Only P0 critical incidents bypass quiet hours immediately
      bypassRateLimit: isP0 || isP1, // Critical and operational alerts bypass rate limits
      createdAt: new Date(),
    };
  }

  static adminRecoveryEvent(params: {
    incidentId: string;
    recipientId: string;
    incidentType: string;
    titleAr?: string;
    titleEn?: string;
    messageAr?: string;
    messageEn?: string;
  }): DomainNotificationEvent {
    return NotificationEventFactory.adminAlertEvent({
      eventType: 'INCIDENT_RESOLVED',
      recipientId: params.recipientId,
      incidentId: params.incidentId,
      isResolved: true,
      priority: NotificationPriority.P1_HIGH,
      idempotencyKey: `incident_${params.incidentId}_resolved`,
      titleAr: params.titleAr || `تم حل العطل/الحادثة: ${params.incidentType} ✓`,
      titleEn: params.titleEn || `Incident Resolved: ${params.incidentType}`,
      messageAr: params.messageAr || `تمت استعادة العمليات الطبيعية بنجاح وإغلاق التنبيه الحرج المرتبط بالحادثة.`,
      messageEn: params.messageEn || `Normal marketplace operations restored successfully. Incident marked resolved.`,
    });
  }

  // ── Reviews ───────────────────────────────────────────────────────────────
  static reviewEvent(params: {
    eventType: 'NEW_REVIEW_RECEIVED' | 'SELLER_RESPONDED_TO_REVIEW';
    recipientId: string;
    recipientType: AppType;
    productId: string;
    productNameAr: string;
    productNameEn?: string;
    reviewId?: string;
    rating?: number;
  }): DomainNotificationEvent {
    return {
      eventId: randomUUID(),
      idempotencyKey: `review_${params.productId}_${params.recipientId}_${params.eventType}_${params.reviewId || 'review'}`,
      eventType: params.eventType,
      category: NotificationCategory.REVIEW,
      priority: NotificationPriority.NORMAL,
      recipientId: params.recipientId,
      recipientType: params.recipientType,
      entityType: 'review',
      entityId: params.productId,
      data: {
        productId: params.productId,
        productName: params.productNameAr,
        productNameAr: params.productNameAr,
        productNameEn: params.productNameEn || params.productNameAr,
        reviewId: params.reviewId,
        rating: params.rating,
      },
      bypassQuietHours: false,
      bypassRateLimit: false,
      createdAt: new Date(),
    };
  }

  // ── Store & Seller Verification ───────────────────────────────────────────
  static storeVerificationEvent(params: {
    eventType:
      | 'STORE_VERIFICATION_APPROVED'
      | 'STORE_VERIFICATION_REJECTED'
      | 'STORE_VERIFICATION_DOCUMENT_REJECTED'
      | 'STORE_VERIFICATION_DOCUMENT_APPROVED'
      | 'STORE_VERIFICATION_SUBMITTED'
      | 'STORE_VERIFICATION_RESUBMITTED'
      | 'STORE_VERIFICATION_REVIEW_COMPLETED'
      | 'STORE_VERIFICATION_REVERIFICATION_REQUIRED'
      | 'STORE_SUSPENDED'
      | 'STORE_ACTIVATED'
      | 'STORE_BADGE_GRANTED'
      | 'STORE_BADGE_REVOKED';
    recipientId: string; // The seller's User ID (User.id)
    sellerId: string;
    storeId?: string;
    storeName?: string;
    sellerName?: string;
    notes?: string;
    reason?: string;
    reasonCode?: string;
    correctiveInstructions?: string;
    documentType?: string;
    documentNameAr?: string;
    documentNameEn?: string;
    nextActionAr?: string;
    nextActionEn?: string;
    approvedCount?: number;
    rejectedCount?: number;
    pendingCount?: number;
    verificationVersion?: number;
    operationId?: string;
    idempotencyKey?: string;
    deepLink?: string;
  }): DomainNotificationEvent {
    const isUrgent =
      params.eventType === 'STORE_VERIFICATION_REJECTED' ||
      params.eventType === 'STORE_VERIFICATION_DOCUMENT_REJECTED' ||
      params.eventType === 'STORE_VERIFICATION_REVERIFICATION_REQUIRED' ||
      params.eventType === 'STORE_SUSPENDED';

    const enableDecisionSound =
      params.eventType !== 'STORE_VERIFICATION_SUBMITTED' &&
      params.eventType !== 'STORE_VERIFICATION_RESUBMITTED';

    const docTypeNormalized = params.documentType
      ? params.documentType.trim().toUpperCase()
      : undefined;
    const docDef =
      docTypeNormalized &&
      Object.prototype.hasOwnProperty.call(VERIFICATION_DOCUMENT_DEFINITIONS, docTypeNormalized)
        ? VERIFICATION_DOCUMENT_DEFINITIONS[
            docTypeNormalized as keyof typeof VERIFICATION_DOCUMENT_DEFINITIONS
          ]
        : undefined;

    const documentNameAr =
      params.documentNameAr || docDef?.titleAr || docTypeNormalized || '';
    const documentNameEn =
      params.documentNameEn || docDef?.titleEn || docTypeNormalized || '';

    const instructions = (params.correctiveInstructions || params.notes || '').trim();
    const isRejection =
      params.eventType === 'STORE_VERIFICATION_REJECTED' ||
      params.eventType === 'STORE_VERIFICATION_DOCUMENT_REJECTED' ||
      params.eventType === 'STORE_VERIFICATION_REVERIFICATION_REQUIRED';

    const resolvedNextActionAr =
      params.nextActionAr ||
      (instructions
        ? `الإجراء المطلوب: ${instructions}`
        : isRejection
        ? docTypeNormalized
          ? 'يرجى استبدال المستند المرفوض وإعادة إرساله للمراجعة.'
          : 'يرجى مراجعة أسباب الرفض وتحديث المستندات المطلوبة ثم إعادة الإرسال.'
        : '');
    const resolvedNextActionEn =
      params.nextActionEn ||
      (instructions
        ? `Next action: ${instructions}`
        : isRejection
        ? docTypeNormalized
          ? 'Please replace the rejected document and resubmit it for review.'
          : 'Please review the rejection reasons, update the required items, and resubmit.'
        : '');

    const nextActionSuffixAr = resolvedNextActionAr ? ` — ${resolvedNextActionAr}` : '';
    const nextActionSuffixEn = resolvedNextActionEn ? ` — ${resolvedNextActionEn}` : '';

    let defaultDeepLink = 'souqnaa://seller/verification';
    if (params.eventType === 'STORE_SUSPENDED') {
      defaultDeepLink = 'souqnaa://seller/settings';
    } else if (
      params.eventType === 'STORE_ACTIVATED' ||
      params.eventType === 'STORE_BADGE_GRANTED' ||
      params.eventType === 'STORE_BADGE_REVOKED'
    ) {
      defaultDeepLink = 'souqnaa://seller/store';
    } else if (docTypeNormalized) {
      defaultDeepLink = `souqnaa://seller/verification?documentType=${encodeURIComponent(
        docTypeNormalized
      )}`;
    }

    const versionOrOp =
      params.operationId ||
      (params.verificationVersion !== undefined ? `v${params.verificationVersion}` : 'latest');

    const resolvedIdempotencyKey =
      params.idempotencyKey ||
      `store_verif_${params.sellerId}_${params.eventType}_${docTypeNormalized || 'APP'}_${versionOrOp}`;

    return {
      eventId: randomUUID(),
      idempotencyKey: resolvedIdempotencyKey,
      eventType: params.eventType,
      category: NotificationCategory.SELLER,
      priority: isUrgent ? NotificationPriority.URGENT : NotificationPriority.HIGH,
      recipientId: params.recipientId,
      recipientType: AppType.SELLER,
      entityType: 'store_verification',
      entityId: params.storeId || params.sellerId,
      data: {
        sellerId: params.sellerId,
        storeId: params.storeId,
        storeName: params.storeName || 'متجرك',
        sellerName: params.sellerName,
        notes: params.notes,
        reason: params.reason,
        reasonCode: params.reasonCode,
        correctiveInstructions: instructions || undefined,
        documentType: docTypeNormalized,
        documentNameAr: documentNameAr || undefined,
        documentNameEn: documentNameEn || undefined,
        nextActionAr: resolvedNextActionAr || undefined,
        nextActionEn: resolvedNextActionEn || undefined,
        nextActionSuffixAr,
        nextActionSuffixEn,
        approvedCount: params.approvedCount,
        rejectedCount: params.rejectedCount,
        pendingCount: params.pendingCount,
        verificationVersion: params.verificationVersion,
        operationId: params.operationId,
        soundEnabled: enableDecisionSound,
        deepLink: params.deepLink || defaultDeepLink,
      },
      bypassQuietHours: true,
      bypassRateLimit: true,
      createdAt: new Date(),
    };
  }
}

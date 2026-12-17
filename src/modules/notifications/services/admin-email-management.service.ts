import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import {
  EmailProviderId,
  EmailRuntimeOverrides,
  getEmailRuntimeOverrides,
  resolveEmailConfig,
  setEmailRuntimeOverrides,
} from '../../../config';
import { AppError } from '../../../middleware/error.middleware';
import { AdminRbacService } from '../../admin/admin-rbac.service';
import { EMAIL_QUEUE_NAME, QueueService } from '../../../services/jobs/queue.service';
import { NotificationCategory, NotificationPriority } from '../notification.types';
import { emailProvider } from '../providers/email.provider';
import { ProviderIdentityHealth, sanitizeErrorMessage } from '../providers/email-adapter.types';
import {
  EmailTemplateData,
  EmailTemplateKey,
  EmailTemplates,
  LocaleCode,
  renderEmailTemplate,
} from '../templates/email-templates';
import { adminNotificationRouter } from './admin-notification-router.service';
import { emailTrackingService } from './email-tracking.service';
import { notificationDispatcher } from './notification-dispatcher';

export type DateRangePreset = 'today' | 'yesterday' | '7d' | '30d' | 'custom';

export interface DateRangeFilter {
  preset?: DateRangePreset;
  from?: string;
  to?: string;
}

export interface EmailAlertThresholds {
  bounceRateWarnPct: number;
  bounceRateCriticalPct: number;
  complaintRateCriticalPct: number;
  failureRateWarnPct: number;
  queueBacklogThreshold: number;
  sesQuotaWarnPct: number;
  alertCooldownMinutes: number;
}

export interface EmailAlertRuleResult {
  ruleCode: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  triggered: boolean;
  titleAr: string;
  titleEn: string;
  messageAr: string;
  messageEn: string;
  currentValue?: string | number;
  thresholdValue?: string | number;
  provider?: EmailProviderId;
  requiredPermission: string;
}

const RUNTIME_CONFIG_SETTING_KEY = 'email_engine:runtime_config';
const ALERT_THRESHOLDS_SETTING_KEY = 'email_engine:alert_thresholds';

const DEFAULT_ALERT_THRESHOLDS: EmailAlertThresholds = {
  bounceRateWarnPct: 2.0,
  bounceRateCriticalPct: 5.0,
  complaintRateCriticalPct: 0.1,
  failureRateWarnPct: 5.0,
  queueBacklogThreshold: 100,
  sesQuotaWarnPct: 80.0,
  alertCooldownMinutes: 15,
};

interface TemplateCatalogMetadata {
  key: EmailTemplateKey;
  titleAr: string;
  titleEn: string;
  category: 'ACCOUNT' | 'ORDER' | 'PAYMENT' | 'DELIVERY' | 'REFUND' | 'MARKETING' | 'SELLER' | 'SECURITY';
  audiences: Array<'CUSTOMER' | 'SELLER' | 'ADMIN'>;
  requiredVariables: string[];
  optionalVariables: string[];
  builtInVersion: string;
  sampleData: Record<'CUSTOMER' | 'SELLER' | 'ADMIN', EmailTemplateData>;
}

const BUILTIN_TEMPLATE_VERSION = '2.1.0-cross-client';

const TEMPLATE_CATALOG: TemplateCatalogMetadata[] = [
  {
    key: 'WELCOME',
    titleAr: 'الترحيب بالعضو الجديد',
    titleEn: 'Welcome Onboarding',
    category: 'ACCOUNT',
    audiences: ['CUSTOMER', 'SELLER'],
    requiredVariables: ['name'],
    optionalVariables: ['actionUrl'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { name: 'أحمد اليماني', actionUrl: 'https://souqnaa.com/home' },
      SELLER: { name: 'متجر التميز', actionUrl: 'https://seller.souqnaa.com' },
      ADMIN: { name: 'فريق الإدارة', actionUrl: 'https://souqnaa.com/admin' },
    },
  },
  {
    key: 'DAILY_CHECKIN',
    titleAr: 'تسجيل دخول ناجح! 🌟 (جمع العملات اليومي)',
    titleEn: 'Daily Check-in Claimed! 🌟 (Coins Collecting)',
    category: 'MARKETING',
    audiences: ['CUSTOMER'],
    requiredVariables: ['name', 'coins', 'streak'],
    optionalVariables: ['dayIndex', 'longestStreak', 'coinsBalance'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: {
        name: 'أحمد اليماني',
        coins: 25,
        streak: 4,
        dayIndex: 4,
        longestStreak: 7,
        coinsBalance: 145,
      },
      SELLER: { name: 'عميل سوقناا', coins: 25, streak: 4 },
      ADMIN: { name: 'عميل سوقناا', coins: 25, streak: 4 },
    },
  },
  {
    key: 'COINS_REWARD',
    titleAr: 'مكافآت وجمع عملات سوقناا',
    titleEn: 'SOUQNAA Coins & Rewards Activity',
    category: 'MARKETING',
    audiences: ['CUSTOMER'],
    requiredVariables: ['name', 'coins'],
    optionalVariables: ['rewardTitle', 'rewardMessage', 'missionTitle', 'orderNumber', 'discountAmount', 'expiryDays', 'coinsBalance'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: {
        name: 'أحمد اليماني',
        coins: 50,
        rewardTitle: '🎉 عملات سوقناا جديدة!',
        rewardMessage: 'حصلت على 50 عملة من عملات سوقناا من طلبك رقم #SQ-2026-1001',
        orderNumber: 'SQ-2026-1001',
        coinsBalance: 220,
      },
      SELLER: { name: 'عميل سوقناا', coins: 50 },
      ADMIN: { name: 'عميل سوقناا', coins: 50 },
    },
  },
  {
    key: 'LOGIN_SUCCESS',
    titleAr: 'تسجيل دخول ناجح! 🌟',
    titleEn: 'Successful Login Notification',
    category: 'ACCOUNT',
    audiences: ['CUSTOMER', 'SELLER', 'ADMIN'],
    requiredVariables: ['name'],
    optionalVariables: ['email', 'loginMethod', 'deviceInfo', 'ipAddress', 'location', 'timestamp'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: {
        name: 'أحمد اليماني',
        email: 'ahmed@example.com',
        loginMethod: 'البريد الإلكتروني وكلمة المرور',
        deviceInfo: 'Android App / Samsung S24',
        ipAddress: '198.51.100.14',
        location: 'صنعاء، اليمن',
        timestamp: '2026-12-17 16:45 UTC',
      },
      SELLER: {
        name: 'متجر التقنية الحديثة',
        email: 'seller@example.com',
        loginMethod: 'بوابة التجار',
        deviceInfo: 'Chrome / Windows 11',
        ipAddress: '198.51.100.22',
        timestamp: '2026-12-17 16:45 UTC',
      },
      ADMIN: {
        name: 'مشرف النظام',
        email: 'admin@souqnaa.com',
        loginMethod: 'لوحة التحكم',
        deviceInfo: 'Chrome / macOS',
        ipAddress: '198.51.100.10',
        timestamp: '2026-12-17 16:45 UTC',
      },
    },
  },
  {
    key: 'MEMBERSHIP_LEVEL',
    titleAr: 'مستوى العضوية والترقية',
    titleEn: 'Membership Level & Tier Upgrade',
    category: 'ACCOUNT',
    audiences: ['CUSTOMER'],
    requiredVariables: ['name', 'tierName'],
    optionalVariables: ['tierCode', 'tierLevel', 'previousTierName', 'coinsMultiplier', 'benefits', 'validUntil'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: {
        name: 'أحمد اليماني',
        tierCode: 'GOLD',
        tierName: 'العضو الذهبي',
        tierNameAr: 'العضو الذهبي',
        tierNameEn: 'Gold Member',
        tierLevel: 3,
        previousTierName: 'العضو الفضي',
        coinsMultiplier: 1.25,
        benefits: [
          'مضاعف عملات سوقناا 1.25x على جميع المشتريات',
          'شحن مجاني للطلبات المؤهلة',
          'أولوية في عروض الفلاش سيل والدعم الفني',
        ],
        validUntil: '2027-12-31',
      },
      SELLER: { name: 'عميل سوقناا', tierName: 'العضو الذهبي', tierLevel: 3 },
      ADMIN: { name: 'عميل سوقناا', tierName: 'العضو الذهبي', tierLevel: 3 },
    },
  },
  {
    key: 'EMAIL_VERIFICATION',
    titleAr: 'التحقق من البريد الإلكتروني / OTP',
    titleEn: 'Email Verification OTP',
    category: 'ACCOUNT',
    audiences: ['CUSTOMER', 'SELLER', 'ADMIN'],
    requiredVariables: ['otpCode'],
    optionalVariables: ['verificationUrl', 'name'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { name: 'سارة', otpCode: '000000', verificationUrl: 'https://souqnaa.com/verify' },
      SELLER: { name: 'تاجر سوقناا', otpCode: '000000', verificationUrl: 'https://seller.souqnaa.com/verify' },
      ADMIN: { name: 'مشرف النظام', otpCode: '000000', verificationUrl: 'https://souqnaa.com/admin/verify' },
    },
  },
  {
    key: 'PASSWORD_RESET',
    titleAr: 'استعادة كلمة المرور',
    titleEn: 'Password Reset Request',
    category: 'ACCOUNT',
    audiences: ['CUSTOMER', 'SELLER', 'ADMIN'],
    requiredVariables: ['resetUrl'],
    optionalVariables: ['otpCode', 'name'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { name: 'عميل سوقناا', otpCode: '000000', resetUrl: 'https://souqnaa.com/reset-password' },
      SELLER: { name: 'بائع سوقناا', otpCode: '000000', resetUrl: 'https://seller.souqnaa.com/reset-password' },
      ADMIN: { name: 'مشرف النظام', resetUrl: 'https://souqnaa.com/admin/reset-password' },
    },
  },
  {
    key: 'ORDER_CONFIRMATION',
    titleAr: 'تأكيد استلام الطلب',
    titleEn: 'Order Confirmation',
    category: 'ORDER',
    audiences: ['CUSTOMER'],
    requiredVariables: ['orderNumber', 'totalAmount', 'items'],
    optionalVariables: ['name', 'storeName', 'paymentMethod', 'shippingAddress', 'estimatedDelivery'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: {
        name: 'خالد محمد',
        orderNumber: 'SQ-2026-1001',
        storeName: 'متجر التقنية الذكية',
        paymentMethod: 'الدفع عند الاستلام (COD)',
        shippingAddress: 'الرياض، حي العليا، شارع التحلية',
        estimatedDelivery: '2-3 أيام عمل',
        currency: 'SAR',
        subtotal: 320,
        deliveryFee: 20,
        totalAmount: 340,
        items: [{ name: 'سماعة بلوتوث لاسلكية Pro', variant: 'أسود', quantity: 1, price: 320, total: 320 }],
      },
      SELLER: { orderNumber: 'SQ-2026-1001', storeName: 'متجرك', totalAmount: 340, items: [{ name: 'منتج تجريبي', quantity: 1, price: 340, total: 340 }] },
      ADMIN: { orderNumber: 'SQ-2026-1001', totalAmount: 340, items: [{ name: 'منتج مراقب', quantity: 1, price: 340, total: 340 }] },
    },
  },
  {
    key: 'PAYMENT_RECEIPT',
    titleAr: 'إيصال الدفع والمحفظة',
    titleEn: 'Payment & Wallet Receipt',
    category: 'PAYMENT',
    audiences: ['CUSTOMER', 'SELLER'],
    requiredVariables: ['transactionId', 'orderNumber', 'totalAmount'],
    optionalVariables: ['paymentMethod', 'paidAt', 'walletBalance', 'currency'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { transactionId: 'TXN-904412', orderNumber: 'SQ-2026-1001', paymentMethod: 'بطاقة مدى', totalAmount: 340, currency: 'SAR', walletBalance: 125 },
      SELLER: { transactionId: 'PAY-4012', orderNumber: 'SQ-2026-1001', paymentMethod: 'تحويل المحفظة', totalAmount: 1850, currency: 'SAR' },
      ADMIN: { transactionId: 'RECON-101', orderNumber: 'SQ-2026-1001', paymentMethod: 'Reconciliation', totalAmount: 340, currency: 'SAR' },
    },
  },
  {
    key: 'INVOICE',
    titleAr: 'الفاتورة الضريبية الرسمية',
    titleEn: 'Official Tax Invoice',
    category: 'PAYMENT',
    audiences: ['CUSTOMER', 'SELLER'],
    requiredVariables: ['invoiceNumber', 'orderNumber', 'totalAmount'],
    optionalVariables: ['name', 'storeName', 'items', 'subtotal', 'deliveryFee', 'discount'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: {
        name: 'نورة السالم',
        invoiceNumber: 'INV-2026-7781',
        orderNumber: 'SQ-2026-1001',
        storeName: 'متجر سوقناا الرسمي',
        subtotal: 500,
        deliveryFee: 0,
        totalAmount: 500,
        currency: 'SAR',
        items: [{ name: 'ساعة ذكية ألترا', quantity: 1, price: 500, total: 500 }],
      },
      SELLER: {
        name: 'مؤسسة النور التجارية',
        invoiceNumber: 'S-INV-2026-112',
        orderNumber: 'SQ-2026-1001',
        totalAmount: 500,
        items: [{ name: 'عمولة ومستحقات الطلب', quantity: 1, price: 500, total: 500 }],
      },
      ADMIN: { invoiceNumber: 'INV-2026-7781', orderNumber: 'SQ-2026-1001', totalAmount: 500, items: [{ name: 'بند فاتورة', quantity: 1, price: 500, total: 500 }] },
    },
  },
  {
    key: 'ORDER_SHIPPED',
    titleAr: 'إشعار شحن وتوصيل الطلب',
    titleEn: 'Order Shipped & Tracking',
    category: 'DELIVERY',
    audiences: ['CUSTOMER'],
    requiredVariables: ['orderNumber', 'trackingNumber', 'carrierName'],
    optionalVariables: ['storeName', 'trackingUrl', 'shippingAddress', 'estimatedDelivery'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { orderNumber: 'SQ-2026-1001', trackingNumber: 'TRK-8829104', carrierName: 'سوقناا إكسبرس', storeName: 'متجر الأناقة', estimatedDelivery: 'غداً مساءً' },
      SELLER: { orderNumber: 'SQ-2026-1001', trackingNumber: 'TRK-8829104', carrierName: 'سوقناا إكسبرس', storeName: 'متجرك' },
      ADMIN: { orderNumber: 'SQ-2026-1001', trackingNumber: 'TRK-8829104', carrierName: 'سوقناا إكسبرس' },
    },
  },
  {
    key: 'ORDER_DELIVERED',
    titleAr: 'تم تسليم الطلب بنجاح',
    titleEn: 'Order Delivered Notification',
    category: 'DELIVERY',
    audiences: ['CUSTOMER'],
    requiredVariables: ['orderNumber'],
    optionalVariables: ['storeName', 'actionUrl'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { orderNumber: 'SQ-2026-1001', storeName: 'متجر التقنية الذكية' },
      SELLER: { orderNumber: 'SQ-2026-1001', storeName: 'متجر التقنية الذكية' },
      ADMIN: { orderNumber: 'SQ-2026-1001' },
    },
  },
  {
    key: 'REFUND_COMPLETED',
    titleAr: 'تحديث الاسترداد المالي',
    titleEn: 'Refund Completion Status',
    category: 'REFUND',
    audiences: ['CUSTOMER', 'SELLER'],
    requiredVariables: ['orderNumber', 'refundAmount'],
    optionalVariables: ['refundId', 'refundReason', 'refundStatus', 'currency'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { orderNumber: 'SQ-2026-1001', refundAmount: 190, refundId: 'RF-2026-88', refundReason: 'استرجاع منتج مطابق للسياسة', currency: 'SAR' },
      SELLER: { orderNumber: 'SQ-2026-1001', refundAmount: 190, refundId: 'RF-2026-88', refundReason: 'خصم تسوية الاسترجاع', currency: 'SAR' },
      ADMIN: { orderNumber: 'SQ-2026-1001', refundAmount: 190, refundId: 'RF-2026-88', refundReason: 'تصعيد نزاع مالي', currency: 'SAR' },
    },
  },
  {
    key: 'VOUCHER',
    titleAr: 'قسيمة خصم حصرية',
    titleEn: 'Exclusive Voucher Offer',
    category: 'MARKETING',
    audiences: ['CUSTOMER'],
    requiredVariables: ['voucherCode', 'discountValue'],
    optionalVariables: ['minSpend', 'expiresAt', 'actionUrl'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { voucherCode: 'SOUQNA25', discountValue: 'خصم 25%', minSpend: '150 SAR', expiresAt: '2026-12-31' },
      SELLER: { voucherCode: 'SELLER10', discountValue: 'خصم 10% على الإعلانات' },
      ADMIN: { voucherCode: 'SOUQNA25', discountValue: 'خصم 25%' },
    },
  },
  {
    key: 'PROMOTION',
    titleAr: 'عروض التوفير والفلاش سيل',
    titleEn: 'Flash Sale Promotion',
    category: 'MARKETING',
    audiences: ['CUSTOMER', 'SELLER'],
    requiredVariables: ['promotionTitle', 'promotionDescription'],
    optionalVariables: ['actionUrl'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { promotionTitle: 'عروض الفلاش سيل اليومية!', promotionDescription: 'خصومات حتى 60% على الأجهزة الذكية لفترة محدودة.' },
      SELLER: { promotionTitle: 'انضم لحملة الفلاش سيل', promotionDescription: 'عزز مبيعات متجرك بالمشاركة في باقات العروض الأسبوعية.' },
      ADMIN: { promotionTitle: 'معاينة الحملة الترويجية', promotionDescription: 'وصف الحملة الترويجية التجريبية.' },
    },
  },
  {
    key: 'CAMPAIGN',
    titleAr: 'الحملات الموسمية الكبرى',
    titleEn: 'Mega Shopping Campaign',
    category: 'MARKETING',
    audiences: ['CUSTOMER'],
    requiredVariables: ['campaignName', 'campaignDiscount'],
    optionalVariables: ['actionUrl'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { campaignName: 'مهرجان تسوق سوقناا الكبير', campaignDiscount: 'خصومات تصل حتى 70%' },
      SELLER: { campaignName: 'مهرجان التجار السنوي', campaignDiscount: 'عمولة مخفضة على الحملات' },
      ADMIN: { campaignName: 'حملة الميجا سيل', campaignDiscount: 'حتى 70%' },
    },
  },
  {
    key: 'SELLER_NOTIFICATION',
    titleAr: 'إشعارات مركز البائعين والتسويات',
    titleEn: 'Seller Operations & Payouts',
    category: 'SELLER',
    audiences: ['SELLER'],
    requiredVariables: ['storeName', 'sellerTitle', 'sellerMessage'],
    optionalVariables: ['orderNumber', 'payoutAmount', 'commissionAmount', 'walletBalance', 'currency'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { storeName: 'متجر سوقناا', sellerTitle: 'إشعار متجر', sellerMessage: 'تحديث حالة المتجر.' },
      SELLER: {
        storeName: 'متجر التقنية الحديثة',
        sellerTitle: 'تم اعتماد تحويل مستحقاتك الدورية',
        sellerMessage: 'تمت جدولة دفعة المبيعات وإيداع صافي الرصيد بعد خصم العمولة.',
        orderNumber: 'SQ-2026-1001',
        payoutAmount: 2450,
        commissionAmount: 185,
        walletBalance: 4120,
        currency: 'SAR',
      },
      ADMIN: { storeName: 'متجر التقنية الحديثة', sellerTitle: 'مراجعة تسوية بائع', sellerMessage: 'تم توثيق دفعة البائع.', payoutAmount: 2450 },
    },
  },
  {
    key: 'SECURITY_ALERT',
    titleAr: 'تنبيهات الأمان ومراقبة النظام للإدارة',
    titleEn: 'Security & Admin System Alert',
    category: 'SECURITY',
    audiences: ['CUSTOMER', 'SELLER', 'ADMIN'],
    requiredVariables: ['alertType'],
    optionalVariables: ['timestamp', 'ipAddress', 'deviceInfo', 'supportTicketId', 'sellerMessage'],
    builtInVersion: BUILTIN_TEMPLATE_VERSION,
    sampleData: {
      CUSTOMER: { alertType: 'تسجيل دخول من جهاز جديد', timestamp: '2026-12-07 14:30 UTC', ipAddress: '198.51.100.14', deviceInfo: 'Chrome Mobile / Android' },
      SELLER: { alertType: 'تعديل بيانات الحساب البنكي للمتجر', timestamp: '2026-12-07 14:30 UTC', ipAddress: '198.51.100.22', deviceInfo: 'Seller Web Portal' },
      ADMIN: {
        alertType: 'تنبيه تجاوز معدل الارتداد (High Bounce Rate)',
        sellerMessage: 'رصد محرك البريد ارتفاعاً في نسبة الارتداد عبر المزود الأساسي ويتطلب المراجعة.',
        timestamp: '2026-12-07 14:30 UTC',
        supportTicketId: 'INC-EMAIL-409',
      },
    },
  },
];

export class AdminEmailManagementService {
  private static instance: AdminEmailManagementService;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private cachedThresholds: EmailAlertThresholds = { ...DEFAULT_ALERT_THRESHOLDS };

  public static get(): AdminEmailManagementService {
    if (!AdminEmailManagementService.instance) {
      AdminEmailManagementService.instance = new AdminEmailManagementService();
    }
    return AdminEmailManagementService.instance;
  }

  public resetCacheForTests(): void {
    this.initialized = false;
    this.initPromise = null;
    this.cachedThresholds = { ...DEFAULT_ALERT_THRESHOLDS };
    setEmailRuntimeOverrides(null);
  }

  /**
   * Hydrates persisted runtime email configuration overrides and alert thresholds cleanly once.
   * When no DB record exists, environment variables remain completely untouched.
   */
  public async ensureInitialized(forceReload = false): Promise<void> {
    if (this.initialized && !forceReload) return;
    if (this.initPromise && !forceReload) {
      await this.initPromise;
      return;
    }

    this.initPromise = (async () => {
      try {
        const [runtimeRow, thresholdRow] = await Promise.all([
          prisma.systemSetting.findUnique({ where: { key: RUNTIME_CONFIG_SETTING_KEY } }),
          prisma.systemSetting.findUnique({ where: { key: ALERT_THRESHOLDS_SETTING_KEY } }),
        ]);

        if (runtimeRow?.value) {
          const parsed = JSON.parse(runtimeRow.value) as EmailRuntimeOverrides;
          setEmailRuntimeOverrides(parsed);
        }
        if (thresholdRow?.value) {
          const parsedThresh = JSON.parse(thresholdRow.value) as Partial<EmailAlertThresholds>;
          this.cachedThresholds = { ...DEFAULT_ALERT_THRESHOLDS, ...parsedThresh };
        }
      } catch (_) {
        // Non-fatal fallback to env/defaults if DB setting is unavailable
      } finally {
        this.initialized = true;
      }
    })();

    await this.initPromise;
  }

  public maskSecretValue(secret?: string): { configured: boolean; masked: string } {
    const trimmed = String(secret || '').trim();
    if (!trimmed) return { configured: false, masked: 'NOT_CONFIGURED' };
    if (trimmed.length <= 8) return { configured: true, masked: '********' };
    return {
      configured: true,
      masked: `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`,
    };
  }

  public resolveDateRange(filter?: DateRangeFilter): {
    preset: DateRangePreset;
    startDate: Date;
    endDate: Date;
  } {
    const now = new Date();
    const preset: DateRangePreset = filter?.preset || '7d';
    let startDate: Date;
    let endDate: Date = new Date(now);

    if (preset === 'today') {
      startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
    } else if (preset === 'yesterday') {
      const y = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 0, 0, 0, 0));
      startDate = y;
      endDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1, 23, 59, 59, 999));
    } else if (preset === '30d') {
      startDate = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
    } else if (preset === 'custom' && filter?.from) {
      const parsedFrom = new Date(filter.from);
      if (Number.isNaN(parsedFrom.getTime())) {
        throw new AppError('Invalid "from" date query parameter', 400, 'INVALID_DATE_RANGE', undefined, {
          ar: 'تاريخ البداية (from) غير صالح.',
          en: 'Invalid "from" date query parameter',
        });
      }
      startDate = parsedFrom;
      if (filter.to) {
        const parsedTo = new Date(filter.to);
        if (Number.isNaN(parsedTo.getTime())) {
          throw new AppError('Invalid "to" date query parameter', 400, 'INVALID_DATE_RANGE', undefined, {
            ar: 'تاريخ النهاية (to) غير صالح.',
            en: 'Invalid "to" date query parameter',
          });
        }
        // If YYYY-MM-DD date string provided without time, include the full end day
        if (filter.to.length <= 10) {
          parsedTo.setUTCHours(23, 59, 59, 999);
        }
        endDate = parsedTo;
      }
      if (startDate > endDate) {
        throw new AppError('"from" date must be earlier than "to" date', 400, 'INVALID_DATE_RANGE', undefined, {
          ar: 'يجب أن يكون تاريخ البداية أقدم من تاريخ النهاية.',
          en: '"from" date must be earlier than "to" date',
        });
      }
    } else {
      startDate = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    }

    return { preset, startDate, endDate };
  }

  public async getEffectiveEmailPermissions(userId: string): Promise<string[]> {
    const perms = await AdminRbacService.getUserPermissions(userId);
    return Array.from(perms).filter((p) => p.startsWith('email.'));
  }

  private async recordAdminAudit(params: {
    adminId: string;
    action: string;
    targetType: string;
    targetId?: string;
    previousConfig?: any;
    newConfig?: any;
    result: 'SUCCESS' | 'FAILED' | 'BLOCKED';
    details?: Record<string, any>;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<void> {
    const safePayload = {
      adminId: params.adminId,
      action: params.action,
      previousConfig: params.previousConfig,
      newConfig: params.newConfig,
      result: params.result,
      timestamp: new Date().toISOString(),
      ...(params.details || {}),
    };

    const jsonStr = JSON.stringify(safePayload)
      .replace(/(apikey|api_key|secret|password|token)["']?\s*:\s*["'][^"']+["']/gi, '$1":"[REDACTED]"');

    await Promise.allSettled([
      prisma.notificationAuditLog.create({
        data: {
          adminId: params.adminId,
          action: params.action,
          targetType: params.targetType,
          targetId: params.targetId || null,
          details: jsonStr,
          ipAddress: params.ipAddress || null,
          userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
        },
      }),
      prisma.auditLog.create({
        data: {
          userId: params.adminId,
          action: params.action,
          resource: 'email_engine',
          ipAddress: params.ipAddress || null,
          userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
          details: jsonStr,
        },
      }),
    ]);
  }

  /**
   * 1. Dashboard Overview — 100% backed by PostgreSQL records, deduplicated webhook events & live queue/provider runtime.
   */
  public async getOverview(filter?: DateRangeFilter) {
    await this.ensureInitialized();
    const { preset, startDate, endDate } = this.resolveDateRange(filter);

    const [
      statusGroups,
      latencyRows,
      webhookRows,
      emailOutboxRows,
      queueMetrics,
      healthSnapshot,
    ] = await Promise.all([
      prisma.notificationDelivery.groupBy({
        by: ['status'],
        where: {
          channel: 'EMAIL',
          createdAt: { gte: startDate, lte: endDate },
        },
        _count: { id: true },
      }),
      prisma.$queryRaw<Array<{ avg_ms: number | null }>>`
        SELECT AVG(
          EXTRACT(EPOCH FROM (COALESCE("deliveredAt", "sentAt") - "createdAt")) * 1000
        )::double precision AS avg_ms
        FROM "NotificationDelivery"
        WHERE "channel" = 'EMAIL'
          AND "createdAt" >= ${startDate}
          AND "createdAt" <= ${endDate}
          AND ("deliveredAt" IS NOT NULL OR "sentAt" IS NOT NULL)
      `,
      prisma.notificationAuditLog.findMany({
        where: {
          targetType: 'EMAIL_WEBHOOK',
          createdAt: { gte: startDate, lte: endDate },
        },
        select: {
          targetId: true,
          action: true,
          details: true,
        },
      }),
      prisma.$queryRaw<
        Array<{ status: string; count: bigint }>
      >`
        SELECT "status", COUNT(*)::bigint AS count
        FROM "Notification"
        WHERE "channels" LIKE '%EMAIL%'
          AND "createdAt" >= ${startDate}
          AND "createdAt" <= ${endDate}
          AND "status" IN ('QUEUED', 'PROCESSING', 'FAILED', 'PERMANENT_FAILED')
        GROUP BY "status"
      `,
      QueueService.getQueueMetrics(EMAIL_QUEUE_NAME),
      Promise.resolve(emailTrackingService.getMetricsSnapshot()),
    ]);

    const statusCounts: Record<string, number> = {};
    for (const g of statusGroups) {
      statusCounts[String(g.status).toUpperCase()] = g._count.id;
    }

    const acceptedSent = statusCounts['SENT'] || 0;
    const deliveredOnly =
      (statusCounts['DELIVERED'] || 0) +
      (statusCounts['OPENED'] || 0) +
      (statusCounts['CLICKED'] || 0);
    const failedDeliveries = statusCounts['FAILED'] || 0;
    const totalDispatched = acceptedSent + deliveredOnly + failedDeliveries;

    // Count distinct deduplicated webhook events by event category
    const seenWebhookIds = new Set<string>();
    let bouncedEmails = 0;
    let complaints = 0;
    let rejectedEmails = 0;

    for (const row of webhookRows) {
      const dedupKey = `${row.action}:${row.targetId || ''}`;
      if (seenWebhookIds.has(dedupKey)) continue;
      seenWebhookIds.add(dedupKey);
      let evtType = '';
      try {
        const parsed = row.details ? JSON.parse(row.details) : {};
        evtType = String(parsed?.eventType || '').toLowerCase();
      } catch (_) {}

      if (evtType === 'email.bounced' || evtType === 'bounce') bouncedEmails++;
      else if (evtType === 'email.complained' || evtType === 'complaint') complaints++;
      else if (evtType === 'reject' || evtType === 'email.failed') rejectedEmails++;
    }

    const outboxMap: Record<string, number> = {};
    for (const r of emailOutboxRows) {
      outboxMap[String(r.status).toUpperCase()] = Number(r.count || 0);
    }

    const pendingQueue = (outboxMap['QUEUED'] || 0) + (statusCounts['QUEUED'] || 0) + queueMetrics.waiting;
    const processingQueue = (outboxMap['PROCESSING'] || 0) + (statusCounts['PROCESSING'] || 0) + queueMetrics.active;
    const retryingEmails = (outboxMap['FAILED'] || 0) + queueMetrics.delayed;
    const deadLetterMessages = (outboxMap['PERMANENT_FAILED'] || 0) + queueMetrics.dlqCount;

    const dbAvgLatency = latencyRows?.[0]?.avg_ms;
    const avgDeliveryLatencyMs =
      dbAvgLatency !== null && dbAvgLatency !== undefined && Number.isFinite(dbAvgLatency)
        ? Math.max(0, Math.round(dbAvgLatency))
        : 0;

    // Confirmed delivered emails (or Sent+Delivered if webhooks haven't transitioned rows yet, explicitly distinguishing both!)
    const confirmedDeliveredEmails = deliveredOnly;
    const deliveryRatePct =
      totalDispatched > 0
        ? Number(((confirmedDeliveredEmails / totalDispatched) * 100).toFixed(2))
        : 0;
    const providerAcceptanceRatePct =
      totalDispatched > 0
        ? Number((((acceptedSent + deliveredOnly) / totalDispatched) * 100).toFixed(2))
        : 0;

    const cfg = resolveEmailConfig();

    const adaptersAvailability = {
      RESEND: {
        configured: emailProvider.getAdapter('RESEND').isConfigured(),
        circuitState: healthSnapshot.providers.RESEND.circuitState,
        available:
          emailProvider.getAdapter('RESEND').isConfigured() &&
          healthSnapshot.providers.RESEND.circuitState !== 'OPEN',
        avgLatencyMs: healthSnapshot.providers.RESEND.avgLatencyMs,
        isPrimary: cfg.primaryProvider === 'RESEND',
        isFallback: cfg.failoverEnabled && cfg.fallbackProvider === 'RESEND',
      },
      SES: {
        configured: emailProvider.getAdapter('SES').isConfigured(),
        circuitState: healthSnapshot.providers.SES.circuitState,
        available:
          emailProvider.getAdapter('SES').isConfigured() &&
          healthSnapshot.providers.SES.circuitState !== 'OPEN',
        avgLatencyMs: healthSnapshot.providers.SES.avgLatencyMs,
        isPrimary: cfg.primaryProvider === 'SES',
        isFallback: cfg.failoverEnabled && cfg.fallbackProvider === 'SES',
      },
      SMTP: {
        configured: emailProvider.getAdapter('SMTP').isConfigured(),
        circuitState: healthSnapshot.providers.SMTP.circuitState,
        available:
          emailProvider.getAdapter('SMTP').isConfigured() &&
          healthSnapshot.providers.SMTP.circuitState !== 'OPEN',
        avgLatencyMs: healthSnapshot.providers.SMTP.avgLatencyMs,
        isPrimary: cfg.primaryProvider === 'SMTP',
        isFallback: cfg.failoverEnabled && cfg.fallbackProvider === 'SMTP',
      },
    };

    const alertsSummary = await this.evaluateAlertRules(false);

    return {
      dateRange: {
        preset,
        from: startDate.toISOString(),
        to: endDate.toISOString(),
      },
      metrics: {
        totalSent: totalDispatched,
        deliveredEmails: confirmedDeliveredEmails,
        providerAcceptedEmails: acceptedSent + deliveredOnly,
        deliveryRatePct,
        providerAcceptanceRatePct,
        bouncedEmails,
        rejectedEmails,
        complaints,
        failedEmails: failedDeliveries + (outboxMap['PERMANENT_FAILED'] || 0),
        pendingQueue,
        processingQueue,
        retryingEmails,
        deadLetterMessages,
        avgDeliveryLatencyMs,
      },
      configuration: {
        mode: cfg.mode,
        primaryProvider: cfg.primaryProvider,
        fallbackProvider: cfg.fallbackProvider,
        failoverEnabled: cfg.failoverEnabled,
        sandboxEnabled: cfg.sandboxEnabled,
        nonessentialPaused: cfg.queue.nonessentialPaused,
      },
      providerAvailability: adaptersAvailability,
      runtimeCounters: healthSnapshot.counters,
      activeAlertsCount: alertsSummary.triggeredCount,
      alerts: alertsSummary.rules.filter((r) => r.triggered),
    };
  }

  /**
   * 2. Separate Resend & Amazon SES Provider Monitoring Panels (zero secrets exposed).
   */
  public async getProvidersPanel(verifyLive = true) {
    await this.ensureInitialized();
    const cfg = resolveEmailConfig();
    const snapshot = emailTrackingService.getMetricsSnapshot();

    let liveHealth: ProviderIdentityHealth[] = [];
    if (verifyLive) {
      const checked = await emailProvider.verifyProvidersHealth();
      liveHealth = checked.identities;
    }

    const resendLive = liveHealth.find((i) => i.provider === 'RESEND');
    const sesLive = liveHealth.find((i) => i.provider === 'SES');

    const [resendWebhookRecent, sesWebhookRecent, dbProviderStats] = await Promise.all([
      prisma.notificationAuditLog.findMany({
        where: { action: 'EMAIL_WEBHOOK_RESEND', targetType: 'EMAIL_WEBHOOK' },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { targetId: true, details: true, createdAt: true },
      }),
      prisma.notificationAuditLog.findMany({
        where: { action: 'EMAIL_WEBHOOK_SES', targetType: 'EMAIL_WEBHOOK' },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { targetId: true, details: true, createdAt: true },
      }),
      prisma.notificationDelivery.groupBy({
        by: ['provider', 'status'],
        where: { channel: 'EMAIL' },
        _count: { id: true },
      }),
    ]);

    const aggregateDbForProvider = (providerPrefix: string) => {
      let sent = 0;
      let delivered = 0;
      let failed = 0;
      for (const row of dbProviderStats) {
        const prov = String(row.provider || '').toUpperCase();
        if (!prov.includes(providerPrefix)) continue;
        const st = String(row.status || '').toUpperCase();
        if (st === 'DELIVERED' || st === 'OPENED' || st === 'CLICKED') {
          delivered += row._count.id;
          sent += row._count.id;
        } else if (st === 'SENT') {
          sent += row._count.id;
        } else if (st === 'FAILED') {
          failed += row._count.id;
        }
      }
      return { sent, delivered, failed };
    };

    const parseWebhookEvents = (rows: Array<{ targetId: string | null; details: string | null; createdAt: Date }>) =>
      rows.map((r) => {
        try {
          const d = r.details ? JSON.parse(r.details) : {};
          return {
            eventId: r.targetId,
            eventType: d.eventType || 'unknown',
            messageId: d.messageId,
            createdAt: r.createdAt.toISOString(),
          };
        } catch {
          return { eventId: r.targetId, eventType: 'unknown', createdAt: r.createdAt.toISOString() };
        }
      });

    const resendMetrics = snapshot.providers.RESEND;
    const sesMetrics = snapshot.providers.SES;
    const smtpMetrics = snapshot.providers.SMTP;
    const resendDb = aggregateDbForProvider('RESEND');
    const sesDb = aggregateDbForProvider('SES');
    const smtpDb = aggregateDbForProvider('SMTP');

    const sesQuota = sesLive?.quota || {};
    const max24h = sesQuota.max24HourSend ?? null;
    const sent24h = sesQuota.sentLast24Hours ?? null;
    const remaining24h = max24h !== null && sent24h !== null ? Math.max(0, max24h - sent24h) : null;
    const quotaUtilizationPct =
      max24h && max24h > 0 && sent24h !== null
        ? Number(((sent24h / max24h) * 100).toFixed(2))
        : null;

    const bounceRateSesPct =
      sesDb.sent > 0 ? Number(((sesMetrics.bouncedCount / sesDb.sent) * 100).toFixed(2)) : 0;
    const complaintRateSesPct =
      sesDb.sent > 0 ? Number(((sesMetrics.complainedCount / sesDb.sent) * 100).toFixed(2)) : 0;

    let sesReputationHealth: 'HEALTHY' | 'WARNING' | 'DEGRADED' | 'UNCONFIGURED' = 'HEALTHY';
    if (!emailProvider.getAdapter('SES').isConfigured()) {
      sesReputationHealth = 'UNCONFIGURED';
    } else if (
      sesMetrics.circuitState === 'OPEN' ||
      bounceRateSesPct >= this.cachedThresholds.bounceRateCriticalPct ||
      complaintRateSesPct >= this.cachedThresholds.complaintRateCriticalPct ||
      sesLive?.healthy === false
    ) {
      sesReputationHealth = 'DEGRADED';
    } else if (
      sesLive?.sandboxMode === true ||
      sesLive?.domainVerified === false ||
      bounceRateSesPct >= this.cachedThresholds.bounceRateWarnPct
    ) {
      sesReputationHealth = 'WARNING';
    }

    return {
      configuration: {
        mode: cfg.mode,
        primaryProvider: cfg.primaryProvider,
        fallbackProvider: cfg.fallbackProvider,
        failoverEnabled: cfg.failoverEnabled,
        sandboxEnabled: cfg.sandboxEnabled,
        nonessentialPaused: cfg.queue.nonessentialPaused,
        resendMaxSendRate: cfg.resend.maxSendRate,
        sesMaxSendRate: cfg.ses.maxSendRate,
        queueConcurrency: cfg.queue.concurrency,
      },
      resend: {
        provider: 'RESEND',
        configured: emailProvider.getAdapter('RESEND').isConfigured(),
        activeRole:
          cfg.primaryProvider === 'RESEND'
            ? 'PRIMARY'
            : cfg.failoverEnabled && cfg.fallbackProvider === 'RESEND'
              ? 'FALLBACK'
              : 'STANDBY',
        connectionStatus: resendLive
          ? resendLive.healthy
            ? 'CONNECTED'
            : 'ERROR'
          : emailProvider.getAdapter('RESEND').isConfigured()
            ? 'CONFIGURED'
            : 'NOT_CONFIGURED',
        apiHealth: {
          healthy: resendLive?.healthy ?? null,
          details: resendLive?.details,
          checkedAt: resendLive?.checkedAt,
        },
        domainVerificationStatus: resendLive?.domainVerified ?? null,
        domain: resendLive?.domain || cfg.resend.fromEmail.split('@')[1] || '',
        fromEmail: cfg.resend.fromEmail,
        transportMode: cfg.resend.useSmtp ? 'SMTP' : 'REST_API',
        rateLimitPerSec: cfg.resend.maxSendRate,
        maskedApiKey: this.maskSecretValue(cfg.resend.apiKey).masked,
        webhookSecretConfigured: Boolean(cfg.resend.webhookSecret),
        circuitState: resendMetrics.circuitState,
        consecutiveFailures: resendMetrics.consecutiveFailures,
        lastError: resendMetrics.lastError,
        lastSuccessAt: resendMetrics.lastSuccessAt,
        lastFailureAt: resendMetrics.lastFailureAt,
        sendingStats: {
          dbSent: resendDb.sent,
          dbDelivered: resendDb.delivered,
          dbFailed: resendDb.failed,
          runtimeSent: resendMetrics.sentCount,
          runtimeDelivered: resendMetrics.deliveredCount,
          runtimeFailed: resendMetrics.failedCount,
          bouncedCount: resendMetrics.bouncedCount,
          complainedCount: resendMetrics.complainedCount,
          openedCount: resendMetrics.openedCount,
          clickedCount: resendMetrics.clickedCount,
          rateLimitedCount: resendMetrics.rateLimitedCount,
          ambiguousTimeoutCount: resendMetrics.ambiguousTimeoutCount,
          avgLatencyMs: resendMetrics.avgLatencyMs,
          p95LatencyMs: resendMetrics.p95LatencyMs,
        },
        recentDeliveryEvents: parseWebhookEvents(resendWebhookRecent),
      },
      ses: {
        provider: 'SES',
        configured: emailProvider.getAdapter('SES').isConfigured(),
        activeRole:
          cfg.primaryProvider === 'SES'
            ? 'PRIMARY'
            : cfg.failoverEnabled && cfg.fallbackProvider === 'SES'
              ? 'FALLBACK'
              : 'STANDBY',
        connectionStatus: sesLive
          ? sesLive.healthy
            ? 'CONNECTED'
            : 'ERROR'
          : emailProvider.getAdapter('SES').isConfigured()
            ? 'CONFIGURED'
            : 'NOT_CONFIGURED',
        awsRegion: cfg.ses.region || 'UNSET',
        credentialsMode: cfg.ses.useSmtp
          ? 'SMTP_CREDENTIALS'
          : cfg.ses.useIamRole
            ? 'IAM_ROLE'
            : cfg.ses.accessKeyId
              ? 'EXPLICIT_KEY_MASKED'
              : 'UNCONFIGURED',
        maskedAccessKey: cfg.ses.useIamRole
          ? 'IAM_ROLE_MANAGED'
          : this.maskSecretValue(cfg.ses.accessKeyId).masked,
        fromEmail: cfg.ses.fromEmail,
        domain: sesLive?.domain || cfg.ses.fromEmail.split('@')[1] || '',
        domainVerified: sesLive?.domainVerified ?? null,
        productionStatus:
          sesLive?.productionAccessEnabled === true
            ? 'PRODUCTION'
            : sesLive?.sandboxMode === true
              ? 'SANDBOX'
              : 'UNKNOWN',
        sandboxMode: sesLive?.sandboxMode ?? null,
        productionAccessEnabled: sesLive?.productionAccessEnabled ?? null,
        configurationSet: cfg.ses.configurationSet || null,
        snsTopicConfigured: Boolean(cfg.ses.snsTopicArn),
        sendingQuota: {
          max24HourSend: max24h,
          sentLast24Hours: sent24h,
          remaining24HourSend: remaining24h,
          utilizationPct: quotaUtilizationPct,
        },
        sendingRate: {
          configuredPerSec: cfg.ses.maxSendRate,
          awsMaxSendRate: sesQuota.maxSendRate ?? null,
        },
        circuitState: sesMetrics.circuitState,
        reputationHealth: sesReputationHealth,
        reputationDetails: sesLive?.details,
        lastError: sesMetrics.lastError,
        lastSuccessAt: sesMetrics.lastSuccessAt,
        lastFailureAt: sesMetrics.lastFailureAt,
        sendingStats: {
          dbSent: sesDb.sent,
          dbDelivered: sesDb.delivered,
          dbFailed: sesDb.failed,
          runtimeSent: sesMetrics.sentCount,
          runtimeDelivered: sesMetrics.deliveredCount,
          runtimeFailed: sesMetrics.failedCount,
          bouncedCount: sesMetrics.bouncedCount,
          complainedCount: sesMetrics.complainedCount,
          rejectedCount: sesMetrics.rejectedCount,
          openedCount: sesMetrics.openedCount,
          clickedCount: sesMetrics.clickedCount,
          rateLimitedCount: sesMetrics.rateLimitedCount,
          ambiguousTimeoutCount: sesMetrics.ambiguousTimeoutCount,
          avgLatencyMs: sesMetrics.avgLatencyMs,
          p95LatencyMs: sesMetrics.p95LatencyMs,
        },
        recentEvents: parseWebhookEvents(sesWebhookRecent),
      },
      smtp: {
        provider: 'SMTP',
        configured: emailProvider.getAdapter('SMTP').isConfigured(),
        activeRole:
          cfg.primaryProvider === 'SMTP'
            ? 'PRIMARY'
            : cfg.failoverEnabled && cfg.fallbackProvider === 'SMTP'
              ? 'FALLBACK'
              : 'STANDBY',
        connectionStatus: emailProvider.getAdapter('SMTP').isConfigured() ? 'CONFIGURED' : 'NOT_CONFIGURED',
        host: cfg.smtp.host || 'UNSET',
        port: cfg.smtp.port,
        secure: cfg.smtp.secure,
        fromEmail: cfg.fromAddress,
        circuitState: smtpMetrics.circuitState,
        lastError: smtpMetrics.lastError,
        sendingStats: {
          dbSent: smtpDb.sent,
          dbDelivered: smtpDb.delivered,
          dbFailed: smtpDb.failed,
          runtimeSent: smtpMetrics.sentCount,
          runtimeDelivered: smtpMetrics.deliveredCount,
          runtimeFailed: smtpMetrics.failedCount,
          avgLatencyMs: smtpMetrics.avgLatencyMs,
        },
      },
    };
  }

  /**
   * 3. Update Provider Configuration & Failover Policy (strict permission checks + audit diff + confirmation required).
   */
  public async updateProviderConfiguration(params: {
    adminId: string;
    permissions: Set<string>;
    ipAddress?: string;
    userAgent?: string;
    body: {
      primaryProvider?: string;
      fallbackProvider?: string | null;
      failoverEnabled?: boolean;
      resendMaxSendRate?: number;
      sesMaxSendRate?: number;
      confirmChange?: boolean;
    };
  }) {
    await this.ensureInitialized();

    if (params.body.confirmChange !== true) {
      throw new AppError(
        'Explicit confirmation (confirmChange=true) is required before altering email provider or failover settings.',
        400,
        'CONFIRMATION_REQUIRED',
        undefined,
        {
          ar: 'يجب تأكيد التغيير صراحةً قبل تعديل إعدادات مزودي البريد الإلكتروني.',
          en: 'Explicit confirmation is required before altering email provider settings.',
        }
      );
    }

    const prevCfg = resolveEmailConfig();
    const prevSnapshot = {
      mode: prevCfg.mode,
      primaryProvider: prevCfg.primaryProvider,
      fallbackProvider: prevCfg.fallbackProvider,
      failoverEnabled: prevCfg.failoverEnabled,
      resendMaxSendRate: prevCfg.resend.maxSendRate,
      sesMaxSendRate: prevCfg.ses.maxSendRate,
      nonessentialPaused: prevCfg.queue.nonessentialPaused,
    };

    const nextPrimaryRaw = params.body.primaryProvider?.toUpperCase().trim() as EmailProviderId | undefined;
    const validProviders: EmailProviderId[] = ['RESEND', 'SES', 'SMTP'];
    if (nextPrimaryRaw && !validProviders.includes(nextPrimaryRaw)) {
      throw new AppError('Invalid primaryProvider. Must be RESEND, SES, or SMTP.', 400, 'INVALID_PROVIDER', undefined, {
        ar: 'المزود الأساسي المختار غير صالح. القيم المسموحة: RESEND أو SES أو SMTP.',
        en: 'Invalid primaryProvider. Must be RESEND, SES, or SMTP.',
      });
    }

    const nextFallbackRaw = params.body.fallbackProvider === null || params.body.fallbackProvider === 'NONE'
      ? null
      : params.body.fallbackProvider !== undefined
        ? (String(params.body.fallbackProvider).toUpperCase().trim() as EmailProviderId)
        : undefined;
    if (nextFallbackRaw !== undefined && nextFallbackRaw !== null && !validProviders.includes(nextFallbackRaw)) {
      throw new AppError('Invalid fallbackProvider. Must be RESEND, SES, SMTP, or NONE.', 400, 'INVALID_FALLBACK', undefined, {
        ar: 'المزود الاحتياطي غير صالح. القيم المسموحة: RESEND أو SES أو SMTP أو NONE.',
        en: 'Invalid fallbackProvider. Must be RESEND, SES, SMTP, or NONE.',
      });
    }

    const primaryChanged = Boolean(nextPrimaryRaw && nextPrimaryRaw !== prevCfg.primaryProvider);
    const failoverChanged =
      (nextFallbackRaw !== undefined && nextFallbackRaw !== prevCfg.fallbackProvider) ||
      (typeof params.body.failoverEnabled === 'boolean' && params.body.failoverEnabled !== prevCfg.failoverEnabled);
    const rateLimitsChanged =
      (typeof params.body.resendMaxSendRate === 'number' && params.body.resendMaxSendRate !== prevCfg.resend.maxSendRate) ||
      (typeof params.body.sesMaxSendRate === 'number' && params.body.sesMaxSendRate !== prevCfg.ses.maxSendRate);

    if (primaryChanged && !params.permissions.has('email.providers.manage')) {
      throw new AppError('Missing permission: email.providers.manage', 403, 'FORBIDDEN_PERMISSION', undefined, {
        ar: 'ليست لديك صلاحية تغيير مزود البريد الأساسي (email.providers.manage).',
        en: 'Missing permission: email.providers.manage',
      });
    }
    if (failoverChanged && !params.permissions.has('email.failover.manage')) {
      throw new AppError('Missing permission: email.failover.manage', 403, 'FORBIDDEN_PERMISSION', undefined, {
        ar: 'ليست لديك صلاحية تعديل سياسة التحويل الاحتياطي (email.failover.manage).',
        en: 'Missing permission: email.failover.manage',
      });
    }
    if (rateLimitsChanged && !params.permissions.has('email.settings.manage')) {
      throw new AppError('Missing permission: email.settings.manage', 403, 'FORBIDDEN_PERMISSION', undefined, {
        ar: 'ليست لديك صلاحية تعديل حدود الإرسال (email.settings.manage).',
        en: 'Missing permission: email.settings.manage',
      });
    }

    const finalPrimary = nextPrimaryRaw || prevCfg.primaryProvider;
    const finalFailoverEnabled =
      typeof params.body.failoverEnabled === 'boolean' ? params.body.failoverEnabled : prevCfg.failoverEnabled;
    const finalFallback =
      nextFallbackRaw !== undefined ? nextFallbackRaw : prevCfg.fallbackProvider;

    if (finalFailoverEnabled && (!finalFallback || finalFallback === finalPrimary)) {
      throw new AppError(
        'Fallback provider must be configured and different from primary provider when failover is enabled.',
        400,
        'INVALID_FAILOVER_CONFIG',
        undefined,
        {
          ar: 'عند تفعيل التحويل الآمن يجب اختيار مزود احتياطي مختلف عن المزود الأساسي.',
          en: 'Fallback provider must be configured and different from primary provider when failover is enabled.',
        }
      );
    }

    // Do not allow silent activation of an unconfigured provider unless sandbox mode is active
    if (primaryChanged && !prevCfg.sandboxEnabled && !emailProvider.getAdapter(finalPrimary).isConfigured()) {
      const missingAr =
        finalPrimary === 'RESEND'
          ? 'لا يمكن اعتماد Resend كمزود أساسي: مفتاح RESEND_API_KEY غير مهيأ في متغيرات الخادم.'
          : finalPrimary === 'SES'
            ? 'لا يمكن اعتماد Amazon SES كمزود أساسي: منطقة AWS_SES_REGION أو بيانات الاعتماد غير مهيأة في الخادم.'
            : 'لا يمكن اعتماد SMTP كمزود أساسي: بيانات SMTP_HOST وSMTP_USER وSMTP_PASS غير مكتملة.';
      throw new AppError(
        `Cannot switch primary provider to ${finalPrimary}: credentials/configuration for ${finalPrimary} are incomplete.`,
        400,
        'PROVIDER_NOT_CONFIGURED',
        undefined,
        {
          ar: missingAr,
          en: `Cannot switch primary provider to ${finalPrimary}: credentials/configuration for ${finalPrimary} are incomplete.`,
        }
      );
    }

    const finalResendRate =
      typeof params.body.resendMaxSendRate === 'number'
        ? Math.min(500, Math.max(1, Math.floor(params.body.resendMaxSendRate)))
        : prevCfg.resend.maxSendRate;
    const finalSesRate =
      typeof params.body.sesMaxSendRate === 'number'
        ? Math.min(500, Math.max(1, Math.floor(params.body.sesMaxSendRate)))
        : prevCfg.ses.maxSendRate;

    const currentOverrides = getEmailRuntimeOverrides() || {};
    const nextOverrides: EmailRuntimeOverrides = {
      ...currentOverrides,
      primaryProvider: finalPrimary,
      fallbackProvider: finalFallback,
      failoverEnabled: finalFailoverEnabled,
      mode: undefined, // Let resolveEmailConfig derive exact mode from primary+fallback+failover
      resendMaxSendRate: finalResendRate,
      sesMaxSendRate: finalSesRate,
      updatedAt: new Date().toISOString(),
      updatedBy: params.adminId,
    };

    await prisma.systemSetting.upsert({
      where: { key: RUNTIME_CONFIG_SETTING_KEY },
      create: {
        key: RUNTIME_CONFIG_SETTING_KEY,
        value: JSON.stringify(nextOverrides),
        type: 'JSON',
        group: 'NOTIFICATIONS',
      },
      update: {
        value: JSON.stringify(nextOverrides),
      },
    });

    setEmailRuntimeOverrides(nextOverrides);
    const updatedCfg = resolveEmailConfig();
    const newSnapshot = {
      mode: updatedCfg.mode,
      primaryProvider: updatedCfg.primaryProvider,
      fallbackProvider: updatedCfg.fallbackProvider,
      failoverEnabled: updatedCfg.failoverEnabled,
      resendMaxSendRate: updatedCfg.resend.maxSendRate,
      sesMaxSendRate: updatedCfg.ses.maxSendRate,
      nonessentialPaused: updatedCfg.queue.nonessentialPaused,
    };

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: primaryChanged
        ? 'EMAIL_PRIMARY_PROVIDER_SWITCHED'
        : failoverChanged
          ? 'EMAIL_FAILOVER_CONFIG_UPDATED'
          : 'EMAIL_RATE_LIMITS_UPDATED',
      targetType: 'EMAIL_ENGINE_CONFIG',
      targetId: RUNTIME_CONFIG_SETTING_KEY,
      previousConfig: prevSnapshot,
      newConfig: newSnapshot,
      result: 'SUCCESS',
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    if (primaryChanged) {
      void adminNotificationRouter
        .routeAndDispatch({
          eventType: 'UNEXPECTED_PROVIDER_SWITCH',
          category: NotificationCategory.SECURITY,
          priority: NotificationPriority.P1_HIGH,
          titleAr: `تم تغيير مزود البريد الأساسي إلى ${finalPrimary}`,
          titleEn: `Primary Email Provider Switched to ${finalPrimary}`,
          messageAr: `قام المسؤول بتغيير مزود البريد الأساسي من ${prevSnapshot.primaryProvider} إلى ${finalPrimary} (الوضع: ${updatedCfg.mode}).`,
          messageEn: `Administrator switched primary email provider from ${prevSnapshot.primaryProvider} to ${finalPrimary} (mode: ${updatedCfg.mode}).`,
          incidentId: `email_switch_${finalPrimary}_${Math.floor(Date.now() / 60000)}`,
          requiredPermission: 'email.providers.view',
          data: { previous: prevSnapshot.primaryProvider, next: finalPrimary, skipEmailChannel: true },
        })
        .catch(() => {});
    }

    return newSnapshot;
  }

  /**
   * 4. Paginated, Searchable, PII-Masked Email Activity Logs (server-side filtering).
   */
  public async getActivityLogs(params: {
    page?: number;
    limit?: number;
    search?: string;
    status?: string;
    provider?: string;
    audience?: string;
    eventType?: string;
    preset?: DateRangePreset;
    from?: string;
    to?: string;
  }) {
    await this.ensureInitialized();
    const page = Math.max(1, Number(params.page || 1));
    const limit = Math.min(100, Math.max(1, Number(params.limit || 25)));
    const offset = (page - 1) * limit;
    const { startDate, endDate } = this.resolveDateRange({
      preset: params.preset || '30d',
      from: params.from,
      to: params.to,
    });

    const conditions: Prisma.Sql[] = [
      Prisma.sql`d."channel" = 'EMAIL'`,
      Prisma.sql`d."createdAt" >= ${startDate}`,
      Prisma.sql`d."createdAt" <= ${endDate}`,
    ];

    if (params.status && params.status !== 'ALL') {
      conditions.push(Prisma.sql`UPPER(d."status") = ${params.status.toUpperCase()}`);
    }
    if (params.provider && params.provider !== 'ALL') {
      const pUpper = params.provider.toUpperCase();
      conditions.push(Prisma.sql`UPPER(d."provider") LIKE ${`%${pUpper}%`}`);
    }
    if (params.audience && params.audience !== 'ALL') {
      const audUpper = params.audience.toUpperCase();
      conditions.push(
        Prisma.sql`COALESCE(NULLIF(UPPER(n."recipientType"), ''), UPPER(u."role"::text), 'CUSTOMER') = ${audUpper}`
      );
    }
    if (params.eventType && params.eventType !== 'ALL') {
      const evUpper = params.eventType.toUpperCase();
      conditions.push(
        Prisma.sql`(UPPER(COALESCE(n."type"::text, '')) LIKE ${`%${evUpper}%`} OR UPPER(COALESCE(n."category", '')) LIKE ${`%${evUpper}%`} OR UPPER(COALESCE(msg."details", '')) LIKE ${`%${evUpper}%`})`
      );
    }
    if (params.search && params.search.trim().length > 0) {
      const q = `%${params.search.trim()}%`;
      conditions.push(
        Prisma.sql`(
          COALESCE(u."email", '') ILIKE ${q}
          OR COALESCE(n."entityId", '') ILIKE ${q}
          OR COALESCE(n."idempotencyKey", '') ILIKE ${q}
          OR COALESCE(n."type"::text, '') ILIKE ${q}
          OR COALESCE(n."metadata", '') ILIKE ${q}
          OR COALESCE(msg."targetId", '') ILIKE ${q}
          OR COALESCE(msg."details", '') ILIKE ${q}
        )`
      );
    }

    const whereSql = Prisma.join(conditions, ' AND ');

    const [countRes, rows] = await Promise.all([
      prisma.$queryRaw<Array<{ total: bigint }>>`
        SELECT COUNT(*)::bigint AS total
        FROM "NotificationDelivery" d
        LEFT JOIN "Notification" n ON d."notificationId" = n."id"
        LEFT JOIN "User" u ON d."recipientId" = u."id"
        LEFT JOIN LATERAL (
          SELECT "targetId", "details"
          FROM "NotificationAuditLog" a
          WHERE a."targetType" = 'EMAIL_MESSAGE'
            AND (a."details" LIKE ('%' || d."id" || '%') OR (n."id" IS NOT NULL AND a."details" LIKE ('%' || n."id" || '%')))
          ORDER BY a."createdAt" DESC
          LIMIT 1
        ) msg ON TRUE
        WHERE ${whereSql}
      `,
      prisma.$queryRaw<
        Array<{
          id: string;
          notificationId: string | null;
          recipientId: string;
          userEmail: string | null;
          userRole: string | null;
          provider: string;
          status: string;
          attemptCount: number;
          lastError: string | null;
          sentAt: Date | null;
          deliveredAt: Date | null;
          createdAt: Date;
          notifType: string | null;
          notifCategory: string | null;
          notifRecipientType: string | null;
          notifTitleAr: string | null;
          notifTitleEn: string | null;
          notifEntityType: string | null;
          notifEntityId: string | null;
          notifMetadata: string | null;
          msgTargetId: string | null;
          msgDetails: string | null;
        }>
      >`
        SELECT
          d."id",
          d."notificationId",
          d."recipientId",
          u."email" AS "userEmail",
          u."role"::text AS "userRole",
          d."provider",
          d."status",
          d."attemptCount",
          d."lastError",
          d."sentAt",
          d."deliveredAt",
          d."createdAt",
          n."type" AS "notifType",
          n."category" AS "notifCategory",
          n."recipientType" AS "notifRecipientType",
          n."titleAr" AS "notifTitleAr",
          n."titleEn" AS "notifTitleEn",
          n."entityType" AS "notifEntityType",
          n."entityId" AS "notifEntityId",
          n."metadata" AS "notifMetadata",
          msg."targetId" AS "msgTargetId",
          msg."details" AS "msgDetails"
        FROM "NotificationDelivery" d
        LEFT JOIN "Notification" n ON d."notificationId" = n."id"
        LEFT JOIN "User" u ON d."recipientId" = u."id"
        LEFT JOIN LATERAL (
          SELECT "targetId", "details"
          FROM "NotificationAuditLog" a
          WHERE a."targetType" = 'EMAIL_MESSAGE'
            AND (a."details" LIKE ('%' || d."id" || '%') OR (n."id" IS NOT NULL AND a."details" LIKE ('%' || n."id" || '%')))
          ORDER BY a."createdAt" DESC
          LIMIT 1
        ) msg ON TRUE
        WHERE ${whereSql}
        ORDER BY d."createdAt" DESC
        LIMIT ${limit} OFFSET ${offset}
      `,
    ]);

    const total = Number(countRes?.[0]?.total || 0);

    const items = rows.map((row) => {
      let msgJson: any = {};
      if (row.msgDetails) {
        try {
          msgJson = JSON.parse(row.msgDetails);
        } catch (_) {}
      }
      let metaEmail: any = {};
      if (row.notifMetadata && row.notifMetadata.trim().startsWith('{')) {
        try {
          const parsedMeta = JSON.parse(row.notifMetadata);
          metaEmail = parsedMeta?.email || {};
        } catch (_) {}
      }

      const rawRecipient = row.userEmail || '';
      const maskedRecipient =
        msgJson.recipientMasked ||
        (rawRecipient ? emailTrackingService.maskEmail(rawRecipient) : 'masked@souqnaa');

      const rawEventType =
        msgJson.eventType ||
        row.notifType ||
        row.notifCategory ||
        'EMAIL_DISPATCH';
      const audience = String(
        msgJson.audience || row.notifRecipientType || row.userRole || 'CUSTOMER'
      ).toUpperCase();
      const rawSubject =
        msgJson.subject ||
        row.notifTitleAr ||
        row.notifTitleEn ||
        rawEventType;

      return {
        deliveryId: row.id,
        notificationId: row.notificationId,
        messageId: row.msgTargetId || metaEmail.messageId || 'pending_id',
        recipient: maskedRecipient,
        subject: emailTrackingService.scrubSensitiveSubject(rawSubject, msgJson.templateKey) || rawEventType,
        audience,
        category: row.notifCategory || 'SYSTEM',
        eventType: rawEventType,
        orderId: msgJson.orderId || (row.notifEntityType === 'ORDER' ? row.notifEntityId : undefined),
        provider: row.provider,
        status: row.status,
        failureReason: row.lastError ? sanitizeErrorMessage(row.lastError) : null,
        retryCount: Math.max(0, (row.attemptCount || 1) - 1),
        attemptCount: row.attemptCount || 1,
        createdAt: row.createdAt.toISOString(),
        sentAt: row.sentAt ? row.sentAt.toISOString() : null,
        deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
      };
    });

    return {
      items,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  /**
   * 5. Queue Monitoring & Safe Failed Inspection
   */
  public async getQueueMonitoring(params?: { page?: number; limit?: number }) {
    await this.ensureInitialized();
    const cfg = resolveEmailConfig();
    const page = Math.max(1, Number(params?.page || 1));
    const limit = Math.min(100, Math.max(1, Number(params?.limit || 25)));
    const offset = (page - 1) * limit;

    const [queueStats, outboxStatusCounts, oldestPending, latencyStats, failedRows, failedCount] =
      await Promise.all([
        QueueService.getQueueMetrics(EMAIL_QUEUE_NAME),
        prisma.$queryRaw<Array<{ status: string; count: bigint }>>`
          SELECT "status", COUNT(*)::bigint AS count
          FROM "Notification"
          WHERE "channels" LIKE '%EMAIL%'
          GROUP BY "status"
        `,
        prisma.notification.findFirst({
          where: {
            status: 'QUEUED',
            channels: { contains: 'EMAIL' },
          },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        }),
        prisma.$queryRaw<Array<{ avg_queue_latency_ms: number | null }>>`
          SELECT AVG(
            EXTRACT(EPOCH FROM ("sentAt" - "createdAt")) * 1000
          )::double precision AS avg_queue_latency_ms
          FROM "NotificationDelivery"
          WHERE "channel" = 'EMAIL'
            AND "sentAt" IS NOT NULL
            AND "createdAt" >= NOW() - INTERVAL '7 days'
        `,
        prisma.notification.findMany({
          where: {
            channels: { contains: 'EMAIL' },
            status: { in: ['FAILED', 'PERMANENT_FAILED'] },
          },
          orderBy: { createdAt: 'desc' },
          skip: offset,
          take: limit,
          select: {
            id: true,
            userId: true,
            category: true,
            type: true,
            recipientType: true,
            titleAr: true,
            titleEn: true,
            status: true,
            idempotencyKey: true,
            metadata: true,
            createdAt: true,
            scheduledAt: true,
          },
        }),
        prisma.notification.count({
          where: {
            channels: { contains: 'EMAIL' },
            status: { in: ['FAILED', 'PERMANENT_FAILED'] },
          },
        }),
      ]);

    const failedUserIds = Array.from(new Set(failedRows.map((r) => r.userId).filter(Boolean)));
    const failedUsers =
      failedUserIds.length > 0
        ? await prisma.user.findMany({
            where: { id: { in: failedUserIds } },
            select: { id: true, email: true },
          })
        : [];
    const failedEmailByUserId = new Map(failedUsers.map((u) => [u.id, u.email]));

    const statusMap: Record<string, number> = {};
    for (const r of outboxStatusCounts) {
      statusMap[String(r.status).toUpperCase()] = Number(r.count || 0);
    }

    const [inMemJobs, dlqMem] = await Promise.all([
      QueueService.listPendingJobs(EMAIL_QUEUE_NAME, 100),
      QueueService.listDeadLetterJobs(EMAIL_QUEUE_NAME, 50),
    ]);
    const oldestInMemMs = inMemJobs.length > 0 ? Math.min(...inMemJobs.map((j) => j.createdAt)) : null;
    const oldestDbMs = oldestPending ? oldestPending.createdAt.getTime() : null;
    const oldestCombinedMs =
      oldestDbMs !== null && oldestInMemMs !== null
        ? Math.min(oldestDbMs, oldestInMemMs)
        : (oldestDbMs ?? oldestInMemMs);
    const oldestPendingJobAgeSec =
      oldestCombinedMs !== null ? Math.max(0, Math.round((Date.now() - oldestCombinedMs) / 1000)) : 0;

    const enrichedFailures = await Promise.all(
      failedRows.map(async (row) => {
        const outbox = notificationDispatcher.constructor
          ? (notificationDispatcher.constructor as any).parseOutboxMetadata(row.metadata)
          : {};
        const lastError = sanitizeErrorMessage(outbox?.lastError || 'Delivery failed');
        const idempRec = row.idempotencyKey
          ? await emailTrackingService.getIdempotencyRecord(row.idempotencyKey)
          : null;
        const isAmbiguous =
          lastError.toUpperCase().includes('AMBIGUOUS_TIMEOUT') || idempRec?.state === 'AMBIGUOUS';
        const isSuppressed = lastError.toUpperCase().includes('SUPPRESSED_RECIPIENT');

        return {
          id: row.id,
          audience: row.recipientType || 'CUSTOMER',
          category: row.category,
          eventType: row.type || row.category,
          subject:
            emailTrackingService.scrubSensitiveSubject(
              row.titleAr || row.titleEn || row.category || undefined
            ) || 'EMAIL',
          recipient: failedEmailByUserId.get(row.userId)
            ? emailTrackingService.maskEmail(failedEmailByUserId.get(row.userId)!)
            : 'masked@souqnaa',
          status: row.status,
          attemptCount: outbox?.attemptCount || 1,
          maxAttempts: outbox?.maxAttempts || 5,
          lastError,
          isAmbiguous,
          isSuppressed,
          retryEligible: !isAmbiguous && !isSuppressed,
          nextRetryAt: row.scheduledAt ? row.scheduledAt.toISOString() : null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.createdAt.toISOString(),
        };
      })
    );

    const avgLatencyRaw = latencyStats?.[0]?.avg_queue_latency_ms;
    const avgProcessingLatencyMs =
      avgLatencyRaw !== null && avgLatencyRaw !== undefined && Number.isFinite(avgLatencyRaw)
        ? Math.max(0, Math.round(avgLatencyRaw))
        : 0;

    const retryAttemptsTotal = enrichedFailures.reduce((acc, f) => acc + Math.max(0, (f.attemptCount || 1) - 1), 0);

    return {
      health: {
        backend: queueStats.backend,
        nonessentialPaused: cfg.queue.nonessentialPaused,
        concurrency: cfg.queue.concurrency,
        campaignBatchSize: cfg.queue.campaignBatchSize,
        campaignDelayMs: cfg.queue.campaignDelayMs,
      },
      summary: {
        pendingJobs: (statusMap['QUEUED'] || 0) + queueStats.waiting,
        processingJobs: (statusMap['PROCESSING'] || 0) + queueStats.active,
        succeededJobs: (statusMap['SENT'] || 0) + (statusMap['DELIVERED'] || 0) + queueStats.completed,
        failedJobs: (statusMap['FAILED'] || 0) + queueStats.failed,
        retryAttempts: retryAttemptsTotal + queueStats.delayed,
        deadLetterJobs: (statusMap['PERMANENT_FAILED'] || 0) + queueStats.dlqCount,
        oldestPendingJobAgeSec,
        avgProcessingLatencyMs,
      },
      failures: {
        items: enrichedFailures,
        pagination: {
          total: failedCount,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(failedCount / limit)),
        },
        inMemoryDlq: dlqMem,
      },
    };
  }

  public async retryEligibleMessages(params: {
    adminId: string;
    ipAddress?: string;
    userAgent?: string;
    notificationIds?: string[];
    includePermanentFailed?: boolean;
    limit?: number;
    confirmAction?: boolean;
  }) {
    if ((!params.notificationIds || params.notificationIds.length > 1) && params.confirmAction !== true) {
      throw new AppError(
        'Explicit confirmation (confirmAction=true) is required for bulk retry operations.',
        400,
        'CONFIRMATION_REQUIRED',
        undefined,
        {
          ar: 'يجب تأكيد الإجراء قبل تنفيذ إعادة المحاولة الجماعية.',
          en: 'Explicit confirmation is required for bulk retry operations.',
        }
      );
    }

    const res = await notificationDispatcher.recoverFailedNotifications({
      notificationIds: params.notificationIds,
      includePermanentFailed: params.includePermanentFailed,
      limit: params.limit,
    });

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'EMAIL_QUEUE_RETRY_EXECUTED',
      targetType: 'EMAIL_QUEUE',
      details: {
        requestedIdsCount: params.notificationIds?.length || 0,
        includePermanentFailed: Boolean(params.includePermanentFailed),
        requeued: res.requeued,
        processed: res.processed,
        skippedAmbiguous: res.skippedAmbiguous,
      },
      result: 'SUCCESS',
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return res;
  }

  public async setNonessentialPaused(params: {
    adminId: string;
    ipAddress?: string;
    userAgent?: string;
    paused: boolean;
    confirmAction?: boolean;
  }) {
    await this.ensureInitialized();
    if (params.confirmAction !== true) {
      throw new AppError(
        'Explicit confirmation (confirmAction=true) is required to pause or resume nonessential email processing.',
        400,
        'CONFIRMATION_REQUIRED',
        undefined,
        {
          ar: 'يجب تأكيد الإجراء لإيقاف أو استئناف البريد التسويقي غير الأساسي.',
          en: 'Explicit confirmation is required to pause or resume nonessential email processing.',
        }
      );
    }

    const prevCfg = resolveEmailConfig();
    const prevPaused = prevCfg.queue.nonessentialPaused;
    const currentOverrides = getEmailRuntimeOverrides() || {};
    const nextOverrides: EmailRuntimeOverrides = {
      ...currentOverrides,
      nonessentialQueuePaused: params.paused,
      updatedAt: new Date().toISOString(),
      updatedBy: params.adminId,
    };

    await prisma.systemSetting.upsert({
      where: { key: RUNTIME_CONFIG_SETTING_KEY },
      create: {
        key: RUNTIME_CONFIG_SETTING_KEY,
        value: JSON.stringify(nextOverrides),
        type: 'JSON',
        group: 'NOTIFICATIONS',
      },
      update: { value: JSON.stringify(nextOverrides) },
    });

    setEmailRuntimeOverrides(nextOverrides);

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: params.paused ? 'EMAIL_NONESSENTIAL_PAUSED' : 'EMAIL_NONESSENTIAL_RESUMED',
      targetType: 'EMAIL_QUEUE',
      targetId: EMAIL_QUEUE_NAME,
      previousConfig: { nonessentialPaused: prevPaused },
      newConfig: { nonessentialPaused: params.paused },
      result: 'SUCCESS',
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return { nonessentialPaused: params.paused };
  }

  /**
   * 6. Analytics — Daily/Monthly Volume, Rates, Provider Comparison, Audience & Traffic Class Breakdown
   */
  public async getAnalytics(params?: {
    granularity?: 'daily' | 'monthly';
    preset?: DateRangePreset;
    from?: string;
    to?: string;
  }) {
    await this.ensureInitialized();
    const granularity = params?.granularity === 'monthly' ? 'monthly' : 'daily';
    const truncUnit = granularity === 'monthly' ? 'month' : 'day';
    const { preset, startDate, endDate } = this.resolveDateRange({
      preset: params?.preset || (granularity === 'monthly' ? '30d' : '7d'),
      from: params?.from,
      to: params?.to,
    });

    const [timeSeriesRows, webhookSeriesRows, providerRows, audienceRows, categoryRows] = await Promise.all([
      prisma.$queryRaw<
        Array<{
          bucket: Date;
          total: bigint;
          delivered: bigint;
          accepted: bigint;
          failed: bigint;
        }>
      >`
        SELECT
          DATE_TRUNC(${truncUnit}, "createdAt") AS bucket,
          COUNT(*)::bigint AS total,
          COUNT(*) FILTER (WHERE "status" IN ('DELIVERED', 'OPENED', 'CLICKED'))::bigint AS delivered,
          COUNT(*) FILTER (WHERE "status" = 'SENT')::bigint AS accepted,
          COUNT(*) FILTER (WHERE "status" = 'FAILED')::bigint AS failed
        FROM "NotificationDelivery"
        WHERE "channel" = 'EMAIL'
          AND "createdAt" >= ${startDate}
          AND "createdAt" <= ${endDate}
        GROUP BY bucket
        ORDER BY bucket ASC
      `,
      prisma.notificationAuditLog.findMany({
        where: {
          targetType: 'EMAIL_WEBHOOK',
          createdAt: { gte: startDate, lte: endDate },
        },
        select: { targetId: true, action: true, details: true, createdAt: true },
      }),
      prisma.$queryRaw<
        Array<{
          provider: string;
          total: bigint;
          delivered: bigint;
          accepted: bigint;
          failed: bigint;
          avg_latency_ms: number | null;
        }>
      >`
        SELECT
          UPPER(COALESCE("provider", 'UNKNOWN')) AS provider,
          COUNT(*)::bigint AS total,
          COUNT(*) FILTER (WHERE "status" IN ('DELIVERED', 'OPENED', 'CLICKED'))::bigint AS delivered,
          COUNT(*) FILTER (WHERE "status" = 'SENT')::bigint AS accepted,
          COUNT(*) FILTER (WHERE "status" = 'FAILED')::bigint AS failed,
          AVG(EXTRACT(EPOCH FROM (COALESCE("deliveredAt", "sentAt") - "createdAt")) * 1000)::double precision AS avg_latency_ms
        FROM "NotificationDelivery"
        WHERE "channel" = 'EMAIL'
          AND "createdAt" >= ${startDate}
          AND "createdAt" <= ${endDate}
        GROUP BY UPPER(COALESCE("provider", 'UNKNOWN'))
      `,
      prisma.$queryRaw<
        Array<{ audience: string; total: bigint }>
      >`
        SELECT
          COALESCE(NULLIF(UPPER(n."recipientType"), ''), UPPER(u."role"::text), 'CUSTOMER') AS audience,
          COUNT(d."id")::bigint AS total
        FROM "NotificationDelivery" d
        LEFT JOIN "Notification" n ON d."notificationId" = n."id"
        LEFT JOIN "User" u ON d."recipientId" = u."id"
        WHERE d."channel" = 'EMAIL'
          AND d."createdAt" >= ${startDate}
          AND d."createdAt" <= ${endDate}
        GROUP BY COALESCE(NULLIF(UPPER(n."recipientType"), ''), UPPER(u."role"::text), 'CUSTOMER')
      `,
      prisma.$queryRaw<
        Array<{ traffic_class: string; total: bigint }>
      >`
        SELECT
          CASE
            WHEN UPPER(COALESCE(n."category", '')) IN ('PROMOTION', 'FLASH_SALE', 'MEGA_CAMPAIGN', 'CART_ABANDONMENT', 'COUPON', 'REWARDS')
              THEN 'MARKETING'
            ELSE 'TRANSACTIONAL'
          END AS traffic_class,
          COUNT(d."id")::bigint AS total
        FROM "NotificationDelivery" d
        LEFT JOIN "Notification" n ON d."notificationId" = n."id"
        WHERE d."channel" = 'EMAIL'
          AND d."createdAt" >= ${startDate}
          AND d."createdAt" <= ${endDate}
        GROUP BY traffic_class
      `,
    ]);

    // Bucket deduplicated bounce/complaint events independently by day/month and provider
    const webhookByBucket = new Map<string, { bounced: number; complained: number }>();
    const webhookByProvider = new Map<string, { bounced: number; complained: number }>();
    const seenIds = new Set<string>();

    for (const w of webhookSeriesRows) {
      const dedupKey = `${w.action}:${w.targetId || ''}`;
      if (seenIds.has(dedupKey)) continue;
      seenIds.add(dedupKey);

      let parsed: any = {};
      try {
        parsed = w.details ? JSON.parse(w.details) : {};
      } catch (_) {}
      const evtType = String(parsed?.eventType || '').toLowerCase();
      const provKey = String(parsed?.provider || (w.action.includes('RESEND') ? 'RESEND' : 'SES')).toUpperCase();

      const d = w.createdAt;
      const bucketKey =
        granularity === 'monthly'
          ? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
          : `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

      const bEntry = webhookByBucket.get(bucketKey) || { bounced: 0, complained: 0 };
      const pEntry = webhookByProvider.get(provKey) || { bounced: 0, complained: 0 };

      if (evtType === 'email.bounced' || evtType === 'bounce') {
        bEntry.bounced++;
        pEntry.bounced++;
      } else if (evtType === 'email.complained' || evtType === 'complaint') {
        bEntry.complained++;
        pEntry.complained++;
      }
      webhookByBucket.set(bucketKey, bEntry);
      webhookByProvider.set(provKey, pEntry);
    }

    const timeSeries = timeSeriesRows.map((r) => {
      const total = Number(r.total || 0);
      const delivered = Number(r.delivered || 0);
      const accepted = Number(r.accepted || 0);
      const failed = Number(r.failed || 0);
      const d = new Date(r.bucket);
      const bucketStr =
        granularity === 'monthly'
          ? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
          : `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      const wh = webhookByBucket.get(bucketStr) || { bounced: 0, complained: 0 };

      return {
        bucket: bucketStr,
        sent: total,
        delivered,
        accepted,
        failed,
        bounced: wh.bounced,
        complained: wh.complained,
        deliveryRatePct: total > 0 ? Number(((delivered / total) * 100).toFixed(2)) : 0,
        bounceRatePct: total > 0 ? Number(((wh.bounced / total) * 100).toFixed(2)) : 0,
        complaintRatePct: total > 0 ? Number(((wh.complained / total) * 100).toFixed(2)) : 0,
        failureRatePct: total > 0 ? Number(((failed / total) * 100).toFixed(2)) : 0,
      };
    });

    // Separate normalized provider buckets cleanly without double-counting incompatible metrics
    const providerComparison: Record<string, any> = {
      RESEND: { provider: 'RESEND', total: 0, delivered: 0, accepted: 0, failed: 0, bounced: 0, complained: 0, deliveryRatePct: 0, avgLatencyMs: 0 },
      SES: { provider: 'SES', total: 0, delivered: 0, accepted: 0, failed: 0, bounced: 0, complained: 0, deliveryRatePct: 0, avgLatencyMs: 0 },
      SMTP: { provider: 'SMTP', total: 0, delivered: 0, accepted: 0, failed: 0, bounced: 0, complained: 0, deliveryRatePct: 0, avgLatencyMs: 0 },
      SANDBOX: { provider: 'SANDBOX', total: 0, delivered: 0, accepted: 0, failed: 0, bounced: 0, complained: 0, deliveryRatePct: 0, avgLatencyMs: 0 },
    };

    for (const pr of providerRows) {
      const canonical = pr.provider.includes('RESEND')
        ? 'RESEND'
        : pr.provider.includes('SES')
          ? 'SES'
          : pr.provider.includes('SANDBOX')
            ? 'SANDBOX'
            : 'SMTP';
      const bucket = providerComparison[canonical];
      bucket.total += Number(pr.total || 0);
      bucket.delivered += Number(pr.delivered || 0);
      bucket.accepted += Number(pr.accepted || 0);
      bucket.failed += Number(pr.failed || 0);
      if (pr.avg_latency_ms !== null && pr.avg_latency_ms !== undefined && Number.isFinite(pr.avg_latency_ms)) {
        bucket.avgLatencyMs = Math.round(pr.avg_latency_ms);
      }
    }
    for (const pKey of ['RESEND', 'SES', 'SMTP', 'SANDBOX']) {
      const bucket = providerComparison[pKey];
      const wh = webhookByProvider.get(pKey);
      if (wh) {
        bucket.bounced = wh.bounced;
        bucket.complained = wh.complained;
      }
      bucket.deliveryRatePct = bucket.total > 0 ? Number(((bucket.delivered / bucket.total) * 100).toFixed(2)) : 0;
    }

    const audienceVolume = { CUSTOMER: 0, SELLER: 0, ADMIN: 0 };
    for (const ar of audienceRows) {
      if (ar.audience === 'SELLER') audienceVolume.SELLER += Number(ar.total || 0);
      else if (ar.audience === 'ADMIN') audienceVolume.ADMIN += Number(ar.total || 0);
      else audienceVolume.CUSTOMER += Number(ar.total || 0);
    }

    const trafficVolume = { TRANSACTIONAL: 0, MARKETING: 0 };
    for (const cr of categoryRows) {
      if (cr.traffic_class === 'MARKETING') trafficVolume.MARKETING += Number(cr.total || 0);
      else trafficVolume.TRANSACTIONAL += Number(cr.total || 0);
    }

    const grandTotal = timeSeries.reduce((s, x) => s + x.sent, 0);
    const grandDelivered = timeSeries.reduce((s, x) => s + x.delivered, 0);
    const grandFailed = timeSeries.reduce((s, x) => s + x.failed, 0);
    const grandBounced = Array.from(webhookByProvider.values()).reduce((s, x) => s + x.bounced, 0);
    const grandComplained = Array.from(webhookByProvider.values()).reduce((s, x) => s + x.complained, 0);

    return {
      granularity,
      dateRange: { preset, from: startDate.toISOString(), to: endDate.toISOString() },
      totals: {
        sent: grandTotal,
        delivered: grandDelivered,
        failed: grandFailed,
        bounced: grandBounced,
        complained: grandComplained,
        deliveryRatePct: grandTotal > 0 ? Number(((grandDelivered / grandTotal) * 100).toFixed(2)) : 0,
        bounceRatePct: grandTotal > 0 ? Number(((grandBounced / grandTotal) * 100).toFixed(2)) : 0,
        complaintRatePct: grandTotal > 0 ? Number(((grandComplained / grandTotal) * 100).toFixed(2)) : 0,
        failureRatePct: grandTotal > 0 ? Number(((grandFailed / grandTotal) * 100).toFixed(2)) : 0,
      },
      timeSeries,
      providerComparison: Object.values(providerComparison),
      audienceVolume,
      trafficVolume,
    };
  }

  /**
   * 7. Centralized Email Templates Catalog, Safe Preview & Variable Validation
   */
  public async getTemplatesCatalog() {
    await this.ensureInitialized();
    const dbTemplates = await prisma.notificationTemplate.findMany({
      include: {
        versions: {
          orderBy: { version: 'desc' },
          take: 5,
        },
      },
    }).catch(() => []);

    const dbByCode = new Map<string, any>();
    for (const t of dbTemplates) {
      dbByCode.set(String(t.code).toUpperCase(), t);
    }

    return TEMPLATE_CATALOG.map((meta) => {
      const dbRec = dbByCode.get(meta.key);
      return {
        key: meta.key,
        titleAr: meta.titleAr,
        titleEn: meta.titleEn,
        category: meta.category,
        audiences: meta.audiences,
        requiredVariables: meta.requiredVariables,
        optionalVariables: meta.optionalVariables,
        activeVersion: dbRec?.version ? `${meta.builtInVersion} (DB v${dbRec.version})` : meta.builtInVersion,
        versionHistory: dbRec?.versions?.map((v: any) => ({
          version: v.version,
          status: v.status,
          changeNote: v.changeNote,
          createdAt: v.createdAt,
        })) || [
          {
            version: meta.builtInVersion,
            status: 'PUBLISHED',
            changeNote: 'Shopee-inspired cross-client table layout (Gmail/Outlook/Apple/Samsung/Android/iOS)',
          },
        ],
      };
    });
  }

  public previewTemplate(params: {
    key: string;
    locale?: LocaleCode;
    audience?: 'CUSTOMER' | 'SELLER' | 'ADMIN';
    data?: Record<string, any>;
    useSampleDefaults?: boolean;
  }) {
    const keyUpper = String(params.key || '').toUpperCase() as EmailTemplateKey;
    if (!Object.prototype.hasOwnProperty.call(EmailTemplates, keyUpper)) {
      throw new AppError(`Unknown email template key: ${params.key}`, 400, 'INVALID_TEMPLATE_KEY', undefined, {
        ar: `مفتاح القالب غير معروف: ${params.key}`,
        en: `Unknown email template key: ${params.key}`,
      });
    }

    const meta = TEMPLATE_CATALOG.find((m) => m.key === keyUpper);
    const locale: LocaleCode = params.locale === 'en' ? 'en' : 'ar';
    const audience = params.audience || meta?.audiences[0] || 'CUSTOMER';

    const customData = params.data && typeof params.data === 'object' ? params.data : {};
    const mergedData: EmailTemplateData =
      params.useSampleDefaults === false
        ? { ...customData }
        : { ...(meta?.sampleData[audience] || {}), ...customData };

    const missingVariables: string[] = [];
    if (meta) {
      for (const reqVar of meta.requiredVariables) {
        const val = (mergedData as any)[reqVar];
        const isMissing =
          val === undefined ||
          val === null ||
          (typeof val === 'string' && val.trim() === '') ||
          (Array.isArray(val) && val.length === 0);
        if (isMissing) {
          missingVariables.push(reqVar);
        }
      }
    }

    const rendered = renderEmailTemplate(keyUpper, locale, mergedData);

    return {
      key: keyUpper,
      locale,
      audience,
      version: meta?.builtInVersion || BUILTIN_TEMPLATE_VERSION,
      requiredVariables: meta?.requiredVariables || [],
      missingVariables,
      valid: missingVariables.length === 0,
      rendered,
    };
  }

  public async sendControlledTestEmail(params: {
    adminId: string;
    ipAddress?: string;
    userAgent?: string;
    key: string;
    locale?: LocaleCode;
    audience?: 'CUSTOMER' | 'SELLER' | 'ADMIN';
    recipientEmail: string;
    data?: Record<string, any>;
    useSampleDefaults?: boolean;
  }) {
    await this.ensureInitialized();
    const targetEmail = String(params.recipientEmail || '').trim().toLowerCase();
    if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      throw new AppError('Valid test recipient email address is required.', 400, 'INVALID_EMAIL', undefined, {
        ar: 'يرجى إدخال عنوان بريد إلكتروني صحيح للإرسال التجريبي.',
        en: 'Valid test recipient email address is required.',
      });
    }

    const useSampleDefaults = params.useSampleDefaults !== false;
    const preview = this.previewTemplate({
      key: params.key,
      locale: params.locale,
      audience: params.audience,
      data: params.data,
      useSampleDefaults,
    });

    if (!preview.valid) {
      throw new AppError(
        `Missing required template variables: ${preview.missingVariables.join(', ')}`,
        400,
        'MISSING_TEMPLATE_VARIABLES',
        undefined,
        {
          ar: `يرجى تعبئة المتغيرات الإلزامية الناقصة: ${preview.missingVariables.join('، ')}`,
          en: `Missing required template variables: ${preview.missingVariables.join(', ')}`,
        }
      );
    }

    const templateMeta = TEMPLATE_CATALOG.find((m) => m.key === preview.key);
    const defaultData = useSampleDefaults ? (templateMeta?.sampleData[preview.audience] || {}) : {};
    const sendResult = await emailProvider.sendTemplate(
      targetEmail,
      preview.key,
      preview.locale,
      {
        ...defaultData,
        ...(params.data || {}),
        userId: params.adminId,
        recipientType: preview.audience,
        isAdminTest: true,
      },
      {
        idempotencyKey: `admin_test_${preview.key}_${Date.now()}`,
        category: preview.audience === 'ADMIN' ? 'ADMIN' : 'SYSTEM',
        priority: 'P2',
      }
    );

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'EMAIL_CONTROLLED_TEST_SENT',
      targetType: 'EMAIL_TEMPLATE',
      targetId: preview.key,
      details: {
        locale: preview.locale,
        audience: preview.audience,
        recipientMasked: emailTrackingService.maskEmail(targetEmail),
        provider: sendResult.provider,
        success: sendResult.success,
      },
      result: sendResult.success ? 'SUCCESS' : 'FAILED',
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return {
      preview,
      delivery: sendResult,
    };
  }

  /**
   * 8. Alert Threshold Configuration, Evaluation & Deduplicated Dispatch
   */
  public async getAlertsOverview() {
    await this.ensureInitialized();
    const [evaluation, recentAlertNotifications] = await Promise.all([
      this.evaluateAlertRules(false),
      prisma.notification.findMany({
        where: {
          recipientType: 'ADMIN',
          OR: [
            { titleEn: { contains: 'Email', mode: 'insensitive' } },
            { titleEn: { contains: 'Bounce', mode: 'insensitive' } },
            { titleEn: { contains: 'Complaint', mode: 'insensitive' } },
            { titleEn: { contains: 'SES', mode: 'insensitive' } },
            { titleEn: { contains: 'Resend', mode: 'insensitive' } },
            { titleEn: { contains: 'Provider', mode: 'insensitive' } },
            { idempotencyKey: { startsWith: 'email_' } },
            { idempotencyKey: { startsWith: 'incident_email_' } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: {
          id: true,
          type: true,
          titleAr: true,
          titleEn: true,
          bodyAr: true,
          bodyEn: true,
          status: true,
          createdAt: true,
        },
      }),
    ]);

    return {
      thresholds: this.cachedThresholds,
      evaluation,
      recentAlerts: recentAlertNotifications.map((n) => ({
        ...n,
        createdAt: n.createdAt.toISOString(),
      })),
    };
  }

  public async updateAlertThresholds(params: {
    adminId: string;
    ipAddress?: string;
    userAgent?: string;
    thresholds: Partial<EmailAlertThresholds>;
    confirmChange?: boolean;
  }) {
    await this.ensureInitialized();
    if (params.confirmChange !== true) {
      throw new AppError('Confirmation (confirmChange=true) is required to update alert thresholds.', 400, 'CONFIRMATION_REQUIRED', undefined, {
        ar: 'يجب تأكيد التغيير قبل حفظ عتبات التنبيه.',
        en: 'Confirmation is required to update alert thresholds.',
      });
    }

    const prev = { ...this.cachedThresholds };
    const next: EmailAlertThresholds = {
      bounceRateWarnPct: Math.min(50, Math.max(0.1, Number(params.thresholds.bounceRateWarnPct ?? prev.bounceRateWarnPct))),
      bounceRateCriticalPct: Math.min(50, Math.max(0.5, Number(params.thresholds.bounceRateCriticalPct ?? prev.bounceRateCriticalPct))),
      complaintRateCriticalPct: Math.min(10, Math.max(0.01, Number(params.thresholds.complaintRateCriticalPct ?? prev.complaintRateCriticalPct))),
      failureRateWarnPct: Math.min(100, Math.max(0.5, Number(params.thresholds.failureRateWarnPct ?? prev.failureRateWarnPct))),
      queueBacklogThreshold: Math.min(10000, Math.max(5, Math.floor(Number(params.thresholds.queueBacklogThreshold ?? prev.queueBacklogThreshold)))),
      sesQuotaWarnPct: Math.min(99, Math.max(10, Number(params.thresholds.sesQuotaWarnPct ?? prev.sesQuotaWarnPct))),
      alertCooldownMinutes: Math.min(1440, Math.max(1, Math.floor(Number(params.thresholds.alertCooldownMinutes ?? prev.alertCooldownMinutes)))),
    };

    await prisma.systemSetting.upsert({
      where: { key: ALERT_THRESHOLDS_SETTING_KEY },
      create: {
        key: ALERT_THRESHOLDS_SETTING_KEY,
        value: JSON.stringify(next),
        type: 'JSON',
        group: 'NOTIFICATIONS',
      },
      update: { value: JSON.stringify(next) },
    });

    this.cachedThresholds = next;

    await this.recordAdminAudit({
      adminId: params.adminId,
      action: 'EMAIL_ALERT_THRESHOLDS_UPDATED',
      targetType: 'EMAIL_ALERT_THRESHOLDS',
      targetId: ALERT_THRESHOLDS_SETTING_KEY,
      previousConfig: prev,
      newConfig: next,
      result: 'SUCCESS',
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });

    return next;
  }

  public async evaluateAlertRules(dispatchTriggered = false): Promise<{
    evaluatedAt: string;
    triggeredCount: number;
    dispatchedCount: number;
    rules: EmailAlertRuleResult[];
  }> {
    await this.ensureInitialized();
    const thresholds = this.cachedThresholds;
    const snapshot = emailTrackingService.getMetricsSnapshot();
    const health = await emailProvider.verifyProvidersHealth();
    const queueMetrics = await QueueService.getQueueMetrics(EMAIL_QUEUE_NAME);

    const resendHealth = health.identities.find((i) => i.provider === 'RESEND');
    const sesHealth = health.identities.find((i) => i.provider === 'SES');
    const totalDispatched = Math.max(0, snapshot.counters.totalDispatched);
    const bounceRatePct =
      totalDispatched > 0 ? Number(((snapshot.counters.bouncesProcessed / totalDispatched) * 100).toFixed(2)) : 0;
    const complaintRatePct =
      totalDispatched > 0 ? Number(((snapshot.counters.complaintsProcessed / totalDispatched) * 100).toFixed(2)) : 0;
    const failureRatePct =
      totalDispatched > 0 ? Number(((snapshot.counters.totalFailed / totalDispatched) * 100).toFixed(2)) : 0;

    const sesQuotaPct =
      sesHealth?.quota?.max24HourSend && sesHealth.quota.sentLast24Hours !== undefined
        ? Number(((sesHealth.quota.sentLast24Hours / sesHealth.quota.max24HourSend) * 100).toFixed(2))
        : 0;

    const rules: EmailAlertRuleResult[] = [
      {
        ruleCode: 'PROVIDER_OUTAGE',
        severity: 'CRITICAL',
        triggered:
          snapshot.providers.RESEND.circuitState === 'OPEN' || snapshot.providers.SES.circuitState === 'OPEN',
        titleAr: 'انقطاع أو فتح قاطع الدائرة لأحد مزودي البريد',
        titleEn: 'Email Provider Outage / Circuit Open',
        messageAr: `قاطع الدائرة: Resend=${snapshot.providers.RESEND.circuitState}, SES=${snapshot.providers.SES.circuitState}`,
        messageEn: `Circuit states: Resend=${snapshot.providers.RESEND.circuitState}, SES=${snapshot.providers.SES.circuitState}`,
        currentValue: `R:${snapshot.providers.RESEND.circuitState}/S:${snapshot.providers.SES.circuitState}`,
        thresholdValue: 'CLOSED',
        requiredPermission: 'email.providers.view',
      },
      {
        ruleCode: 'AUTH_FAILURE',
        severity: 'CRITICAL',
        triggered:
          String(snapshot.providers.RESEND.lastError || '').includes('INVALID_CREDENTIALS') ||
          String(snapshot.providers.SES.lastError || '').includes('INVALID_CREDENTIALS'),
        titleAr: 'فشل مصادقة بيانات مزود البريد الإلكتروني',
        titleEn: 'Email Provider Authentication Failure',
        messageAr: 'يرجى التحقق من مفاتيح Resend أو صلاحيات/مفاتيح Amazon SES فوراً.',
        messageEn: 'Check Resend API key or Amazon SES IAM/access credentials immediately.',
        requiredPermission: 'email.providers.manage',
      },
      {
        ruleCode: 'HIGH_BOUNCE_RATE',
        severity: bounceRatePct >= thresholds.bounceRateCriticalPct ? 'CRITICAL' : 'WARNING',
        triggered: bounceRatePct >= thresholds.bounceRateWarnPct,
        titleAr: 'ارتفاع معدل الارتداد البريدي (Bounce Rate)',
        titleEn: 'High Email Bounce Rate',
        messageAr: `نسبة الارتداد الحالية ${bounceRatePct}% تتجاوز العتبة (${thresholds.bounceRateWarnPct}%).`,
        messageEn: `Current bounce rate ${bounceRatePct}% exceeds threshold (${thresholds.bounceRateWarnPct}%).`,
        currentValue: `${bounceRatePct}%`,
        thresholdValue: `${thresholds.bounceRateWarnPct}%`,
        requiredPermission: 'email.analytics.view',
      },
      {
        ruleCode: 'HIGH_COMPLAINT_RATE',
        severity: 'CRITICAL',
        triggered: complaintRatePct >= thresholds.complaintRateCriticalPct,
        titleAr: 'ارتفاع معدل شكاوى البريد المزعج (Spam Complaints)',
        titleEn: 'High Email Complaint Rate',
        messageAr: `نسبة الشكاوى الحالية ${complaintRatePct}% تتجاوز الحد الحرج (${thresholds.complaintRateCriticalPct}%).`,
        messageEn: `Current complaint rate ${complaintRatePct}% exceeds critical limit (${thresholds.complaintRateCriticalPct}%).`,
        currentValue: `${complaintRatePct}%`,
        thresholdValue: `${thresholds.complaintRateCriticalPct}%`,
        requiredPermission: 'email.analytics.view',
      },
      {
        ruleCode: 'REPEATED_DELIVERY_FAILURES',
        severity: 'WARNING',
        triggered:
          totalDispatched >= 10 && failureRatePct >= thresholds.failureRateWarnPct,
        titleAr: 'تكرار إخفاقات توصيل البريد الإلكتروني',
        titleEn: 'Repeated Email Delivery Failures',
        messageAr: `نسبة الفشل ${failureRatePct}% (${snapshot.counters.totalFailed}/${totalDispatched}).`,
        messageEn: `Failure rate ${failureRatePct}% (${snapshot.counters.totalFailed}/${totalDispatched}).`,
        currentValue: `${failureRatePct}%`,
        thresholdValue: `${thresholds.failureRateWarnPct}%`,
        requiredPermission: 'email.queue.view',
      },
      {
        ruleCode: 'QUEUE_BACKLOG',
        severity: 'WARNING',
        triggered: queueMetrics.waiting >= thresholds.queueBacklogThreshold,
        titleAr: 'تكدس مهام الإرسال في طابور البريد',
        titleEn: 'Email Queue Backlog Threshold Exceeded',
        messageAr: `عدد المهام المنتظرة (${queueMetrics.waiting}) تجاوز الحد (${thresholds.queueBacklogThreshold}).`,
        messageEn: `Waiting queue jobs (${queueMetrics.waiting}) exceeded threshold (${thresholds.queueBacklogThreshold}).`,
        currentValue: queueMetrics.waiting,
        thresholdValue: thresholds.queueBacklogThreshold,
        requiredPermission: 'email.queue.view',
      },
      {
        ruleCode: 'SES_QUOTA_APPROACHING',
        severity: sesQuotaPct >= 95 ? 'CRITICAL' : 'WARNING',
        triggered: Boolean(sesHealth?.configured) && sesQuotaPct >= thresholds.sesQuotaWarnPct,
        titleAr: 'اقتراب حصة Amazon SES اليومية من الحد الأقصى',
        titleEn: 'Amazon SES Daily Quota Approaching Limit',
        messageAr: `استهلاك حصة SES اليومية وصل إلى ${sesQuotaPct}% (الحد التحذيري ${thresholds.sesQuotaWarnPct}%).`,
        messageEn: `SES 24h quota utilization at ${sesQuotaPct}% (warning at ${thresholds.sesQuotaWarnPct}%).`,
        currentValue: `${sesQuotaPct}%`,
        thresholdValue: `${thresholds.sesQuotaWarnPct}%`,
        provider: 'SES',
        requiredPermission: 'email.providers.view',
      },
      {
        ruleCode: 'DOMAIN_VERIFICATION_PROBLEM',
        severity: 'WARNING',
        triggered:
          (Boolean(resendHealth?.configured) && resendHealth?.domainVerified === false) ||
          (Boolean(sesHealth?.configured) && sesHealth?.domainVerified === false),
        titleAr: 'مشكلة في توثيق نطاق الإرسال (SPF / DKIM)',
        titleEn: 'Email Sending Domain Verification Issue',
        messageAr: 'أحد نطاقات الإرسال المكونة غير موثق بالكامل لدى المزود.',
        messageEn: 'A configured sending domain is not verified at the email provider.',
        requiredPermission: 'email.providers.view',
      },
      {
        ruleCode: 'WEBHOOK_PROCESSING_FAILURE',
        severity: 'WARNING',
        triggered: snapshot.counters.webhookFailures > 0,
        titleAr: 'فشل التحقق أو معالجة أحداث الـ Webhook',
        titleEn: 'Email Webhook Verification / Processing Failure',
        messageAr: `تم رصد ${snapshot.counters.webhookFailures} محاولة Webhook مرفوضة أو غير صالحة التوقيع.`,
        messageEn: `Detected ${snapshot.counters.webhookFailures} invalid/rejected webhook requests.`,
        currentValue: snapshot.counters.webhookFailures,
        thresholdValue: 1,
        requiredPermission: 'email.providers.view',
      },
      {
        ruleCode: 'UNEXPECTED_PROVIDER_SWITCH',
        severity: 'WARNING',
        triggered: snapshot.counters.failoversTriggered > 0,
        titleAr: 'تبديل غير متوقع لمزود البريد الإلكتروني (Failover)',
        titleEn: 'Unexpected Email Provider Failover / Switching',
        messageAr: `تم تفعيل التحويل الاحتياطي ${snapshot.counters.failoversTriggered} مرة خلال نافذة التشغيل الحالية.`,
        messageEn: `Automatic provider failover triggered ${snapshot.counters.failoversTriggered} time(s) during the current window.`,
        currentValue: snapshot.counters.failoversTriggered,
        thresholdValue: 1,
        requiredPermission: 'email.failover.manage',
      },
    ];

    const triggered = rules.filter((r) => r.triggered);
    let dispatchedCount = 0;

    if (dispatchTriggered && triggered.length > 0) {
      const cooldownMs = Math.max(60000, thresholds.alertCooldownMinutes * 60 * 1000);
      const bucket = Math.floor(Date.now() / cooldownMs);

      for (const rule of triggered) {
        const res = await adminNotificationRouter.routeAndDispatch({
          eventType: `EMAIL_${rule.ruleCode}`,
          category: rule.severity === 'CRITICAL' ? NotificationCategory.SECURITY : NotificationCategory.ADMIN,
          priority: rule.severity === 'CRITICAL' ? NotificationPriority.P0_CRITICAL : NotificationPriority.P1_HIGH,
          titleAr: rule.titleAr,
          titleEn: rule.titleEn,
          messageAr: rule.messageAr,
          messageEn: rule.messageEn,
          incidentId: `email_alert_${rule.ruleCode}_${bucket}`,
          requiredPermission: rule.requiredPermission,
          data: {
            ruleCode: rule.ruleCode,
            currentValue: rule.currentValue,
            thresholdValue: rule.thresholdValue,
            skipEmailChannel: rule.ruleCode === 'PROVIDER_OUTAGE' || rule.ruleCode === 'AUTH_FAILURE',
          },
        });
        if (res.recipientsCount > 0) dispatchedCount++;
      }
    }

    return {
      evaluatedAt: new Date().toISOString(),
      triggeredCount: triggered.length,
      dispatchedCount,
      rules,
    };
  }
}

export const adminEmailManagementService = AdminEmailManagementService.get();

export type EmergencyOperationMode =
  | 'NORMAL'
  | 'PARTIAL_EMERGENCY'
  | 'FULL_SUSPENSION';

export type EmergencyModuleStatus =
  | 'ENABLED'
  | 'TEMPORARILY_PAUSED'
  | 'DISABLED'
  | 'SCHEDULED_RESTORATION';

export type EmergencyDisplayMode = 'BANNER' | 'FULL_SCREEN';

export type EmergencyRegionalScope =
  | 'COUNTRY'
  | 'GOVERNORATE'
  | 'CITY'
  | 'DELIVERY_AREA';

export type EmergencyScheduleAction = 'SUSPEND' | 'RESTORE';
export type EmergencyScheduleStatus = 'PENDING' | 'EXECUTED' | 'SKIPPED' | 'CANCELLED';

export type EmergencyModuleKey =
  | 'NEW_ORDER_PLACEMENT'
  | 'ORDER_PROCESSING'
  | 'SELLER_ORDER_ACCEPTANCE'
  | 'ORDER_FULFILLMENT'
  | 'ANNOUNCEMENTS_CREATION'
  | 'ANNOUNCEMENTS_PUBLISHING'
  | 'ANNOUNCEMENTS_DISPLAY'
  | 'DELIVERY_OPERATIONS'
  | 'SELLER_OPERATIONS'
  | 'CUSTOMER_REGISTRATION'
  | 'SELLER_REGISTRATION'
  | 'CHECKOUT'
  | 'PAYMENTS'
  | 'PROMOTIONS'
  | 'WITHDRAWALS';

export interface EmergencyModuleDefinition {
  key: EmergencyModuleKey;
  displayNameAr: string;
  displayNameEn: string;
  descriptionAr: string;
  descriptionEn: string;
  defaultMessageAr: string;
  defaultMessageEn: string;
  category: 'ORDERS' | 'ANNOUNCEMENTS' | 'LOGISTICS' | 'SELLERS_USERS' | 'FINANCE_GROWTH';
  isCritical: boolean;
  surfaces: Array<'customer' | 'seller' | 'admin'>;
}

export const EMERGENCY_MODULE_DEFINITIONS: EmergencyModuleDefinition[] = [
  {
    key: 'NEW_ORDER_PLACEMENT',
    displayNameAr: 'إنشاء الطلبات الجديدة',
    displayNameEn: 'New Order Placement',
    descriptionAr: 'إيقاف أو تقييد استقبال الطلبات الجديدة مع الحفاظ الكامل على الطلبات القائمة.',
    descriptionEn: 'Pause or disable placement of new customer orders while preserving existing orders.',
    defaultMessageAr:
      'نعتذر، خدمة إنشاء الطلبات الجديدة متوقفة مؤقتاً بسبب الظروف الحالية. سيتم استئناف الخدمة فور تحسن الأوضاع.',
    defaultMessageEn:
      'We apologize. Order placement is temporarily unavailable due to the current circumstances.',
    category: 'ORDERS',
    isCritical: true,
    surfaces: ['customer', 'admin'],
  },
  {
    key: 'ORDER_PROCESSING',
    displayNameAr: 'معالجة وتجهيز الطلبات',
    displayNameEn: 'Order Processing',
    descriptionAr: 'تقييد نقل الطلبات إلى مراحل التجهيز والتحضير.',
    descriptionEn: 'Control progression of orders into processing and preparation stages.',
    defaultMessageAr:
      'نعتذر، خدمة معالجة الطلبات متوقفة مؤقتاً بسبب الظروف الحالية. الطلبات القائمة محفوظة وآمنة.',
    defaultMessageEn:
      'We apologize. Order processing is temporarily paused due to current circumstances.',
    category: 'ORDERS',
    isCritical: false,
    surfaces: ['seller', 'admin'],
  },
  {
    key: 'SELLER_ORDER_ACCEPTANCE',
    displayNameAr: 'قبول التجار للطلبات',
    displayNameEn: 'Seller Order Acceptance',
    descriptionAr: 'منع قبول طلبات جديدة من قبل التجار بشكل مستقل دون التأثير على الطلبات المقبولة مسبقاً.',
    descriptionEn: 'Prevent sellers from accepting new pending orders independently.',
    defaultMessageAr:
      'نعتذر، خدمة قبول الطلبات الجديدة للتجار متوقفة مؤقتاً بسبب الظروف الحالية.',
    defaultMessageEn:
      'We apologize. Seller order acceptance is temporarily paused due to current circumstances.',
    category: 'ORDERS',
    isCritical: false,
    surfaces: ['seller', 'admin'],
  },
  {
    key: 'ORDER_FULFILLMENT',
    displayNameAr: 'تنفيذ وشحن الطلبات',
    displayNameEn: 'Order Fulfillment',
    descriptionAr: 'إيقاف شحن وتنفيذ الطلبات الجديدة مع السماح بإتمام التسليمات المصرح بها.',
    descriptionEn: 'Control order dispatch and fulfillment while preserving authorized completions.',
    defaultMessageAr:
      'نعتذر، خدمة تنفيذ وشحن الطلبات متوقفة مؤقتاً بسبب الظروف الحالية. سيتم استئناف الخدمة فور تحسن الأوضاع.',
    defaultMessageEn:
      'We apologize. Order fulfillment is temporarily unavailable due to current circumstances.',
    category: 'ORDERS',
    isCritical: true,
    surfaces: ['seller', 'customer', 'admin'],
  },
  {
    key: 'ANNOUNCEMENTS_CREATION',
    displayNameAr: 'إنشاء الإعلانات والتنويهات',
    displayNameEn: 'Announcements Creation',
    descriptionAr: 'تقييد إنشاء مسودات إعلانات وتنويهات وحملات جديدة.',
    descriptionEn: 'Restrict creating new platform announcements and promotional notice drafts.',
    defaultMessageAr: 'تم تعليق إنشاء الإعلانات الجديدة مؤقتاً أثناء حالة الطوارئ.',
    defaultMessageEn: 'Creating new announcements is temporarily paused during emergency operations.',
    category: 'ANNOUNCEMENTS',
    isCritical: false,
    surfaces: ['admin'],
  },
  {
    key: 'ANNOUNCEMENTS_PUBLISHING',
    displayNameAr: 'نشر الإعلانات والبث',
    displayNameEn: 'Announcements Publishing',
    descriptionAr: 'منع نشر أو بث الإعلانات والتنويهات الجديدة للجمهور.',
    descriptionEn: 'Prevent publishing or broadcasting announcements to marketplace users.',
    defaultMessageAr: 'تم إيقاف نشر الإعلانات والبث العام مؤقتاً أثناء حالة الطوارئ.',
    defaultMessageEn: 'Publishing and broadcasting announcements is temporarily paused.',
    category: 'ANNOUNCEMENTS',
    isCritical: false,
    surfaces: ['admin'],
  },
  {
    key: 'ANNOUNCEMENTS_DISPLAY',
    displayNameAr: 'عرض الإعلانات للمستخدمين',
    displayNameEn: 'Announcements Display',
    descriptionAr: 'إخفاء عرض الإعلانات والتنويهات الترويجية في تطبيقات العملاء والتجار.',
    descriptionEn: 'Suppress display of promotional announcements across customer and seller apps.',
    defaultMessageAr: 'تم إيقاف عرض الإعلانات مؤقتاً بسبب الظروف الحالية.',
    defaultMessageEn: 'Announcement display is temporarily paused due to current circumstances.',
    category: 'ANNOUNCEMENTS',
    isCritical: false,
    surfaces: ['customer', 'seller'],
  },
  {
    key: 'DELIVERY_OPERATIONS',
    displayNameAr: 'عمليات التوصيل والشحن',
    displayNameEn: 'Delivery Operations',
    descriptionAr: 'التحكم الفوري بعمليات التوصيل ومواعيد الشحن على مستوى المنصة أو مناطق محددة.',
    descriptionEn: 'Control delivery quotes, scheduling, and courier operations globally or by region.',
    defaultMessageAr:
      'نعتذر، عمليات التوصيل متوقفة مؤقتاً بسبب الظروف الحالية. سيتم استئناف الخدمة فور تحسن الأوضاع.',
    defaultMessageEn:
      'We apologize. Delivery operations are temporarily suspended due to current circumstances.',
    category: 'LOGISTICS',
    isCritical: true,
    surfaces: ['customer', 'seller', 'admin'],
  },
  {
    key: 'SELLER_OPERATIONS',
    displayNameAr: 'عمليات التجار والمتاجر',
    displayNameEn: 'Seller Operations',
    descriptionAr: 'إيقاف تعديل المنتجات والمخزون وإعدادات المتاجر مؤقتاً مع إبقاء الاطلاع على الطلبات والسجلات.',
    descriptionEn: 'Pause seller catalog, inventory, and store operational mutations while keeping read access.',
    defaultMessageAr:
      'نعتذر، تم إيقاف عمليات تعديل المتاجر والمنتجات مؤقتاً بسبب حالة الطوارئ مع بقاء سجلاتك وأرصدتك محفوظة.',
    defaultMessageEn:
      'We apologize. Seller operational updates are temporarily paused; your orders and balances remain safe.',
    category: 'SELLERS_USERS',
    isCritical: true,
    surfaces: ['seller', 'admin'],
  },
  {
    key: 'CUSTOMER_REGISTRATION',
    displayNameAr: 'تسجيل العملاء الجدد',
    displayNameEn: 'Customer Registration',
    descriptionAr: 'إيقاف إنشاء حسابات عملاء جديدة مع استمرار دخول العملاء الحاليين.',
    descriptionEn: 'Pause new customer account registration while allowing existing customers to sign in.',
    defaultMessageAr:
      'نعتذر، تسجيل العملاء الجدد متوقف مؤقتاً بسبب الظروف الحالية. يمكن للعملاء المسجلين تسجيل الدخول كالمعتاد.',
    defaultMessageEn:
      'We apologize. New customer registration is temporarily unavailable. Existing customers can still sign in.',
    category: 'SELLERS_USERS',
    isCritical: false,
    surfaces: ['customer'],
  },
  {
    key: 'SELLER_REGISTRATION',
    displayNameAr: 'تسجيل التجار الجدد',
    displayNameEn: 'Seller Registration',
    descriptionAr: 'إيقاف استقبال طلبات تسجيل وتوثيق التجار الجدد.',
    descriptionEn: 'Pause new seller registrations and onboarding submissions.',
    defaultMessageAr:
      'نعتذر، تسجيل التجار الجدد متوقف مؤقتاً بسبب الظروف الحالية. سيتم استئناف الخدمة فور تحسن الأوضاع.',
    defaultMessageEn:
      'We apologize. New seller registration is temporarily paused due to current circumstances.',
    category: 'SELLERS_USERS',
    isCritical: false,
    surfaces: ['seller'],
  },
  {
    key: 'CHECKOUT',
    displayNameAr: 'إتمام الشراء (Checkout)',
    displayNameEn: 'Checkout',
    descriptionAr: 'إيقاف شاشات ومراحل إتمام الشراء مع بقاء تصفح السلة والطلبات السابقة متاحاً.',
    descriptionEn: 'Pause checkout flow while keeping cart browsing and existing order history accessible.',
    defaultMessageAr:
      'نعتذر، خدمة إتمام الشراء متوقفة مؤقتاً بسبب الظروف الحالية. سيتم استئناف الخدمة فور تحسن الأوضاع.',
    defaultMessageEn:
      'We apologize. Checkout is temporarily unavailable due to the current circumstances.',
    category: 'ORDERS',
    isCritical: true,
    surfaces: ['customer'],
  },
  {
    key: 'PAYMENTS',
    displayNameAr: 'المدفوعات',
    displayNameEn: 'Payments',
    descriptionAr: 'إيقاف عمليات الدفع الجديدة مع الحفاظ الكامل على الاسترجاع والسجلات المالية التاريخية.',
    descriptionEn: 'Pause new payment processing while preserving refunds and historical financial records.',
    defaultMessageAr:
      'نعتذر، خدمة تنفيذ المدفوعات متوقفة مؤقتاً بسبب الظروف الحالية. معاملاتك وأرصدتك محفوظة بالكامل.',
    defaultMessageEn:
      'We apologize. Payment processing is temporarily paused due to current circumstances.',
    category: 'FINANCE_GROWTH',
    isCritical: true,
    surfaces: ['customer', 'admin'],
  },
  {
    key: 'PROMOTIONS',
    displayNameAr: 'العروض الترويجية والقسائم',
    displayNameEn: 'Promotions',
    descriptionAr: 'تعليق تطبيق القسائم والعروض الترويجية وعروض الفلاش مؤقتاً.',
    descriptionEn: 'Pause promotional campaigns, voucher redemptions, and flash sales.',
    defaultMessageAr: 'تم إيقاف العروض الترويجية والقسائم مؤقتاً بسبب الظروف الحالية.',
    defaultMessageEn: 'Promotions and vouchers are temporarily unavailable due to current circumstances.',
    category: 'FINANCE_GROWTH',
    isCritical: false,
    surfaces: ['customer', 'seller', 'admin'],
  },
  {
    key: 'WITHDRAWALS',
    displayNameAr: 'طلبات السحب المالي',
    displayNameEn: 'Withdrawals',
    descriptionAr: 'إيقاف تقديم ومعالجة طلبات السحب الجديدة دون المساس بالأرصدة أو الاحتياطيات.',
    descriptionEn: 'Pause new withdrawal requests and payouts without modifying any seller or customer balances.',
    defaultMessageAr:
      'نعتذر، خدمة السحب المالي متوقفة مؤقتاً بسبب الظروف الحالية. جميع الأرصدة والأرباح المعلقة محفوظة بأمان.',
    defaultMessageEn:
      'We apologize. Withdrawals are temporarily paused due to current circumstances. All balances remain safe.',
    category: 'FINANCE_GROWTH',
    isCritical: true,
    surfaces: ['seller', 'customer', 'admin'],
  },
];

export const EMERGENCY_MODULE_KEYS = EMERGENCY_MODULE_DEFINITIONS.map((m) => m.key);

export const CRITICAL_EMERGENCY_MODULES = new Set<EmergencyModuleKey>(
  EMERGENCY_MODULE_DEFINITIONS.filter((m) => m.isCritical).map((m) => m.key)
);

export function isValidEmergencyModuleKey(key: string): key is EmergencyModuleKey {
  return EMERGENCY_MODULE_KEYS.includes(key as EmergencyModuleKey);
}

export function getEmergencyModuleDefinition(key: EmergencyModuleKey): EmergencyModuleDefinition {
  const found = EMERGENCY_MODULE_DEFINITIONS.find((m) => m.key === key);
  if (!found) {
    throw new Error(`Unknown emergency module key: ${key}`);
  }
  return found;
}

export interface EmergencyGeoContext {
  countryId?: string | null;
  governorateId?: string | null;
  cityId?: string | null;
  deliveryAreaId?: string | null;
  cityName?: string | null;
  governorateName?: string | null;
  districtId?: string | null;
  deliveryZoneId?: string | null;
}

export interface EmergencyEvaluationResult {
  allowed: boolean;
  moduleKey: EmergencyModuleKey;
  effectiveStatus: EmergencyModuleStatus;
  mode: EmergencyOperationMode;
  reasonCode: 'OPERATIONAL' | 'EMERGENCY_MODE_SUSPENSION' | 'EMERGENCY_MODULE_SUSPENDED' | 'EMERGENCY_REGIONAL_RESTRICTION';
  displayMode: EmergencyDisplayMode;
  fullScreenNotice: boolean;
  bannerEnabled: boolean;
  messageAr: string;
  messageEn: string;
  reason?: string | null;
  expectedRestorationAt?: string | null;
  allowSupportContact: boolean;
  supportContactLabelAr?: string | null;
  supportContactLabelEn?: string | null;
  supportUrl?: string | null;
  supportPhone?: string | null;
  matchedRegionalRestriction?: {
    id: string;
    scopeType: EmergencyRegionalScope;
    regionNameAr?: string | null;
    regionNameEn?: string | null;
  } | null;
}

export interface ResolvedEmergencyPayload {
  mode: EmergencyOperationMode;
  fullScreenNotice: boolean;
  bannerEnabled: boolean;
  titleAr?: string | null;
  titleEn?: string | null;
  messageAr?: string | null;
  messageEn?: string | null;
  reason?: string | null;
  expectedRestorationAt?: string | null;
  supportContactLabelAr?: string | null;
  supportContactLabelEn?: string | null;
  supportUrl?: string | null;
  supportPhone?: string | null;
  affectedModules: EmergencyModuleKey[];
  configVersion: number;
  updatedAt: string;
  modules: Record<
    string,
    {
      key: EmergencyModuleKey;
      status: EmergencyModuleStatus;
      operational: boolean;
      displayMode: EmergencyDisplayMode;
      fullScreenNotice: boolean;
      bannerEnabled: boolean;
      messageAr: string;
      messageEn: string;
      expectedRestorationAt?: string | null;
      scheduledSuspendAt?: string | null;
      scheduledRestoreAt?: string | null;
      allowSupportContact: boolean;
      supportLabelAr?: string | null;
      supportLabelEn?: string | null;
    }
  >;
  regionalRestrictions: Array<{
    id: string;
    moduleKey?: string | null;
    scopeType: EmergencyRegionalScope;
    countryId?: string | null;
    governorateId?: string | null;
    cityId?: string | null;
    deliveryAreaId?: string | null;
    regionNameAr?: string | null;
    regionNameEn?: string | null;
    status: EmergencyModuleStatus;
    displayMode: EmergencyDisplayMode;
    messageAr: string;
    messageEn: string;
    expectedRestorationAt?: string | null;
    scheduledRestoreAt?: string | null;
  }>;
}

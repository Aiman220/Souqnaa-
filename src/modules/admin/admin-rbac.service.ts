import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { AppError } from '../../middleware/error.middleware';
import { selectAdminIdsWithPermission } from './admin-rbac-policy';

export enum SystemRole {
  SUPER_ADMIN = 'SUPER_ADMIN',
  TECHNICAL_ADMIN = 'TECHNICAL_ADMIN',
  FINANCE_ADMIN = 'FINANCE_ADMIN',
  SELLER_ORDER_ADMIN = 'SELLER_ORDER_ADMIN',
  SUPPORT_ADMIN = 'SUPPORT_ADMIN',
  CUSTOMER_SUPPORT = 'CUSTOMER_SUPPORT',
  CONTENT_MARKETING_ADMIN = 'CONTENT_MARKETING_ADMIN',
}

export interface PermissionDefinition {
  action: string;
  description: string;
}

export const SYSTEM_PERMISSIONS: PermissionDefinition[] = [
  // System Overview & KPIs
  { action: 'dashboard:view', description: 'عرض لوحة المؤشرات العامة والعمليات الحية (Live KPIs)' },

  // Orders & Shipments
  { action: 'orders:view', description: 'عرض واستعراض الطلبات وسجل الحالات' },
  { action: 'orders:manage', description: 'تعديل حالات الطلبات والشحن وإلغاء الطلبات' },

  // Sellers & Stores
  { action: 'sellers:view', description: 'عرض قائمة التجار وملفات التوثيق' },
  { action: 'sellers:approve', description: 'الموافقة على طلبات انضمام التجار أو تعليقها' },
  { action: 'sellers:delete', description: 'تعطيل حسابات التجار مع الاحتفاظ بالسجلات المالية وسجل التدقيق' },
  { action: 'seller_performance:view', description: 'عرض مؤشرات ودرجات أداء البائعين وتاريخ السجل' },
  { action: 'seller_performance:recalculate', description: 'إعادة احتساب مؤشرات أداء البائع يدوياً' },
  { action: 'seller_performance:manage_config', description: 'تعديل أوزان وإعدادات محرك تقييم الأداء' },
  { action: 'seller_performance:export', description: 'تصدير تقارير وبيانات أداء التجار' },
  { action: 'stores:view', description: 'استعراض المتاجر المعتمدة ومواقعها الجغرافية' },
  { action: 'stores:manage', description: 'إدارة وتعديل بيانات المتاجر المعتمدة' },

  // Customers CRM & VIP Membership
  { action: 'customers:view', description: 'عرض وإدارة ملفات العملاء وسجل المشتريات (CRM)' },
  { action: 'customers:manage', description: 'تعديل وتجميد وتحديث حسابات العملاء' },
  { action: 'membership:manage', description: 'إدارة عضويات ومستويات VIP وشروط الترقية' },

  // Catalog & Inventory
  { action: 'products:view', description: 'عرض الكتالوج والمنتجات' },
  { action: 'products:manage', description: 'اعتماد، إيقاف وحذف المنتجات المخالفة' },
  { action: 'categories:manage', description: 'إدارة شجرة التصنيفات والماركات' },

  // Logistics & Delivery
  { action: 'delivery:manage', description: 'إدارة مناطق التغطية ومحرك تسعير وجداول الشحن' },
  { action: 'delivery_schedule:manage', description: 'إدارة مواعيد الشحن وجدولة السعة اللوجستية' },

  // Finance & Wallet
  { action: 'finance:view', description: 'الاطلاع على المؤشرات المالية والأرصدة' },
  { action: 'finance:payments', description: 'مراجعة وإثبات استلام مدفوعات العملاء' },
  { action: 'finance:withdrawals', description: 'الموافقة على طلبات السحب وتنفيذ الحوالات' },
  { action: 'finance:commissions', description: 'إدارة منظومة العمولات الرباعية والضرائب' },
  { action: 'tax:manage', description: 'إدارة محرك الضرائب، نسب القيمة المضافة والإعفاءات (Tax Engine)' },
  { action: 'seller_financial_risk:view', description: 'عرض مؤشرات المخاطر المالية واحتياطيات التجار والانكشاف المالي' },
  { action: 'seller_financial_risk:manage', description: 'تعديل سياسات المخاطر، نسب الاحتياطي، وتقييد/إلغاء تقييد البائعين' },
  { action: 'seller_reserve:adjust', description: 'تعديل أو الإفراج الاستثنائي عن مبالغ الاحتياطي المالي للبائعين' },
  { action: 'seller_debt:reconcile', description: 'إجراء مطابقة المديونيات وتسوية الفروقات المالية (Reconciliation)' },

  // Customer Support & Disputes
  { action: 'disputes:resolve', description: 'فض النزاعات واعتماد الاسترجاع المالي للعملاء' },
  { action: 'support:view', description: 'استعراض تذاكر ومحادثات الدعم الفني ومراقبة الطوابير' },
  { action: 'support:manage', description: 'إدارة موظفي الدعم، الأقسام، الردود الجاهزة، وسياسات SLA' },

  // Marketing, Growth & Rewards
  { action: 'marketing:manage', description: 'إدارة الكوبونات، عروض Flash Sale وقسائم الخصم' },
  { action: 'campaigns:manage', description: 'إدارة الحملات والبانرات التسويقية والشارات الترويجية' },
  { action: 'rewards:manage', description: 'إدارة منظومة عملات ومكافآت سوقنا (Coins Engine)' },

  // Content Moderation
  { action: 'reviews:moderate', description: 'مراقبة وإخفاء/استعادة تقييمات العملاء والرد عليها' },

  // Intelligence & Reports
  { action: 'reports:view', description: 'استعراض تقارير الأعمال وتصدير ملفات البيانات (BI & Analytics)' },

  // Communications
  { action: 'notifications:broadcast', description: 'إرسال وبث الإشعارات الجماعية والمجدولة' },
  { action: 'email.dashboard.view', description: 'عرض لوحة مراقبة وإحصائيات محرك البريد الإلكتروني' },
  { action: 'email.logs.view', description: 'استعراض سجلات نشاط البريد الإلكتروني وحالات التسليم' },
  { action: 'email.providers.view', description: 'عرض حالة وإعدادات مزودي البريد (Resend و Amazon SES)' },
  { action: 'email.providers.manage', description: 'تغيير مزود البريد الأساسي وإدارة إعدادات المزودين' },
  { action: 'email.failover.manage', description: 'التحكم في المزود الاحتياطي وسياسات التحويل التلقائي (Failover)' },
  { action: 'email.queue.view', description: 'مراقبة طوابير البريد الإلكتروني والمهام المعلقة والفاشلة' },
  { action: 'email.queue.retry', description: 'إعادة محاولة إرسال رسائل البريد المؤهلة بأمان' },
  { action: 'email.queue.manage', description: 'إيقاف واستئناف معالجة البريد غير الحرج وإدارة الطابور' },
  { action: 'email.templates.view', description: 'استعراض ومعاينة قوالب البريد الإلكتروني والتحقق من متغيراتها' },
  { action: 'email.templates.manage', description: 'إرسال رسائل اختبار لقوالب البريد الإلكتروني وإدارة خصائصها' },
  { action: 'email.analytics.view', description: 'عرض الرسوم البيانية وتحليلات الأداء لمحرك البريد الإلكتروني' },
  { action: 'email.settings.manage', description: 'ضبط حدود الإرسال والعتبات التنبيهية وإعدادات محرك البريد' },
  { action: 'sms.dashboard.view', description: 'عرض لوحة مراقبة وإحصائيات مزودي الرسائل النصية ورموز التحقق' },
  { action: 'sms.logs.view', description: 'استعراض سجلات إرسال رسائل التحقق (OTP) وحالات التسليم المقنعة' },
  { action: 'sms.providers.view', description: 'عرض حالة وإعدادات مزودي SMS (الأوائل و Twilio)' },
  { action: 'sms.providers.manage', description: 'إدارة واختبار اتصال وتفعيل مزودي SMS ومطابقة حالات التسليم' },
  { action: 'sms.failover.manage', description: 'إدارة التحويل التلقائي (Failover) والمزود الأساسي وقاطع الدائرة' },
  { action: 'sms.otp_config.manage', description: 'تعديل إعدادات OTP وحدود الإرسال اليومية وللرقم والـ IP' },
  { action: 'sms.cost.view', description: 'عرض تقارير استهلاك وتكاليف SMS وعتبات الميزانية' },
  { action: 'sms.cost.manage', description: 'ضبط تسعير المزودين والعملة وحدود الإنفاق اليومية والشهرية' },
  { action: 'sms.cost.export', description: 'تصدير تقارير استهلاك وتكاليف SMS بصيغ CSV و JSON' },
  { action: 'sms.analytics.view', description: 'عرض تحليلات أداء شبكات الاتصالات اليمنية وحجم الإرسال' },
  { action: 'sms.templates.view', description: 'عرض ومعاينة قوالب الرسائل النصية ورموز التحقق' },
  { action: 'sms.templates.manage', description: 'تعديل وحفظ ونشر قوالب الرسائل النصية' },
  { action: 'sms.alerts.view', description: 'عرض تنبيهات وحوادث محرك الرسائل النصية' },
  { action: 'sms.alerts.manage', description: 'إقرار وحل التنبيهات وتعديل عتبات الإنذار لمحرك SMS' },
  { action: 'sms.audit.view', description: 'استعراض سجل تدقيق إعدادات وعمليات محرك الرسائل النصية' },
  { action: 'sms.config.publish', description: 'نشر واعتماد مسودة إعدادات محرك الرسائل النصية' },
  { action: 'sms.config.rollback', description: 'الرجوع إلى إصدار سابق من إعدادات محرك الرسائل النصية' },

  // System & Platform Configuration
  { action: 'settings:manage', description: 'تعديل الإعدادات العامة وضبط النظام' },
  { action: 'legal:view', description: 'عرض الوثائق القانونية وسجل الإصدارات والمقارنات والتدقيق' },
  { action: 'legal:edit', description: 'إنشاء وتحرير ونسخ واستعادة مسودات الوثائق القانونية' },
  { action: 'legal:review', description: 'مراجعة مسودات الوثائق القانونية وإبداء الملاحظات واعتمادها للنشر' },
  { action: 'legal:publish', description: 'نشر وجدولة وأرشفة إصدارات الوثائق القانونية' },
  { action: 'roles:manage', description: 'إدارة الأدوار ومصفوفة الصلاحيات (RBAC)' },
  { action: 'feature_flags:manage', description: 'التحكم عن بعد وميزات النظام (Feature Flags & Remote Config)' },
  { action: 'app_management:manage', description: 'إدارة إصدارات التطبيقات، التحديث الإجباري ووضع الصيانة' },
  { action: 'emergency:view', description: 'عرض لوحة عمليات الطوارئ وسجل التدقيق غير القابل للتعديل' },
  { action: 'emergency:manage', description: 'إدارة قيود الوحدات والمناطق وجدولة الطوارئ' },
  { action: 'emergency:mode_control', description: 'تفعيل أو إيقاف وضع الطوارئ الجزئي أو التعليق الشامل للعمليات الحرجة' },
  { action: 'emergency:restore', description: 'استعادة الوحدات والقيود الإقليمية بعد انتهاء الأزمة' },

  // Administrator Governance
  { action: 'admins:view', description: 'عرض قائمة مسؤولي ومشرفي النظام' },
  { action: 'admins:manage', description: 'إنشاء وتعديل وتجميد حسابات المشرفين وإدارة جلساتهم' },

  // Audit Logs
  { action: 'audit:view', description: 'استعراض سجل الرقابة والتدقيق غير القابل للتعديل' },
];

export const SYSTEM_ROLE_PERMISSIONS: Record<SystemRole, string[]> = {
  [SystemRole.SUPER_ADMIN]: SYSTEM_PERMISSIONS.map((p) => p.action),

  [SystemRole.TECHNICAL_ADMIN]: [
    'dashboard:view',
    'sms.dashboard.view',
    'sms.providers.view',
    'sms.providers.manage',
    'sms.failover.manage',
    'sms.otp_config.manage',
    'sms.logs.view',
    'sms.analytics.view',
    'sms.templates.view',
    'sms.templates.manage',
    'sms.alerts.view',
    'sms.alerts.manage',
    'sms.audit.view',
    'sms.config.publish',
    'sms.config.rollback',
    'audit:view',
  ],

  [SystemRole.FINANCE_ADMIN]: [
    'dashboard:view',
    'finance:view',
    'finance:payments',
    'finance:withdrawals',
    'finance:commissions',
    'tax:manage',
    'rewards:manage',
    'disputes:resolve',
    'reports:view',
    'orders:view',
    'sellers:view',
    'seller_financial_risk:view',
    'seller_financial_risk:manage',
    'seller_reserve:adjust',
    'seller_debt:reconcile',
    'sms.dashboard.view',
    'sms.cost.view',
    'sms.cost.manage',
    'sms.cost.export',
    'audit:view',
  ],

  [SystemRole.SELLER_ORDER_ADMIN]: [
    'dashboard:view',
    'orders:view',
    'orders:manage',
    'sellers:view',
    'sellers:approve',
    'stores:view',
    'stores:manage',
    'seller_performance:view',
    'seller_performance:recalculate',
    'seller_performance:export',
    'products:view',
    'products:manage',
    'categories:manage',
    'delivery:manage',
    'delivery_schedule:manage',
    'reviews:moderate',
    'reports:view',
  ],

  [SystemRole.SUPPORT_ADMIN]: [
    'dashboard:view',
    'support:view',
    'customers:view',
    'orders:view',
    'sms.logs.view',
  ],

  [SystemRole.CUSTOMER_SUPPORT]: [
    'dashboard:view',
    'support:view',
    'support:manage',
    'customers:view',
    'orders:view',
    'sellers:view',
    'stores:view',
    'products:view',
    'disputes:resolve',
    'reviews:moderate',
    'reports:view',
  ],

  [SystemRole.CONTENT_MARKETING_ADMIN]: [
    'dashboard:view',
    'marketing:manage',
    'campaigns:manage',
    'rewards:manage',
    'categories:manage',
    'products:view',
    'reviews:moderate',
    'notifications:broadcast',
    'email.templates.view',
    'email.analytics.view',
    'reports:view',
  ],
};

export const SYSTEM_ROLE_DESCRIPTIONS: Record<SystemRole, string> = {
  [SystemRole.SUPER_ADMIN]: 'مدير عام النظام — كامل الصلاحيات الإدارية والسيادية للمنصة',
  [SystemRole.TECHNICAL_ADMIN]: 'المدير التقني — تشخيص مزودي SMS، التحويل التلقائي (Failover)، وضوابط تشغيل OTP',
  [SystemRole.FINANCE_ADMIN]: 'المدير المالي — إدارة التسويات، السحوبات، نسب العمولات، الضرائب والتقارير المالية',
  [SystemRole.SELLER_ORDER_ADMIN]: 'مدير المتاجر والطلبات — متابعة العمليات اللوجستية، اعتماد المتاجر وإدارة شجرة الكتالوج',
  [SystemRole.SUPPORT_ADMIN]: 'مدير/موظف الدعم الفني للعمليات — استعراض سجلات التسليم المقنعة وحالة وصول OTP',
  [SystemRole.CUSTOMER_SUPPORT]: 'خدمة العملاء والدعم الفني — متابعة التذاكر، معالجة النزاعات، واستعراض الطلبات',
  [SystemRole.CONTENT_MARKETING_ADMIN]: 'مدير المحتوى والتسويق — تنظيم الحملات، إدارة القسائم، الكوبونات والبانرات الإعلانية',
};

export class AdminRbacService {
  /**
   * Initializes or updates all system permissions and default roles in the database.
   * Concurrency-safe and idempotent.
   */
  public static async ensureSystemRolesAndPermissions(): Promise<void> {
    // 1. Ensure all permissions exist
    const permissionMap = new Map<string, string>();
    for (const p of SYSTEM_PERMISSIONS) {
      const existing = await prisma.permission.findFirst({
        where: { action: p.action },
      });
      if (existing) {
        permissionMap.set(p.action, existing.id);
        if (existing.description !== p.description) {
          await prisma.permission.update({
            where: { id: existing.id },
            data: { description: p.description },
          });
        }
      } else {
        const created = await prisma.permission.create({
          data: { action: p.action, description: p.description },
        });
        permissionMap.set(p.action, created.id);
      }
    }

    // 2. Ensure all system roles exist with their assigned permissions
    for (const roleKey of Object.values(SystemRole)) {
      const roleName = roleKey;
      const description = SYSTEM_ROLE_DESCRIPTIONS[roleKey];
      const targetActionList = SYSTEM_ROLE_PERMISSIONS[roleKey];

      let role = await prisma.role.findUnique({
        where: { name: roleName },
      });

      if (!role) {
        role = await prisma.role.create({
          data: {
            name: roleName,
            description,
          },
        });
      } else if (!role.description) {
        await prisma.role.update({
          where: { id: role.id },
          data: { description },
        });
      }

      // Link permissions to role
      const existingRolePerms = await prisma.rolePermission.findMany({
        where: { roleId: role.id },
        select: { permissionId: true },
      });
      const existingPermIds = new Set(existingRolePerms.map((rp) => rp.permissionId));

      const missingPermIds: string[] = [];
      for (const action of targetActionList) {
        const permId = permissionMap.get(action);
        if (permId && !existingPermIds.has(permId)) {
          missingPermIds.push(permId);
        }
      }

      if (missingPermIds.length > 0) {
        await prisma.rolePermission.createMany({
          data: missingPermIds.map((pId) => ({
            roleId: role.id,
            permissionId: pId,
          })),
          skipDuplicates: true,
        });
      }
    }
  }

  /**
   * Returns all role names assigned to a specific user.
   */
  public static async getUserRoleNames(userId: string): Promise<string[]> {
    const userRoles = await prisma.userRole.findMany({
      where: { userId },
      include: { role: { select: { name: true } } },
    });
    return userRoles.map((ur) => ur.role.name);
  }

  /**
   * Returns all distinct permission actions granted to a user through their roles.
   */
  public static async getUserPermissions(userId: string): Promise<Set<string>> {
    const permissions = new Set<string>();

    const userRoles = await prisma.userRole.findMany({
      where: { userId },
      include: {
        role: {
          include: {
            permissions: {
              include: { permission: true },
            },
          },
        },
      },
    });

    if (userRoles.some((ur) => ur.role.name === SystemRole.SUPER_ADMIN)) {
      // SUPER_ADMIN has every permission implicitly
      SYSTEM_PERMISSIONS.forEach((p) => permissions.add(p.action));
      return permissions;
    }

    // Auto-reconciliation: If user has role 'ADMIN' in User table but no assigned userRoles,
    // grant them all permissions and link SUPER_ADMIN to prevent lockout.
    if (userRoles.length === 0) {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { role: true },
      });
      if (user?.role === 'ADMIN') {
        const superAdminRole = await prisma.role.findUnique({
          where: { name: SystemRole.SUPER_ADMIN },
        });
        if (superAdminRole) {
          await prisma.userRole.upsert({
            where: {
              userId_roleId: {
                userId,
                roleId: superAdminRole.id,
              },
            },
            create: {
              userId,
              roleId: superAdminRole.id,
            },
            update: {},
          });
        }
        SYSTEM_PERMISSIONS.forEach((p) => permissions.add(p.action));
        return permissions;
      }
    }

    for (const ur of userRoles) {
      for (const rp of ur.role.permissions) {
        if (rp.permission?.action) {
          permissions.add(rp.permission.action);
        }
      }
    }
    return permissions;
  }

  /**
   * Checks whether a user possesses the SUPER_ADMIN role.
   */
  public static async isSuperAdmin(userId: string): Promise<boolean> {
    const superAdminRole = await prisma.role.findUnique({
      where: { name: SystemRole.SUPER_ADMIN },
    });
    if (!superAdminRole) return false;

    const assignment = await prisma.userRole.findUnique({
      where: {
        userId_roleId: {
          userId,
          roleId: superAdminRole.id,
        },
      },
    });
    if (assignment) return true;

    // Check if the user is a platform admin with no other active super admins, auto-promote
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, isActive: true },
    });
    if (user?.role === 'ADMIN' && user.isActive) {
      const activeCount = await this.countActiveSuperAdmins();
      if (activeCount === 0) {
        await prisma.userRole.upsert({
          where: {
            userId_roleId: {
              userId,
              roleId: superAdminRole.id,
            },
          },
          create: {
            userId,
            roleId: superAdminRole.id,
          },
          update: {},
        });
        return true;
      }
    }

    return false;
  }

  /**
   * Counts the number of active administrators who hold the SUPER_ADMIN role.
   */
  public static async countActiveSuperAdmins(): Promise<number> {
    const superAdminRole = await prisma.role.findUnique({
      where: { name: SystemRole.SUPER_ADMIN },
    });
    if (!superAdminRole) return 0;

    const count = await prisma.userRole.count({
      where: {
        roleId: superAdminRole.id,
        user: {
          isActive: true,
          role: 'ADMIN',
        },
      },
    });
    return count;
  }

  /**
   * Checks whether removing a role or deactivating a user would violate the Last Active SUPER_ADMIN invariant.
   */
  public static async assertNotLastActiveSuperAdmin(targetUserId: string, operationDescription: string): Promise<void> {
    const isTargetSuperAdmin = await this.isSuperAdmin(targetUserId);
    if (!isTargetSuperAdmin) {
      return; // Target is not a super admin, operation is safe
    }

    const activeCount = await this.countActiveSuperAdmins();
    if (activeCount <= 1) {
      throw new AppError(
        `لا يمكن تنفيذ (${operationDescription}): هذا هو آخر مدير عام نشط (SUPER_ADMIN) في النظام. يجب تعيين مدير عام آخر قبل إيقاف أو تعديل هذا الحساب.`,
        400,
        'LAST_SUPER_ADMIN_PROTECTION'
      );
    }
  }

  /**
   * Validates that the acting administrator has authority to assign the requested roles.
   * Non-SUPER_ADMIN cannot grant SUPER_ADMIN or escalate privileges.
   */
  public static async assertCanAssignRoles(actorUserId: string, targetRoleNames: string[]): Promise<void> {
    const actorIsSuperAdmin = await this.isSuperAdmin(actorUserId);

    if (actorIsSuperAdmin) {
      return;
    }

    if (targetRoleNames.includes(SystemRole.SUPER_ADMIN)) {
      throw new AppError(
        'غير مصرح: لا يمكن منح دور المدير العام (SUPER_ADMIN) إلا بواسطة مدير عام آخر.',
        403,
        'SUPER_ADMIN_ESCALATION_DENIED'
      );
    }

    // Check if the user is a platform admin in User table
    const actorUser = await prisma.user.findUnique({
      where: { id: actorUserId },
      select: { role: true },
    });
    if (actorUser?.role === 'ADMIN') {
      return;
    }

    // Actor cannot assign roles they do not personally hold
    const actorRoles = await this.getUserRoleNames(actorUserId);
    const actorRoleSet = new Set(actorRoles);
    for (const r of targetRoleNames) {
      if (!actorRoleSet.has(r)) {
        throw new AppError(
          `غير مصرح: لا يمكنك تعيين دور [${r}] لأنك لا تملك صلاحيات هذا الدور.`,
          403,
          'PRIVILEGE_ESCALATION_DENIED'
        );
      }
    }
  }

  /**
   * Retrieves user IDs of all active administrators who possess the specified action permission.
   * Note: SUPER_ADMIN users possess all permissions implicitly.
   */
  public static async getAdminUserIdsWithPermission(action: string): Promise<string[]> {
    const activeAdmins = await prisma.user.findMany({
      where: {
        role: 'ADMIN',
        isActive: true,
      },
      select: {
        id: true,
      },
    });

    const permissionsByAdmin = new Map<string, ReadonlySet<string>>();
    for (const admin of activeAdmins) {
      permissionsByAdmin.set(admin.id, await this.getUserPermissions(admin.id));
    }

    const superAdmins = await this.getAdminUserIdsWithRole(SystemRole.SUPER_ADMIN);
    return selectAdminIdsWithPermission(
      activeAdmins.map((admin) => admin.id),
      permissionsByAdmin,
      action,
      superAdmins
    );
  }

  /**
   * Retrieves user IDs of all active administrators who hold a specific role.
   */
  public static async getAdminUserIdsWithRole(roleName: SystemRole | string): Promise<string[]> {
    const role = await prisma.role.findUnique({
      where: { name: roleName },
    });
    if (!role) {
      return [];
    }

    const assignments = await prisma.userRole.findMany({
      where: {
        roleId: role.id,
        user: {
          role: 'ADMIN',
          isActive: true,
        },
      },
      select: { userId: true },
    });
    return assignments.map((a) => a.userId);
  }
}

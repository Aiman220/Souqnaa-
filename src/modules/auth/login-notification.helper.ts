import { UserRoleType } from '@prisma/client';
import { smtpEmailProvider } from '../notifications/providers/email.provider';
import { LocaleCode } from '../notifications/templates/email-templates';

export type LoginNotificationMethod = 'PASSWORD' | 'GOOGLE' | 'FACEBOOK';

export interface DispatchLoginSuccessParams {
  user: {
    id: string;
    email?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    role: UserRoleType | string;
  };
  sessionId: string;
  method: LoginNotificationMethod;
  locale?: LocaleCode;
  ipAddress?: string;
  deviceInfo?: string;
  location?: string;
  storeName?: string;
}

const PLACEHOLDER_EMAIL_PATTERNS = [
  '@social.souqna.ye',
  '@facebook.com',
];

function isDeliverableUserEmail(email: unknown): email is string {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim().toLowerCase();
  if (!trimmed || !trimmed.includes('@')) return false;
  if (PLACEHOLDER_EMAIL_PATTERNS.some((suffix) => trimmed.endsWith(suffix))) return false;
  if (trimmed.startsWith('facebook_') || trimmed.startsWith('google_')) return false;
  return true;
}

function resolveLoginMethodLabel(method: LoginNotificationMethod, locale: LocaleCode, role: string): string {
  const isAr = locale === 'ar';
  if (method === 'GOOGLE') return isAr ? 'تسجيل الدخول عبر Google' : 'Google Sign-In';
  if (method === 'FACEBOOK') return isAr ? 'تسجيل الدخول عبر Facebook' : 'Facebook Sign-In';
  if (String(role).toUpperCase() === 'SELLER') {
    return isAr ? 'بوابة التجار (البريد الإلكتروني)' : 'Seller Portal (Email & Password)';
  }
  if (String(role).toUpperCase() === 'ADMIN') {
    return isAr ? 'لوحة الإدارة (البريد الإلكتروني)' : 'Admin Console (Email & Password)';
  }
  return isAr ? 'البريد الإلكتروني وكلمة المرور' : 'Email & Password';
}

function sanitizeIp(rawIp?: string): string | undefined {
  if (!rawIp || typeof rawIp !== 'string') return undefined;
  const cleaned = rawIp.trim().replace(/^::ffff:/, '');
  return cleaned || undefined;
}

function sanitizeDeviceInfo(rawDevice?: string): string | undefined {
  if (!rawDevice || typeof rawDevice !== 'string') return undefined;
  const cleaned = rawDevice.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 120) : undefined;
}

/**
 * Dispatches the non-blocking LOGIN_SUCCESS email upon successful customer, seller, or admin authentication.
 */
export function dispatchLoginSuccessEmail(params: DispatchLoginSuccessParams): void {
  const { user, sessionId, method } = params;
  if (!isDeliverableUserEmail(user.email)) {
    return;
  }

  const locale: LocaleCode = params.locale === 'en' ? 'en' : 'ar';
  const roleUpper = String(user.role || 'CUSTOMER').toUpperCase();
  const fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim();
  const displayName =
    params.storeName?.trim() ||
    fullName ||
    (locale === 'ar'
      ? roleUpper === 'SELLER'
        ? 'تاجرنا العزيز'
        : roleUpper === 'ADMIN'
          ? 'مشرف النظام'
          : 'عميلنا العزيز'
      : 'Valued User');

  const timestamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

  smtpEmailProvider
    .sendTemplate(
      user.email.trim(),
      'LOGIN_SUCCESS',
      locale,
      {
        userId: user.id,
        recipientType: roleUpper,
        name: displayName,
        email: user.email.trim(),
        storeName: params.storeName,
        loginMethod: resolveLoginMethodLabel(method, locale, roleUpper),
        deviceInfo: sanitizeDeviceInfo(params.deviceInfo),
        ipAddress: sanitizeIp(params.ipAddress),
        location: params.location?.trim() || undefined,
        timestamp,
      },
      {
        idempotencyKey: `login_success_${user.id}_${sessionId}`,
        category: 'SECURITY',
        priority: 'P1',
      }
    )
    .catch((err) => {
      console.error('[Auth] Failed to dispatch LOGIN_SUCCESS email:', err);
    });
}

import { z } from 'zod';
import { UserRoleType } from '@prisma/client';

export const registerSchema = z.object({
  body: z.object({
    email: z.string().email('البريد الإلكتروني غير صالح'),
    password: z.string().min(6, 'كلمة المرور يجب ألا تقل عن 6 أحرف'),
    firstName: z.string().min(1, 'الاسم الأول مطلوب'),
    lastName: z.string().min(1, 'اسم العائلة مطلوب'),
    phone: z.string().optional().nullable(),
    role: z
      .preprocess(
        (val) => (typeof val === 'string' ? val.toUpperCase() : val),
        z.enum([UserRoleType.CUSTOMER, UserRoleType.SELLER])
      )
      .optional()
      .default(UserRoleType.CUSTOMER),
    storeName: z.string().optional().nullable(),
    crNumber: z.string().optional().nullable(),
  }),
});

export const loginSchema = z.object({
  body: z.object({
    email: z.string().email('البريد الإلكتروني غير صالح'),
    password: z.string().min(1, 'كلمة المرور مطلوبة'),
  }),
});

export const refreshTokenSchema = z.object({
  body: z.object({
    refreshToken: z.string().min(1, 'رمز التحديث مطلوب'),
  }),
});

const normalizeAsciiDigits = (val: unknown): unknown => {
  if (typeof val !== 'string') return val;
  return val
    .trim()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
};

const otpCodeSchema = z.preprocess(
  normalizeAsciiDigits,
  z.string().regex(/^\d{4,8}$/, 'رمز التحقق يجب أن يتكون من أرقام فقط (6 أرقام)')
);

export const sendOtpSchema = z.object({
  body: z.object({
    target: z.string().trim().min(3, 'الوجهة مطلوبة'),
    type: z.string().trim().default('verification'),
  }),
});

export const verifyOtpSchema = z.object({
  body: z.object({
    target: z.string().trim().min(3, 'الوجهة مطلوبة'),
    code: otpCodeSchema,
    type: z.string().trim().default('verification'),
  }),
});

export const forgotPasswordSchema = z.object({
  body: z.object({
    email: z.string().trim().email('البريد الإلكتروني غير صالح'),
  }),
});

export const resetPasswordSchema = z.object({
  body: z
    .object({
      email: z.string().trim().email('البريد الإلكتروني غير صالح'),
      code: z.preprocess(
        (val) => (val === '' || val === null || val === undefined ? undefined : normalizeAsciiDigits(val)),
        z.string().regex(/^\d{4,8}$/, 'رمز التحقق يجب أن يتكون من أرقام فقط').optional()
      ),
      resetToken: z.string().trim().min(32, 'رمز إعادة التعيين غير صالح').optional(),
      newPassword: z.string().min(8, 'كلمة المرور يجب ألا تقل عن 8 أحرف').refine(
        (val) => /[A-Za-z]/.test(val) && /[0-9]/.test(val),
        'كلمة المرور يجب أن تحتوي على حروف وأرقام'
      ),
    })
    .refine((data) => Boolean(data.resetToken || data.code), {
      message: 'رمز التحقق أو رمز إعادة التعيين مطلوب',
      path: ['code'],
    }),
});

export const updateProfileSchema = z.object({
  body: z.object({
    firstName: z.string().min(1, 'الاسم الأول مطلوب').optional(),
    lastName: z.string().min(1, 'اسم العائلة مطلوب').optional(),
    email: z.string().email('البريد الإلكتروني غير صالح').optional(),
    phone: z.string().optional().nullable(),
    avatar: z.string().optional().nullable(),
  }),
});

export const socialLoginSchema = z.object({
  body: z.object({
    provider: z.preprocess(
      (val) => (typeof val === 'string' ? val.toUpperCase() : val),
      z.enum(['GOOGLE', 'FACEBOOK', 'APPLE'])
    ),
    credential: z.string().min(1, 'رمز الدخول أو تفويض المزود مطلوب'),
    applicationType: z.preprocess(
      (val) => (typeof val === 'string' ? val.toUpperCase() : val),
      z.enum(['CUSTOMER', 'SELLER'])
    ).optional().default('CUSTOMER'),
    platform: z.string().optional(),
  }),
});

export const socialLinkSchema = z.object({
  body: z.object({
    provider: z.preprocess(
      (val) => (typeof val === 'string' ? val.toUpperCase() : val),
      z.enum(['GOOGLE', 'FACEBOOK', 'APPLE'])
    ),
    credential: z.string().min(1, 'رمز الدخول أو تفويض المزود مطلوب'),
    platform: z.string().optional(),
  }),
});

export const socialUnlinkSchema = z.object({
  body: z.object({
    provider: z.preprocess(
      (val) => (typeof val === 'string' ? val.toUpperCase() : val),
      z.enum(['GOOGLE', 'FACEBOOK', 'APPLE'])
    ),
  }),
});


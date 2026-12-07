import { VerificationDocumentType, VerificationItemStatus } from '@prisma/client';
import { AppError } from '../../middleware/error.middleware';

export interface VerificationDocumentDefinition {
  documentType: VerificationDocumentType;
  titleAr: string;
  titleEn: string;
  descriptionAr: string;
  descriptionEn: string;
  kind: 'FILE' | 'METADATA';
  sellerField?: 'idFrontUrl' | 'idBackUrl' | 'idSelfieUrl' | 'businessDocUrl';
  allowedMimeTypes?: readonly string[];
  maxFileSizeBytes?: number;
  minWidthPx?: number;
  minHeightPx?: number;
  sortOrder: number;
}

export const VERIFICATION_DOCUMENT_DEFINITIONS: Record<
  VerificationDocumentType,
  VerificationDocumentDefinition
> = {
  ID_FRONT: {
    documentType: 'ID_FRONT',
    titleAr: 'صورة الهوية الوطنية / الشخصية (الوجه الأمامي)',
    titleEn: 'National / Personal ID — Front',
    descriptionAr: 'صورة واضحة للوجه الأمامي من الهوية الشخصية أو الإقامة أو جواز السفر.',
    descriptionEn: 'Clear photo of the front side of your national/personal ID.',
    kind: 'FILE',
    sellerField: 'idFrontUrl',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSizeBytes: 10 * 1024 * 1024,
    minWidthPx: 100,
    minHeightPx: 100,
    sortOrder: 1,
  },
  ID_BACK: {
    documentType: 'ID_BACK',
    titleAr: 'صورة الهوية الوطنية / الشخصية (الوجه الخلفي)',
    titleEn: 'National / Personal ID — Back',
    descriptionAr: 'صورة واضحة للوجه الخلفي من الهوية الشخصية.',
    descriptionEn: 'Clear photo of the back side of your national/personal ID.',
    kind: 'FILE',
    sellerField: 'idBackUrl',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSizeBytes: 10 * 1024 * 1024,
    minWidthPx: 100,
    minHeightPx: 100,
    sortOrder: 2,
  },
  SELFIE: {
    documentType: 'SELFIE',
    titleAr: 'صورة سيلفي مع الهوية (التحقق من الوجه)',
    titleEn: 'Selfie / Face Verification with ID',
    descriptionAr:
      'صورة شخصية واضحة لوجه المالك مع وضع بطاقة الهوية أسفل الذقن (تحت اللحية).',
    descriptionEn:
      'Clear selfie showing your full face while holding your ID card directly under your chin/beard.',
    kind: 'FILE',
    sellerField: 'idSelfieUrl',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSizeBytes: 10 * 1024 * 1024,
    minWidthPx: 100,
    minHeightPx: 100,
    sortOrder: 3,
  },
  BUSINESS_LICENSE: {
    documentType: 'BUSINESS_LICENSE',
    titleAr: 'السجل التجاري أو الترخيص التجاري',
    titleEn: 'Business Registration / Commercial License',
    descriptionAr: 'وثيقة السجل التجاري أو الترخيص الرسمي ساري المفعول للنشاط التجاري.',
    descriptionEn: 'Valid commercial registration or business license document.',
    kind: 'FILE',
    sellerField: 'businessDocUrl',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    maxFileSizeBytes: 15 * 1024 * 1024,
    minWidthPx: 100,
    minHeightPx: 100,
    sortOrder: 4,
  },
  STORE_INFO: {
    documentType: 'STORE_INFO',
    titleAr: 'معلومات المتجر والبيانات الأساسية',
    titleEn: 'Store Information & Profile',
    descriptionAr: 'بيانات المتجر الرسمية والعنوان ونوع النشاط ورقم الهوية/السجل.',
    descriptionEn: 'Official store details, address, business type, and registration info.',
    kind: 'METADATA',
    sortOrder: 5,
  },
  BANK_PAYMENT: {
    documentType: 'BANK_PAYMENT',
    titleAr: 'التحقق البنكي ووسيلة الاستلام',
    titleEn: 'Bank / Payment Verification',
    descriptionAr: 'بيانات الحساب البنكي أو المحفظة المالية المعتمدة لاستلام المستحقات.',
    descriptionEn: 'Verified bank account or payout wallet details.',
    kind: 'METADATA',
    sortOrder: 6,
  },
};

export const ALL_VERIFICATION_DOCUMENT_TYPES: readonly VerificationDocumentType[] = [
  'ID_FRONT',
  'ID_BACK',
  'SELFIE',
  'BUSINESS_LICENSE',
  'STORE_INFO',
  'BANK_PAYMENT',
];

export interface PredefinedRejectionReason {
  code: string;
  labelAr: string;
  labelEn: string;
  defaultInstructionsAr: string;
  defaultInstructionsEn: string;
  applicableTo: readonly VerificationDocumentType[] | 'ALL';
}

export const PREDEFINED_REJECTION_REASONS: readonly PredefinedRejectionReason[] = [
  {
    code: 'BLURRY_OR_UNREADABLE',
    labelAr: 'الصورة غير واضحة أو ضبابية',
    labelEn: 'Image is blurry or unreadable',
    defaultInstructionsAr:
      'يرجى إعادة التقاط صورة واضحة وعالية الدقة في إضاءة جيدة بحيث تكون جميع النصوص والأرقام مقروءة.',
    defaultInstructionsEn:
      'Please capture a sharp, high-resolution photo in good lighting so all text and numbers are legible.',
    applicableTo: ['ID_FRONT', 'ID_BACK', 'SELFIE', 'BUSINESS_LICENSE'],
  },
  {
    code: 'EXPIRED_DOCUMENT',
    labelAr: 'المستند منتهي الصلاحية',
    labelEn: 'Document is expired',
    defaultInstructionsAr:
      'يرجى إرفاق صورة لمستند ساري المفعول ومجدد رسمياً.',
    defaultInstructionsEn:
      'Please upload an official, unexpired, and currently valid document.',
    applicableTo: ['ID_FRONT', 'ID_BACK', 'BUSINESS_LICENSE'],
  },
  {
    code: 'INCOMPLETE_OR_CROPPED',
    labelAr: 'أجزاء من المستند مقصوصة أو غير ظاهرة بالكامل',
    labelEn: 'Document is cropped or incomplete',
    defaultInstructionsAr:
      'يرجى تصوير المستند بالكامل بحيث تظهر جميع الزوايا الأربعة والبيانات دون قص أو حجب.',
    defaultInstructionsEn:
      'Please photograph the full document with all four corners and details clearly visible.',
    applicableTo: ['ID_FRONT', 'ID_BACK', 'BUSINESS_LICENSE'],
  },
  {
    code: 'GLARE_OR_LOW_LIGHT',
    labelAr: 'انعكاس إضاءة أو إضاءة ضعيفة تحجب البيانات',
    labelEn: 'Glare or low light obscures details',
    defaultInstructionsAr:
      'تجنب الفلاش المباشر وصوّر المستند في إضاءة متوازنة دون أي انعكاس ضوئي.',
    defaultInstructionsEn:
      'Avoid direct flash glare and capture the document in even lighting.',
    applicableTo: ['ID_FRONT', 'ID_BACK', 'SELFIE', 'BUSINESS_LICENSE'],
  },
  {
    code: 'WRONG_DOCUMENT_SIDE_OR_TYPE',
    labelAr: 'المستند المرفوع لا يطابق الخانة المطلوبة',
    labelEn: 'Wrong document type or incorrect side',
    defaultInstructionsAr:
      'يرجى التأكد من رفع المستند الصحيح في الخانة المخصصة (الأمامي / الخلفي / السيلفي / الترخيص).',
    defaultInstructionsEn:
      'Please upload the exact requested document or card side in its designated slot.',
    applicableTo: ['ID_FRONT', 'ID_BACK', 'SELFIE', 'BUSINESS_LICENSE'],
  },
  {
    code: 'NAME_OR_ID_MISMATCH',
    labelAr: 'البيانات لا تطابق الاسم أو رقم الهوية / السجل المسجل',
    labelEn: 'Details do not match registered name or ID/license number',
    defaultInstructionsAr:
      'يرجى التحقق من تطابق الاسم ورقم الهوية أو السجل التجاري مع الوثائق الرسمية وإعادة رفع المستند.',
    defaultInstructionsEn:
      'Ensure the registered name, ID, or license number matches your official document and re-upload.',
    applicableTo: 'ALL',
  },
  {
    code: 'SELFIE_FACE_OR_ID_NOT_CLEAR',
    labelAr: 'ملامح الوجه أو بطاقة الهوية غير واضحة في صورة السيلفي',
    labelEn: 'Face or ID card is not clearly visible in selfie',
    defaultInstructionsAr:
      'يرجى التقاط صورة سيلفي واضحة يظهر فيها وجهك كاملاً مع وضع بطاقة الهوية أسفل الذقن (تحت اللحية) دون حجب الوجه أو نظارات شمسية.',
    defaultInstructionsEn:
      'Take a clear selfie showing your full face with the ID card placed directly under your chin/beard without obstructions.',
    applicableTo: ['SELFIE'],
  },
  {
    code: 'UNOFFICIAL_OR_TAMPERED',
    labelAr: 'مستند غير رسمي أو يظهر عليه تعديل رقمي',
    labelEn: 'Document appears unofficial or digitally altered',
    defaultInstructionsAr:
      'يرجى رفع صورة أصلية مباشرة للمستند الرسمي دون أي تعديل أو قص رقمي.',
    defaultInstructionsEn:
      'Upload an original, unaltered photograph or official PDF of the document.',
    applicableTo: ['ID_FRONT', 'ID_BACK', 'SELFIE', 'BUSINESS_LICENSE'],
  },
  {
    code: 'STORE_INFO_INVALID',
    labelAr: 'بيانات المتجر أو العنوان غير مكتملة أو غير مطابقة',
    labelEn: 'Store details or address are incomplete or invalid',
    defaultInstructionsAr:
      'يرجى مراجعة اسم المتجر وتفاصيل النشاط والعنوان الوطني وتحديثها ثم إعادة الإرسال.',
    defaultInstructionsEn:
      'Review and correct your store name, business profile, and address before resubmitting.',
    applicableTo: ['STORE_INFO'],
  },
  {
    code: 'BANK_ACCOUNT_MISMATCH',
    labelAr: 'بيانات الحساب البنكي أو المحفظة غير مطابقة أو غير مكتملة',
    labelEn: 'Bank or payout account details are incomplete or mismatched',
    defaultInstructionsAr:
      'يرجى تحديث بيانات الحساب البنكي أو المحفظة لتطابق اسم المالك الموثق وإعادة الإرسال.',
    defaultInstructionsEn:
      'Update your bank or payout account details to match the verified owner name and resubmit.',
    applicableTo: ['BANK_PAYMENT'],
  },
  {
    code: 'OTHER',
    labelAr: 'سبب آخر (موضح في التفاصيل)',
    labelEn: 'Other reason (see explanation)',
    defaultInstructionsAr: '',
    defaultInstructionsEn: '',
    applicableTo: 'ALL',
  },
];

export const REJECTION_REASON_CODES = new Set(
  PREDEFINED_REJECTION_REASONS.map((r) => r.code)
);

export function getDocumentDefinition(
  docType: string
): VerificationDocumentDefinition {
  const normalized = docType.trim().toUpperCase() as VerificationDocumentType;
  const def = VERIFICATION_DOCUMENT_DEFINITIONS[normalized];
  if (!def) {
    throw new AppError(
      `نوع مستند التوثيق غير صالح: ${docType}`,
      400,
      'INVALID_VERIFICATION_DOCUMENT_TYPE'
    );
  }
  return def;
}

export function isBusinessLicenseRequired(businessType?: string | null): boolean {
  const normalized = (businessType || 'FREELANCE').trim().toUpperCase();
  return normalized !== 'FREELANCE' && normalized !== 'INDIVIDUAL';
}

export function isMeaningfulFeedbackText(raw: unknown, minChars = 5): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length < minChars) return false;
  // Reject strings composed solely of punctuation/whitespace/symbols
  const meaningfulChars = trimmed.replace(/[\s\-_.,:;!?@#$%^&*()+=~`'"\\/|[\]{}<>]+/g, '');
  return meaningfulChars.length >= Math.min(3, minChars);
}

export function validateRejectionFeedback(params: {
  reasonCode?: unknown;
  reason?: unknown;
  correctiveInstructions?: unknown;
}): {
  reasonCode: string;
  reason: string;
  correctiveInstructions: string;
} {
  if (!isMeaningfulFeedbackText(params.reason, 5)) {
    throw new AppError(
      'يجب إدخال سبب رفض واضح ومفصل (5 أحرف على الأقل)',
      400,
      'REJECTION_REASON_REQUIRED'
    );
  }
  if (!isMeaningfulFeedbackText(params.correctiveInstructions, 5)) {
    throw new AppError(
      'يجب إدخال تعليمات تصحيحية واضحة للتاجر توضح المطلوب لإعادة التقديم (5 أحرف على الأقل)',
      400,
      'CORRECTIVE_INSTRUCTIONS_REQUIRED'
    );
  }

  let reasonCode =
    typeof params.reasonCode === 'string' && params.reasonCode.trim().length > 0
      ? params.reasonCode.trim().toUpperCase()
      : 'OTHER';

  if (!REJECTION_REASON_CODES.has(reasonCode)) {
    throw new AppError(
      `رمز سبب الرفض غير صالح: ${reasonCode}`,
      400,
      'INVALID_REJECTION_REASON_CODE'
    );
  }

  return {
    reasonCode,
    reason: (params.reason as string).trim(),
    correctiveInstructions: (params.correctiveInstructions as string).trim(),
  };
}

export function getStatusTitle(status: VerificationItemStatus, locale: 'ar' | 'en' = 'ar'): string {
  switch (status) {
    case 'APPROVED':
      return locale === 'en' ? 'Approved' : 'معتمد ✓';
    case 'REJECTED':
      return locale === 'en' ? 'Rejected' : 'مرفوض ✕';
    case 'RESUBMITTED':
      return locale === 'en' ? 'Resubmitted for Review' : 'أُعيد تقديمه للمراجعة';
    case 'PENDING':
    default:
      return locale === 'en' ? 'Pending Review' : 'قيد المراجعة';
  }
}

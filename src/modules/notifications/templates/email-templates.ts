/**
 * SOUQNAA Notification Platform — Centralized Shopee-Inspired Email Template Engine
 *
 * Strict architectural rule: "Do not put HTML directly into business services."
 * Provider-independent HTML/CSS & localization engine: identical output across Resend, Amazon SES, and SMTP.
 * Hardened for Gmail (Web/iOS/Android/IMAP), Outlook (Windows Desktop Word/VML, Web, Mac, Mobile),
 * Apple Mail (macOS/iOS), Samsung Email, Android stock/third-party clients, Yahoo, and Thunderbird.
 */

import { isSafePublicHttpsLogoUrl, resolveEmailLogoUrl } from '../../../config';

export type EmailTemplateKey =
  | 'WELCOME'
  | 'DAILY_CHECKIN'
  | 'COINS_REWARD'
  | 'LOGIN_SUCCESS'
  | 'MEMBERSHIP_LEVEL'
  | 'EMAIL_VERIFICATION'
  | 'PASSWORD_RESET'
  | 'ORDER_CONFIRMATION'
  | 'PAYMENT_RECEIPT'
  | 'INVOICE'
  | 'ORDER_SHIPPED'
  | 'ORDER_DELIVERED'
  | 'REFUND_COMPLETED'
  | 'VOUCHER'
  | 'PROMOTION'
  | 'CAMPAIGN'
  | 'SELLER_NOTIFICATION'
  | 'SECURITY_ALERT';

export type LocaleCode = 'ar' | 'en';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface EmailTemplateOrderItem {
  name: string;
  quantity: number;
  price: number;
  total: number;
  imageUrl?: string;
  variant?: string;
  storeName?: string;
}

export interface EmailTemplateData {
  name?: string;
  email?: string;
  otpCode?: string;
  expiryMinutes?: number;
  verificationUrl?: string;
  resetUrl?: string;
  orderId?: string;
  orderNumber?: string;
  items?: EmailTemplateOrderItem[];
  currency?: string;
  subtotal?: number;
  deliveryFee?: number;
  discount?: number;
  totalAmount?: number;
  paymentMethod?: string;
  paymentStatus?: string;
  codAmount?: number;
  transactionId?: string;
  paidAt?: string;
  invoiceNumber?: string;
  storeName?: string;
  sellerRating?: string;
  trackingNumber?: string;
  carrierName?: string;
  trackingUrl?: string;
  shippingAddress?: string;
  estimatedDelivery?: string;
  deliveryStep?: number;
  refundAmount?: number;
  refundReason?: string;
  refundId?: string;
  refundStatus?: string;
  walletBalance?: number;
  payoutAmount?: number;
  commissionAmount?: number;
  voucherCode?: string;
  discountValue?: string;
  minSpend?: string;
  expiresAt?: string;
  promotionTitle?: string;
  promotionDescription?: string;
  campaignName?: string;
  campaignDiscount?: string;
  sellerTitle?: string;
  sellerMessage?: string;
  alertType?: string;
  ipAddress?: string;
  deviceInfo?: string;
  timestamp?: string;
  location?: string;
  loginMethod?: string;
  tierCode?: string;
  tierName?: string;
  tierNameAr?: string;
  tierNameEn?: string;
  tierLevel?: number;
  previousTierName?: string;
  coinsMultiplier?: number | string;
  benefits?: string[];
  membershipStatus?: string;
  validUntil?: string;
  coins?: number;
  coinsAmount?: number;
  streak?: number;
  longestStreak?: number;
  dayIndex?: number;
  coinsBalance?: number;
  missionTitle?: string;
  rewardTitle?: string;
  rewardMessage?: string;
  expiryDays?: number;
  discountAmount?: number;
  supportTicketId?: string;
  actionUrl?: string;
  actionText?: string;
  brandLogoUrl?: string;
  allowInlineCidLogo?: boolean;
  [key: string]: any;
}

// Strict 6-digit hex palette only (Outlook Word engine & Samsung/Gmail sanitizers reject 8-digit #RRGGBBAA).
const BRAND_COLORS = {
  orangePrimary: '#FF6B00',
  orangeGradientStart: '#FF4800',
  orangeGradientEnd: '#FF7A1A',
  orangeDark: '#CC5500',
  orangeSurface: '#FFF3EA',
  orangeBorder: '#FFD8BD',
  tealSecondary: '#00897B',
  tealSurface: '#E6F4F1',
  tealBorder: '#99E2D8',
  goldAccent: '#FFB300',
  goldSurface: '#FFF8E1',
  danger: '#DC2626',
  dangerSurface: '#FEF2F2',
  dangerBorder: '#FECACA',
  canvasBg: '#F8F8F8',
  cardBg: '#FFFFFF',
  inkPrimary: '#1E293B',
  inkSecondary: '#475569',
  inkMuted: '#64748B',
  borderSubtle: '#E2E8F0',
  surfaceMuted: '#F8FAFC',
};

function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveDefaultBrandLogoUrl(): string {
  return resolveEmailLogoUrl();
}

function sanitizeLogoSrc(rawUrl: unknown, allowCid = false): string {
  const fallback = resolveDefaultBrandLogoUrl();
  const candidate = String(rawUrl || '').trim();
  if (!candidate) return escapeHtml(fallback);
  if (isSafePublicHttpsLogoUrl(candidate)) {
    return escapeHtml(candidate);
  }
  if (allowCid && /^cid:[a-zA-Z0-9._@-]+$/i.test(candidate)) {
    return escapeHtml(candidate);
  }
  return escapeHtml(fallback);
}

function resolveCustomerNameFromData(data: EmailTemplateData, locale: LocaleCode): string {
  const combinedFull = [data.firstName, data.lastName]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ')
    .trim();
  const candidates = [
    data.name,
    data.customerName,
    data.userName,
    data.fullName,
    data.recipientName,
    combinedFull,
  ];
  for (const raw of candidates) {
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  }
  return locale === 'ar' ? 'عميلنا العزيز' : 'Valued Customer';
}

function sanitizeHref(rawUrl: unknown, fallback = 'https://souqnaa.com'): string {
  const candidate = String(rawUrl || '').trim();
  if (!candidate) return fallback;
  if (/^https?:\/\//i.test(candidate) || /^mailto:/i.test(candidate)) {
    return escapeHtml(candidate);
  }
  return fallback;
}

function formatMoney(amount: unknown, currency = 'SAR', locale: LocaleCode = 'ar'): string {
  const num = Number(amount ?? 0);
  const safeNum = Number.isFinite(num) ? num : 0;
  const formatted = safeNum.toLocaleString('en-US', {
    minimumFractionDigits: safeNum % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return locale === 'ar' ? `${formatted} ${escapeHtml(currency)}` : `${escapeHtml(currency)} ${formatted}`;
}

/**
 * Isolates LTR codes/tokens (#SQ-123, TRK-456, IPs, numeric codes) inside Arabic RTL paragraphs
 * so Apple Mail, Gmail Android, and Samsung Email do not invert '#' or '-' characters.
 */
function wrapLtrToken(value: string): string {
  return `<span dir="ltr" style="direction: ltr; unicode-bidi: isolate; display: inline-block;">${escapeHtml(value)}</span>`;
}

/**
 * Wraps inner block tables in a padding row because Outlook Desktop ignores CSS margin on <table>.
 */
function wrapTableSpacer(innerTableHtml: string, verticalPaddingPx = 8): string {
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; border-collapse: collapse;">
      <tr>
        <td style="padding: ${verticalPaddingPx}px 0;">
          ${innerTableHtml}
        </td>
      </tr>
    </table>`;
}

function resolveLocaleStrings(locale: LocaleCode) {
  const isAr = locale === 'ar';
  return {
    isAr,
    dir: isAr ? 'rtl' : 'ltr',
    align: isAr ? 'right' : 'left',
    oppositeAlign: isAr ? 'left' : 'right',
    brandAr: 'سوقناا',
    brandEn: 'SOUQNAA',
    tagline: isAr ? 'متجرك الموثوق لكل احتياجاتك اليومية' : 'Your trusted marketplace for everyday essentials',
    // System fonts installed natively on Windows, macOS, iOS, Android, and Samsung devices
    // so Outlook Desktop never falls back to Times New Roman.
    fontStack: isAr
      ? "Tahoma, Arial, 'Segoe UI', 'Helvetica Neue', sans-serif"
      : "'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    msoFontStack: isAr ? 'Tahoma, Arial, sans-serif' : 'Arial, Helvetica, sans-serif',
  };
}

function resolveBadgeBorderColor(fgColor: string): string {
  if (fgColor === BRAND_COLORS.tealSecondary) return BRAND_COLORS.tealBorder;
  if (fgColor === BRAND_COLORS.danger) return BRAND_COLORS.dangerBorder;
  return BRAND_COLORS.orangeBorder;
}

function renderBadge(label: string, bg: string, fg: string): string {
  const borderColor = resolveBadgeBorderColor(fg);
  return wrapTableSpacer(
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse: collapse;">
      <tr>
        <td bgcolor="${bg}" style="background-color: ${bg}; color: ${fg}; font-size: 12px; line-height: 16px; mso-line-height-rule: exactly; font-weight: 700; padding: 5px 14px; border-radius: 20px; border: 1px solid ${borderColor};">
          ${escapeHtml(label)}
        </td>
      </tr>
    </table>`,
    4
  );
}

function renderKeyValueTable(
  rows: Array<{ label: string; value: string; highlight?: boolean; monospace?: boolean }>,
  locale: LocaleCode,
  accentColor = BRAND_COLORS.orangePrimary
): string {
  const { align, oppositeAlign, dir, fontStack } = resolveLocaleStrings(locale);
  const visibleRows = rows.filter((r) => r.value !== undefined && r.value !== '');
  if (visibleRows.length === 0) return '';

  const trs = visibleRows
    .map((row, idx) => {
      const borderBottom = idx < visibleRows.length - 1 ? `border-bottom: 1px dashed ${BRAND_COLORS.borderSubtle};` : '';
      const valColor = row.highlight ? accentColor : BRAND_COLORS.inkPrimary;
      const valWeight = row.highlight ? '700' : '600';
      const fontFamily = row.monospace ? "'Courier New', Courier, monospace" : fontStack;
      const renderedVal =
        row.monospace || /^[#+\d]/.test(row.value)
          ? wrapLtrToken(row.value)
          : escapeHtml(row.value);
      return `
        <tr>
          <td class="dm-muted" align="${align}" style="padding: 9px 0; ${borderBottom} color: ${BRAND_COLORS.inkMuted}; font-family: ${fontStack}; font-size: 13px; line-height: 18px; mso-line-height-rule: exactly; vertical-align: top; width: 42%;">
            ${escapeHtml(row.label)}
          </td>
          <td class="dm-text" align="${oppositeAlign}" style="padding: 9px 0; ${borderBottom} color: ${valColor}; font-family: ${fontFamily}; font-size: 14px; line-height: 20px; mso-line-height-rule: exactly; font-weight: ${valWeight}; vertical-align: top; word-break: break-word; overflow-wrap: anywhere;">
            ${renderedVal}
          </td>
        </tr>`;
    })
    .join('');

  return wrapTableSpacer(
    `<table role="presentation" class="dm-muted-box" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.surfaceMuted}" style="width: 100%; background-color: ${BRAND_COLORS.surfaceMuted}; border: 1px solid ${BRAND_COLORS.borderSubtle}; border-radius: 12px; border-collapse: separate;">
      <tr>
        <td style="padding: 12px 16px;">
          <table role="presentation" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; border-collapse: collapse;">
            ${trs}
          </table>
        </td>
      </tr>
    </table>`,
    8
  );
}

function renderStatusBanner(options: {
  title: string;
  subtitle?: string;
  accentColor: string;
  bgColor: string;
  locale: LocaleCode;
  darkClass?: string;
}): string {
  const { isAr, align, dir, fontStack } = resolveLocaleStrings(options.locale);
  const borderSide = isAr ? 'border-right' : 'border-left';
  const darkCls = options.darkClass || 'dm-orange-box';
  return wrapTableSpacer(
    `<table role="presentation" class="${darkCls}" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${options.bgColor}" style="width: 100%; background-color: ${options.bgColor}; ${borderSide}: 4px solid ${options.accentColor}; border-radius: 10px; border-collapse: collapse;">
      <tr>
        <td align="${align}" style="padding: 14px 16px; font-family: ${fontStack};">
          <div style="font-size: 14px; line-height: 20px; mso-line-height-rule: exactly; font-weight: 700; color: ${options.accentColor}; margin: 0 0 4px 0;">
            ${escapeHtml(options.title)}
          </div>
          ${options.subtitle ? `<div class="dm-text" style="font-size: 13px; line-height: 20px; mso-line-height-rule: exactly; color: ${BRAND_COLORS.inkSecondary}; word-break: break-word; overflow-wrap: anywhere;">${escapeHtml(options.subtitle)}</div>` : ''}
        </td>
      </tr>
    </table>`,
    8
  );
}

function resolveStoreNameFromData(data: EmailTemplateData): string | undefined {
  const direct = String(data.storeName || data.sellerName || '').trim();
  if (direct) return direct;
  if (Array.isArray(data.items) && data.items.length > 0) {
    const names = Array.from(
      new Set(
        data.items
          .map((item) => String(item.storeName || '').trim())
          .filter(Boolean)
      )
    );
    if (names.length > 0) {
      return names.join('، ');
    }
  }
  return undefined;
}

function renderSellerStrip(storeName: string | undefined, locale: LocaleCode): string {
  const cleanName = String(storeName || '').trim();
  if (!cleanName) return '';
  const { isAr, align, dir, fontStack } = resolveLocaleStrings(locale);
  const label = isAr ? 'المتجر البائع' : 'Verified Seller Store';
  return wrapTableSpacer(
    `<table role="presentation" class="dm-orange-box" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.orangeSurface}" style="width: 100%; background-color: ${BRAND_COLORS.orangeSurface}; border: 1px solid ${BRAND_COLORS.orangeBorder}; border-radius: 10px; border-collapse: separate;">
      <tr>
        <td align="${align}" style="padding: 11px 14px; font-family: ${fontStack}; font-size: 13px; line-height: 20px; mso-line-height-rule: exactly; color: ${BRAND_COLORS.inkPrimary};">
          <table role="presentation" dir="${dir}" cellpadding="0" cellspacing="0" border="0" style="border-collapse: collapse;">
            <tr>
              <td bgcolor="${BRAND_COLORS.orangePrimary}" valign="middle" style="background-color: ${BRAND_COLORS.orangePrimary}; color: #FFFFFF; font-family: ${fontStack}; font-size: 11px; line-height: 15px; font-weight: 700; padding: 3px 8px; border-radius: 4px; white-space: nowrap;">
                ${isAr ? 'متجر موثوق' : 'VERIFIED STORE'}
              </td>
              <td valign="middle" style="padding-${isAr ? 'right' : 'left'}: 8px; font-family: ${fontStack}; font-size: 13px; line-height: 20px; color: ${BRAND_COLORS.inkPrimary}; word-break: break-word;">
                <span class="dm-muted" style="color: ${BRAND_COLORS.inkMuted};">${escapeHtml(label)}:</span>
                <strong style="color: ${BRAND_COLORS.orangeDark};"> ${escapeHtml(cleanName)}</strong>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`,
    7
  );
}

function renderDeliveryTimeline(activeStep: number, locale: LocaleCode): string {
  const { isAr, dir, fontStack } = resolveLocaleStrings(locale);
  const steps = isAr
    ? ['تم استلام الطلب', 'تجهيز وتأكيد', 'في الطريق إليك', 'تم التسليم']
    : ['Order Placed', 'Confirmed', 'In Transit', 'Delivered'];

  const cells = steps
    .map((label, idx) => {
      const stepNum = idx + 1;
      const done = stepNum <= activeStep;
      const isCurrent = stepNum === activeStep;
      const dotBg = done
        ? (activeStep >= 4 ? BRAND_COLORS.tealSecondary : BRAND_COLORS.orangePrimary)
        : '#CBD5E1';
      const dotFg = done ? '#FFFFFF' : BRAND_COLORS.inkSecondary;
      const labelColor = done ? BRAND_COLORS.inkPrimary : BRAND_COLORS.inkMuted;
      const fontWeight = isCurrent ? '700' : done ? '700' : '400';
      return `
        <td width="25%" align="center" valign="top" style="width: 25%; padding: 6px 3px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin: 0 auto 6px auto; border-collapse: collapse;">
            <tr>
              <td width="26" height="26" align="center" valign="middle" bgcolor="${dotBg}" style="width: 26px; height: 26px; background-color: ${dotBg}; color: ${dotFg}; border-radius: 13px; font-family: Arial, sans-serif; font-size: 12px; font-weight: 700; line-height: 26px; mso-line-height-rule: exactly;">
                ${done ? '&#10003;' : stepNum}
              </td>
            </tr>
          </table>
          <div class="timeline-label ${done ? 'dm-text' : 'dm-muted'}" style="font-family: ${fontStack}; font-size: 11px; line-height: 15px; mso-line-height-rule: exactly; color: ${labelColor}; font-weight: ${fontWeight}; word-break: break-word;">
            ${escapeHtml(label)}
          </div>
        </td>`;
    })
    .join('');

  return wrapTableSpacer(
    `<table role="presentation" class="dm-muted-box" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.surfaceMuted}" style="width: 100%; background-color: ${BRAND_COLORS.surfaceMuted}; border: 1px solid ${BRAND_COLORS.borderSubtle}; border-radius: 12px; border-collapse: separate;">
      <tr>
        <td class="dm-text" align="center" style="padding: 12px 10px 4px 10px; font-family: ${fontStack}; font-size: 12px; line-height: 18px; font-weight: 700; color: ${BRAND_COLORS.inkSecondary}; text-align: center;">
          ${isAr ? 'مراحل تتبع الطلب' : 'Order Delivery Progress'}
        </td>
      </tr>
      <tr>
        <td style="padding: 4px 6px 12px 6px;">
          <table role="presentation" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; table-layout: fixed; border-collapse: collapse;">
            <tr>
              ${cells}
            </tr>
          </table>
        </td>
      </tr>
    </table>`,
    8
  );
}

function renderProductCardsAndSummary(
  data: EmailTemplateData,
  locale: LocaleCode
): string {
  const { isAr, align, oppositeAlign, dir, fontStack } = resolveLocaleStrings(locale);
  const currency = data.currency || 'SAR';
  const items = Array.isArray(data.items) ? data.items : [];

  const cardsHtml =
    items.length > 0
      ? items
          .map((item) => {
            const safeThumb = item.imageUrl && /^https?:\/\//i.test(item.imageUrl) ? sanitizeHref(item.imageUrl, '') : '';
            const padSide = isAr ? 'padding-left: 12px;' : 'padding-right: 12px;';
            return `
            <table role="presentation" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; border-collapse: collapse; border-bottom: 1px solid ${BRAND_COLORS.borderSubtle};">
              <tr>
                ${
                  safeThumb
                    ? `<td width="64" valign="top" style="width: 64px; padding: 12px 0; ${padSide}">
                        <img src="${safeThumb}" width="52" height="52" border="0" alt="${escapeHtml(item.name)}" style="display: block; width: 52px; height: 52px; border: 1px solid ${BRAND_COLORS.borderSubtle}; border-radius: 8px; font-size: 11px; color: ${BRAND_COLORS.inkMuted};" />
                      </td>`
                    : ''
                }
                <td align="${align}" valign="top" style="padding: 12px 0; font-family: ${fontStack};">
                  <div class="dm-text" style="font-size: 14px; line-height: 20px; mso-line-height-rule: exactly; font-weight: 700; color: ${BRAND_COLORS.inkPrimary}; word-break: break-word; overflow-wrap: anywhere;">
                    ${escapeHtml(item.name)}
                  </div>
                  ${item.storeName ? `<div style="font-size: 12px; line-height: 17px; color: ${BRAND_COLORS.orangeDark}; font-weight: 600; padding-top: 2px;">${isAr ? 'المتجر البائع:' : 'Store:'} ${escapeHtml(item.storeName)}</div>` : ''}
                  ${item.variant ? `<div class="dm-muted" style="font-size: 12px; line-height: 17px; color: ${BRAND_COLORS.inkMuted}; padding-top: 2px;">${escapeHtml(item.variant)}</div>` : ''}
                  <div class="dm-muted" style="font-size: 12px; line-height: 18px; color: ${BRAND_COLORS.inkMuted}; padding-top: 4px;">
                    ${isAr ? 'الكمية:' : 'Qty:'} <strong>${escapeHtml(item.quantity)}</strong> &times; ${wrapLtrToken(formatMoney(item.price, currency, locale))}
                  </div>
                </td>
                <td class="dm-text" align="${oppositeAlign}" valign="top" style="padding: 12px 0; padding-${isAr ? 'right' : 'left'}: 8px; white-space: nowrap; font-family: ${fontStack}; font-size: 14px; line-height: 20px; font-weight: 700; color: ${BRAND_COLORS.inkPrimary};">
                  ${wrapLtrToken(formatMoney(item.total, currency, locale))}
                </td>
              </tr>
            </table>`;
          })
          .join('')
      : `<div class="dm-muted" style="padding: 10px 0; font-family: ${fontStack}; font-size: 13px; color: ${BRAND_COLORS.inkMuted};">${isAr ? 'تفاصيل منتجات الطلب مرفقة في حسابك.' : 'Order item breakdown is available inside your account.'}</div>`;

  const totalsRows: string[] = [];
  if (data.subtotal !== undefined) {
    totalsRows.push(`
      <tr>
        <td class="dm-muted" align="${align}" style="padding: 4px 0; font-family: ${fontStack}; font-size: 13px; color: ${BRAND_COLORS.inkMuted};">${isAr ? 'المجموع الفرعي' : 'Subtotal'}</td>
        <td class="dm-text" align="${oppositeAlign}" style="padding: 4px 0; font-family: ${fontStack}; font-size: 13px; color: ${BRAND_COLORS.inkPrimary};">${wrapLtrToken(formatMoney(data.subtotal, currency, locale))}</td>
      </tr>`);
  }
  if (data.deliveryFee !== undefined) {
    totalsRows.push(`
      <tr>
        <td class="dm-muted" align="${align}" style="padding: 4px 0; font-family: ${fontStack}; font-size: 13px; color: ${BRAND_COLORS.inkMuted};">${isAr ? 'رسوم التوصيل' : 'Shipping Fee'}</td>
        <td class="dm-text" align="${oppositeAlign}" style="padding: 4px 0; font-family: ${fontStack}; font-size: 13px; color: ${BRAND_COLORS.inkPrimary};">${data.deliveryFee === 0 ? (isAr ? 'مجاني' : 'FREE') : wrapLtrToken(formatMoney(data.deliveryFee, currency, locale))}</td>
      </tr>`);
  }
  if (data.discount && data.discount > 0) {
    totalsRows.push(`
      <tr>
        <td align="${align}" style="padding: 4px 0; font-family: ${fontStack}; font-size: 13px; color: ${BRAND_COLORS.tealSecondary};">${isAr ? 'الخصم / القسيمة' : 'Voucher Discount'}</td>
        <td align="${oppositeAlign}" style="padding: 4px 0; font-family: ${fontStack}; font-size: 13px; font-weight: 700; color: ${BRAND_COLORS.tealSecondary};">-${wrapLtrToken(formatMoney(data.discount, currency, locale))}</td>
      </tr>`);
  }

  return wrapTableSpacer(
    `<table role="presentation" class="dm-card" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.cardBg}" style="width: 100%; background-color: ${BRAND_COLORS.cardBg}; border: 1px solid ${BRAND_COLORS.borderSubtle}; border-radius: 12px; border-collapse: separate;">
      <tr>
        <td class="dm-orange-box" bgcolor="${BRAND_COLORS.orangeSurface}" align="${align}" style="background-color: ${BRAND_COLORS.orangeSurface}; padding: 10px 16px; border-bottom: 1px solid ${BRAND_COLORS.orangeBorder}; font-family: ${fontStack}; font-size: 13px; line-height: 18px; font-weight: 700; color: ${BRAND_COLORS.orangeDark}; border-radius: 11px 11px 0 0;">
          ${isAr ? 'ملخص المنتجات والفاتورة' : 'Order Items & Summary'}
        </td>
      </tr>
      <tr>
        <td style="padding: 6px 16px 14px 16px;">
          ${cardsHtml}
          <table role="presentation" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; margin-top: 10px; border-collapse: collapse;">
            ${totalsRows.join('')}
            <tr>
              <td class="dm-text" align="${align}" style="padding: 12px 0 2px 0; border-top: 2px solid ${BRAND_COLORS.borderSubtle}; font-family: ${fontStack}; font-size: 15px; font-weight: 700; color: ${BRAND_COLORS.inkPrimary};">
                ${isAr ? 'الإجمالي النهائي' : 'Grand Total'}
              </td>
              <td align="${oppositeAlign}" style="padding: 12px 0 2px 0; border-top: 2px solid ${BRAND_COLORS.borderSubtle}; font-family: ${fontStack}; font-size: 18px; font-weight: 800; color: ${BRAND_COLORS.orangePrimary};">
                ${wrapLtrToken(formatMoney(data.totalAmount, currency, locale))}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`,
    8
  );
}

/**
 * Renders an OTP / Voucher highlight box safe on narrow 320px-360px Android/Samsung/iPhone viewports.
 * Includes optional Copy button for verification & password reset codes.
 */
function renderCodeBox(
  code: string,
  subtitle: string | undefined,
  fontColor: string,
  options?: { includeCopyButton?: boolean; locale?: LocaleCode }
): string {
  const locale = options?.locale || 'ar';
  const { isAr, fontStack } = resolveLocaleStrings(locale);
  const safeCode = escapeHtml(code);
  const copyLabel = isAr ? 'نسخ الرمز' : 'Copy Code';
  const copiedLabel = isAr ? '✓ تم النسخ' : '✓ Copied';
  const copyHint = isAr ? 'اضغط على الرمز أو زر النسخ لنسخه فوراً' : 'Tap the code or button below to copy';

  const copyButtonHtml = options?.includeCopyButton
    ? `
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin: 12px auto 0 auto; border-collapse: collapse;">
        <tr>
          <td align="center" bgcolor="${BRAND_COLORS.orangePrimary}" style="background-color: ${BRAND_COLORS.orangePrimary}; border-radius: 8px;">
            <button type="button" onclick="if(navigator.clipboard){navigator.clipboard.writeText('${safeCode}');this.innerText='${copiedLabel}';}" style="display: inline-block; background-color: ${BRAND_COLORS.orangePrimary}; color: #FFFFFF; border: 1px solid ${BRAND_COLORS.orangePrimary}; border-radius: 8px; padding: 8px 20px; font-family: ${fontStack}; font-size: 13px; line-height: 18px; font-weight: 700; cursor: pointer; margin: 0;">
              &#128203; ${copyLabel}
            </button>
          </td>
        </tr>
      </table>
      <div class="dm-muted" style="font-family: ${fontStack}; font-size: 11px; line-height: 16px; color: ${BRAND_COLORS.inkMuted}; padding-top: 6px;">
        ${escapeHtml(copyHint)}
      </div>`
    : '';

  return wrapTableSpacer(
    `<table role="presentation" class="dm-orange-box" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.orangeSurface}" style="width: 100%; background-color: ${BRAND_COLORS.orangeSurface}; border: 2px dashed ${BRAND_COLORS.orangePrimary}; border-radius: 12px; border-collapse: separate;">
      <tr>
        <td align="center" style="padding: 18px 12px;">
          ${subtitle ? `<div style="font-family: ${fontStack}; font-size: 12px; line-height: 17px; color: ${BRAND_COLORS.orangeDark}; font-weight: 700; padding-bottom: 6px;">${escapeHtml(subtitle)}</div>` : ''}
          <div dir="ltr" class="code-text" style="direction: ltr; unicode-bidi: isolate; font-family: 'Courier New', Courier, monospace; font-size: 28px; line-height: 36px; mso-line-height-rule: exactly; font-weight: 800; letter-spacing: 5px; color: ${fontColor}; word-break: break-all; user-select: all; -webkit-user-select: all; -moz-user-select: all; -ms-user-select: all; cursor: pointer;">
            ${safeCode}
          </div>
          ${copyButtonHtml}
        </td>
      </tr>
    </table>`,
    8
  );
}

/**
 * Bulletproof cross-client email shell supporting Gmail, Outlook (Desktop VML + Web + Mobile),
 * Apple Mail, Samsung Email, Android/iOS mail clients, Dark Mode, and Arabic RTL / English LTR.
 */
function wrapEmailLayout(options: {
  locale: LocaleCode;
  title: string;
  preheader?: string;
  badge?: string;
  badgeBg?: string;
  badgeFg?: string;
  headerAccentColor?: string;
  brandLogoUrl?: string;
  allowInlineCidLogo?: boolean;
  contentHtml: string;
  footerNote?: string;
}): string {
  const s = resolveLocaleStrings(options.locale);
  const badgeBg = options.badgeBg || BRAND_COLORS.orangeSurface;
  const badgeFg = options.badgeFg || BRAND_COLORS.orangeDark;
  const headerAccent = options.headerAccentColor || '#FF8A33';
  const headerBg = options.headerAccentColor || '#FF5A00';
  const logoSrc = sanitizeLogoSrc(options.brandLogoUrl, options.allowInlineCidLogo === true);
  const safePreheader = options.preheader ? escapeHtml(options.preheader) : escapeHtml(options.title);
  // Preheader whitespace padding prevents iOS Mail, Apple Mail, Gmail, and Samsung Email
  // from pulling visible header text into the inbox preview snippet.
  const preheaderSpacer = '&#847;&zwnj;&nbsp;'.repeat(30);

  return `<!DOCTYPE html>
<html lang="${options.locale}" dir="${s.dir}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${escapeHtml(options.title)}</title>
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:AllowPNG/>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <style type="text/css">
    body, table, td, th, div, p, span, h1, h2, h3, a { font-family: ${s.msoFontStack} !important; }
    .code-text { font-family: 'Courier New', Courier, monospace !important; }
    table { border-collapse: collapse !important; mso-table-lspace: 0pt !important; mso-table-rspace: 0pt !important; }
  </style>
  <![endif]-->
  <style type="text/css">
    :root {
      color-scheme: light dark;
      supported-color-schemes: light dark;
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      height: 100% !important;
      width: 100% !important;
      -webkit-text-size-adjust: 100% !important;
      -ms-text-size-adjust: 100% !important;
    }
    table, td {
      mso-table-lspace: 0pt !important;
      mso-table-rspace: 0pt !important;
      border-collapse: collapse;
    }
    img {
      -ms-interpolation-mode: bicubic;
      border: 0;
      height: auto;
      line-height: 100%;
      outline: none;
      text-decoration: none;
    }
    /* Prevent iOS Apple Mail, Samsung Email, and Gmail from auto-recoloring dates, numbers, and addresses */
    a[x-apple-data-detectors],
    #MessageViewBody a,
    u + #body a {
      color: inherit !important;
      text-decoration: none !important;
      font-size: inherit !important;
      font-family: inherit !important;
      font-weight: inherit !important;
      line-height: inherit !important;
    }
    div[style*="margin: 16px 0"] { margin: 0 !important; }
    @media only screen and (max-width: 620px) {
      .email-outer-pad { padding: 8px 4px !important; }
      .email-shell { width: 100% !important; max-width: 100% !important; }
      .email-card { border-radius: 10px !important; }
      .email-pad { padding: 20px 14px !important; }
      .header-pad { padding: 26px 16px 22px 16px !important; }
      .email-logo { width: 138px !important; height: auto !important; }
      .header-tagline { font-size: 12px !important; line-height: 18px !important; }
      .code-text { font-size: 22px !important; line-height: 30px !important; letter-spacing: 3px !important; }
      .timeline-label { font-size: 10px !important; line-height: 13px !important; }
    }
    @media (prefers-color-scheme: dark) {
      body, .dm-canvas { background-color: #0F172A !important; }
      .dm-card { background-color: #1E293B !important; border-color: #334155 !important; }
      .dm-muted-box { background-color: #0F172A !important; border-color: #334155 !important; }
      .dm-orange-box { background-color: #2A1B12 !important; border-color: #9A3412 !important; }
      .dm-teal-box { background-color: #0F2926 !important; border-color: #115E59 !important; }
      .dm-danger-box { background-color: #2B1215 !important; border-color: #991B1B !important; }
      .dm-footer { background-color: #0F172A !important; border-color: #334155 !important; }
      .dm-text { color: #F1F5F9 !important; }
      .dm-muted { color: #94A3B8 !important; }
    }
    /* Outlook Android / iOS / Web Dark Mode hooks */
    [data-ogsc] .dm-canvas { background-color: #0F172A !important; }
    [data-ogsc] .dm-card { background-color: #1E293B !important; border-color: #334155 !important; }
    [data-ogsc] .dm-muted-box { background-color: #0F172A !important; border-color: #334155 !important; }
    [data-ogsc] .dm-orange-box { background-color: #2A1B12 !important; border-color: #9A3412 !important; }
    [data-ogsc] .dm-teal-box { background-color: #0F2926 !important; border-color: #115E59 !important; }
    [data-ogsc] .dm-danger-box { background-color: #2B1215 !important; border-color: #991B1B !important; }
    [data-ogsc] .dm-footer { background-color: #0F172A !important; border-color: #334155 !important; }
    [data-ogsc] .dm-text { color: #F1F5F9 !important; }
    [data-ogsc] .dm-muted { color: #94A3B8 !important; }
  </style>
</head>
<body id="body" class="dm-canvas" bgcolor="${BRAND_COLORS.canvasBg}" style="margin: 0; padding: 0; width: 100%; background-color: ${BRAND_COLORS.canvasBg}; font-family: ${s.fontStack}; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%;">
  <div style="display: none; font-size: 1px; color: ${BRAND_COLORS.canvasBg}; line-height: 1px; max-height: 0px; max-width: 0px; opacity: 0; overflow: hidden; mso-hide: all;">
    ${safePreheader}${preheaderSpacer}
  </div>
  <table role="presentation" class="dm-canvas" dir="${s.dir}" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.canvasBg}" style="width: 100%; background-color: ${BRAND_COLORS.canvasBg}; border-collapse: collapse;">
    <tr>
      <td class="email-outer-pad" align="center" valign="top" style="padding: 18px 10px;">
        <!--[if mso]>
        <table role="presentation" dir="${s.dir}" width="600" cellpadding="0" cellspacing="0" border="0" align="center" style="width:600px;">
        <tr><td style="width:600px;">
        <![endif]-->
        <table role="presentation" class="email-shell email-card dm-card" dir="${s.dir}" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.cardBg}" style="width: 100%; max-width: 600px; background-color: ${BRAND_COLORS.cardBg}; border: 1px solid ${BRAND_COLORS.borderSubtle}; border-radius: 16px; border-collapse: separate; overflow: hidden; box-shadow: 0 8px 28px rgba(15, 23, 42, 0.08);">
          <!-- Modern Brand Header: Official SOUQNAA Transparent Logo on Signature Orange Gradient -->
          <tr>
            <td class="header-pad" align="center" bgcolor="${headerBg}" style="background-color: ${headerBg}; background-image: linear-gradient(135deg, #FF4500 0%, #FF6200 52%, #FF821C 100%); padding: 30px 24px 24px 24px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" align="center" style="width: 100%; border-collapse: collapse;">
                <tr>
                  <td align="center" style="padding: 0 0 12px 0;">
                    <img class="email-logo" src="${logoSrc}" alt="${escapeHtml(s.brandAr)} | ${escapeHtml(s.brandEn)}" width="156" height="144" border="0" style="display: block; margin: 0 auto; width: 156px; max-width: 100%; height: auto; border: 0; outline: none; text-decoration: none; -ms-interpolation-mode: bicubic; font-family: ${s.fontStack}; font-size: 18px; line-height: 24px; font-weight: 800; color: #FFFFFF; text-align: center;" />
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding: 0 0 10px 0;">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin: 0 auto; border-collapse: collapse;">
                      <tr>
                        <td width="44" height="2" bgcolor="#FFD0B0" style="width: 44px; height: 2px; font-size: 1px; line-height: 1px; background-color: #FFD0B0; border-radius: 2px;">&nbsp;</td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td class="header-tagline" align="center" style="font-family: ${s.fontStack}; color: #FFF8F3; font-size: 13px; line-height: 20px; mso-line-height-rule: exactly; font-weight: 600; letter-spacing: ${s.isAr ? '0px' : '0.2px'}; padding: 0 8px;">
                    ${escapeHtml(s.tagline)}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Subtle Accent Strip -->
          <tr>
            <td height="4" bgcolor="${headerAccent}" style="height: 4px; font-size: 1px; line-height: 1px; background-color: ${headerAccent};">&nbsp;</td>
          </tr>
          <!-- Main Body -->
          <tr>
            <td class="email-pad dm-card" align="${s.align}" dir="${s.dir}" style="padding: 28px 24px; text-align: ${s.align}; background-color: ${BRAND_COLORS.cardBg}; font-family: ${s.fontStack};">
              ${options.badge ? renderBadge(options.badge, badgeBg, badgeFg) : ''}
              <h1 class="dm-text" style="margin: 0 0 14px 0; font-family: ${s.fontStack}; font-size: 21px; font-weight: 800; line-height: 29px; mso-line-height-rule: exactly; color: ${BRAND_COLORS.inkPrimary};">
                ${escapeHtml(options.title)}
              </h1>
              ${options.contentHtml}
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td class="dm-footer" align="center" bgcolor="${BRAND_COLORS.surfaceMuted}" style="background-color: ${BRAND_COLORS.surfaceMuted}; padding: 18px 20px; border-top: 1px solid ${BRAND_COLORS.borderSubtle}; font-family: ${s.fontStack}; font-size: 12px; color: ${BRAND_COLORS.inkMuted}; line-height: 19px; mso-line-height-rule: exactly;">
              ${options.footerNote ? `<div class="dm-text" style="padding-bottom: 8px; color: ${BRAND_COLORS.inkSecondary};">${escapeHtml(options.footerNote)}</div>` : ''}
              <div class="dm-muted" style="color: ${BRAND_COLORS.inkMuted};">
                ${s.isAr ? 'سوقناا للتجارة الإلكترونية المتعددة التجار. جميع الحقوق محفوظة &copy; 2026' : 'SOUQNAA Multi-Vendor Marketplace. All rights reserved &copy; 2026'}
              </div>
              <div style="padding-top: 8px;">
                <a href="https://souqnaa.com/privacy" style="color: ${BRAND_COLORS.orangePrimary}; text-decoration: underline;">${s.isAr ? 'سياسة الخصوصية' : 'Privacy Policy'}</a>
                &nbsp;&bull;&nbsp;
                <a href="https://souqnaa.com/support" style="color: ${BRAND_COLORS.orangePrimary}; text-decoration: underline;">${s.isAr ? 'مركز الدعم' : 'Help Center'}</a>
                &nbsp;&bull;&nbsp;
                <a href="https://souqnaa.com/terms" style="color: ${BRAND_COLORS.orangePrimary}; text-decoration: underline;">${s.isAr ? 'الشروط والأحكام' : 'Terms'}</a>
              </div>
            </td>
          </tr>
        </table>
        <!--[if mso]>
        </td></tr>
        </table>
        <![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * 16 Centralized, Shopee-Inspired Localized Email Templates
 */
export const EmailTemplates: Record<
  EmailTemplateKey,
  (locale: LocaleCode, data: EmailTemplateData) => RenderedEmail
> = {
  // 1. Welcome Template
  WELCOME: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const subject = isAr ? 'أهلاً بك في منصة سوقناا!' : 'Welcome to SOUQNAA Marketplace!';
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 14px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، يسعدنا انضمامك إلى عائلة <strong>سوقناا</strong>! استكشف آلاف المنتجات المختارة، وتابع أفضل المتاجر المحلية مع شحن سريع وخيارات دفع آمنة.`
            : `Hello <strong>${escapeHtml(name)}</strong>, welcome to <strong>SOUQNAA</strong>! Discover thousands of hand-picked products, follow verified local stores, and enjoy fast delivery with secure checkout.`
        }
      </p>
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.orangePrimary,
        bgColor: BRAND_COLORS.orangeSurface,
        title: isAr ? 'مزايا حسابك الجديد جاهزة الآن' : 'Your New Marketplace Perks Are Ready',
        subtitle: isAr
          ? 'عروض الفلاش سيل اليومية، كوبونات المتاجر الحصرية، ومكافآت نقاط سوقناا على كل طلب مكتمل.'
          : 'Daily flash deals, exclusive store vouchers, and SOUQNAA rewards on every completed order.',
      })}
    `;

    const text = isAr
      ? `أهلاً بك ${name} في سوقناا!\nاستكشف أفضل العروض والمتاجر الآن.`
      : `Welcome ${name} to SOUQNAA!\nExplore top stores and flash deals.`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'أهلاً بك في عالم سوقناا للتسوق' : 'Welcome to SOUQNAA Shopping',
        preheader: subject,
        badge: isAr ? 'عضو جديد' : 'NEW MEMBER',
        contentHtml,
      }),
      text,
    };
  },

  // 1a. Daily Check-in Coins Collection Template ("تسجيل دخول ناجح! 🌟")
  DAILY_CHECKIN: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const coins = Number(data.coins ?? data.coinsAmount ?? 0);
    const streak = Number(data.streak ?? 1);
    const dayIndex = data.dayIndex !== undefined ? Number(data.dayIndex) : undefined;
    const longestStreak = data.longestStreak !== undefined ? Number(data.longestStreak) : undefined;
    const coinsBalance = data.coinsBalance !== undefined ? Number(data.coinsBalance) : undefined;
    const streakUnitAr = streak === 1 ? 'يوم' : streak >= 2 && streak <= 10 ? 'أيام' : 'يوماً';
    const streakUnitEn = streak === 1 ? 'Day' : 'Days';
    const subject = isAr
      ? `تسجيل دخول ناجح! 🌟 حصلت على ${coins} عملة سوقناا`
      : `Daily Check-in Claimed! 🌟 You Earned ${coins} SOUQNAA Coins`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 12px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، تسجيل دخول ناجح! حصلت على <strong>${escapeHtml(coins)} عملة</strong> اليوم في برنامج مكافآت <strong>سوقناا</strong>.`
            : `Hello <strong>${escapeHtml(name)}</strong>, daily check-in claimed! You earned <strong>${escapeHtml(coins)} coins</strong> today in <strong>SOUQNAA Rewards</strong>.`
        }
      </p>
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.goldAccent,
        bgColor: BRAND_COLORS.goldSurface,
        title: isAr ? `تمت إضافة +${coins} عملة إلى رصيدك` : `+${coins} Coins Added to Your Balance`,
        subtitle: isAr
          ? `واصل سلسلة تسجيل الدخول اليومي (${streak} ${streakUnitAr}) لجمع عملات ومكافآت أكبر!`
          : `Keep your daily check-in streak going (${streak} ${streakUnitEn}) to collect even bigger rewards!`,
      })}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'العملات المكتسبة اليوم' : 'Coins Collected Today', value: `+${coins} ${isAr ? 'عملة' : 'Coins'}`, highlight: true },
          { label: isAr ? 'سلسلة تسجيل الدخول' : 'Current Streak', value: `${streak} ${isAr ? streakUnitAr : streakUnitEn}`, highlight: true },
          ...(dayIndex !== undefined ? [{ label: isAr ? 'اليوم في الجدول' : 'Check-in Schedule Day', value: isAr ? `اليوم ${dayIndex} من 7` : `Day ${dayIndex} of 7` }] : []),
          ...(longestStreak !== undefined ? [{ label: isAr ? 'أطول سلسلة مسجلة' : 'Longest Streak', value: `${longestStreak} ${isAr ? (longestStreak <= 10 ? 'أيام' : 'يوماً') : 'Days'}` }] : []),
          ...(coinsBalance !== undefined ? [{ label: isAr ? 'إجمالي رصيد العملات' : 'Total Coins Balance', value: `${coinsBalance} ${isAr ? 'عملة' : 'Coins'}` }] : []),
        ],
        locale,
        BRAND_COLORS.orangePrimary
      )}
    `;

    const text = isAr
      ? `تسجيل دخول ناجح! 🌟\nحصلت على ${coins} عملة اليوم! واصل سلسلة تسجيل الدخول (${streak} ${streakUnitAr}).${coinsBalance !== undefined ? `\nرصيدك الحالي: ${coinsBalance} عملة` : ''}`
      : `Daily Check-in Claimed! 🌟\nYou claimed ${coins} coins today! Current streak: ${streak} ${streakUnitEn}.${coinsBalance !== undefined ? `\nCurrent balance: ${coinsBalance} coins` : ''}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'تسجيل دخول ناجح! 🌟' : 'Daily Check-in Claimed! 🌟',
        preheader: subject,
        badge: isAr ? 'جمع العملات اليومي' : 'DAILY COINS CHECK-IN',
        badgeBg: BRAND_COLORS.goldSurface,
        badgeFg: BRAND_COLORS.orangeDark,
        contentHtml,
      }),
      text,
    };
  },

  // 1b. Coins & Rewards Activity Template (Earned, Missions, Referrals, Redeemed, Expiring)
  COINS_REWARD: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const coins = Number(data.coins ?? data.coinsAmount ?? 0);
    const title = data.rewardTitle || data.title || (isAr ? 'تحديث عملات سوقناا 🪙' : 'SOUQNAA Coins Update 🪙');
    const message =
      data.rewardMessage ||
      data.body ||
      (isAr
        ? `تم تحديث رصيد عملاتك في برنامج مكافآت سوقناا بمقدار ${coins} عملة.`
        : `Your SOUQNAA Rewards coin balance has been updated by ${coins} coins.`);
    const currency = data.currency || (isAr ? 'ر.ي' : 'YER');
    const subject = `${title} — ${isAr ? 'سوقناا' : 'SOUQNAA'}`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 12px 0;">
        ${isAr ? `مرحباً <strong>${escapeHtml(name)}</strong>،` : `Hello <strong>${escapeHtml(name)}</strong>,`}
      </p>
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.goldAccent,
        bgColor: BRAND_COLORS.goldSurface,
        title,
        subtitle: message,
      })}
      ${renderKeyValueTable(
        [
          ...(coins > 0 ? [{ label: isAr ? 'عدد العملات' : 'Coins Amount', value: `${coins} ${isAr ? 'عملة' : 'Coins'}`, highlight: true }] : []),
          ...(data.missionTitle ? [{ label: isAr ? 'المهمة' : 'Mission', value: data.missionTitle }] : []),
          ...(data.orderNumber ? [{ label: isAr ? 'رقم الطلب' : 'Order Number', value: `#${data.orderNumber}` }] : []),
          ...(data.discountAmount !== undefined ? [{ label: isAr ? 'قيمة الخصم' : 'Discount Applied', value: formatMoney(data.discountAmount, currency, locale) }] : []),
          ...(data.expiryDays !== undefined ? [{ label: isAr ? 'المدة المتبقية' : 'Days Remaining', value: `${data.expiryDays} ${isAr ? 'أيام' : 'Days'}` }] : []),
          ...(data.coinsBalance !== undefined ? [{ label: isAr ? 'رصيد العملات الحالي' : 'Current Coins Balance', value: `${data.coinsBalance} ${isAr ? 'عملة' : 'Coins'}` }] : []),
        ],
        locale,
        BRAND_COLORS.orangePrimary
      )}
    `;

    const text = `${title}\n${message}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title,
        preheader: message,
        badge: isAr ? 'عملات ومكافآت سوقناا' : 'SOUQNAA COINS',
        badgeBg: BRAND_COLORS.goldSurface,
        badgeFg: BRAND_COLORS.orangeDark,
        contentHtml,
      }),
      text,
    };
  },

  // 1c. Login Success Template
  LOGIN_SUCCESS: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const subject = isAr ? 'تسجيل دخول ناجح! 🌟 — سوقناا' : 'Successful Login! 🌟 — SOUQNAA';
    const loginTime = data.timestamp || new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 12px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، تم تسجيل الدخول إلى حسابك في <strong>سوقناا</strong> بنجاح!`
            : `Hello <strong>${escapeHtml(name)}</strong>, you have successfully signed in to your <strong>SOUQNAA</strong> account!`
        }
      </p>
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.tealSecondary,
        bgColor: BRAND_COLORS.tealSurface,
        darkClass: 'dm-teal-box',
        title: isAr ? 'تسجيل دخول ناجح! 🌟' : 'Successful Login! 🌟',
        subtitle: isAr
          ? 'تم التحقق من الجلسة وتأمين دخولك بنجاح. نتمنى لك تجربة تسوق رائعة!'
          : 'Your sign-in session was verified and secured. Enjoy shopping on SOUQNAA!',
      })}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'الحساب' : 'Account', value: data.email || '' },
          ...(data.storeName ? [{ label: isAr ? 'المتجر' : 'Store', value: data.storeName }] : []),
          { label: isAr ? 'طريقة الدخول' : 'Login Method', value: data.loginMethod || (isAr ? 'البريد الإلكتروني وكلمة المرور' : 'Email & Password') },
          { label: isAr ? 'تاريخ ووقت الدخول' : 'Login Time', value: loginTime },
          { label: isAr ? 'الجهاز / المتصفح' : 'Device / Browser', value: data.deviceInfo || '' },
          { label: isAr ? 'عنوان IP' : 'IP Address', value: data.ipAddress || '', monospace: true },
          { label: isAr ? 'الموقع' : 'Location', value: data.location || '' },
        ],
        locale,
        BRAND_COLORS.tealSecondary
      )}
      <p class="dm-muted" style="font-family: ${fontStack}; font-size: 12px; color: ${BRAND_COLORS.inkMuted}; line-height: 19px; mso-line-height-rule: exactly; margin: 10px 0 0 0;">
        ${
          isAr
            ? 'إذا لم تكن أنت من قام بتسجيل الدخول، يرجى تغيير كلمة المرور فوراً ومراجعة إعدادات أمان حسابك.'
            : 'If you did not perform this login, please change your password immediately and review your account security.'
        }
      </p>
    `;

    const text = isAr
      ? `تسجيل دخول ناجح! 🌟\nمرحباً ${name}، تم تسجيل الدخول إلى حسابك في سوقناا بنجاح.\nالوقت: ${loginTime}${data.deviceInfo ? `\nالجهاز: ${data.deviceInfo}` : ''}${data.ipAddress ? `\nIP: ${data.ipAddress}` : ''}`
      : `Successful Login! 🌟\nHello ${name}, you signed in to your SOUQNAA account.\nTime: ${loginTime}${data.deviceInfo ? `\nDevice: ${data.deviceInfo}` : ''}${data.ipAddress ? `\nIP: ${data.ipAddress}` : ''}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'تسجيل دخول ناجح! 🌟' : 'Successful Login! 🌟',
        preheader: subject,
        badge: isAr ? 'تم تسجيل الدخول' : 'LOGIN SUCCESS',
        badgeBg: BRAND_COLORS.tealSurface,
        badgeFg: BRAND_COLORS.tealSecondary,
        contentHtml,
      }),
      text,
    };
  },

  // 1c. Membership Level & Tier Upgrade Template
  MEMBERSHIP_LEVEL: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const tierDisplay =
      (isAr ? data.tierNameAr : data.tierNameEn) ||
      data.tierName ||
      data.tierCode ||
      (isAr ? 'عضوية مميزة' : 'Premium Tier');
    const previousTier = data.previousTierName || '';
    const benefits = Array.isArray(data.benefits) ? data.benefits.filter((b) => String(b || '').trim()) : [];
    const multiplierText =
      data.coinsMultiplier !== undefined && data.coinsMultiplier !== ''
        ? `${data.coinsMultiplier}x`
        : '';
    const subject = isAr
      ? `تهانينا! مستوى عضويتك الآن: ${tierDisplay} 🌟 — سوقناا`
      : `Congratulations! Your Membership Level Is Now ${tierDisplay} 🌟 — SOUQNAA`;
    const { align, dir, fontStack } = resolveLocaleStrings(locale);

    const benefitsHtml =
      benefits.length > 0
        ? wrapTableSpacer(
            `<table role="presentation" class="dm-card" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.cardBg}" style="width: 100%; background-color: ${BRAND_COLORS.cardBg}; border: 1px solid ${BRAND_COLORS.orangeBorder}; border-radius: 12px; border-collapse: separate;">
              <tr>
                <td class="dm-orange-box" bgcolor="${BRAND_COLORS.orangeSurface}" align="${align}" style="background-color: ${BRAND_COLORS.orangeSurface}; padding: 10px 16px; border-bottom: 1px solid ${BRAND_COLORS.orangeBorder}; font-family: ${fontStack}; font-size: 13px; line-height: 18px; font-weight: 700; color: ${BRAND_COLORS.orangeDark}; border-radius: 11px 11px 0 0;">
                  ${isAr ? 'مزايا مستوى عضويتك الحصرية' : 'Your Exclusive Membership Perks'}
                </td>
              </tr>
              <tr>
                <td align="${align}" style="padding: 12px 16px; font-family: ${fontStack}; font-size: 13px; line-height: 22px; color: ${BRAND_COLORS.inkPrimary};">
                  ${benefits
                    .map(
                      (perk) =>
                        `<div class="dm-text" style="padding: 3px 0; color: ${BRAND_COLORS.inkPrimary};">&#10003;&nbsp; ${escapeHtml(perk)}</div>`
                    )
                    .join('')}
                </td>
              </tr>
            </table>`,
            8
          )
        : '';

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 12px 0;">
        ${
          isAr
            ? `تهانينا <strong>${escapeHtml(name)}</strong>! يسعدنا إعلامك بتحديث مستوى عضويتك في برنامج ولاء <strong>سوقناا</strong> إلى فئة <strong>${escapeHtml(tierDisplay)}</strong>.`
            : `Congratulations <strong>${escapeHtml(name)}</strong>! Your <strong>SOUQNAA</strong> loyalty membership level is now <strong>${escapeHtml(tierDisplay)}</strong>.`
        }
      </p>
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.goldAccent,
        bgColor: BRAND_COLORS.goldSurface,
        title: isAr ? `مستوى العضوية الحالي: ${tierDisplay}` : `Current Membership Tier: ${tierDisplay}`,
        subtitle:
          data.promotionDescription ||
          (isAr
            ? 'تم تفعيل جميع المزايا والمكافآت المخصصة لهذه الفئة في حسابك تلقائياً.'
            : 'All exclusive perks and rewards for this tier are now active on your account.'),
      })}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'فئة العضوية' : 'Membership Tier', value: tierDisplay, highlight: true },
          ...(previousTier ? [{ label: isAr ? 'الفئة السابقة' : 'Previous Tier', value: previousTier }] : []),
          ...(data.tierLevel !== undefined ? [{ label: isAr ? 'المستوى' : 'Tier Level', value: String(data.tierLevel) }] : []),
          ...(multiplierText ? [{ label: isAr ? 'مضاعف نقاط سوقناا' : 'Coins Multiplier', value: multiplierText, highlight: true }] : []),
          ...(data.membershipStatus ? [{ label: isAr ? 'الحالة' : 'Status', value: data.membershipStatus }] : []),
          ...(data.validUntil ? [{ label: isAr ? 'سارية حتى' : 'Valid Until', value: data.validUntil }] : []),
        ],
        locale,
        BRAND_COLORS.orangePrimary
      )}
      ${benefitsHtml}
    `;

    const text = isAr
      ? `تهانينا ${name}! تم تحديث مستوى عضويتك في سوقناا إلى: ${tierDisplay}.${benefits.length ? `\nالمزايا:\n- ${benefits.join('\n- ')}` : ''}`
      : `Congratulations ${name}! Your SOUQNAA membership level is now: ${tierDisplay}.${benefits.length ? `\nBenefits:\n- ${benefits.join('\n- ')}` : ''}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? `ترقية مستوى العضوية: ${tierDisplay}` : `Membership Level: ${tierDisplay}`,
        preheader: subject,
        badge: isAr ? 'عضوية مميزة' : 'MEMBERSHIP TIER',
        badgeBg: BRAND_COLORS.goldSurface,
        badgeFg: BRAND_COLORS.orangeDark,
        contentHtml,
      }),
      text,
    };
  },

  // 2. Email Verification / OTP
  EMAIL_VERIFICATION: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const otp = String(data.otpCode || '').trim();
    if (!otp) {
      throw new Error('EMAIL_VERIFICATION template requires a real otpCode');
    }
    const expiryMinutes =
      typeof data.expiryMinutes === 'number' && Number.isFinite(data.expiryMinutes) && data.expiryMinutes > 0
        ? Math.max(1, Math.round(data.expiryMinutes))
        : 10;
    const arExpiryLabel =
      expiryMinutes === 1
        ? 'دقيقة واحدة'
        : expiryMinutes === 2
          ? 'دقيقتين'
          : expiryMinutes <= 10
            ? `${expiryMinutes} دقائق`
            : `${expiryMinutes} دقيقة`;
    const subject = isAr ? `رمز التحقق من سوقناا: ${otp}` : `Your SOUQNAA Verification Code: ${otp}`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 12px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، لإتمام التحقق من بريدك الإلكتروني وتأمين حسابك في سوقناا، يرجى نسخ وإدخال رمز التحقق التالي:`
            : `Hello <strong>${escapeHtml(name)}</strong>, to verify your email address and secure your SOUQNAA account, please copy and enter the one-time verification code below:`
        }
      </p>
      ${renderCodeBox(otp, isAr ? 'رمز التحقق السري' : 'ONE-TIME VERIFICATION CODE', BRAND_COLORS.orangeDark, { includeCopyButton: true, locale })}
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.tealSecondary,
        bgColor: BRAND_COLORS.tealSurface,
        darkClass: 'dm-teal-box',
        title: isAr ? `صالح لمدة ${arExpiryLabel} فقط` : `Valid for ${expiryMinutes} Minutes Only`,
        subtitle: isAr
          ? 'لا تشارك هذا الرمز مع أي شخص. فريق سوقناا لن يطلب منك هذا الرمز أبداً.'
          : 'Never share this code with anyone. SOUQNAA support will never ask for your OTP.',
      })}
    `;

    const text = isAr
      ? `رمز التحقق الخاص بك في سوقناا هو: ${otp} (صالح لمدة ${arExpiryLabel}).`
      : `Your SOUQNAA verification code is: ${otp} (valid for ${expiryMinutes} minutes).`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'تأكيد البريد الإلكتروني' : 'Verify Your Email Address',
        preheader: subject,
        badge: isAr ? 'رمز تحقق آمن' : 'SECURITY OTP',
        badgeBg: BRAND_COLORS.tealSurface,
        badgeFg: BRAND_COLORS.tealSecondary,
        contentHtml,
      }),
      text,
    };
  },

  // 3. Password Reset
  PASSWORD_RESET: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const otp = data.otpCode ? String(data.otpCode).trim() : '';
    const expiryMinutes =
      typeof data.expiryMinutes === 'number' && Number.isFinite(data.expiryMinutes) && data.expiryMinutes > 0
        ? Math.max(1, Math.round(data.expiryMinutes))
        : 15;
    const arExpiryLabel =
      expiryMinutes === 1
        ? 'دقيقة واحدة'
        : expiryMinutes === 2
          ? 'دقيقتين'
          : expiryMinutes <= 10
            ? `${expiryMinutes} دقائق`
            : `${expiryMinutes} دقيقة`;
    const subject = isAr ? 'إعادة تعيين كلمة المرور — سوقناا' : 'Password Reset Request — SOUQNAA';
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 12px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، تلقينا طلباً لإعادة تعيين كلمة المرور الخاصة بحسابك في سوقناا. انسخ رمز الاستعادة أدناه للمتابعة:`
            : `Hello <strong>${escapeHtml(name)}</strong>, we received a request to reset the password for your SOUQNAA account. Copy the verification code below to continue:`
        }
      </p>
      ${otp ? renderCodeBox(otp, isAr ? `رمز استعادة كلمة المرور (صالح لمدة ${arExpiryLabel})` : `RESET CODE (VALID FOR ${expiryMinutes} MINUTES)`, BRAND_COLORS.orangeDark, { includeCopyButton: true, locale }) : ''}
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.goldAccent,
        bgColor: BRAND_COLORS.goldSurface,
        title: isAr ? 'هل لم تطلب هذا التغيير؟' : 'Did You Not Request This?',
        subtitle: isAr
          ? 'إذا لم تطلب إعادة تعيين كلمة المرور، تجاهل هذه الرسالة وسيبقى حسابك آمناً.'
          : 'If you did not request a password reset, you can safely ignore this message.',
      })}
    `;

    const text = isAr
      ? `طلب إعادة تعيين كلمة المرور في سوقناا.\n${otp ? `الرمز: ${otp} (صالح لمدة ${arExpiryLabel})` : ''}`
      : `SOUQNAA Password Reset Request.\n${otp ? `Code: ${otp} (valid for ${expiryMinutes} minutes)` : ''}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'استعادة كلمة المرور' : 'Reset Your Password',
        preheader: subject,
        badge: isAr ? 'أمان الحساب' : 'ACCOUNT RECOVERY',
        contentHtml,
      }),
      text,
    };
  },

  // 4. Order Confirmation
  ORDER_CONFIRMATION: (locale, data) => {
    const isAr = locale === 'ar';
    const orderNumber = data.orderNumber || data.orderId || 'SQ-9001';
    const name = resolveCustomerNameFromData(data, locale);
    const storeName = resolveStoreNameFromData(data);
    const subject = isAr ? `تم استلام طلبك #${orderNumber} في سوقناا!` : `Order #${orderNumber} Confirmed — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `شكراً لتسوقك معنا <strong>${escapeHtml(name)}</strong>! تم تأكيد استلام طلبك رقم <strong>${wrapLtrToken(`#${orderNumber}`)}</strong> وجاري تجهيزه للشحن.`
            : `Thank you for shopping with us, <strong>${escapeHtml(name)}</strong>! Your order <strong>#${escapeHtml(orderNumber)}</strong> is confirmed and being prepared.`
        }
      </p>
      ${renderDeliveryTimeline(data.deliveryStep || 2, locale)}
      ${renderSellerStrip(storeName, locale)}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'رقم الطلب' : 'Order Number', value: `#${orderNumber}`, highlight: true },
          { label: isAr ? 'اسم العميل' : 'Customer Name', value: name },
          ...(storeName ? [{ label: isAr ? 'المتجر البائع' : 'Seller Store', value: storeName }] : []),
          { label: isAr ? 'وسيلة الدفع' : 'Payment Method', value: data.paymentMethod || (isAr ? 'الدفع عند الاستلام (COD)' : 'Cash on Delivery (COD)') },
          { label: isAr ? 'عنوان التوصيل' : 'Shipping Address', value: data.shippingAddress || '' },
          { label: isAr ? 'التسليم المتوقع' : 'Estimated Delivery', value: data.estimatedDelivery || '' },
        ],
        locale
      )}
      ${renderProductCardsAndSummary(data, locale)}
    `;

    const text = isAr
      ? `تم تأكيد طلبك #${orderNumber} في سوقناا.${storeName ? `\nالمتجر البائع: ${storeName}` : ''}\nالمجموع: ${data.totalAmount ?? 0} ${data.currency || 'SAR'}`
      : `Your SOUQNAA order #${orderNumber} is confirmed.${storeName ? `\nStore: ${storeName}` : ''}\nTotal: ${data.totalAmount ?? 0} ${data.currency || 'SAR'}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? `تأكيد الطلب #${orderNumber}` : `Order #${orderNumber} Confirmed`,
        preheader: subject,
        badge: isAr ? 'تم تأكيد الطلب' : 'ORDER CONFIRMED',
        contentHtml,
      }),
      text,
    };
  },

  // 5. Payment Receipt (Online + COD + Wallet)
  PAYMENT_RECEIPT: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const currency = data.currency || 'SAR';
    const txId = data.transactionId || 'TXN-884120';
    const orderNum = data.orderNumber || 'SQ-9001';
    const storeName = resolveStoreNameFromData(data);
    const subject = isAr ? `إيصال دفع مؤكد للطلب #${orderNum} — سوقناا` : `Payment Receipt for Order #${orderNum} — SOUQNAA`;
    const isCod = /cod|cash/i.test(String(data.paymentMethod || ''));
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، تم ${isCod ? 'تسجيل تحصيل مبلغ الدفع عند الاستلام' : 'اعتماد عملية الدفع الإلكتروني'} للطلب <strong>${wrapLtrToken(`#${orderNum}`)}</strong> بنجاح.`
            : `Hello <strong>${escapeHtml(name)}</strong>, your ${isCod ? 'Cash on Delivery (COD) collection' : 'payment transaction'} for order <strong>#${escapeHtml(orderNum)}</strong> has been recorded.`
        }
      </p>
      ${renderSellerStrip(storeName, locale)}
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.tealSecondary,
        bgColor: BRAND_COLORS.tealSurface,
        darkClass: 'dm-teal-box',
        title: isAr ? 'حالة الدفع: مدفوع ومؤكد' : 'Payment Status: Confirmed',
        subtitle: `${isAr ? 'المبلغ المدفوع' : 'Amount Paid'}: ${formatMoney(data.totalAmount, currency, locale)}`,
      })}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'رقم المعاملة' : 'Transaction ID', value: txId, monospace: true },
          { label: isAr ? 'رقم الطلب' : 'Order Number', value: `#${orderNum}`, highlight: true },
          { label: isAr ? 'اسم العميل' : 'Customer Name', value: name },
          ...(storeName ? [{ label: isAr ? 'المتجر البائع' : 'Seller Store', value: storeName }] : []),
          { label: isAr ? 'طريقة الدفع' : 'Payment Method', value: data.paymentMethod || (isAr ? 'بطاقة بنكية' : 'Card / Wallet') },
          { label: isAr ? 'تاريخ العملية' : 'Paid At', value: data.paidAt || new Date().toISOString().slice(0, 16).replace('T', ' ') },
          ...(data.walletBalance !== undefined
            ? [{ label: isAr ? 'رصيد المحفظة الحالي' : 'Wallet Balance', value: formatMoney(data.walletBalance, currency, locale) }]
            : []),
        ],
        locale,
        BRAND_COLORS.tealSecondary
      )}
    `;

    const text = isAr
      ? `إيصال دفع سوقناا\nرقم المعاملة: ${txId}\nرقم الطلب: #${orderNum}${storeName ? `\nالمتجر البائع: ${storeName}` : ''}\nالمبلغ: ${data.totalAmount ?? 0} ${currency}`
      : `SOUQNAA Payment Receipt\nTx: ${txId}\nOrder: #${orderNum}${storeName ? `\nStore: ${storeName}` : ''}\nAmount: ${data.totalAmount ?? 0} ${currency}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'إيصال الدفع الإلكتروني' : 'Official Payment Receipt',
        preheader: subject,
        badge: isAr ? 'عملية دفع ناجحة' : 'PAYMENT VERIFIED',
        badgeBg: BRAND_COLORS.tealSurface,
        badgeFg: BRAND_COLORS.tealSecondary,
        contentHtml,
      }),
      text,
    };
  },

  // 6. Tax / Commercial Invoice
  INVOICE: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const invoiceNum = data.invoiceNumber || 'INV-2026-0041';
    const orderNum = data.orderNumber || 'SQ-9001';
    const storeName = resolveStoreNameFromData(data);
    const subject = isAr ? `الفاتورة الضريبية #${invoiceNum} — سوقناا` : `Tax Invoice #${invoiceNum} — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، مرفق ملخص الفاتورة الضريبية الرسمية رقم <strong>${wrapLtrToken(`#${invoiceNum}`)}</strong> الخاصة بالطلب <strong>${wrapLtrToken(`#${orderNum}`)}</strong>.`
            : `Hello <strong>${escapeHtml(name)}</strong>, please find below your official invoice summary <strong>#${escapeHtml(invoiceNum)}</strong> for order <strong>#${escapeHtml(orderNum)}</strong>.`
        }
      </p>
      ${renderSellerStrip(storeName, locale)}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'رقم الفاتورة' : 'Invoice Number', value: `#${invoiceNum}`, highlight: true },
          { label: isAr ? 'رقم الطلب' : 'Order Reference', value: `#${orderNum}` },
          ...(storeName ? [{ label: isAr ? 'المتجر البائع' : 'Seller Store', value: storeName }] : []),
          { label: isAr ? 'اسم العميل' : 'Billed To', value: name },
        ],
        locale
      )}
      ${renderProductCardsAndSummary(data, locale)}
    `;

    const text = isAr
      ? `الفاتورة الضريبية #${invoiceNum} — طلب #${orderNum}${storeName ? ` — المتجر البائع: ${storeName}` : ''} — الإجمالي: ${data.totalAmount ?? 0} ${data.currency || 'SAR'}`
      : `Tax Invoice #${invoiceNum} — Order #${orderNum}${storeName ? ` — Store: ${storeName}` : ''} — Total: ${data.totalAmount ?? 0} ${data.currency || 'SAR'}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? `فاتورة ضريبية #${invoiceNum}` : `Invoice #${invoiceNum}`,
        preheader: subject,
        badge: isAr ? 'فاتورة إلكترونية' : 'OFFICIAL INVOICE',
        contentHtml,
      }),
      text,
    };
  },

  // 7. Order Shipped
  ORDER_SHIPPED: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const orderNum = data.orderNumber || 'SQ-9001';
    const trackNum = data.trackingNumber || 'TRK-5582910';
    const carrier = data.carrierName || (isAr ? 'شركة سوقناا إكسبرس' : 'SOUQNAA Express');
    const storeName = resolveStoreNameFromData(data);
    const subject = isAr ? `تم شحن طلبك #${orderNum}! في الطريق إليك` : `Your Order #${orderNum} Has Shipped!`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، أخبار رائعة! شحنتك للطلب <strong>${wrapLtrToken(`#${orderNum}`)}</strong>${storeName ? ` من <strong>${escapeHtml(storeName)}</strong>` : ''} غادرت مستودع المتجر وهي الآن في طريقها إليك.`
            : `Hello <strong>${escapeHtml(name)}</strong>, great news! Your order <strong>#${escapeHtml(orderNum)}</strong>${storeName ? ` from <strong>${escapeHtml(storeName)}</strong>` : ''} has left the store and is now on its way to you.`
        }
      </p>
      ${renderDeliveryTimeline(3, locale)}
      ${renderSellerStrip(storeName, locale)}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'اسم العميل' : 'Customer Name', value: name },
          ...(storeName ? [{ label: isAr ? 'المتجر البائع' : 'Seller Store', value: storeName }] : []),
          { label: isAr ? 'شركة الشحن' : 'Shipping Carrier', value: carrier },
          { label: isAr ? 'رقم التتبع' : 'Tracking Number', value: trackNum, highlight: true, monospace: true },
          { label: isAr ? 'العنوان المستلم' : 'Destination', value: data.shippingAddress || '' },
          { label: isAr ? 'موعد الوصول المتوقع' : 'Estimated Arrival', value: data.estimatedDelivery || '' },
        ],
        locale
      )}
    `;

    const text = isAr
      ? `تم شحن طلبك #${orderNum}${storeName ? ` من ${storeName}` : ''} عبر ${carrier}.\nرقم التتبع: ${trackNum}`
      : `Order #${orderNum}${storeName ? ` from ${storeName}` : ''} shipped via ${carrier}.\nTracking: ${trackNum}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? `شحنتك في الطريق! #${orderNum}` : `Order #${orderNum} Shipped`,
        preheader: subject,
        badge: isAr ? 'جاري التوصيل' : 'IN TRANSIT',
        contentHtml,
      }),
      text,
    };
  },

  // 8. Order Delivered
  ORDER_DELIVERED: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const orderNum = data.orderNumber || 'SQ-9001';
    const storeName = resolveStoreNameFromData(data);
    const subject = isAr ? `تم توصيل طلبك #${orderNum} بنجاح — سوقناا` : `Order #${orderNum} Delivered! — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، نتمنى أن تنال مشترياتك إعجابك! تم تسليم الطلب <strong>${wrapLtrToken(`#${orderNum}`)}</strong>${storeName ? ` من <strong>${escapeHtml(storeName)}</strong>` : ''} بنجاح.`
            : `Hello <strong>${escapeHtml(name)}</strong>, we hope you love your purchase! Order <strong>#${escapeHtml(orderNum)}</strong>${storeName ? ` from <strong>${escapeHtml(storeName)}</strong>` : ''} has been delivered successfully.`
        }
      </p>
      ${renderDeliveryTimeline(4, locale)}
      ${renderSellerStrip(storeName, locale)}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'رقم الطلب' : 'Order Number', value: `#${orderNum}`, highlight: true },
          { label: isAr ? 'اسم العميل' : 'Customer Name', value: name },
          ...(storeName ? [{ label: isAr ? 'المتجر البائع' : 'Seller Store', value: storeName }] : []),
        ],
        locale,
        BRAND_COLORS.tealSecondary
      )}
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.tealSecondary,
        bgColor: BRAND_COLORS.tealSurface,
        darkClass: 'dm-teal-box',
        title: isAr ? 'قيّم تجربتك واحصل على مكافآت!' : 'Rate Your Order & Earn Rewards!',
        subtitle: isAr
          ? 'تقييمك للمنتج والمتجر يساعد مجتمع سوقناا ويمنحك نقاط ولاء إضافية.'
          : 'Your review helps other shoppers and earns extra SOUQNAA loyalty points.',
      })}
    `;

    const text = isAr
      ? `تم توصيل طلبك #${orderNum}${storeName ? ` من ${storeName}` : ''} بنجاح. نتمنى لك تجربة رائعة!`
      : `Order #${orderNum}${storeName ? ` from ${storeName}` : ''} has been delivered!`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? `تم تسليم الطلب #${orderNum}` : `Order #${orderNum} Delivered`,
        preheader: subject,
        badge: isAr ? 'تم التسليم' : 'DELIVERED',
        badgeBg: BRAND_COLORS.tealSurface,
        badgeFg: BRAND_COLORS.tealSecondary,
        contentHtml,
      }),
      text,
    };
  },

  // 9. Refund / Wallet Status Update
  REFUND_COMPLETED: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const orderNum = data.orderNumber || 'SQ-9001';
    const amount = data.refundAmount ?? data.totalAmount ?? 0;
    const currency = data.currency || 'SAR';
    const storeName = resolveStoreNameFromData(data);
    const subject = isAr ? `تحديث استرداد المبلغ للطلب #${orderNum} — سوقناا` : `Refund Completed for Order #${orderNum} — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، تمت معالجة واعتماد طلب استرداد المبلغ الخاص بالطلب <strong>${wrapLtrToken(`#${orderNum}`)}</strong> بنجاح.`
            : `Hello <strong>${escapeHtml(name)}</strong>, your refund request for order <strong>#${escapeHtml(orderNum)}</strong> has been processed and completed.`
        }
      </p>
      ${renderSellerStrip(storeName, locale)}
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.tealSecondary,
        bgColor: BRAND_COLORS.tealSurface,
        darkClass: 'dm-teal-box',
        title: isAr ? 'المبلغ المسترد المعتمد' : 'Approved Refund Amount',
        subtitle: formatMoney(amount, currency, locale),
      })}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'مرجع الاسترداد' : 'Refund Reference', value: data.refundId || `#RF-${orderNum}`, monospace: true },
          { label: isAr ? 'رقم الطلب' : 'Order Number', value: `#${orderNum}` },
          { label: isAr ? 'اسم العميل' : 'Customer Name', value: name },
          ...(storeName ? [{ label: isAr ? 'المتجر البائع' : 'Seller Store', value: storeName }] : []),
          { label: isAr ? 'الحالة' : 'Status', value: data.refundStatus || (isAr ? 'مكتمل ومضاف للرصيد' : 'Credited / Refunded'), highlight: true },
          { label: isAr ? 'السبب' : 'Reason', value: data.refundReason || (isAr ? 'بناءً على طلب الاسترجاع' : 'Per return/cancellation resolution') },
        ],
        locale,
        BRAND_COLORS.tealSecondary
      )}
    `;

    const text = isAr
      ? `تم اعتماد استرداد مبلغ ${amount} ${currency} للطلب #${orderNum}${storeName ? ` (${storeName})` : ''}.`
      : `Refund of ${amount} ${currency} for order #${orderNum}${storeName ? ` (${storeName})` : ''} has been completed.`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'تم استرداد المبلغ بنجاح' : 'Refund Completed',
        preheader: subject,
        badge: isAr ? 'تحديث المحفظة والاسترداد' : 'REFUND PROCESSED',
        badgeBg: BRAND_COLORS.tealSurface,
        badgeFg: BRAND_COLORS.tealSecondary,
        contentHtml,
      }),
      text,
    };
  },

  // 10. Exclusive Voucher
  VOUCHER: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const code = data.voucherCode || 'SOUQNA25';
    const discountVal = data.discountValue || (isAr ? 'خصم 25%' : '25% OFF');
    const storeName = resolveStoreNameFromData(data);
    const subject = isAr ? `قسيمة خصم حصرية لك (${code}) — سوقناا` : `Exclusive Voucher For You (${code}) — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `مرحباً <strong>${escapeHtml(name)}</strong>، استمتع بتوفير إضافي <strong>${escapeHtml(discountVal)}</strong> على طلبك القادم في سوقناا! انسخ الرمز التالي عند إتمام الدفع:`
            : `Hello <strong>${escapeHtml(name)}</strong>, enjoy an exclusive <strong>${escapeHtml(discountVal)}</strong> on your next SOUQNAA order! Apply the voucher code below at checkout:`
        }
      </p>
      ${renderSellerStrip(storeName, locale)}
      ${renderCodeBox(code, discountVal, BRAND_COLORS.orangePrimary)}
      ${renderKeyValueTable(
        [
          ...(storeName ? [{ label: isAr ? 'المتجر البائع' : 'Seller Store', value: storeName }] : []),
          { label: isAr ? 'الحد الأدنى للطلب' : 'Minimum Spend', value: data.minSpend || (isAr ? 'بدون حد أدنى' : 'No minimum spend') },
          { label: isAr ? 'تاريخ الانتهاء' : 'Valid Until', value: data.expiresAt || (isAr ? 'لفترة محدودة' : 'Limited time') },
        ],
        locale
      )}
    `;

    const text = isAr
      ? `قسيمة خصم سوقناا (${discountVal}): استخدم الكود ${code} في سلة التسوق.`
      : `SOUQNAA Voucher (${discountVal}): Use code ${code} at checkout.`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'هدية قسيمة خصم حصرية' : 'Exclusive Store & Marketplace Voucher',
        preheader: subject,
        badge: isAr ? 'قسيمة خصم' : 'VOUCHER',
        contentHtml,
      }),
      text,
    };
  },

  // 11. Promotion / Flash Sale
  PROMOTION: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const title = data.promotionTitle || (isAr ? 'عروض التوفير الكبرى في سوقناا!' : 'Flash Deals Live Now on SOUQNAA!');
    const desc = data.promotionDescription || (isAr ? 'خصومات فورية لفترة محدودة على الإلكترونيات والأزياء والمنزل.' : 'Limited-time markdowns across electronics, fashion, and home essentials.');
    const storeName = resolveStoreNameFromData(data);
    const subject = isAr ? `${title} — لا تفوت العرض` : `${title} — Shop Limited Deals`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 6px 0;">
        ${isAr ? `مرحباً <strong>${escapeHtml(name)}</strong>،` : `Hello <strong>${escapeHtml(name)}</strong>,`}
      </p>
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${escapeHtml(desc)}
      </p>
      ${renderSellerStrip(storeName, locale)}
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.orangePrimary,
        bgColor: BRAND_COLORS.orangeSurface,
        title: isAr ? 'عروض البرق لفترة محدودة' : 'Flash Sale Highlights',
        subtitle: isAr ? 'الكمية محدودة — احجز منتجاتك المفضلة قبل نفاد المخزون.' : 'Limited stock — grab your favorites before the timer runs out.',
      })}
    `;

    const text = `${title}\n${desc}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title,
        preheader: desc,
        badge: isAr ? 'عرض خاص' : 'FLASH SALE',
        contentHtml,
      }),
      text,
    };
  },

  // 12. Mega Campaign
  CAMPAIGN: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const campaignName = data.campaignName || (isAr ? 'مهرجان تسوق سوقناا الكبير' : 'SOUQNAA Mega Shopping Festival');
    const discount = data.campaignDiscount || (isAr ? 'خصومات تصل حتى 70%' : 'Up to 70% OFF');
    const subject = `${campaignName} — ${discount}`;
    const { fontStack } = resolveLocaleStrings(locale);

    const heroCard = wrapTableSpacer(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.orangeGradientStart}" style="width: 100%; background-color: ${BRAND_COLORS.orangeGradientStart}; background-image: linear-gradient(135deg, ${BRAND_COLORS.orangeGradientStart} 0%, ${BRAND_COLORS.orangePrimary} 100%); border-radius: 12px; border-collapse: separate;">
        <tr>
          <td align="center" style="padding: 22px 16px; color: #FFFFFF; font-family: ${fontStack};">
            <div style="font-size: 12px; line-height: 17px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; color: #FFF3EA;">${escapeHtml(campaignName)}</div>
            <div style="font-size: 26px; line-height: 34px; font-weight: 800; padding: 8px 0 4px 0; color: #FFFFFF;">${escapeHtml(discount)}</div>
            <div style="font-size: 13px; line-height: 18px; color: #FFEDE0;">${isAr ? 'شحن مجاني + قسائم فورية من التجار' : 'Free Shipping + Stackable Seller Vouchers'}</div>
          </td>
        </tr>
      </table>`,
      6
    );

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 8px 0;">
        ${isAr ? `مرحباً <strong>${escapeHtml(name)}</strong>،` : `Hello <strong>${escapeHtml(name)}</strong>,`}
      </p>
      ${heroCard}
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 8px 0 0 0;">
        ${
          isAr
            ? 'انضم الآن إلى أقوى موسم تسوق عبر منصة سوقناا واستفد من صفقات الميجا سيل والهدايا الحصرية.'
            : 'Shop SOUQNAA’s biggest seasonal festival with exclusive hourly deals and double loyalty coins.'
        }
      </p>
    `;

    const text = `${campaignName} — ${discount}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: campaignName,
        preheader: subject,
        badge: isAr ? 'حملة موسمية' : 'MEGA CAMPAIGN',
        contentHtml,
      }),
      text,
    };
  },

  // 13. Seller Center Notification
  SELLER_NOTIFICATION: (locale, data) => {
    const isAr = locale === 'ar';
    const storeName = resolveStoreNameFromData(data);
    const hasCustomName = Boolean(
      (typeof data.name === 'string' && data.name.trim()) ||
      (typeof data.customerName === 'string' && data.customerName.trim()) ||
      (typeof data.userName === 'string' && data.userName.trim())
    );
    const recipientDisplay = hasCustomName
      ? resolveCustomerNameFromData(data, locale)
      : storeName || (isAr ? 'شريكنا العزيز' : 'Valued Partner');
    const title = data.sellerTitle || (isAr ? 'تحديث مركز البائعين — سوقناا' : 'Seller Center Update — SOUQNAA');
    const msg = data.sellerMessage || (isAr ? 'يوجد نشاط جديد يتطلب متابعتك في لوحة تحكم متجرك.' : 'You have a new update requiring your attention in Seller Center.');
    const currency = data.currency || 'SAR';
    const subject = `${title}`;
    const { fontStack } = resolveLocaleStrings(locale);

    const sellerMetricsRows = [
      { label: isAr ? 'المتجر البائع' : 'Store Name', value: storeName || '' },
      { label: isAr ? 'رقم الطلب' : 'Order Reference', value: data.orderNumber ? `#${data.orderNumber}` : '' },
      ...(data.payoutAmount !== undefined
        ? [{ label: isAr ? 'صافي التحويل / الدفعة' : 'Net Payout Amount', value: formatMoney(data.payoutAmount, currency, locale), highlight: true }]
        : []),
      ...(data.commissionAmount !== undefined
        ? [{ label: isAr ? 'عمولة المنصة' : 'Marketplace Commission', value: formatMoney(data.commissionAmount, currency, locale) }]
        : []),
      ...(data.walletBalance !== undefined
        ? [{ label: isAr ? 'رصيد محفظة البائع' : 'Seller Wallet Balance', value: formatMoney(data.walletBalance, currency, locale) }]
        : []),
    ];

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${isAr ? `مرحباً <strong>${escapeHtml(recipientDisplay)}</strong>،` : `Hello <strong>${escapeHtml(recipientDisplay)}</strong>,`}
      </p>
      ${renderSellerStrip(storeName, locale)}
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.orangePrimary,
        bgColor: BRAND_COLORS.orangeSurface,
        title,
        subtitle: msg,
      })}
      ${renderKeyValueTable(sellerMetricsRows, locale)}
    `;

    const text = `${title}${storeName ? `\nالمتجر: ${storeName}` : ''}\n${msg}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title,
        preheader: msg,
        badge: isAr ? 'بوابة التجار' : 'SELLER CENTER',
        contentHtml,
      }),
      text,
    };
  },

  // 14. Security & Admin Operational Alert
  SECURITY_ALERT: (locale, data) => {
    const isAr = locale === 'ar';
    const name = resolveCustomerNameFromData(data, locale);
    const alertType = data.alertType || (isAr ? 'تنبيه أمني أو تشغيلي هام' : 'Critical Security / System Alert');
    const subject = isAr ? `تنبيه عاجل: ${alertType} — سوقناا` : `URGENT Alert: ${alertType} — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${isAr ? `مرحباً <strong>${escapeHtml(name)}</strong>،` : `Hello <strong>${escapeHtml(name)}</strong>,`}
      </p>
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.danger,
        bgColor: BRAND_COLORS.dangerSurface,
        darkClass: 'dm-danger-box',
        title: alertType,
        subtitle:
          data.sellerMessage ||
          (isAr
            ? 'تم رصد حدث أمني أو تشغيلي يتطلب المراجعة الفورية من خلال التفاصيل أدناه.'
            : 'An important security or operational event was detected. Please review the verified event details below.'),
      })}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'المستخدم / العميل' : 'Account / Customer', value: name },
          { label: isAr ? 'نوع الحدث' : 'Event Type', value: alertType, highlight: true },
          { label: isAr ? 'التاريخ والوقت' : 'Timestamp', value: data.timestamp || new Date().toISOString() },
          { label: isAr ? 'عنوان IP' : 'IP Address', value: data.ipAddress || '', monospace: true },
          { label: isAr ? 'الجهاز / المصدر' : 'Device / Source', value: data.deviceInfo || '' },
          { label: isAr ? 'رقم التذكرة / المرجع' : 'Reference ID', value: data.supportTicketId || data.orderNumber || '', monospace: true },
        ],
        locale,
        BRAND_COLORS.danger
      )}
      <p style="font-family: ${fontStack}; font-size: 13px; color: ${BRAND_COLORS.danger}; font-weight: 600; line-height: 20px; mso-line-height-rule: exactly; margin: 10px 0 0 0;">
        ${
          isAr
            ? 'إذا لم يكن هذا الإجراء مصرحاً به من قبلك، يرجى تغيير كلمة المرور فوراً ومراجعة سجل الأمان.'
            : 'If you did not authorize this activity, update your credentials and review security audit logs immediately.'
        }
      </p>
    `;

    const text = isAr
      ? `تنبيه سوقناا: ${alertType}\nالوقت: ${data.timestamp || ''} | IP: ${data.ipAddress || ''}`
      : `SOUQNAA Alert: ${alertType}\nTime: ${data.timestamp || ''} | IP: ${data.ipAddress || ''}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'تنبيه أمني وتشغيلي' : 'Security & Operational Alert',
        preheader: subject,
        badge: isAr ? 'تنبيه عاجل' : 'CRITICAL ALERT',
        badgeBg: BRAND_COLORS.dangerSurface,
        badgeFg: BRAND_COLORS.danger,
        headerAccentColor: BRAND_COLORS.danger,
        contentHtml,
      }),
      text,
    };
  },
};

/**
 * Public provider-independent renderer method for business services.
 */
export function renderEmailTemplate(
  key: EmailTemplateKey,
  locale: LocaleCode = 'ar',
  data: EmailTemplateData = {}
): RenderedEmail {
  const templateFn = EmailTemplates[key] || EmailTemplates.WELCOME;
  const rendered = templateFn(locale, data);
  if (data.brandLogoUrl) {
    const defaultEscaped = escapeHtml(resolveDefaultBrandLogoUrl());
    const customEscaped = sanitizeLogoSrc(data.brandLogoUrl, data.allowInlineCidLogo === true);
    if (customEscaped !== defaultEscaped) {
      return {
        ...rendered,
        html: rendered.html.split(`src="${defaultEscaped}"`).join(`src="${customEscaped}"`),
      };
    }
  }
  return rendered;
}

/**
 * SOUQNAA Notification Platform — Centralized Shopee-Inspired Email Template Engine
 *
 * Strict architectural rule: "Do not put HTML directly into business services."
 * Provider-independent HTML/CSS & localization engine: identical output across Resend, Amazon SES, and SMTP.
 * Hardened for Gmail (Web/iOS/Android/IMAP), Outlook (Windows Desktop Word/VML, Web, Mac, Mobile),
 * Apple Mail (macOS/iOS), Samsung Email, Android stock/third-party clients, Yahoo, and Thunderbird.
 */

export type EmailTemplateKey =
  | 'WELCOME'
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
  supportTicketId?: string;
  actionUrl?: string;
  actionText?: string;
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
    tagline: isAr ? 'متجرك الموثوق لكل احتياجاتك اليومية' : 'Trusted Multi-Vendor Marketplace',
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

function renderSellerStrip(storeName: string | undefined, locale: LocaleCode): string {
  if (!storeName) return '';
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
                <strong style="color: ${BRAND_COLORS.orangeDark};"> ${escapeHtml(storeName)}</strong>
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
 * Bulletproof CTA Button: renders native VML <v:roundrect> for Outlook Windows Desktop Word engine
 * and inline-styled padded table button for Gmail, Apple Mail, Samsung Email, and mobile clients.
 */
function renderBulletproofButton(
  button: { text: string; url: string; color?: string },
  locale: LocaleCode
): string {
  const { fontStack, msoFontStack } = resolveLocaleStrings(locale);
  const ctaColor = button.color || BRAND_COLORS.orangePrimary;
  const safeHref = sanitizeHref(button.url);
  const safeLabel = escapeHtml(button.text);
  const vmlWidth = Math.min(360, Math.max(220, button.text.trim().length * 10 + 56));

  return wrapTableSpacer(
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width: 100%; border-collapse: collapse;">
      <tr>
        <td align="center" style="padding: 8px 0;">
          <!--[if mso]>
          <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${safeHref}" style="height:46px;v-text-anchor:middle;width:${vmlWidth}px;" arcsize="18%" strokecolor="${ctaColor}" fillcolor="${ctaColor}">
            <w:anchorlock/>
            <center style="color:#FFFFFF;font-family:${msoFontStack};font-size:15px;font-weight:bold;">
              ${safeLabel}
            </center>
          </v:roundrect>
          <![endif]-->
          <!--[if !mso]><!-->
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin: 0 auto; border-collapse: collapse;">
            <tr>
              <td align="center" bgcolor="${ctaColor}" style="background-color: ${ctaColor}; border-radius: 10px;">
                <a href="${safeHref}" target="_blank" style="display: inline-block; padding: 13px 28px; font-family: ${fontStack}; font-size: 15px; line-height: 20px; font-weight: 700; color: #FFFFFF; text-decoration: none; border-radius: 10px; border: 1px solid ${ctaColor}; mso-hide: all;">
                  ${safeLabel}
                </a>
              </td>
            </tr>
          </table>
          <!--<![endif]-->
        </td>
      </tr>
    </table>`,
    8
  );
}

/**
 * Renders an OTP / Voucher highlight box safe on narrow 320px-360px Android/Samsung/iPhone viewports.
 */
function renderCodeBox(
  code: string,
  subtitle: string | undefined,
  fontColor: string
): string {
  return wrapTableSpacer(
    `<table role="presentation" class="dm-orange-box" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.orangeSurface}" style="width: 100%; background-color: ${BRAND_COLORS.orangeSurface}; border: 2px dashed ${BRAND_COLORS.orangePrimary}; border-radius: 12px; border-collapse: separate;">
      <tr>
        <td align="center" style="padding: 18px 12px;">
          ${subtitle ? `<div style="font-size: 12px; line-height: 17px; color: ${BRAND_COLORS.orangeDark}; font-weight: 700; padding-bottom: 6px;">${escapeHtml(subtitle)}</div>` : ''}
          <div dir="ltr" class="code-text" style="direction: ltr; unicode-bidi: isolate; font-family: 'Courier New', Courier, monospace; font-size: 28px; line-height: 36px; mso-line-height-rule: exactly; font-weight: 800; letter-spacing: 5px; color: ${fontColor}; word-break: break-all;">
            ${escapeHtml(code)}
          </div>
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
  contentHtml: string;
  actionButton?: { text: string; url: string; color?: string };
  footerNote?: string;
}): string {
  const s = resolveLocaleStrings(options.locale);
  const badgeBg = options.badgeBg || BRAND_COLORS.orangeSurface;
  const badgeFg = options.badgeFg || BRAND_COLORS.orangeDark;
  const headerTopColor = options.headerAccentColor || BRAND_COLORS.orangeGradientStart;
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
      .header-pad { padding: 22px 16px !important; }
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
        <table role="presentation" class="email-shell email-card dm-card" dir="${s.dir}" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${BRAND_COLORS.cardBg}" style="width: 100%; max-width: 600px; background-color: ${BRAND_COLORS.cardBg}; border: 1px solid ${BRAND_COLORS.borderSubtle}; border-radius: 14px; border-collapse: separate; overflow: hidden;">
          <!-- Header: SOUQNAA Orange Banner (bgcolor fallback for Outlook, linear-gradient for Webkit/Gmail/Apple/Samsung) -->
          <tr>
            <td class="header-pad" align="center" bgcolor="${headerTopColor}" style="background-color: ${headerTopColor}; background-image: linear-gradient(135deg, ${BRAND_COLORS.orangeGradientStart} 0%, ${BRAND_COLORS.orangePrimary} 55%, ${BRAND_COLORS.orangeGradientEnd} 100%); padding: 26px 22px;">
              <div style="font-family: ${s.fontStack}; color: #FFFFFF; font-size: 25px; line-height: 32px; mso-line-height-rule: exactly; font-weight: 800; margin: 0;">
                ${s.brandAr} &bull; ${s.brandEn}
              </div>
              <div style="font-family: ${s.fontStack}; color: #FFF3EA; font-size: 12px; line-height: 18px; mso-line-height-rule: exactly; font-weight: 600; padding-top: 6px;">
                ${s.tagline}
              </div>
            </td>
          </tr>
          <!-- Main Body -->
          <tr>
            <td class="email-pad dm-card" align="${s.align}" dir="${s.dir}" style="padding: 28px 24px; text-align: ${s.align}; background-color: ${BRAND_COLORS.cardBg}; font-family: ${s.fontStack};">
              ${options.badge ? renderBadge(options.badge, badgeBg, badgeFg) : ''}
              <h1 class="dm-text" style="margin: 0 0 14px 0; font-family: ${s.fontStack}; font-size: 21px; font-weight: 800; line-height: 29px; mso-line-height-rule: exactly; color: ${BRAND_COLORS.inkPrimary};">
                ${escapeHtml(options.title)}
              </h1>
              ${options.contentHtml}
              ${options.actionButton ? renderBulletproofButton(options.actionButton, options.locale) : ''}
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
 * 14 Centralized, Shopee-Inspired Localized Email Templates
 */
export const EmailTemplates: Record<
  EmailTemplateKey,
  (locale: LocaleCode, data: EmailTemplateData) => RenderedEmail
> = {
  // 1. Welcome Template
  WELCOME: (locale, data) => {
    const isAr = locale === 'ar';
    const name = data.name || (isAr ? 'عميلنا العزيز' : 'Valued Customer');
    const subject = isAr ? 'أهلاً بك في منصة سوقناا!' : 'Welcome to SOUQNAA Marketplace!';
    const actionUrl = data.actionUrl || 'https://souqnaa.com/home';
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
      ? `أهلاً بك ${name} في سوقناا!\nاستكشف أفضل العروض والمتاجر الآن: ${actionUrl}`
      : `Welcome ${name} to SOUQNAA!\nExplore top stores and flash deals: ${actionUrl}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'أهلاً بك في عالم سوقناا للتسوق' : 'Welcome to SOUQNAA Shopping',
        preheader: subject,
        badge: isAr ? 'عضو جديد' : 'NEW MEMBER',
        contentHtml,
        actionButton: { text: isAr ? 'ابدأ التسوق الآن' : 'Start Shopping Now', url: actionUrl },
      }),
      text,
    };
  },

  // 2. Email Verification / OTP
  EMAIL_VERIFICATION: (locale, data) => {
    const isAr = locale === 'ar';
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
    const verificationUrl = data.verificationUrl || data.actionUrl;
    const subject = isAr ? `رمز التحقق من سوقناا: ${otp}` : `Your SOUQNAA Verification Code: ${otp}`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 12px 0;">
        ${
          isAr
            ? 'لإتمام التحقق من بريدك الإلكتروني وتأمين حسابك في سوقناا، يرجى إدخال رمز التحقق التالي:'
            : 'To verify your email address and secure your SOUQNAA account, please enter the one-time verification code below:'
        }
      </p>
      ${renderCodeBox(otp, isAr ? 'رمز التحقق السري' : 'ONE-TIME VERIFICATION CODE', BRAND_COLORS.orangeDark)}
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
        actionButton: verificationUrl
          ? { text: isAr ? 'تأكيد الحساب مباشرة' : 'Verify Account Now', url: verificationUrl, color: BRAND_COLORS.tealSecondary }
          : undefined,
      }),
      text,
    };
  },

  // 3. Password Reset
  PASSWORD_RESET: (locale, data) => {
    const isAr = locale === 'ar';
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
    const resetUrl = data.resetUrl || data.actionUrl || 'https://souqnaa.com/reset-password';
    const subject = isAr ? 'إعادة تعيين كلمة المرور — سوقناا' : 'Password Reset Request — SOUQNAA';
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 12px 0;">
        ${
          isAr
            ? 'تلقينا طلباً لإعادة تعيين كلمة المرور الخاصة بحسابك في سوقناا. استخدم الرمز أو الرابط أدناه للمتابعة:'
            : 'We received a request to reset the password for your SOUQNAA account. Use the verification code or button below to continue:'
        }
      </p>
      ${otp ? renderCodeBox(otp, isAr ? `رمز استعادة كلمة المرور (صالح لمدة ${arExpiryLabel})` : `RESET CODE (VALID FOR ${expiryMinutes} MINUTES)`, BRAND_COLORS.orangeDark) : ''}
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
      ? `طلب إعادة تعيين كلمة المرور في سوقناا.\n${otp ? `الرمز: ${otp} (صالح لمدة ${arExpiryLabel})\n` : ''}الرابط: ${resetUrl}`
      : `SOUQNAA Password Reset Request.\n${otp ? `Code: ${otp} (valid for ${expiryMinutes} minutes)\n` : ''}Link: ${resetUrl}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'استعادة كلمة المرور' : 'Reset Your Password',
        preheader: subject,
        badge: isAr ? 'أمان الحساب' : 'ACCOUNT RECOVERY',
        contentHtml,
        actionButton: { text: isAr ? 'إعادة تعيين كلمة المرور' : 'Reset Password', url: resetUrl },
      }),
      text,
    };
  },

  // 4. Order Confirmation
  ORDER_CONFIRMATION: (locale, data) => {
    const isAr = locale === 'ar';
    const orderNumber = data.orderNumber || data.orderId || 'SQ-9001';
    const name = data.name || (isAr ? 'عميلنا العزيز' : 'Valued Customer');
    const actionUrl = data.actionUrl || `https://souqnaa.com/orders/${data.orderId || ''}`;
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
      ${renderSellerStrip(data.storeName, locale)}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'رقم الطلب' : 'Order Number', value: `#${orderNumber}`, highlight: true },
          { label: isAr ? 'وسيلة الدفع' : 'Payment Method', value: data.paymentMethod || (isAr ? 'الدفع عند الاستلام (COD)' : 'Cash on Delivery (COD)') },
          { label: isAr ? 'عنوان التوصيل' : 'Shipping Address', value: data.shippingAddress || '' },
          { label: isAr ? 'التسليم المتوقع' : 'Estimated Delivery', value: data.estimatedDelivery || '' },
        ],
        locale
      )}
      ${renderProductCardsAndSummary(data, locale)}
    `;

    const text = isAr
      ? `تم تأكيد طلبك #${orderNumber} في سوقناا.\nالمجموع: ${data.totalAmount ?? 0} ${data.currency || 'SAR'}\nتفاصيل الطلب: ${actionUrl}`
      : `Your SOUQNAA order #${orderNumber} is confirmed.\nTotal: ${data.totalAmount ?? 0} ${data.currency || 'SAR'}\nTrack: ${actionUrl}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? `تأكيد الطلب #${orderNumber}` : `Order #${orderNumber} Confirmed`,
        preheader: subject,
        badge: isAr ? 'تم تأكيد الطلب' : 'ORDER CONFIRMED',
        contentHtml,
        actionButton: { text: isAr ? 'تتبع حالة الطلب' : 'Track Your Order', url: actionUrl },
      }),
      text,
    };
  },

  // 5. Payment Receipt (Online + COD + Wallet)
  PAYMENT_RECEIPT: (locale, data) => {
    const isAr = locale === 'ar';
    const currency = data.currency || 'SAR';
    const txId = data.transactionId || 'TXN-884120';
    const orderNum = data.orderNumber || 'SQ-9001';
    const subject = isAr ? `إيصال دفع مؤكد للطلب #${orderNum} — سوقناا` : `Payment Receipt for Order #${orderNum} — SOUQNAA`;
    const isCod = /cod|cash/i.test(String(data.paymentMethod || ''));
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `تم ${isCod ? 'تسجيل تحصيل مبلغ الدفع عند الاستلام' : 'اعتماد عملية الدفع الإلكتروني'} للطلب <strong>${wrapLtrToken(`#${orderNum}`)}</strong> بنجاح.`
            : `Your ${isCod ? 'Cash on Delivery (COD) collection' : 'payment transaction'} for order <strong>#${escapeHtml(orderNum)}</strong> has been recorded.`
        }
      </p>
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
      ? `إيصال دفع سوقناا\nرقم المعاملة: ${txId}\nرقم الطلب: #${orderNum}\nالمبلغ: ${data.totalAmount ?? 0} ${currency}`
      : `SOUQNAA Payment Receipt\nTx: ${txId}\nOrder: #${orderNum}\nAmount: ${data.totalAmount ?? 0} ${currency}`;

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
        actionButton: {
          text: isAr ? 'عرض تفاصيل الفاتورة' : 'View Receipt Details',
          url: data.actionUrl || 'https://souqnaa.com/orders',
          color: BRAND_COLORS.tealSecondary,
        },
      }),
      text,
    };
  },

  // 6. Tax / Commercial Invoice
  INVOICE: (locale, data) => {
    const isAr = locale === 'ar';
    const invoiceNum = data.invoiceNumber || 'INV-2026-0041';
    const orderNum = data.orderNumber || 'SQ-9001';
    const subject = isAr ? `الفاتورة الضريبية #${invoiceNum} — سوقناا` : `Tax Invoice #${invoiceNum} — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `مرفق ملخص الفاتورة الضريبية الرسمية رقم <strong>${wrapLtrToken(`#${invoiceNum}`)}</strong> الخاصة بالطلب <strong>${wrapLtrToken(`#${orderNum}`)}</strong>.`
            : `Please find below your official invoice summary <strong>#${escapeHtml(invoiceNum)}</strong> for order <strong>#${escapeHtml(orderNum)}</strong>.`
        }
      </p>
      ${renderSellerStrip(data.storeName || 'SOUQNAA Marketplace', locale)}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'رقم الفاتورة' : 'Invoice Number', value: `#${invoiceNum}`, highlight: true },
          { label: isAr ? 'رقم الطلب' : 'Order Reference', value: `#${orderNum}` },
          { label: isAr ? 'اسم العميل' : 'Billed To', value: data.name || (isAr ? 'عميل سوقناا' : 'Customer') },
        ],
        locale
      )}
      ${renderProductCardsAndSummary(data, locale)}
    `;

    const text = isAr
      ? `الفاتورة الضريبية #${invoiceNum} — طلب #${orderNum} — الإجمالي: ${data.totalAmount ?? 0} ${data.currency || 'SAR'}`
      : `Tax Invoice #${invoiceNum} — Order #${orderNum} — Total: ${data.totalAmount ?? 0} ${data.currency || 'SAR'}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? `فاتورة ضريبية #${invoiceNum}` : `Invoice #${invoiceNum}`,
        preheader: subject,
        badge: isAr ? 'فاتورة إلكترونية' : 'OFFICIAL INVOICE',
        contentHtml,
        actionButton: { text: isAr ? 'تحميل الفاتورة كاملة' : 'Download Full Invoice', url: data.actionUrl || 'https://souqnaa.com/invoices' },
      }),
      text,
    };
  },

  // 7. Order Shipped
  ORDER_SHIPPED: (locale, data) => {
    const isAr = locale === 'ar';
    const orderNum = data.orderNumber || 'SQ-9001';
    const trackNum = data.trackingNumber || 'TRK-5582910';
    const carrier = data.carrierName || (isAr ? 'شركة سوقناا إكسبرس' : 'SOUQNAA Express');
    const trackingUrl = data.trackingUrl || data.actionUrl || 'https://souqnaa.com/track';
    const subject = isAr ? `تم شحن طلبك #${orderNum}! في الطريق إليك` : `Your Order #${orderNum} Has Shipped!`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `أخبار رائعة! شحنتك للطلب <strong>${wrapLtrToken(`#${orderNum}`)}</strong> غادرت مستودع المتجر وهي الآن في طريقها إليك.`
            : `Great news! Your order <strong>#${escapeHtml(orderNum)}</strong> has left the store and is now on its way to you.`
        }
      </p>
      ${renderDeliveryTimeline(3, locale)}
      ${renderSellerStrip(data.storeName, locale)}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'شركة الشحن' : 'Shipping Carrier', value: carrier },
          { label: isAr ? 'رقم التتبع' : 'Tracking Number', value: trackNum, highlight: true, monospace: true },
          { label: isAr ? 'العنوان المستلم' : 'Destination', value: data.shippingAddress || '' },
          { label: isAr ? 'موعد الوصول المتوقع' : 'Estimated Arrival', value: data.estimatedDelivery || '' },
        ],
        locale
      )}
    `;

    const text = isAr
      ? `تم شحن طلبك #${orderNum} عبر ${carrier}.\nرقم التتبع: ${trackNum}\nرابط التتبع: ${trackingUrl}`
      : `Order #${orderNum} shipped via ${carrier}.\nTracking: ${trackNum}\nTrack here: ${trackingUrl}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? `شحنتك في الطريق! #${orderNum}` : `Order #${orderNum} Shipped`,
        preheader: subject,
        badge: isAr ? 'جاري التوصيل' : 'IN TRANSIT',
        contentHtml,
        actionButton: { text: isAr ? 'تتبع الشحنة لحظة بلحظة' : 'Track Live Shipment', url: trackingUrl },
      }),
      text,
    };
  },

  // 8. Order Delivered
  ORDER_DELIVERED: (locale, data) => {
    const isAr = locale === 'ar';
    const orderNum = data.orderNumber || 'SQ-9001';
    const actionUrl = data.actionUrl || 'https://souqnaa.com/orders';
    const subject = isAr ? `تم توصيل طلبك #${orderNum} بنجاح — سوقناا` : `Order #${orderNum} Delivered! — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `نتمنى أن تنال مشترياتك إعجابك! تم تسليم الطلب <strong>${wrapLtrToken(`#${orderNum}`)}</strong> بنجاح.`
            : `We hope you love your purchase! Order <strong>#${escapeHtml(orderNum)}</strong> has been delivered successfully.`
        }
      </p>
      ${renderDeliveryTimeline(4, locale)}
      ${renderSellerStrip(data.storeName, locale)}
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
      ? `تم توصيل طلبك #${orderNum} بنجاح. شاركنا تقييمك عبر: ${actionUrl}`
      : `Order #${orderNum} has been delivered! Rate your purchase: ${actionUrl}`;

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
        actionButton: { text: isAr ? 'تقييم المنتجات' : 'Review Purchased Items', url: actionUrl, color: BRAND_COLORS.tealSecondary },
      }),
      text,
    };
  },

  // 9. Refund / Wallet Status Update
  REFUND_COMPLETED: (locale, data) => {
    const isAr = locale === 'ar';
    const orderNum = data.orderNumber || 'SQ-9001';
    const amount = data.refundAmount ?? data.totalAmount ?? 0;
    const currency = data.currency || 'SAR';
    const subject = isAr ? `تحديث استرداد المبلغ للطلب #${orderNum} — سوقناا` : `Refund Completed for Order #${orderNum} — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `تمت معالجة واعتماد طلب استرداد المبلغ الخاص بالطلب <strong>${wrapLtrToken(`#${orderNum}`)}</strong> بنجاح.`
            : `Your refund request for order <strong>#${escapeHtml(orderNum)}</strong> has been processed and completed.`
        }
      </p>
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
          { label: isAr ? 'الحالة' : 'Status', value: data.refundStatus || (isAr ? 'مكتمل ومضاف للرصيد' : 'Credited / Refunded'), highlight: true },
          { label: isAr ? 'السبب' : 'Reason', value: data.refundReason || (isAr ? 'بناءً على طلب الاسترجاع' : 'Per return/cancellation resolution') },
        ],
        locale,
        BRAND_COLORS.tealSecondary
      )}
    `;

    const text = isAr
      ? `تم اعتماد استرداد مبلغ ${amount} ${currency} للطلب #${orderNum}.`
      : `Refund of ${amount} ${currency} for order #${orderNum} has been completed.`;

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
        actionButton: {
          text: isAr ? 'مراجعة رصيد المحفظة' : 'View Wallet & Refund Status',
          url: data.actionUrl || 'https://souqnaa.com/wallet',
          color: BRAND_COLORS.tealSecondary,
        },
      }),
      text,
    };
  },

  // 10. Exclusive Voucher
  VOUCHER: (locale, data) => {
    const isAr = locale === 'ar';
    const code = data.voucherCode || 'SOUQNA25';
    const discountVal = data.discountValue || (isAr ? 'خصم 25%' : '25% OFF');
    const actionUrl = data.actionUrl || 'https://souqnaa.com/deals';
    const subject = isAr ? `قسيمة خصم حصرية لك (${code}) — سوقناا` : `Exclusive Voucher For You (${code}) — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${
          isAr
            ? `استمتع بتوفير إضافي <strong>${escapeHtml(discountVal)}</strong> على طلبك القادم في سوقناا! انسخ الرمز التالي عند إتمام الدفع:`
            : `Enjoy an exclusive <strong>${escapeHtml(discountVal)}</strong> on your next SOUQNAA order! Apply the voucher code below at checkout:`
        }
      </p>
      ${renderCodeBox(code, discountVal, BRAND_COLORS.orangePrimary)}
      ${renderKeyValueTable(
        [
          { label: isAr ? 'الحد الأدنى للطلب' : 'Minimum Spend', value: data.minSpend || (isAr ? 'بدون حد أدنى' : 'No minimum spend') },
          { label: isAr ? 'تاريخ الانتهاء' : 'Valid Until', value: data.expiresAt || (isAr ? 'لفترة محدودة' : 'Limited time') },
        ],
        locale
      )}
    `;

    const text = isAr
      ? `قسيمة خصم سوقناا (${discountVal}): استخدم الكود ${code} في سلة التسوق: ${actionUrl}`
      : `SOUQNAA Voucher (${discountVal}): Use code ${code} at checkout: ${actionUrl}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: isAr ? 'هدية قسيمة خصم حصرية' : 'Exclusive Store & Marketplace Voucher',
        preheader: subject,
        badge: isAr ? 'قسيمة خصم' : 'VOUCHER',
        contentHtml,
        actionButton: { text: isAr ? 'استخدم القسيمة الآن' : 'Claim & Shop Now', url: actionUrl },
      }),
      text,
    };
  },

  // 11. Promotion / Flash Sale
  PROMOTION: (locale, data) => {
    const isAr = locale === 'ar';
    const title = data.promotionTitle || (isAr ? 'عروض التوفير الكبرى في سوقناا!' : 'Flash Deals Live Now on SOUQNAA!');
    const desc = data.promotionDescription || (isAr ? 'خصومات فورية لفترة محدودة على الإلكترونيات والأزياء والمنزل.' : 'Limited-time markdowns across electronics, fashion, and home essentials.');
    const actionUrl = data.actionUrl || 'https://souqnaa.com/flash-deals';
    const subject = isAr ? `${title} — لا تفوت العرض` : `${title} — Shop Limited Deals`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 0 0 10px 0;">
        ${escapeHtml(desc)}
      </p>
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.orangePrimary,
        bgColor: BRAND_COLORS.orangeSurface,
        title: isAr ? 'عروض البرق لفترة محدودة' : 'Flash Sale Highlights',
        subtitle: isAr ? 'الكمية محدودة — احجز منتجاتك المفضلة قبل نفاد المخزون.' : 'Limited stock — grab your favorites before the timer runs out.',
      })}
    `;

    const text = `${title}\n${desc}\n${actionUrl}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title,
        preheader: desc,
        badge: isAr ? 'عرض خاص' : 'FLASH SALE',
        contentHtml,
        actionButton: { text: isAr ? 'تصفح العروض الآن' : 'Explore Flash Deals', url: actionUrl },
      }),
      text,
    };
  },

  // 12. Mega Campaign
  CAMPAIGN: (locale, data) => {
    const isAr = locale === 'ar';
    const campaignName = data.campaignName || (isAr ? 'مهرجان تسوق سوقناا الكبير' : 'SOUQNAA Mega Shopping Festival');
    const discount = data.campaignDiscount || (isAr ? 'خصومات تصل حتى 70%' : 'Up to 70% OFF');
    const actionUrl = data.actionUrl || 'https://souqnaa.com/campaigns';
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
      ${heroCard}
      <p class="dm-text" style="font-family: ${fontStack}; font-size: 15px; color: ${BRAND_COLORS.inkSecondary}; line-height: 24px; mso-line-height-rule: exactly; margin: 8px 0 0 0;">
        ${
          isAr
            ? 'انضم الآن إلى أقوى موسم تسوق عبر منصة سوقناا واستفد من صفقات الميجا سيل والهدايا الحصرية.'
            : 'Shop SOUQNAA’s biggest seasonal festival with exclusive hourly deals and double loyalty coins.'
        }
      </p>
    `;

    const text = `${campaignName} — ${discount}\n${actionUrl}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title: campaignName,
        preheader: subject,
        badge: isAr ? 'حملة موسمية' : 'MEGA CAMPAIGN',
        contentHtml,
        actionButton: { text: isAr ? 'ادخل مهرجان العروض' : 'Enter Mega Campaign', url: actionUrl },
      }),
      text,
    };
  },

  // 13. Seller Center Notification
  SELLER_NOTIFICATION: (locale, data) => {
    const isAr = locale === 'ar';
    const title = data.sellerTitle || (isAr ? 'تحديث مركز البائعين — سوقناا' : 'Seller Center Update — SOUQNAA');
    const msg = data.sellerMessage || (isAr ? 'يوجد نشاط جديد يتطلب متابعتك في لوحة تحكم متجرك.' : 'You have a new update requiring your attention in Seller Center.');
    const actionUrl = data.actionUrl || 'https://seller.souqnaa.com';
    const currency = data.currency || 'SAR';
    const subject = `${title}`;

    const sellerMetricsRows = [
      { label: isAr ? 'المتجر' : 'Store Name', value: data.storeName || '' },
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
      ${renderSellerStrip(data.storeName || (isAr ? 'متجرك في سوقناا' : 'Your SOUQNAA Store'), locale)}
      ${renderStatusBanner({
        locale,
        accentColor: BRAND_COLORS.orangePrimary,
        bgColor: BRAND_COLORS.orangeSurface,
        title,
        subtitle: msg,
      })}
      ${renderKeyValueTable(sellerMetricsRows, locale)}
    `;

    const text = `${title}\n${msg}\n${actionUrl}`;

    return {
      subject,
      html: wrapEmailLayout({
        locale,
        title,
        preheader: msg,
        badge: isAr ? 'بوابة التجار' : 'SELLER CENTER',
        contentHtml,
        actionButton: { text: data.actionText || (isAr ? 'فتح لوحة التاجر' : 'Open Seller Dashboard'), url: actionUrl },
      }),
      text,
    };
  },

  // 14. Security & Admin Operational Alert
  SECURITY_ALERT: (locale, data) => {
    const isAr = locale === 'ar';
    const alertType = data.alertType || (isAr ? 'تنبيه أمني أو تشغيلي هام' : 'Critical Security / System Alert');
    const actionUrl = data.actionUrl || 'https://souqnaa.com/security';
    const subject = isAr ? `تنبيه عاجل: ${alertType} — سوقناا` : `URGENT Alert: ${alertType} — SOUQNAA`;
    const { fontStack } = resolveLocaleStrings(locale);

    const contentHtml = `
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
      ? `تنبيه سوقناا: ${alertType}\nالوقت: ${data.timestamp || ''} | IP: ${data.ipAddress || ''}\nالرابط: ${actionUrl}`
      : `SOUQNAA Alert: ${alertType}\nTime: ${data.timestamp || ''} | IP: ${data.ipAddress || ''}\nReview: ${actionUrl}`;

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
        actionButton: {
          text: data.actionText || (isAr ? 'مراجعة وتأمين الحساب' : 'Review Security Details'),
          url: actionUrl,
          color: BRAND_COLORS.danger,
        },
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
  return templateFn(locale, data);
}

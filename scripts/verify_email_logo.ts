import assert from 'assert';
import { renderEmailTemplate, EmailTemplateKey } from '../src/modules/notifications/templates/email-templates';
import { ResendEmailAdapter } from '../src/modules/notifications/providers/resend-email.adapter';
import { smtpEmailProvider, EmailEngineProvider } from '../src/modules/notifications/providers/email.provider';
import { dispatchLoginSuccessEmail } from '../src/modules/auth/login-notification.helper';
import { prisma } from '../src/database/prisma';

const keys: EmailTemplateKey[] = [
  'WELCOME','DAILY_CHECKIN','COINS_REWARD','LOGIN_SUCCESS','MEMBERSHIP_LEVEL',
  'EMAIL_VERIFICATION','PASSWORD_RESET','ORDER_CONFIRMATION','PAYMENT_RECEIPT','INVOICE',
  'ORDER_SHIPPED','ORDER_DELIVERED','REFUND_COMPLETED','VOUCHER','PROMOTION','CAMPAIGN',
  'SELLER_NOTIFICATION','SECURITY_ALERT',
];

async function main() {
  // 1. Every template, both locales, includes the Souqnaa profile picture AND real customer name
  let checked = 0;
  for (const k of keys) {
    for (const loc of ['ar', 'en'] as const) {
      const testName = loc === 'ar' ? 'أحمد اليماني' : 'John Doe';
      const r = renderEmailTemplate(k, loc, {
        name: testName,
        otpCode: '123456',
        coins: 20,
        streak: 3,
        storeName: 'متجر السلام',
      });
      assert(r.html.includes('souqna_app_icon.png'), `${k} ${loc} missing brand logo image`);
      assert(r.html.includes('<img src="'), `${k} ${loc} missing <img> tag`);
      assert(r.html.includes('alt="'), `${k} ${loc} missing alt text`);
      assert(r.html.includes(testName), `${k} ${loc} missing customer name (${testName})`);
      checked++;
    }
  }

  // 2. Alternate name field aliases (customerName, fullName, firstName+lastName) work in templates
  const aliasHtml = renderEmailTemplate('EMAIL_VERIFICATION', 'ar', {
    customerName: 'فاطمة سالم',
    otpCode: '998877',
  }).html;
  assert(aliasHtml.includes('فاطمة سالم'), 'customerName alias missing in EMAIL_VERIFICATION');

  const splitNameHtml = renderEmailTemplate('ORDER_SHIPPED', 'en', {
    firstName: 'Noura',
    lastName: 'Ali',
    orderNumber: 'SQ-55',
  }).html;
  assert(splitNameHtml.includes('Noura Ali'), 'firstName+lastName missing in ORDER_SHIPPED');

  // 3. EmailEngineProvider resolves recipient name by email lookup when called via direct send (e.g. OTP)
  const engine = new EmailEngineProvider();
  const origFindUnique = prisma.user.findUnique;
  (prisma.user as any).findUnique = async (args: any) => {
    if (args?.where?.email === 'fatima@souqnaa.com') {
      return { email: 'fatima@souqnaa.com', firstName: 'فاطمة', lastName: 'الحسن' };
    }
    return null;
  };
  try {
    const resolved = await (engine as any).resolveRecipient({
      recipientId: 'direct',
      recipientEmail: 'fatima@souqnaa.com',
      content: { titleAr: 't', titleEn: 't', bodyAr: 'b', bodyEn: 'b' },
      data: { otpCode: '123456' },
    });
    assert.strictEqual(resolved.name, 'فاطمة الحسن', 'resolveRecipient must resolve user name by email');
  } finally {
    (prisma.user as any).findUnique = origFindUnique;
  }

  // 4. Custom logo URL override works
  const defaultHtml = renderEmailTemplate('WELCOME', 'ar', {}).html;
  const customHtml = renderEmailTemplate('WELCOME', 'ar', { brandLogoUrl: 'https://cdn.example.com/logo.png' }).html;
  assert(customHtml.includes('https://cdn.example.com/logo.png'), 'custom logo URL not applied');

  // 5. Inline CID override works (used by provider engine when EMAIL_INLINE_LOGO_CID=true)
  const cidHtml = renderEmailTemplate('WELCOME', 'ar', { brandLogoUrl: 'cid:souqnaa-app-icon' }).html;
  assert(cidHtml.includes('src="cid:souqnaa-app-icon"'), 'CID logo override not applied');
  assert(defaultHtml.includes('src="cid:souqnaa-app-icon"') === false, 'default should not be CID');

  // 6. Resend adapter maps payload.attachments (with cid) into API body
  const resendAdapter = new ResendEmailAdapter();
  const reqBody = (resendAdapter as any)['buildRequestBody']({
    to: 'a@b.com', fromEmail: 'no-reply@souqnaa.com', fromName: 'سوقناا',
    subject: 's', html: '<img src="cid:souqnaa-app-icon"/>', text: 't', idempotencyKey: 'k1',
    attachments: [{ filename: 'souqna_app_icon.png', content: Buffer.from('fakepng'), contentType: 'image/png', cid: 'souqnaa-app-icon', contentDisposition: 'inline' }],
  }, 'no-reply@souqnaa.com');
  assert(reqBody.attachments, 'Resend body must include attachments array');
  assert(reqBody.attachments[0].content_id === 'souqnaa-app-icon', 'Resend attachment must carry content_id (cid)');

  // 7. dispatchLoginSuccessEmail dispatches LOGIN_SUCCESS for CUSTOMER, SELLER, ADMIN and skips placeholder emails
  const capturedCalls: any[] = [];
  const origSendTemplate = smtpEmailProvider.sendTemplate.bind(smtpEmailProvider);
  (smtpEmailProvider as any).sendTemplate = async (...args: any[]) => {
    capturedCalls.push(args);
    return { success: true, provider: 'EMAIL_SANDBOX', channel: 'EMAIL', messageId: 'sim_1' };
  };

  try {
    dispatchLoginSuccessEmail({
      user: { id: 'cust_1', email: 'customer@example.com', firstName: 'أحمد', lastName: 'علي', role: 'CUSTOMER' },
      sessionId: 'sess_1',
      method: 'PASSWORD',
      locale: 'ar',
      ipAddress: '::ffff:198.51.100.10',
      deviceInfo: 'Mozilla/5.0 Android',
    });
    dispatchLoginSuccessEmail({
      user: { id: 'sell_1', email: 'seller@example.com', firstName: 'متجر', lastName: 'الأمل', role: 'SELLER' },
      sessionId: 'sess_2',
      method: 'GOOGLE',
      locale: 'en',
      ipAddress: '198.51.100.20',
      deviceInfo: 'android',
    });
    dispatchLoginSuccessEmail({
      user: { id: 'adm_1', email: 'admin@souqnaa.com', firstName: 'Admin', lastName: 'User', role: 'ADMIN' },
      sessionId: 'sess_3',
      method: 'PASSWORD',
      locale: 'ar',
    });
    dispatchLoginSuccessEmail({
      user: { id: 'soc_1', email: 'facebook_123@social.souqna.ye', firstName: 'Social', lastName: 'User', role: 'CUSTOMER' },
      sessionId: 'sess_4',
      method: 'FACEBOOK',
      locale: 'ar',
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.strictEqual(capturedCalls.length, 3, `Expected 3 login emails, got ${capturedCalls.length}`);
    assert.strictEqual(capturedCalls[0][1], 'LOGIN_SUCCESS');
    assert.strictEqual(capturedCalls[1][1], 'LOGIN_SUCCESS');
    assert.strictEqual(capturedCalls[2][3].recipientType, 'ADMIN');
  } finally {
    (smtpEmailProvider as any).sendTemplate = origSendTemplate;
  }

  console.log('ALL_CHECKS_PASSED:', checked, 'template/locale combos (logo + customer name) + email DB lookup + overrides + Resend attachments + 3 role login dispatches');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

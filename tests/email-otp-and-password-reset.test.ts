import './isolated-test-env';
import assert from 'assert';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { otpService } from '../src/modules/auth/otp.service';
import { smtpEmailProvider } from '../src/modules/notifications/providers/email.provider';
import { renderEmailTemplate } from '../src/modules/notifications/templates/email-templates';
import { resetPasswordSchema, verifyOtpSchema } from '../src/modules/auth/auth.schema';

async function run() {
  console.log('Running Email OTP & Password Reset End-to-End Verification Suite...\n');

  const challenges: any[] = [];
  let updatedVerifiedUsers = 0;
  const usersByEmail = new Map<string, any>([
    [
      'buyer@souqnaa.com',
      {
        id: 'user-buyer-1',
        email: 'buyer@souqnaa.com',
        firstName: 'أحمد',
        lastName: 'علي',
        isVerified: false,
      },
    ],
  ]);

  (prisma as any).otpChallenge = {
    create: async ({ data }: any) => {
      challenges.push({ ...data });
      return data;
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const c of challenges) {
        const matchId = !where.id || c.id === where.id;
        const matchKey = !where.challengeKey || c.challengeKey === where.challengeKey;
        const matchStatus = !where.status || c.status === where.status;
        if (matchId && matchKey && matchStatus) {
          Object.assign(c, data);
          count++;
        }
      }
      return { count };
    },
    findFirst: async ({ where }: any) => {
      const matches = challenges.filter(
        (c) =>
          (!where.challengeKey || c.challengeKey === where.challengeKey) &&
          (!where.status || c.status === where.status)
      );
      return matches.length > 0 ? matches[matches.length - 1] : null;
    },
  };

  (prisma as any).user = {
    findUnique: async ({ where }: any) => usersByEmail.get(where.email) ?? null,
    updateMany: async () => {
      updatedVerifiedUsers++;
      return { count: 1 };
    },
  };

  const originalSendTemplate = smtpEmailProvider.sendTemplate.bind(smtpEmailProvider);
  let lastSentTemplate: { to: string; key: string; data: any } | null = null;
  let forceEmailFailure = false;

  (smtpEmailProvider as any).sendTemplate = async (
    to: string,
    key: string,
    _locale: string,
    data: any
  ) => {
    lastSentTemplate = { to, key, data };
    if (forceEmailFailure) {
      return {
        success: false,
        provider: 'EMAIL_RESEND',
        channel: 'EMAIL',
        errorCode: 'PROVIDER_NOT_CONFIGURED',
        error: 'Email provider RESEND is not configured',
      };
    }
    return {
      success: true,
      provider: 'EMAIL_RESEND',
      channel: 'EMAIL',
      messageId: 'msg-test-123',
      providerAccepted: true,
    };
  };

  const origEnv = {
    NODE_ENV: process.env.NODE_ENV,
    EMAIL_SANDBOX: process.env.EMAIL_SANDBOX,
    ALLOW_OTP_DEV_BYPASS: process.env.ALLOW_OTP_DEV_BYPASS,
    OTP_DEV_BYPASS_CODE: process.env.OTP_DEV_BYPASS_CODE,
    OTP_EXPIRY_SECONDS: process.env.OTP_EXPIRY_SECONDS,
  };

  process.env.EMAIL_SANDBOX = 'true';
  process.env.OTP_EXPIRY_SECONDS = '600';
  process.env.NODE_ENV = 'development';
  process.env.ALLOW_OTP_DEV_BYPASS = 'true';
  process.env.OTP_DEV_BYPASS_CODE = '123456';

  try {
    // 1. Template rejects missing OTP instead of falling back to hardcoded mock '123456'
    assert.throws(
      () => renderEmailTemplate('EMAIL_VERIFICATION', 'ar', {}),
      /otpCode/,
      'EMAIL_VERIFICATION template must never fall back to mock OTP 123456'
    );
    const renderedEmail = renderEmailTemplate('EMAIL_VERIFICATION', 'ar', {
      otpCode: '739204',
      expiryMinutes: 10,
    });
    assert(renderedEmail.html.includes('739204'));
    assert(renderedEmail.html.includes('10 دقائق'));
    assert(!renderedEmail.html.includes('15 دقيقة'));
    console.log('  ✓ EMAIL_VERIFICATION template enforces real otpCode & expiryMinutes');

    // 2. Schema normalizes Arabic-Indic digits and enforces strong password on reset
    const parsedVerify = verifyOtpSchema.parse({
      body: { target: 'buyer@souqnaa.com', code: '٧٣٩٢٠٤', type: 'email' },
    });
    assert.strictEqual(parsedVerify.body.code, '739204');
    assert.throws(() =>
      resetPasswordSchema.parse({
        body: { email: 'buyer@souqnaa.com', code: '739204', newPassword: 'short' },
      })
    );
    const parsedResetWithToken = resetPasswordSchema.parse({
      body: {
        email: 'buyer@souqnaa.com',
        resetToken: 'a'.repeat(64),
        newPassword: 'Password123',
      },
    });
    assert.strictEqual(parsedResetWithToken.body.resetToken?.length, 64);
    console.log('  ✓ Zod schemas normalize Arabic-Indic digits & validate resetToken/password');

    // 3. Email OTP send fails loudly and rolls back state when email provider fails
    forceEmailFailure = true;
    await assert.rejects(
      () => otpService.generateAndSendOtp({ target: 'buyer@souqnaa.com', type: 'email', locale: 'ar' }),
      (err: any) => err.statusCode === 503 && err.code === 'EMAIL_SERVICE_UNAVAILABLE'
    );
    assert.strictEqual(await redis.getAuthoritative('otp:email:buyer@souqnaa.com'), null);
    assert.strictEqual(await redis.getAuthoritative('otp_cooldown:email:buyer@souqnaa.com'), null);
    assert.strictEqual(challenges[challenges.length - 1]?.status, 'FAILED');
    console.log('  ✓ Email OTP send fails loudly (503) and rolls back state on provider failure');

    // 4. Email OTP send succeeds with real code, rejects dev bypass '123456' and wrong codes
    forceEmailFailure = false;
    const sentEmail = await otpService.generateAndSendOtp({
      target: 'Buyer@Souqnaa.com',
      type: 'email',
      locale: 'ar',
    });
    assert.strictEqual(sentEmail.sent, true);
    assert(lastSentTemplate && (lastSentTemplate as any).key === 'EMAIL_VERIFICATION');
    const issuedEmailOtp = String((lastSentTemplate as any).data.otpCode);
    assert(/^\d{6}$/.test(issuedEmailOtp));
    assert.strictEqual((lastSentTemplate as any).data.expiryMinutes, 10);

    // Ensure wrong code (including former dev bypass '123456' if not equal) is strictly rejected
    const wrongCode = issuedEmailOtp === '123456' ? '654321' : '123456';
    await assert.rejects(
      () => otpService.verifyOtp('buyer@souqnaa.com', wrongCode, 'email', 'ar'),
      (err: any) => err.statusCode === 400 && err.code === 'INVALID_OTP'
    );

    // Convert issued OTP to Arabic-Indic digits to confirm normalization works end-to-end
    const arabicDigitsOtp = issuedEmailOtp.replace(/\d/g, (d) =>
      String.fromCharCode(0x0660 + Number(d))
    );
    const verifiedEmail = await otpService.verifyOtp('buyer@souqnaa.com', arabicDigitsOtp, 'email', 'ar');
    assert.strictEqual(verifiedEmail, true);
    assert.strictEqual(updatedVerifiedUsers, 1);
    assert.strictEqual(await redis.getAuthoritative('otp_verified:buyer@souqnaa.com'), '1');

    // Replay must fail
    await assert.rejects(
      () => otpService.verifyOtp('buyer@souqnaa.com', issuedEmailOtp, 'email', 'ar'),
      (err: any) => err.statusCode === 400
    );
    console.log('  ✓ Email OTP strictly rejects wrong/dev-bypass codes, verifies real code (incl. Arabic digits), blocks replay');

    // 5. Forgot Password send fails loudly (503) & rolls back when email delivery fails
    forceEmailFailure = true;
    await assert.rejects(
      () => otpService.sendPasswordResetOtp('buyer@souqnaa.com', 'ar'),
      (err: any) => err.statusCode === 503 && err.code === 'EMAIL_SERVICE_UNAVAILABLE'
    );
    assert.strictEqual(await redis.getAuthoritative('pwd_reset:buyer@souqnaa.com'), null);
    assert.strictEqual(await redis.getAuthoritative('otp_cooldown:reset_password:buyer@souqnaa.com'), null);
    console.log('  ✓ Password reset send fails loudly (503) and rolls back state on provider failure');

    // 6. Full Forgot Password -> Verify OTP (reset_password) -> Single-use resetToken -> Reset flow
    forceEmailFailure = false;
    await otpService.sendPasswordResetOtp('buyer@souqnaa.com', 'ar');
    assert.strictEqual((lastSentTemplate as any).key, 'PASSWORD_RESET');
    const resetCode = String((lastSentTemplate as any).data.otpCode);
    assert(/^\d{6}$/.test(resetCode));
    assert((lastSentTemplate as any).data.resetUrl.includes('buyer%40souqnaa.com'));

    // Wrong code must be rejected
    const badResetCode = resetCode === '000000' ? '111111' : '000000';
    await assert.rejects(
      () => otpService.verifyOtpChallenge('buyer@souqnaa.com', badResetCode, 'reset_password', 'ar'),
      (err: any) => err.statusCode === 400 && err.code === 'INVALID_RESET_CODE'
    );

    // Valid code issues single-use resetToken and consumes the OTP immediately
    const verifyReset = await otpService.verifyOtpChallenge('buyer@souqnaa.com', resetCode, 'reset_password', 'ar');
    assert.strictEqual(verifyReset.verified, true);
    assert(typeof verifyReset.resetToken === 'string' && verifyReset.resetToken.length === 64);

    // Replaying the OTP must fail
    await assert.rejects(
      () => otpService.verifyOtpChallenge('buyer@souqnaa.com', resetCode, 'reset_password', 'ar'),
      (err: any) => err.statusCode === 400
    );

    // Wrong resetToken must fail
    await assert.rejects(
      () => otpService.consumePasswordResetAuthorization('buyer@souqnaa.com', { resetToken: 'b'.repeat(64) }, 'ar'),
      (err: any) => err.statusCode === 400 && err.code === 'INVALID_RESET_CODE'
    );

    // Valid resetToken succeeds once
    await otpService.consumePasswordResetAuthorization(
      'buyer@souqnaa.com',
      { resetToken: verifyReset.resetToken },
      'ar'
    );

    // Reusing resetToken must fail
    await assert.rejects(
      () =>
        otpService.consumePasswordResetAuthorization(
          'buyer@souqnaa.com',
          { resetToken: verifyReset.resetToken },
          'ar'
        ),
      (err: any) => err.statusCode === 400 && err.code === 'RESET_CODE_EXPIRED'
    );
    console.log('  ✓ Full Forgot Password -> Verify OTP -> Single-use resetToken -> Consume flow works end-to-end');

    // 7. Resend via generateAndSendOtp(type='reset_password') & direct code consumption works
    const resent = await otpService.generateAndSendOtp({
      target: 'buyer@souqnaa.com',
      type: 'reset_password',
      locale: 'en',
    });
    assert.strictEqual(resent.sent, true);
    const resentCode = String((lastSentTemplate as any).data.otpCode);
    await otpService.consumePasswordResetAuthorization('buyer@souqnaa.com', { code: resentCode }, 'en');
    await assert.rejects(
      () => otpService.consumePasswordResetAuthorization('buyer@souqnaa.com', { code: resentCode }, 'en'),
      (err: any) => err.statusCode === 400 && err.code === 'INVALID_RESET_CODE'
    );
    console.log('  ✓ Resend reset OTP & direct code consumption work cleanly with single-use guarantee');

    console.log('\n✅ ALL Email OTP & Password Reset tests PASSED!\n');
  } finally {
    (smtpEmailProvider as any).sendTemplate = originalSendTemplate;
    Object.entries(origEnv).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    await redis.disconnect();
  }
}

run().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});

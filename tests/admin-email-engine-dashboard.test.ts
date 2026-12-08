import assert from 'assert';
import http from 'http';
import dotenv from 'dotenv';
dotenv.config();

import { createApp } from '../src/app';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { resolveEmailConfig, setEmailRuntimeOverrides } from '../src/config';
import { JwtUtil } from '../src/utils/jwt.util';
import { AdminRbacService } from '../src/modules/admin/admin-rbac.service';
import { emailTrackingService } from '../src/modules/notifications/services/email-tracking.service';
import { adminEmailManagementService } from '../src/modules/notifications/services/admin-email-management.service';
import { notificationDispatcher } from '../src/modules/notifications/services/notification-dispatcher';

async function runAdminEmailEngineDashboardTests() {
  console.log('===============================================================');
  console.log('📊 SOUQNA Admin Email Engine Management & RBAC Integration Suite');
  console.log('===============================================================\n');

  let passed = 0;
  let failed = 0;

  function check(cond: boolean, name: string, detail?: string) {
    if (cond) {
      console.log(`  ✓ PASS: ${name}`);
      passed++;
    } else {
      console.error(`  ✗ FAIL: ${name}${detail ? ` (${detail})` : ''}`);
      failed++;
    }
  }

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  async function api(
    method: string,
    path: string,
    token?: string,
    body?: any
  ): Promise<{ status: number; body: any; raw: string }> {
    return new Promise((resolve) => {
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const req = http.request(
        `${baseUrl}${path}`,
        {
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            let parsed: any = {};
            try {
              parsed = JSON.parse(raw);
            } catch (_) {
              parsed = { raw };
            }
            resolve({ status: res.statusCode || 500, body: parsed, raw });
          });
        }
      );
      req.on('error', (err) => resolve({ status: 500, body: { error: err.message }, raw: err.message }));
      if (payload) req.write(payload);
      req.end();
    });
  }

  const ts = Date.now();
  const superAdminId = `test-email-super-${ts}`;
  const marketingAdminId = `test-email-mkt-${ts}`;
  const customerId = `test-email-cust-${ts}`;
  const sellerUserId = `test-email-sell-${ts}`;
  const createdUserIds = [superAdminId, marketingAdminId, customerId, sellerUserId];
  const createdNotificationIds: string[] = [];
  const createdOrderId = `ORD-EMAIL-TEST-${ts}`;

  const settingKeys = [
    'email_engine_runtime_overrides',
    'email_engine_alert_thresholds',
  ];
  const prevSettings = new Map<string, { value: string; type: string; group?: string }>();

  try {
    for (const k of settingKeys) {
      const row = await prisma.systemSetting.findUnique({ where: { key: k } });
      if (row) {
        prevSettings.set(k, {
          value: row.value,
          type: row.type,
          group: row.group || undefined,
        });
      }
    }

    await AdminRbacService.ensureSystemRolesAndPermissions();
    emailTrackingService.resetInMemoryStateForTests();
    adminEmailManagementService.resetCacheForTests();
    setEmailRuntimeOverrides(null);

    const [superRole, mktRole] = await Promise.all([
      prisma.role.findUnique({ where: { name: 'SUPER_ADMIN' } }),
      prisma.role.findUnique({ where: { name: 'CONTENT_MARKETING_ADMIN' } }),
    ]);
    assert(superRole, 'SUPER_ADMIN role must exist');
    assert(mktRole, 'CONTENT_MARKETING_ADMIN role must exist');

    await prisma.user.createMany({
      data: [
        {
          id: superAdminId,
          email: `super_email_${ts}@souqnaa.test`,
          phone: `+967701${ts.toString().slice(-6)}`,
          firstName: 'مدير',
          lastName: 'النظام',
          passwordHash: 'test-hash',
          role: 'ADMIN',
          isActive: true,
          isVerified: true,
        },
        {
          id: marketingAdminId,
          email: `mkt_email_${ts}@souqnaa.test`,
          phone: `+967702${ts.toString().slice(-6)}`,
          firstName: 'مشرف',
          lastName: 'المحتوى',
          passwordHash: 'test-hash',
          role: 'ADMIN',
          isActive: true,
          isVerified: true,
        },
        {
          id: customerId,
          email: `sensitive.ahmed.${ts}@example.com`,
          phone: `+967703${ts.toString().slice(-6)}`,
          firstName: 'أحمد',
          lastName: 'المشتري',
          passwordHash: 'test-hash',
          role: 'CUSTOMER',
          isActive: true,
          isVerified: true,
        },
        {
          id: sellerUserId,
          email: `merchant.salem.${ts}@example.com`,
          phone: `+967704${ts.toString().slice(-6)}`,
          firstName: 'سالم',
          lastName: 'التاجر',
          passwordHash: 'test-hash',
          role: 'SELLER',
          isActive: true,
          isVerified: true,
        },
      ],
    });

    await prisma.userRole.createMany({
      data: [
        { userId: superAdminId, roleId: superRole!.id },
        { userId: marketingAdminId, roleId: mktRole!.id },
      ],
    });

    const superTok = JwtUtil.generateTokens({
      userId: superAdminId,
      email: `super_email_${ts}@souqnaa.test`,
      role: 'ADMIN',
    });
    const mktTok = JwtUtil.generateTokens({
      userId: marketingAdminId,
      email: `mkt_email_${ts}@souqnaa.test`,
      role: 'ADMIN',
    });
    const custTok = JwtUtil.generateTokens({
      userId: customerId,
      email: `sensitive.ahmed.${ts}@example.com`,
      role: 'CUSTOMER',
    });

    await Promise.all([
      redis.set(`active_session:${superAdminId}`, superTok.sessionId, 3600),
      redis.set(`active_session:${marketingAdminId}`, mktTok.sessionId, 3600),
      redis.set(`active_session:${customerId}`, custTok.sessionId, 3600),
    ]);

    const notifDeliveredId = `notif-deliv-${ts}`;
    const notifOtpId = `notif-otp-${ts}`;
    const notifAmbigId = `notif-ambig-${ts}`;
    const notifFailedId = `notif-fail-${ts}`;
    const notifPromoPausedId = `notif-promo-${ts}`;
    createdNotificationIds.push(
      notifDeliveredId,
      notifOtpId,
      notifAmbigId,
      notifFailedId,
      notifPromoPausedId
    );

    const now = new Date();
    const sentAt = new Date(now.getTime() - 2500);

    const futureRetryAt = new Date(Date.now() + 60 * 60 * 1000);

    await prisma.notification.create({
      data: {
        id: notifDeliveredId,
        userId: customerId,
        recipientType: 'CUSTOMER',
        type: 'ORDER_STATUS',
        category: 'ORDER',
        priority: 'P1',
        titleAr: 'تم تأكيد طلبك بنجاح',
        titleEn: 'Order Confirmed',
        bodyAr: 'تفاصيل طلبك',
        bodyEn: 'Your order details',
        channels: JSON.stringify(['EMAIL']),
        entityType: 'ORDER',
        entityId: createdOrderId,
        status: 'DELIVERED',
        idempotencyKey: `idem-deliv-${ts}`,
        metadata: JSON.stringify({
          email: { messageId: `msg-resend-${ts}`, provider: 'RESEND' },
        }),
      },
    });

    const delivDelivered = await prisma.notificationDelivery.create({
      data: {
        notificationId: notifDeliveredId,
        recipientId: customerId,
        channel: 'EMAIL',
        provider: 'RESEND',
        status: 'DELIVERED',
        attemptCount: 1,
        sentAt,
        deliveredAt: now,
      },
    });

    await emailTrackingService.recordMessageReference({
      provider: 'RESEND',
      providerMessageId: `msg-resend-${ts}`,
      idempotencyKey: `idem-deliv-${ts}`,
      deliveryId: delivDelivered.id,
      notificationId: notifDeliveredId,
      recipientEmail: `sensitive.ahmed.${ts}@example.com`,
      subject: 'تأكيد الطلب في سوقنا',
      eventType: 'ORDER_CREATED',
      audience: 'CUSTOMER',
      templateKey: 'ORDER_CREATED',
      orderId: createdOrderId,
      status: 'DELIVERED',
      createdAt: now.toISOString(),
    });

    await prisma.notification.create({
      data: {
        id: notifOtpId,
        userId: customerId,
        recipientType: 'CUSTOMER',
        type: 'SYSTEM',
        category: 'AUTH',
        priority: 'P0',
        titleAr: 'رمز التحقق الخاص بك هو 849201 للدخول',
        titleEn: 'Your OTP verification code is 849201',
        bodyAr: 'رمز التحقق',
        bodyEn: 'OTP code',
        channels: JSON.stringify(['EMAIL']),
        status: 'SENT',
        idempotencyKey: `idem-otp-${ts}`,
      },
    });

    await prisma.notificationDelivery.create({
      data: {
        notificationId: notifOtpId,
        recipientId: customerId,
        channel: 'EMAIL',
        provider: 'SES',
        status: 'SENT',
        attemptCount: 1,
        sentAt: now,
      },
    });

    await prisma.notification.create({
      data: {
        id: notifAmbigId,
        userId: sellerUserId,
        recipientType: 'SELLER',
        type: 'PAYMENT',
        category: 'FINANCE',
        priority: 'P1',
        titleAr: 'إشعار تسوية مالية',
        titleEn: 'Seller Payout Settled',
        bodyAr: 'تمت معالجة الدفعة',
        bodyEn: 'Payout processed',
        channels: JSON.stringify(['EMAIL']),
        status: 'FAILED',
        scheduledAt: futureRetryAt,
        idempotencyKey: `idem-ambig-${ts}`,
        metadata: JSON.stringify({
          outbox: {
            attemptCount: 2,
            maxAttempts: 5,
            lastError: 'AMBIGUOUS_TIMEOUT: Upstream socket timed out after request dispatch',
          },
        }),
      },
    });

    await prisma.notificationDelivery.create({
      data: {
        notificationId: notifAmbigId,
        recipientId: sellerUserId,
        channel: 'EMAIL',
        provider: 'RESEND',
        status: 'FAILED',
        attemptCount: 2,
        lastError: 'AMBIGUOUS_TIMEOUT: Upstream socket timed out after request dispatch',
      },
    });

    await prisma.notification.create({
      data: {
        id: notifFailedId,
        userId: sellerUserId,
        recipientType: 'SELLER',
        type: 'ORDER_STATUS',
        category: 'ORDER',
        priority: 'P1',
        titleAr: 'طلب جديد في متجرك',
        titleEn: 'New Seller Order',
        bodyAr: 'لديك طلب جديد',
        bodyEn: 'New order arrived',
        channels: JSON.stringify(['EMAIL']),
        status: 'FAILED',
        scheduledAt: futureRetryAt,
        idempotencyKey: `idem-fail-${ts}`,
        metadata: JSON.stringify({
          outbox: {
            attemptCount: 1,
            maxAttempts: 5,
            lastError: 'TEMPORARY_RATE_LIMIT: Retryable throttling error',
          },
        }),
      },
    });

    await prisma.notificationDelivery.create({
      data: {
        notificationId: notifFailedId,
        recipientId: sellerUserId,
        channel: 'EMAIL',
        provider: 'SES',
        status: 'FAILED',
        attemptCount: 1,
        lastError: 'TEMPORARY_RATE_LIMIT: Retryable throttling error',
      },
    });

    console.log('--- [1/7] RBAC & Authorization Tests ---');

    const unauthRes = await api('GET', '/api/v1/notifications/admin/email/overview');
    check(unauthRes.status === 401, 'Unauthenticated request blocked with 401', `got ${unauthRes.status}`);

    const custRes = await api('GET', '/api/v1/notifications/admin/email/overview', custTok.accessToken);
    check(custRes.status === 403, 'Non-admin CUSTOMER blocked with 403', `got ${custRes.status}`);

    const mktTemplatesRes = await api('GET', '/api/v1/notifications/admin/email/templates', mktTok.accessToken);
    check(mktTemplatesRes.status === 200, 'Partial admin CONTENT_MARKETING_ADMIN allowed GET /templates');

    const mktAnalyticsRes = await api('GET', '/api/v1/notifications/admin/email/analytics', mktTok.accessToken);
    check(mktAnalyticsRes.status === 200, 'Partial admin CONTENT_MARKETING_ADMIN allowed GET /analytics');

    const mktConfigDenied = await api(
      'PUT',
      '/api/v1/notifications/admin/email/config',
      mktTok.accessToken,
      { primaryProvider: 'SES', confirmChange: true }
    );
    check(mktConfigDenied.status === 403, 'Partial admin blocked from PUT /config (403)', `got ${mktConfigDenied.status}`);

    const mktLogsDenied = await api('GET', '/api/v1/notifications/admin/email/logs', mktTok.accessToken);
    check(mktLogsDenied.status === 403, 'Partial admin blocked from GET /logs (403)', `got ${mktLogsDenied.status}`);

    const permRes = await api('GET', '/api/v1/notifications/admin/email/permissions', superTok.accessToken);
    const perms: string[] = permRes.body?.data?.permissions || [];
    check(
      permRes.status === 200 &&
        perms.includes('email.dashboard.view') &&
        perms.includes('email.failover.manage') &&
        perms.includes('email.queue.retry') &&
        perms.length === 12,
      'SUPER_ADMIN receives all 12 email.* permissions',
      `got ${perms.length}`
    );

    console.log('\n--- [2/7] Overview & Date Range Filter Tests ---');
    for (const preset of ['today', 'yesterday', '7d', '30d']) {
      const ov = await api(
        'GET',
        `/api/v1/notifications/admin/email/overview?preset=${preset}`,
        superTok.accessToken
      );
      check(
        ov.status === 200 &&
          ov.body?.data?.metrics?.totalSent !== undefined &&
          ov.body?.data?.providerAvailability?.RESEND !== undefined &&
          ov.body?.data?.providerAvailability?.SES !== undefined,
        `Overview works with preset=${preset}`
      );
    }

    const customFrom = new Date(Date.now() - 86400000).toISOString();
    const customTo = new Date(Date.now() + 3600000).toISOString();
    const customOv = await api(
      'GET',
      `/api/v1/notifications/admin/email/overview?preset=custom&from=${encodeURIComponent(customFrom)}&to=${encodeURIComponent(customTo)}`,
      superTok.accessToken
    );
    check(
      customOv.status === 200 &&
        Number(customOv.body?.data?.metrics?.deliveredEmails || 0) >= 1 &&
        Number(customOv.body?.data?.metrics?.failedEmails || 0) >= 1,
      'Custom date range returns real backend metrics'
    );

    console.log('\n--- [3/7] Providers Monitoring, Secret Masking & Controlled Config Update ---');
    const provRes = await api(
      'GET',
      '/api/v1/notifications/admin/email/providers?verify=false',
      superTok.accessToken
    );
    const provRaw = provRes.raw;
    const rawResendKey = process.env.RESEND_API_KEY || 'NO_REAL_KEY_PRESENT';
    const rawSesSecret = process.env.AWS_SES_SECRET_ACCESS_KEY || 'NO_REAL_SECRET_PRESENT';
    check(
      provRes.status === 200 &&
        provRes.body?.data?.resend?.maskedApiKey !== undefined &&
        provRes.body?.data?.ses?.maskedAccessKey !== undefined &&
        provRes.body?.data?.smtp?.sendingStats !== undefined &&
        (!process.env.RESEND_API_KEY || !provRaw.includes(rawResendKey)) &&
        (!process.env.AWS_SES_SECRET_ACCESS_KEY || !provRaw.includes(rawSesSecret)),
      'Providers panel separates Resend, SES & SMTP cleanly without exposing full API keys or AWS secrets'
    );

    const noConfirmRes = await api(
      'PUT',
      '/api/v1/notifications/admin/email/config',
      superTok.accessToken,
      { primaryProvider: 'SES', fallbackProvider: 'RESEND', failoverEnabled: true }
    );
    check(
      noConfirmRes.status === 400 &&
        /[\u0600-\u06FF]/.test(String(noConfirmRes.body?.error?.localizedMessage?.ar || '')),
      'PUT /config requires confirmChange=true and returns localized Arabic error',
      `got ${noConfirmRes.status}`
    );

    const sameProvRes = await api(
      'PUT',
      '/api/v1/notifications/admin/email/config',
      superTok.accessToken,
      { primaryProvider: 'SES', fallbackProvider: 'SES', failoverEnabled: true, confirmChange: true }
    );
    check(
      sameProvRes.status === 400 &&
        /[\u0600-\u06FF]/.test(String(sameProvRes.body?.error?.localizedMessage?.ar || '')),
      'PUT /config rejects identical primary and fallback providers with Arabic localizedMessage'
    );

    const cfgUpdateRes = await api(
      'PUT',
      '/api/v1/notifications/admin/email/config',
      superTok.accessToken,
      {
        primaryProvider: 'SES',
        fallbackProvider: 'RESEND',
        failoverEnabled: true,
        sesMaxSendRate: 20,
        resendMaxSendRate: 12,
        confirmChange: true,
      }
    );
    check(
      cfgUpdateRes.status === 200 &&
        cfgUpdateRes.body?.data?.mode === 'SES_PRIMARY_RESEND_FALLBACK' &&
        cfgUpdateRes.body?.data?.sesMaxSendRate === 20,
      'PUT /config updates routing mode to SES_PRIMARY_RESEND_FALLBACK & rate limits'
    );

    const [sysAudit, notifAudit] = await Promise.all([
      prisma.auditLog.findFirst({
        where: {
          userId: superAdminId,
          resource: 'email_engine',
          action: {
            in: [
              'EMAIL_PRIMARY_PROVIDER_SWITCHED',
              'EMAIL_FAILOVER_CONFIG_UPDATED',
              'EMAIL_RATE_LIMITS_UPDATED',
            ],
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.notificationAuditLog.findFirst({
        where: {
          adminId: superAdminId,
          action: {
            in: [
              'EMAIL_PRIMARY_PROVIDER_SWITCHED',
              'EMAIL_FAILOVER_CONFIG_UPDATED',
              'EMAIL_RATE_LIMITS_UPDATED',
            ],
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    check(
      Boolean(sysAudit && notifAudit && sysAudit.details?.includes('SES_PRIMARY_RESEND_FALLBACK')),
      'Configuration change recorded in both AuditLog and NotificationAuditLog'
    );

    console.log('\n--- [4/7] Activity Logs Search, PII Masking & OTP Scrubbing ---');
    const orderLogsRes = await api(
      'GET',
      `/api/v1/notifications/admin/email/logs?search=${encodeURIComponent(createdOrderId)}`,
      superTok.accessToken
    );
    const logItem = orderLogsRes.body?.data?.items?.[0];
    check(
      orderLogsRes.status === 200 &&
        orderLogsRes.body?.data?.items?.length >= 1 &&
        logItem?.orderId === createdOrderId &&
        !orderLogsRes.raw.includes(`sensitive.ahmed.${ts}@example.com`) &&
        String(logItem?.recipient || '').includes('***'),
      'Activity logs search by orderId works and masks recipient PII',
      JSON.stringify(logItem || orderLogsRes.body)
    );

    const otpLogsRes = await api(
      'GET',
      '/api/v1/notifications/admin/email/logs?limit=50',
      superTok.accessToken
    );
    const otpItem = (otpLogsRes.body?.data?.items || []).find((r: any) => r.notificationId === notifOtpId);
    check(
      Boolean(otpItem && !String(otpItem.subject).includes('849201') && String(otpItem.subject).includes('******')),
      'OTP verification digit sequences scrubbed from displayed subject'
    );

    console.log('\n--- [5/7] Queue Monitoring, Safe Retry & Nonessential Pause ---');
    const queueRes = await api('GET', '/api/v1/notifications/admin/email/queue', superTok.accessToken);
    const failItems: any[] = queueRes.body?.data?.failures?.items || [];
    const ambigRow = failItems.find((x) => x.id === notifAmbigId);
    const eligRow = failItems.find((x) => x.id === notifFailedId);
    check(
      queueRes.status === 200 &&
        ambigRow?.isAmbiguous === true &&
        ambigRow?.retryEligible === false &&
        eligRow?.retryEligible === true,
      'Queue monitor classifies AMBIGUOUS_TIMEOUT as non-retry-eligible while keeping retryable row eligible'
    );

    const retryRes = await api(
      'POST',
      '/api/v1/notifications/admin/email/queue/retry',
      superTok.accessToken,
      { notificationIds: [notifAmbigId, notifFailedId], confirmAction: true }
    );
    check(
      retryRes.status === 200 &&
        retryRes.body?.data?.requeued === 1 &&
        retryRes.body?.data?.skippedAmbiguous === 1,
      'Safe retry requeues eligible failure and blocks AMBIGUOUS_TIMEOUT message',
      JSON.stringify(retryRes.body?.data)
    );

    const pauseRes = await api(
      'POST',
      '/api/v1/notifications/admin/email/queue/pause-nonessential',
      superTok.accessToken,
      { confirmAction: true }
    );
    check(
      pauseRes.status === 200 &&
        pauseRes.body?.data?.nonessentialPaused === true &&
        resolveEmailConfig().queue.nonessentialPaused === true,
      'Nonessential marketing paused safely in authoritative backend config'
    );

    await prisma.notification.create({
      data: {
        id: notifPromoPausedId,
        userId: customerId,
        recipientType: 'CUSTOMER',
        type: 'PROMOTION',
        category: 'PROMOTION',
        priority: 'P3',
        titleAr: 'عرض تسويقي للمتجر',
        titleEn: 'Store Promo Campaign',
        bodyAr: 'خصومات موسمية',
        bodyEn: 'Seasonal discounts',
        channels: JSON.stringify(['EMAIL']),
        status: 'QUEUED',
        idempotencyKey: `idem-promo-paused-${ts}`,
        metadata: JSON.stringify({ priority: 'P3' }),
      },
    });

    await notificationDispatcher.processAllQueued(25);
    const pausedPromoRow = await prisma.notification.findUnique({
      where: { id: notifPromoPausedId },
      select: { status: true },
    });
    check(
      pausedPromoRow?.status === 'QUEUED',
      'Queued low-priority promotional email remains deferred while nonessentialPaused is active',
      pausedPromoRow?.status ?? undefined
    );

    const resumeRes = await api(
      'POST',
      '/api/v1/notifications/admin/email/queue/resume-nonessential',
      superTok.accessToken,
      { confirmAction: true }
    );
    check(
      resumeRes.status === 200 &&
        resumeRes.body?.data?.nonessentialPaused === false &&
        resolveEmailConfig().queue.nonessentialPaused === false,
      'Nonessential processing resumed cleanly'
    );

    console.log('\n--- [6/7] Analytics (Daily/Monthly) & Templates Management ---');
    const dailyAnalytic = await api(
      'GET',
      '/api/v1/notifications/admin/email/analytics?granularity=daily&preset=30d',
      superTok.accessToken
    );
    const monthlyAnalytic = await api(
      'GET',
      '/api/v1/notifications/admin/email/analytics?granularity=monthly&preset=30d',
      superTok.accessToken
    );
    check(
      dailyAnalytic.status === 200 &&
        Array.isArray(dailyAnalytic.body?.data?.timeSeries) &&
        dailyAnalytic.body?.data?.audienceVolume?.CUSTOMER >= 0 &&
        monthlyAnalytic.status === 200 &&
        Array.isArray(monthlyAnalytic.body?.data?.providerComparison),
      'Analytics returns daily & monthly series, provider comparison, audience and traffic breakdowns'
    );

    const catalogRes = await api('GET', '/api/v1/notifications/admin/email/templates', superTok.accessToken);
    check(
      catalogRes.status === 200 && (catalogRes.body?.data?.templates?.length || 0) >= 14,
      'Templates catalog exposes all registered transactional & operational templates'
    );

    const arPreview = await api(
      'POST',
      '/api/v1/notifications/admin/email/templates/ORDER_CONFIRMATION/preview',
      superTok.accessToken,
      { locale: 'ar', audience: 'CUSTOMER', useSampleDefaults: false, data: {} }
    );
    const enSellerPreview = await api(
      'POST',
      '/api/v1/notifications/admin/email/templates/SELLER_NOTIFICATION/preview',
      superTok.accessToken,
      { locale: 'en', audience: 'SELLER', useSampleDefaults: true }
    );
    const badTpl = await api(
      'POST',
      '/api/v1/notifications/admin/email/templates/EVIL_JS_INJECT/preview',
      superTok.accessToken,
      { locale: 'en' }
    );
    check(
      arPreview.status === 200 &&
        arPreview.body?.data?.missingVariables?.length > 0 &&
        String(arPreview.body?.data?.rendered?.html || '').includes('dir="rtl"') &&
        enSellerPreview.status === 200 &&
        String(enSellerPreview.body?.data?.rendered?.html || '').includes('dir="ltr"') &&
        badTpl.status >= 400,
      'Templates support AR RTL & EN LTR previews, missing-variable validation, and reject arbitrary templates'
    );

    const customTestPreview = await api(
      'POST',
      '/api/v1/notifications/admin/email/templates/WELCOME/preview',
      superTok.accessToken,
      {
        locale: 'en',
        audience: 'CUSTOMER',
        useSampleDefaults: false,
        data: { name: 'RealAdminInputName' },
      }
    );
    check(
      customTestPreview.status === 200 &&
        customTestPreview.body?.data?.valid === true &&
        String(customTestPreview.body?.data?.rendered?.html || '').includes('RealAdminInputName'),
      'Template preview respects custom non-mock variable data when provided'
    );

    console.log('\n--- [7/7] Alerts Evaluation, Thresholds & Audit Trail ---');
    const threshRes = await api(
      'PUT',
      '/api/v1/notifications/admin/email/alerts/thresholds',
      superTok.accessToken,
      {
        thresholds: { bounceRateWarnPct: 1.5, alertCooldownMinutes: 45 },
        confirmChange: true,
      }
    );
    check(
      threshRes.status === 200 && threshRes.body?.data?.bounceRateWarnPct === 1.5,
      'Alert threshold configuration persisted and audited'
    );

    const evalRes = await api(
      'POST',
      '/api/v1/notifications/admin/email/alerts/evaluate',
      superTok.accessToken,
      {}
    );
    check(
      evalRes.status === 200 &&
        Array.isArray(evalRes.body?.data?.rules) &&
        evalRes.body?.data?.rules?.length >= 10,
      'Alert engine evaluates all 10 incident & reliability rules'
    );
  } finally {
    console.log('\n--- Cleaning up synthetic test records & restoring baseline ---');
    setEmailRuntimeOverrides(null);
    emailTrackingService.resetInMemoryStateForTests();
    adminEmailManagementService.resetCacheForTests();

    for (const k of settingKeys) {
      const prev = prevSettings.get(k);
      if (prev) {
        await prisma.systemSetting.upsert({
          where: { key: k },
          create: { key: k, value: prev.value, type: prev.type, group: prev.group || 'NOTIFICATIONS' },
          update: { value: prev.value },
        });
      } else {
        await prisma.systemSetting.deleteMany({ where: { key: k } });
      }
    }

    await prisma.notificationAuditLog.deleteMany({
      where: {
        OR: [
          { adminId: { in: [superAdminId, marketingAdminId] } },
          { targetId: `msg-resend-${ts}` },
        ],
      },
    });
    await prisma.auditLog.deleteMany({
      where: { userId: { in: createdUserIds } },
    });
    if (createdNotificationIds.length > 0) {
      await prisma.notificationDelivery.deleteMany({
        where: { notificationId: { in: createdNotificationIds } },
      });
      await prisma.notification.deleteMany({
        where: { id: { in: createdNotificationIds } },
      });
    }
    await prisma.userRole.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
    await redis.disconnect();
  }

  console.log(`\n===============================================================`);
  console.log(`SUMMARY: ${passed} passed, ${failed} failed`);
  console.log(`===============================================================\n`);
  if (failed > 0) process.exit(1);
}

runAdminEmailEngineDashboardTests().catch((err) => {
  console.error('Unhandled test runner error:', err);
  process.exit(1);
});

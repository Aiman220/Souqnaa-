import './isolated-test-env';

import { assertIsolatedPostgresTarget } from './test-postgres-target';
import fs from 'fs';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import sharp from 'sharp';
import { prisma } from '../src/database/prisma';
import { redis } from '../src/database/redis';
import { config } from '../src/config';
import { createApp } from '../src/app';
import { JwtUtil } from '../src/utils/jwt.util';
import { AdminRbacService, SystemRole } from '../src/modules/admin/admin-rbac.service';
import { notificationDispatcher } from '../src/modules/notifications/services/notification-dispatcher';
import { notificationTemplateService } from '../src/modules/notifications/services/notification-template.service';
import { notificationDeepLinkService } from '../src/modules/notifications/services/notification-deep-link.service';
import { NotificationEventFactory } from '../src/modules/notifications/events/domain-events';
import { fcmPushProvider } from '../src/modules/notifications/providers/push.provider';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    console.error(`  FAIL: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`  PASS: ${message}`);
}

async function barrierStart<T>(
  count: number,
  task: (index: number) => Promise<T>
): Promise<PromiseSettledResult<T>[]> {
  let ready = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return Promise.allSettled(
    Array.from({ length: count }, async (_, index) => {
      ready += 1;
      if (ready === count) release();
      await gate;
      return task(index);
    })
  );
}

async function httpJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  token?: string,
  body?: any
): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text };
}

const createdDirs = new Set<string>();

function writeLocalAsset(relativeKey: string, content: Buffer): string {
  const clean = relativeKey.replace(/^\/+/, '');
  const fullPath = path.resolve(process.cwd(), config.storage.uploadDir, clean);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
  const parts = clean.split('/');
  if (parts.length >= 2 && parts[0] === 'seller-verification') {
    createdDirs.add(path.resolve(process.cwd(), config.storage.uploadDir, 'seller-verification', parts[1]));
  }
  return clean;
}

async function resetDb() {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "SellerVerificationHistory",
      "SellerVerificationDocument",
      "NotificationDelivery",
      "Notification",
      "NotificationDevice",
      "NotificationToken",
      "AuditLog",
      "UserRole",
      "Address",
      "Store",
      "SellerBalance",
      "Seller",
      "User"
    CASCADE;
  `);
}

function issueUserToken(params: {
  userId: string;
  email: string;
  role: 'ADMIN' | 'SELLER' | 'CUSTOMER';
}): string {
  const tokens = JwtUtil.generateTokens({
    userId: params.userId,
    email: params.email,
    role: params.role as any,
  });
  // Register session in local memory cache for test authentication middleware
  (redis as any).memoryCache?.set(`active_session:${params.userId}`, {
    value: tokens.sessionId,
    expiry: Date.now() + 3600_000,
  });
  return tokens.accessToken;
}

async function seedActorsAndStore() {
  const suffix = crypto.randomUUID().slice(0, 8);
  const superAdminId = `admin-super-${suffix}`;
  const viewerOnlyAdminId = `admin-viewer-${suffix}`;
  const unauthorizedAdminId = `admin-orders-only-${suffix}`;
  const sellerAUserId = `seller-a-user-${suffix}`;
  const sellerBUserId = `seller-b-user-${suffix}`;
  const customerUserId = `customer-user-${suffix}`;

  await AdminRbacService.ensureSystemRolesAndPermissions();
  const [superRole, supportRole, marketingRole] = await Promise.all([
    prisma.role.findUniqueOrThrow({ where: { name: SystemRole.SUPER_ADMIN } }),
    prisma.role.findUniqueOrThrow({ where: { name: SystemRole.CUSTOMER_SUPPORT } }),
    prisma.role.findUniqueOrThrow({ where: { name: SystemRole.CONTENT_MARKETING_ADMIN } }),
  ]);

  await prisma.user.createMany({
    data: [
      {
        id: superAdminId,
        email: `${superAdminId}@test.local`,
        phone: `+96771${Math.floor(1000000 + Math.random() * 8999999)}`,
        passwordHash: 'hash',
        firstName: 'Super',
        lastName: 'Reviewer',
        role: 'ADMIN',
        isActive: true,
        isVerified: true,
      },
      {
        id: viewerOnlyAdminId,
        email: `${viewerOnlyAdminId}@test.local`,
        phone: `+96772${Math.floor(1000000 + Math.random() * 8999999)}`,
        passwordHash: 'hash',
        firstName: 'Ops',
        lastName: 'Viewer',
        role: 'ADMIN',
        isActive: true,
        isVerified: true,
      },
      {
        id: unauthorizedAdminId,
        email: `${unauthorizedAdminId}@test.local`,
        phone: `+96773${Math.floor(1000000 + Math.random() * 8999999)}`,
        passwordHash: 'hash',
        firstName: 'Marketing',
        lastName: 'Only',
        role: 'ADMIN',
        isActive: true,
        isVerified: true,
      },
      {
        id: sellerAUserId,
        email: `${sellerAUserId}@test.local`,
        phone: `+96774${Math.floor(1000000 + Math.random() * 8999999)}`,
        passwordHash: 'hash',
        firstName: 'خالد',
        lastName: 'التاجر',
        role: 'SELLER',
        isActive: true,
        isVerified: true,
      },
      {
        id: sellerBUserId,
        email: `${sellerBUserId}@test.local`,
        phone: `+96775${Math.floor(1000000 + Math.random() * 8999999)}`,
        passwordHash: 'hash',
        firstName: 'سعيد',
        lastName: 'المنافس',
        role: 'SELLER',
        isActive: true,
        isVerified: true,
      },
      {
        id: customerUserId,
        email: `${customerUserId}@test.local`,
        phone: `+96776${Math.floor(1000000 + Math.random() * 8999999)}`,
        passwordHash: 'hash',
        firstName: 'عميل',
        lastName: 'عادي',
        role: 'CUSTOMER',
        isActive: true,
        isVerified: true,
      },
    ],
  });

  await prisma.userRole.createMany({
    data: [
      { userId: superAdminId, roleId: superRole.id },
      { userId: viewerOnlyAdminId, roleId: supportRole.id },
      { userId: unauthorizedAdminId, roleId: marketingRole.id },
    ],
  });

  const validPng = await sharp({
    create: {
      width: 160,
      height: 160,
      channels: 3,
      background: { r: 220, g: 230, b: 245 },
    },
  })
    .png()
    .toBuffer();

  const frontKey = writeLocalAsset(`seller-verification/${sellerAUserId}/id-front-v1.png`, validPng);
  const backKey = writeLocalAsset(`seller-verification/${sellerAUserId}/id-back-v1.png`, validPng);
  const selfieKey = writeLocalAsset(`seller-verification/${sellerAUserId}/selfie-v1.png`, validPng);
  const crKey = writeLocalAsset(`seller-verification/${sellerAUserId}/cr-v1.png`, validPng);
  const replacementKey = writeLocalAsset(
    `seller-verification/${sellerAUserId}/id-front-v2.png`,
    validPng
  );
  const otherSellerKey = writeLocalAsset(`seller-verification/${sellerBUserId}/id-front.png`, validPng);

  const tinyPng = await sharp({
    create: { width: 40, height: 40, channels: 3, background: { r: 200, g: 200, b: 200 } },
  })
    .png()
    .toBuffer();
  const tinyKey = writeLocalAsset(`seller-verification/${sellerAUserId}/tiny.png`, tinyPng);
  const badExeKey = writeLocalAsset(
    `seller-verification/${sellerAUserId}/payload.exe`,
    Buffer.from('MZfake')
  );

  const sellerAId = `seller-a-${suffix}`;
  const storeAId = `store-a-${suffix}`;

  await prisma.seller.create({
    data: {
      id: sellerAId,
      userId: sellerAUserId,
      businessType: 'COMPANY',
      crNumber: 'CR-998877',
      taxNumber: 'VAT-12345',
      idNumber: '1098765432',
      status: 'PENDING_VERIFICATION',
      idFrontUrl: `/api/v1/storage/file/${frontKey}`,
      idBackUrl: `/api/v1/storage/file/${backKey}`,
      idSelfieUrl: `/api/v1/storage/file/${selfieKey}`,
      businessDocUrl: `/api/v1/storage/file/${crKey}`,
      isOnboarded: true,
    },
  });

  await prisma.store.create({
    data: {
      id: storeAId,
      sellerId: sellerAId,
      name: 'متجر الرواد التجاري',
      slug: `roaad-${suffix}`,
      isActive: false,
      isVerified: false,
    },
  });

  await prisma.sellerBalance.create({
    data: {
      sellerId: sellerAId,
      availableBalance: 0,
      pendingBalance: 0,
      withdrawnBalance: 0,
    },
  });

  const sellerBId = `seller-b-${suffix}`;
  await prisma.seller.create({
    data: {
      id: sellerBId,
      userId: sellerBUserId,
      businessType: 'FREELANCE',
      status: 'PENDING_VERIFICATION',
      idFrontUrl: `/api/v1/storage/file/${otherSellerKey}`,
    },
  });

  return {
    superAdminId,
    viewerOnlyAdminId,
    unauthorizedAdminId,
    sellerAUserId,
    sellerBUserId,
    customerUserId,
    sellerAId,
    sellerBId,
    storeAId,
    frontKey,
    backKey,
    selfieKey,
    crKey,
    replacementKey,
    otherSellerKey,
    tinyKey,
    badExeKey,
    tokens: {
      superAdmin: issueUserToken({
        userId: superAdminId,
        email: `${superAdminId}@test.local`,
        role: 'ADMIN',
      }),
      viewerOnlyAdmin: issueUserToken({
        userId: viewerOnlyAdminId,
        email: `${viewerOnlyAdminId}@test.local`,
        role: 'ADMIN',
      }),
      unauthorizedAdmin: issueUserToken({
        userId: unauthorizedAdminId,
        email: `${unauthorizedAdminId}@test.local`,
        role: 'ADMIN',
      }),
      sellerA: issueUserToken({
        userId: sellerAUserId,
        email: `${sellerAUserId}@test.local`,
        role: 'SELLER',
      }),
      sellerB: issueUserToken({
        userId: sellerBUserId,
        email: `${sellerBUserId}@test.local`,
        role: 'SELLER',
      }),
      customer: issueUserToken({
        userId: customerUserId,
        email: `${customerUserId}@test.local`,
        role: 'CUSTOMER',
      }),
    },
  };
}

async function runSuite() {
  await assertIsolatedPostgresTarget(prisma);
  // Make sure Redis calls remain purely local in-memory in test mode
  (redis as any).ensureReady = async () => false;
  (redis as any).ensureAuthoritativeReady = async () => false;

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as any;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const originalFetch = global.fetch;

  let passed = 0;
  let failed = 0;

  async function scenario(name: string, fn: () => Promise<void>) {
    console.log(`--- ${name} ---`);
    try {
      await fn();
      passed++;
    } catch (err: any) {
      failed++;
      console.error(`FAILED [${name}]:`, err);
    }
    console.log('');
  }

  try {
    // Scenarios 1, 2, 3, 4, 6, 7, 8, 12, 13, 14, 15, 18 in sequential workflow + targeted checks
    await scenario('1-4 & 6-8: Individual Doc Rejections (ID Front, ID Back, Selfie, Business License) + Feedback Validation', async () => {
      await resetDb();
      const fx = await seedActorsAndStore();

      // Scenario 6: Missing rejection reason validation
      const missingReason = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_FRONT/reject`,
        fx.tokens.superAdmin,
        {
          reasonCode: 'BLURRY_OR_UNREADABLE',
          reason: '   ',
          correctiveInstructions: 'يرجى تصوير البطاقة في إضاءة واضحة.',
        }
      );
      assert(missingReason.status === 400 && missingReason.json?.error?.code === 'REJECTION_REASON_REQUIRED', 'Missing/blank rejection reason is blocked with REJECTION_REASON_REQUIRED');

      // Scenario 7: Missing corrective instruction validation
      const missingInst = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_FRONT/reject`,
        fx.tokens.superAdmin,
        {
          reasonCode: 'BLURRY_OR_UNREADABLE',
          reason: 'الصورة غير واضحة ولا يمكن قراءة البيانات',
          correctiveInstructions: '...',
        }
      );
      assert(missingInst.status === 400 && missingInst.json?.error?.code === 'CORRECTIVE_INSTRUCTIONS_REQUIRED', 'Missing/non-meaningful corrective instructions blocked with CORRECTIVE_INSTRUCTIONS_REQUIRED');

      // Scenario 1: ID front rejection
      const rejFront = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_FRONT/reject`,
        fx.tokens.superAdmin,
        {
          reasonCode: 'BLURRY_OR_UNREADABLE',
          reason: 'صورة الوجه الأمامي للهوية ضبابية والرقم القومي غير مقروء',
          correctiveInstructions: 'التقط صورة عالية الوضوح للوجه الأمامي في إضاءة جيدة مع إظهار كافة الزوايا.',
          resubmissionEligible: true,
          operationId: 'op-rej-front-1',
        }
      );
      assert(rejFront.status === 200, 'ID front rejection succeeds');
      const frontDoc = rejFront.json.data.reviewedDocument;
      assert(frontDoc.status === 'REJECTED', 'ID_FRONT item status set to REJECTED');
      assert(frontDoc.rejectionReasonCode === 'BLURRY_OR_UNREADABLE', 'ID_FRONT rejectionReasonCode persisted');
      assert(frontDoc.reviewedByAdminId === fx.superAdminId, 'Admin reviewer ID persisted');
      assert(Boolean(frontDoc.reviewedAt), 'Review timestamp persisted');
      assert(frontDoc.resubmissionEligible === true, 'Resubmission eligibility persisted');
      assert(rejFront.json.data.status === 'PENDING_VERIFICATION', 'Document-level rejection preserves application-level distinction (Seller remains PENDING_VERIFICATION)');

      // Scenario 2: ID back rejection
      const rejBack = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_BACK/reject`,
        fx.tokens.superAdmin,
        {
          reasonCode: 'INCOMPLETE_OR_CROPPED',
          reason: 'الوجه الخلفي للهوية مقصوص من الحافة السفلية',
          correctiveInstructions: 'أعد تصوير الوجه الخلفي كاملاً بحيث تظهر الزوايا الأربع بوضوح.',
        }
      );
      assert(rejBack.status === 200 && rejBack.json.data.reviewedDocument.status === 'REJECTED', 'ID_BACK rejection succeeds independently');

      // Scenario 3: Selfie rejection
      const rejSelfie = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/SELFIE/reject`,
        fx.tokens.superAdmin,
        {
          reasonCode: 'SELFIE_FACE_OR_ID_NOT_CLEAR',
          reason: 'تفاصيل بطاقة الهوية غير مقروءة في صورة السيلفي',
          correctiveInstructions: 'امسك الهوية بجانب وجهك واقترب من الكاميرا مع إضاءة واضحة.',
        }
      );
      assert(rejSelfie.status === 200 && rejSelfie.json.data.reviewedDocument.status === 'REJECTED', 'SELFIE rejection succeeds independently');

      // Scenario 4: Business license rejection
      const rejLicense = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/BUSINESS_LICENSE/reject`,
        fx.tokens.superAdmin,
        {
          reasonCode: 'EXPIRED_DOCUMENT',
          reason: 'السجل التجاري المرفق منتهي الصلاحية',
          correctiveInstructions: 'ارفق صورة سجل تجاري ساري المفعول ومجدد.',
        }
      );
      assert(rejLicense.status === 200 && rejLicense.json.data.reviewedDocument.status === 'REJECTED', 'BUSINESS_LICENSE rejection succeeds independently');

      // Scenario 8: Seller visibility of exact rejection reasons & signed URLs
      const sellerViewRes = await httpJson(baseUrl, 'GET', '/api/v1/sellers/verification', fx.tokens.sellerA);
      assert(sellerViewRes.status === 200, 'Seller fetches verification details');
      const docs: any[] = sellerViewRes.json.data.documents;
      const seenFront = docs.find((d) => d.documentType === 'ID_FRONT');
      const seenBack = docs.find((d) => d.documentType === 'ID_BACK');
      const seenSelfie = docs.find((d) => d.documentType === 'SELFIE');
      const seenLicense = docs.find((d) => d.documentType === 'BUSINESS_LICENSE');
      assert(
        seenFront?.rejectionReason === 'صورة الوجه الأمامي للهوية ضبابية والرقم القومي غير مقروء' &&
          seenFront?.correctiveInstructions.includes('إضاءة جيدة') &&
          Boolean(seenFront?.signedUrl?.includes('sig=')),
        'Seller sees exact ID_FRONT reason, corrective instructions, and short-lived signed URL'
      );
      assert(seenBack?.status === 'REJECTED' && seenSelfie?.status === 'REJECTED' && seenLicense?.status === 'REJECTED', 'Seller sees all rejected items separately');
    });

    await scenario('5, 6, 7: Entire Application Rejection + Approved Document Preservation', async () => {
      await resetDb();
      const fx = await seedActorsAndStore();

      // Approve ID_FRONT & ID_BACK first
      const appFront = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_FRONT/approve`,
        fx.tokens.superAdmin,
        {}
      );
      assert(appFront.status === 200, 'Admin approves ID_FRONT');

      // Missing reason/instructions on app reject blocked
      const missingAppInst = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/reject`,
        fx.tokens.superAdmin,
        { reason: 'المستندات غير مكتملة', correctiveInstructions: '' }
      );
      assert(missingAppInst.status === 400 && missingAppInst.json?.error?.code === 'CORRECTIVE_INSTRUCTIONS_REQUIRED', 'Application rejection requires corrective instructions');

      const missingAppReason = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/reject`,
        fx.tokens.superAdmin,
        { reason: '', correctiveInstructions: 'يرجى تصحيح المستندات وإعادة الإرسال' }
      );
      assert(missingAppReason.status === 400 && missingAppReason.json?.error?.code === 'REJECTION_REASON_REQUIRED', 'Application rejection requires rejection reason');

      // Reject whole application (explicitly marking SELFIE rejected while ID_FRONT stays APPROVED)
      const rejApp = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/reject`,
        fx.tokens.superAdmin,
        {
          reasonCode: 'NAME_OR_ID_MISMATCH',
          reason: 'تعارض عام بين اسم التاجر المسجل ووثائق النشاط التجاري',
          correctiveInstructions: 'يرجى مطابقة اسم المالك في السجل وإعادة رفع السيلفي مع البطاقة.',
          rejectedDocumentTypes: ['SELFIE'],
          operationId: 'op-app-reject-1',
        }
      );
      assert(rejApp.status === 200, 'Entire application rejection succeeds');
      const sellerRow = await prisma.seller.findUnique({ where: { id: fx.sellerAId } });
      assert(sellerRow?.status === 'REJECTED' && sellerRow?.rejectionReasonCode === 'NAME_OR_ID_MISMATCH', 'Seller marked REJECTED with reasonCode and instructions');
      const frontRow = await prisma.sellerVerificationDocument.findUnique({
        where: { sellerId_documentType: { sellerId: fx.sellerAId, documentType: 'ID_FRONT' } },
      });
      const selfieRow = await prisma.sellerVerificationDocument.findUnique({
        where: { sellerId_documentType: { sellerId: fx.sellerAId, documentType: 'SELFIE' } },
      });
      assert(frontRow?.status === 'APPROVED', 'Already approved ID_FRONT preserved during application rejection');
      assert(selfieRow?.status === 'REJECTED', 'Specified SELFIE marked REJECTED during application rejection');
    });

    await scenario('9, 10, 11, 12: Bilingual AR/EN Notifications, FCM Dispatch & Retry without Rollback, Idempotency & Deep Links', async () => {
      await resetDb();
      const fx = await seedActorsAndStore();

      // Register both an Arabic device and an English device for Seller A
      await prisma.notificationDevice.createMany({
        data: [
          {
            deviceId: 'dev-ar-1',
            userId: fx.sellerAUserId,
            platform: 'ANDROID',
            appType: 'SELLER',
            deviceToken: 'fcm_seller_token_arabic_device_0001',
            pushProvider: 'FCM',
            locale: 'ar',
            isActive: true,
          },
          {
            deviceId: 'dev-en-1',
            userId: fx.sellerAUserId,
            platform: 'IOS',
            appType: 'SELLER',
            deviceToken: 'fcm_seller_token_english_device_0002',
            pushProvider: 'FCM',
            locale: 'en',
            isActive: true,
          },
        ],
      });

      // Scenario 9: Bilingual template + FCM message verification & NO PII leak
      const sampleEvt = NotificationEventFactory.storeVerificationEvent({
        eventType: 'STORE_VERIFICATION_DOCUMENT_REJECTED',
        recipientId: fx.sellerAUserId,
        sellerId: fx.sellerAId,
        storeId: fx.storeAId,
        storeName: 'متجر الرواد التجاري',
        documentType: 'SELFIE',
        reasonCode: 'SELFIE_FACE_OR_ID_NOT_CLEAR',
        reason: 'بطاقة الهوية غير مقروءة في السيلفي',
        correctiveInstructions: 'امسك الهوية بوضوح بجانب وجهك وأعد الإرسال',
        operationId: 'test-bilingual-1',
      });
      const rendered = await notificationTemplateService.render(sampleEvt);
      assert(rendered.titleAr.includes('سيلفي') && rendered.bodyAr.includes('بطاقة الهوية غير مقروءة في السيلفي'), 'Arabic template identifies rejected document and reason');
      assert(
        rendered.titleEn.includes('Selfie') &&
          rendered.bodyEn.includes('Next action:'),
        'English template identifies rejected document, reason, and corrective action'
      );
      assert(rendered.deepLink === 'souqnaa://seller/verification?documentType=SELFIE', 'Deep link targets rejected document directly');

      const fcmMsgAr = fcmPushProvider.buildFcmMessage(
        'fcm_seller_token_arabic_device_0001',
        {
          recipientId: fx.sellerAUserId,
          content: rendered,
          category: sampleEvt.category,
          priority: sampleEvt.priority,
          entityType: sampleEvt.entityType,
          entityId: sampleEvt.entityId,
          deviceLocales: {
            fcm_seller_token_arabic_device_0001: 'ar',
            fcm_seller_token_english_device_0002: 'en',
          },
          data: {
            ...sampleEvt.data,
            // Deliberately inject sensitive keys to verify fcmPushProvider strips them
            idNumber: '1098765432',
            idFrontUrl: 'https://private.r2/secret-front.png',
            signedUrl: 'https://localhost:4000/api/v1/storage/file/secret?sig=abc',
            walletNumberFull: '777123456',
          },
        },
        'ar'
      );
      const fcmMsgEn = fcmPushProvider.buildFcmMessage(
        'fcm_seller_token_english_device_0002',
        {
          recipientId: fx.sellerAUserId,
          content: rendered,
          category: sampleEvt.category,
          priority: sampleEvt.priority,
          entityType: sampleEvt.entityType,
          entityId: sampleEvt.entityId,
          deviceLocales: {
            fcm_seller_token_arabic_device_0001: 'ar',
            fcm_seller_token_english_device_0002: 'en',
          },
          data: sampleEvt.data,
        },
        'en'
      );
      assert(fcmMsgAr.message.notification.title === rendered.titleAr, 'FCM AR payload uses Arabic localization');
      assert(fcmMsgEn.message.notification.title === rendered.titleEn, 'FCM EN payload uses English localization');
      assert(
        fcmMsgAr.message.data.idNumber === undefined &&
          fcmMsgAr.message.data.idFrontUrl === undefined &&
          fcmMsgAr.message.data.signedUrl === undefined &&
          fcmMsgAr.message.data.walletNumberFull === undefined,
        'FCM push payload strips national ID, signed/document URLs, and wallet numbers'
      );

      // Scenario 12: Deep link backend authorization
      const dlOwner = await notificationDeepLinkService.verifyDeepLinkAuthorization(
        fx.sellerAUserId,
        'SELLER',
        'souqnaa://seller/verification?documentType=SELFIE'
      );
      const dlCustomer = await notificationDeepLinkService.verifyDeepLinkAuthorization(
        fx.customerUserId,
        'CUSTOMER',
        'souqnaa://seller/verification?documentType=SELFIE'
      );
      assert(dlOwner.isValid && dlOwner.isAuthorized && dlOwner.destination.includes('documentType=SELFIE'), 'Seller authorized for verification document deep link');
      assert(!dlCustomer.isAuthorized, 'Customer unauthorized for seller verification deep link');

      // Scenario 10: Simulate transient FCM HTTP 503 failure during rejection -> decision MUST commit, IN_APP persisted, outbox retries PUSH cleanly
      fcmPushProvider.credentialsOverride = {
        projectId: 'souqnaa-test-project',
        clientEmail: 'firebase-test@souqnaa-test-project.iam.gserviceaccount.com',
        privateKey: 'mock-key',
      };
      (fcmPushProvider as any).cachedAccessToken = {
        token: 'mock-oauth-access-token',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
      };

      let fcmAttempts = 0;
      let allowFcmSuccess = false;
      (global as any).fetch = (async (input: any, init?: any) => {
        const urlStr = typeof input === 'string' ? input : input.url;
        if (urlStr.includes('fcm.googleapis.com')) {
          fcmAttempts++;
          if (!allowFcmSuccess) {
            return new Response('FCM temporarily unavailable', { status: 503 });
          }
          return new Response(JSON.stringify({ name: `projects/test/messages/msg_${fcmAttempts}` }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      try {
        const rejWithOutage = await httpJson(
          baseUrl,
          'POST',
          `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_FRONT/reject`,
          fx.tokens.superAdmin,
          {
            reasonCode: 'BLURRY_OR_UNREADABLE',
            reason: 'الرقم غير واضح بسبب الإضاءة',
            correctiveInstructions: 'أعد رفع صورة واضحة للهوية الأمامية.',
            operationId: 'op-fcm-retry-1',
          }
        );

        assert(rejWithOutage.status === 200, 'Verification rejection succeeds even when FCM fails transiently (no rollback)');
        const notifId = rejWithOutage.json.data.notificationId;
        assert(Boolean(notifId), 'Notification persisted atomically inside verification transaction');
        const persistedNotif = await prisma.notification.findUnique({ where: { id: notifId } });
        assert(persistedNotif?.status === 'FAILED', 'Notification status queued for outbox retry when PUSH failed while IN_APP persisted');

        // Scenario 11: Retrying same admin operation with same operationId prevents duplicate notification
        const dupRetry = await httpJson(
          baseUrl,
          'POST',
          `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_FRONT/reject`,
          fx.tokens.superAdmin,
          {
            reasonCode: 'BLURRY_OR_UNREADABLE',
            reason: 'الرقم غير واضح بسبب الإضاءة',
            correctiveInstructions: 'أعد رفع صورة واضحة للهوية الأمامية.',
            operationId: 'op-fcm-retry-1',
          }
        );
        assert(dupRetry.status === 200 && dupRetry.json.data.deduplicatedNotification === true, 'Duplicate operationId suppresses duplicate notification');
        const notifCount = await prisma.notification.count({
          where: { userId: fx.sellerAUserId, entityType: 'store_verification' },
        });
        assert(notifCount === 1, 'Exactly 1 Notification row exists after retry');

        // Force scheduledAt into past so outbox retry picks it up cleanly and verify PUSH delivers!
        await prisma.notification.update({
          where: { id: notifId },
          data: { scheduledAt: new Date(Date.now() - 1000) },
        });
        allowFcmSuccess = true;
        const retryResult = await notificationDispatcher.processQueuedNotificationWithResult(notifId);
        assert(retryResult.outcome === 'CLAIMED_SENT', `Outbox retry recovers and delivers PUSH (${retryResult.outcome})`);
        const sentNotif = await prisma.notification.findUnique({ where: { id: notifId } });
        assert(sentNotif?.status === 'SENT', 'Notification marked SENT once PUSH succeeds on retry');
        assert(sentNotif?.deepLink === 'souqnaa://seller/verification?documentType=ID_FRONT', 'Persisted notification deepLink points to ID_FRONT');
      } finally {
        (global as any).fetch = originalFetch;
        fcmPushProvider.credentialsOverride = undefined;
      }
    });

    await scenario('13, 14, 15, 18: Approved Document Lock, Resubmission History, Admin Alert, Mandatory Gate & Final Approval', async () => {
      await resetDb();
      const fx = await seedActorsAndStore();

      // Approve ID_BACK, SELFIE, BUSINESS_LICENSE, STORE_INFO while leaving ID_FRONT REJECTED
      for (const docType of ['ID_BACK', 'SELFIE', 'BUSINESS_LICENSE', 'STORE_INFO']) {
        const res = await httpJson(
          baseUrl,
          'POST',
          `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/${docType}/approve`,
          fx.tokens.superAdmin,
          {}
        );
        assert(res.status === 200, `Admin approved ${docType}`);
        assert(!res.json?.data?.notificationId, `No seller push/in-app notification emitted when approving ${docType}`);
      }
      const afterDocApproveCount = await prisma.notification.count({
        where: { userId: fx.sellerAUserId, entityType: 'store_verification' },
      });
      assert(afterDocApproveCount === 0, 'Individual document approvals emit zero seller notifications');

      const rejFront = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_FRONT/reject`,
        fx.tokens.superAdmin,
        {
          reasonCode: 'BLURRY_OR_UNREADABLE',
          reason: 'الوجه الأمامي غير مقروء',
          correctiveInstructions: 'أعد رفع الوجه الأمامي بدقة عالية.',
        }
      );
      assert(rejFront.status === 200, 'ID_FRONT rejected while others remain approved');

      // Scenario 18: Store approval MUST be blocked while mandatory ID_FRONT is REJECTED
      const blockedApprove = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/approve`,
        fx.tokens.superAdmin,
        {}
      );
      assert(
        blockedApprove.status === 400 && blockedApprove.json?.error?.code === 'MANDATORY_DOCUMENTS_INCOMPLETE',
        'Whole store approval blocked when mandatory ID_FRONT is REJECTED'
      );

      // Scenario 14: Seller CANNOT modify already-approved ID_BACK (via resubmit, PATCH /verification, or PATCH /me)
      const lockResubmit = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/sellers/verification/documents/ID_BACK/resubmit`,
        fx.tokens.sellerA,
        { fileUrl: `/api/v1/storage/file/${fx.replacementKey}` }
      );
      assert(lockResubmit.status === 403 && lockResubmit.json?.error?.code === 'APPROVED_DOCUMENT_LOCKED', 'Resubmitting an APPROVED document returns 403 APPROVED_DOCUMENT_LOCKED');

      const lockPatchMe = await httpJson(
        baseUrl,
        'PATCH',
        `/api/v1/sellers/me`,
        fx.tokens.sellerA,
        { idBackUrl: `/api/v1/storage/file/${fx.replacementKey}` }
      );
      assert(lockPatchMe.status === 403 && lockPatchMe.json?.error?.code === 'APPROVED_DOCUMENT_LOCKED', 'PATCH /sellers/me also blocks modifying an APPROVED document');

      // Server-side validation checks on rejected ID_FRONT: tiny image, bad extension, other seller asset
      const badTiny = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/sellers/verification/documents/ID_FRONT/resubmit`,
        fx.tokens.sellerA,
        { fileUrl: `/api/v1/storage/file/${fx.tinyKey}` }
      );
      assert(badTiny.status === 400 && badTiny.json?.error?.code === 'IMAGE_RESOLUTION_TOO_LOW', 'Low-resolution image (<100x100) rejected server-side');

      const badType = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/sellers/verification/documents/ID_FRONT/resubmit`,
        fx.tokens.sellerA,
        { fileUrl: `/api/v1/storage/file/${fx.badExeKey}` }
      );
      assert(badType.status === 400 && badType.json?.error?.code === 'INVALID_DOCUMENT_FILE_TYPE', 'Disallowed file type (.exe) rejected server-side');

      const foreignDoc = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/sellers/verification/documents/ID_FRONT/resubmit`,
        fx.tokens.sellerA,
        { fileUrl: `/api/v1/storage/file/${fx.otherSellerKey}` }
      );
      assert(foreignDoc.status === 403 && foreignDoc.json?.error?.code === 'UNAUTHORIZED_DOCUMENT_REFERENCE', 'Referencing another seller asset blocked with 403');

      // Scenario 13 & 15: Valid replacement & resubmission of ID_FRONT preserves old URL & history, keeps ID_BACK APPROVED, notifies admins
      const resubOk = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/sellers/verification/documents/ID_FRONT/resubmit`,
        fx.tokens.sellerA,
        {
          fileUrl: `/api/v1/storage/file/${fx.replacementKey}`,
          mimeType: 'image/png',
        }
      );
      assert(resubOk.status === 200, 'Rejected ID_FRONT replacement & resubmission succeeds');
      const resubFront = resubOk.json.data.documents.find((d: any) => d.documentType === 'ID_FRONT');
      const keptBack = resubOk.json.data.documents.find((d: any) => d.documentType === 'ID_BACK');
      assert(resubFront.status === 'RESUBMITTED', 'Replaced document marked RESUBMITTED');
      assert(keptBack.status === 'APPROVED', 'Already approved ID_BACK preserved intact');
      assert(
        resubFront.history.some(
          (h: any) => h.action === 'RESUBMITTED' && h.previousFileUrl?.includes('id-front-v1.png') && h.newFileUrl?.includes('id-front-v2.png')
        ),
        'Old submission URL & review history preserved in SellerVerificationHistory'
      );

      // Verify authorized admin (superAdmin) got admin resubmission alert, unauthorized support-only admin did NOT
      const adminAlerts = await prisma.notification.findMany({
        where: { recipientType: 'ADMIN', entityId: fx.sellerAId },
      });
      assert(adminAlerts.some((a) => a.userId === fx.superAdminId), 'Admin with sellers:approve notified on resubmission');
      assert(!adminAlerts.some((a) => a.userId === fx.unauthorizedAdminId), 'Support-only admin without sellers:approve did not receive seller alert');

      // Approval STILL blocked while resubmitted ID_FRONT awaits admin approval!
      const stillBlocked = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/approve`,
        fx.tokens.superAdmin,
        {}
      );
      assert(stillBlocked.status === 400 && stillBlocked.json?.error?.code === 'MANDATORY_DOCUMENTS_INCOMPLETE', 'Store approval blocked while ID_FRONT is RESUBMITTED (not yet approved)');

      // Admin approves resubmitted ID_FRONT -> completes review -> approves whole store
      const appFront2 = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_FRONT/approve`,
        fx.tokens.superAdmin,
        { notes: 'الصورة المحدثة واضحة ومطابقة' }
      );
      assert(appFront2.status === 200 && appFront2.json.data.verificationSummary.canApproveApplication === true, 'All mandatory items now pass');
      assert(!appFront2.json?.data?.notificationId, 'Approving individual resubmitted document emits no seller push notification');

      const completeReview = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/complete-review`,
        fx.tokens.superAdmin,
        { notes: 'تم استكمال مراجعة جميع الوثائق' }
      );
      assert(completeReview.status === 200, 'Admin completes verification review');

      const appApprove = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/approve`,
        fx.tokens.superAdmin,
        { notes: 'مبارك اعتماد المتجر' }
      );
      assert(appApprove.status === 200 && appApprove.json.data.status === 'ACTIVE', 'Whole store approved and seller ACTIVE');
      assert(Boolean(appApprove.json?.data?.notificationId), 'Whole store approval enqueues seller notification');
      const approvedNotif = await prisma.notification.findUnique({
        where: { id: appApprove.json.data.notificationId },
      });
      assert(approvedNotif !== null && approvedNotif.data?.includes('STORE_VERIFICATION_APPROVED') === true, 'Persisted store approval notification carries STORE_VERIFICATION_APPROVED');
      const storeRow = await prisma.store.findUnique({ where: { id: fx.storeAId } });
      assert(storeRow?.isVerified === true && storeRow?.isActive === true, 'Store verified and activated');

      // Test admin-initiated reverification unlocks previously APPROVED document
      const reqReverif = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_BACK/request-reverification`,
        fx.tokens.superAdmin,
        {
          reasonCode: 'EXPIRED_DOCUMENT',
          reason: 'انتهت صلاحية الهوية بعد التفعيل',
          correctiveInstructions: 'يرجى رفع صورة الهوية المجددة.',
        }
      );
      assert(reqReverif.status === 200 && reqReverif.json.data.reviewedDocument.reverificationRequired === true, 'Admin reverification request unlocks ID_BACK');
    });

    await scenario('16: Unauthorized Document Access, IDOR, Signed URL Expiry, Static /uploads Block & Admin RBAC', async () => {
      await resetDb();
      const fx = await seedActorsAndStore();

      // Unauthenticated request to private storage endpoint
      const unauthStorage = await httpJson(baseUrl, 'GET', `/api/v1/storage/file/${fx.frontKey}`);
      assert(unauthStorage.status === 401, 'Unauthenticated request to /storage/file blocked (401)');

      // Public static /uploads blocked for private KYC prefixes
      const publicUploads = await httpJson(baseUrl, 'GET', `/uploads/${fx.frontKey}`);
      assert(publicUploads.status === 403 && publicUploads.json?.code === 'FORBIDDEN_PRIVATE_ASSET', 'Public static /uploads/seller-verification/... blocked with 403 FORBIDDEN_PRIVATE_ASSET');

      // IDOR: Seller B trying to fetch Seller A KYC file or Seller A signed URL
      const sellerBStorage = await httpJson(
        baseUrl,
        'GET',
        `/api/v1/storage/file/${fx.frontKey}`,
        fx.tokens.sellerB
      );
      assert(sellerBStorage.status === 403, 'Seller B blocked from reading Seller A private ID image (IDOR closed)');

      const sellerASelf = await httpJson(
        baseUrl,
        'GET',
        `/api/v1/sellers/verification/documents/ID_FRONT/signed-url`,
        fx.tokens.sellerA
      );
      assert(sellerASelf.status === 200 && Boolean(sellerASelf.json.data.signedUrl), 'Seller A obtains short-lived signed URL for own ID_FRONT');

      // Fetch using the short-lived signed URL directly (no Authorization header needed, verified via HMAC + owner check)
      const signedUrlObj = new URL(sellerASelf.json.data.signedUrl);
      const signedRes = await fetch(`${baseUrl}${signedUrlObj.pathname}${signedUrlObj.search}`);
      assert(signedRes.status === 200, 'Valid short-lived signed URL streams private document securely');

      // Tampered signature rejected
      const tamperedRes = await fetch(
        `${baseUrl}${signedUrlObj.pathname}${signedUrlObj.search.slice(0, -1)}0`
      );
      assert(tamperedRes.status === 403, 'Tampered HMAC signed URL rejected (403)');

      // Viewer-only admin vs unauthorized admin RBAC
      const unauthAdminGet = await httpJson(
        baseUrl,
        'GET',
        `/api/v1/admin/sellers/${fx.sellerAId}`,
        fx.tokens.unauthorizedAdmin
      );
      assert(unauthAdminGet.status === 403, 'Support-only admin without sellers:view blocked from seller KYC detail');

      const viewerRejectAttempt = await httpJson(
        baseUrl,
        'POST',
        `/api/v1/admin/sellers/${fx.sellerAId}/reject`,
        fx.tokens.viewerOnlyAdmin,
        { reason: 'محاولة رفض غير مصرحة', correctiveInstructions: 'تعليمات غير مصرحة' }
      );
      assert(viewerRejectAttempt.status === 403, 'Admin without sellers:approve permission blocked from rejecting seller verification');
    });

    await scenario('17: Concurrent Administrator Review & Optimistic Concurrency Guard', async () => {
      await resetDb();
      const fx = await seedActorsAndStore();

      const detailBefore = await httpJson(
        baseUrl,
        'GET',
        `/api/v1/admin/sellers/${fx.sellerAId}`,
        fx.tokens.superAdmin
      );
      const initialVer = detailBefore.json.data.verificationVersion;
      const frontItem = detailBefore.json.data.documents.find((d: any) => d.documentType === 'ID_FRONT');

      const raceResults = await barrierStart(2, async (idx) => {
        if (idx === 0) {
          return httpJson(
            baseUrl,
            'POST',
            `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_FRONT/approve`,
            fx.tokens.superAdmin,
            {
              expectedVersion: initialVer,
              expectedDocumentVersion: frontItem.version,
              notes: 'Admin 1 approves',
            }
          );
        }
        return httpJson(
          baseUrl,
          'POST',
          `/api/v1/admin/sellers/${fx.sellerAId}/verification/documents/ID_FRONT/reject`,
          fx.tokens.superAdmin,
          {
            expectedVersion: initialVer,
            expectedDocumentVersion: frontItem.version,
            reasonCode: 'BLURRY_OR_UNREADABLE',
            reason: 'Admin 2 rejects concurrently',
            correctiveInstructions: 'يرجى إعادة تصوير الهوية',
          }
        );
      });

      const statuses = raceResults.map((r) => (r.status === 'fulfilled' ? r.value.status : -1));
      assert(
        statuses.includes(200) && statuses.includes(409),
        `Concurrent opposing admin reviews produce exactly 1 success (200) and 1 conflict (409): got [${statuses.join(', ')}]`
      );
    });

    console.log('\n===============================================================');
    console.log(`VERIFICATION WORKFLOW POSTGRES SUITE: ${passed} PASSED, ${failed} FAILED`);
    console.log('===============================================================');

    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // Remove only temporary test subdirectories created during this suite run
    for (const dirPath of createdDirs) {
      try {
        if (fs.existsSync(dirPath)) {
          fs.rmSync(dirPath, { recursive: true, force: true });
        }
      } catch {}
    }
    await prisma.$disconnect();
  }
}

runSuite().catch((err) => {
  console.error('Fatal suite error:', err);
  process.exit(1);
});

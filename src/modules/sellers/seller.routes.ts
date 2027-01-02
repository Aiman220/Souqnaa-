import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { AuthStateService } from '../auth/auth-state.service';
import { authenticate } from '../../middleware/auth.middleware';
import { requireSeller } from '../../middleware/rbac.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { supportedAreasService } from '../locations/supported-areas.service';
import { cleanAddressText, containsCoordinates } from '../locations/address-sanitizer.util';
import { deliveryServiceabilityService } from '../../services/delivery/delivery-serviceability.service';
import { RemoteConfigService } from '../remote-config/remote-config.service';
import { AppError } from '../../middleware/error.middleware';
import {
  OrderStatus,
  Prisma,
  SellerOrderStatus,
  TransactionType,
  CancellationRequestStatus,
  ReturnRequestStatus,
  RefundStatus,
  WithdrawalStatus,
  PaymentStatus,
  PaymentMethodType,
  SellerStatus,
  RefundDestination,
  NotificationType,
  DigitalFulfillmentStatus,
  DigitalDeliveryType,
} from '@prisma/client';
import { SocketService } from '../../services/websocket/socket.service';
import { OrderStateMachine } from '../orders/order.state-machine';
import { WalletProviderRegistry } from '../payments/adapters/wallet-provider.adapter';
import { OrderInvoiceService } from '../../services/orders/order-invoice.service';
import { SellerOrderPrintService, PrintDocumentType, PrintFormat } from '../../services/orders/seller-order-print.service';
import { remoteConfigService } from '../remote-config/remote-config.service';
import { DigitalFulfillmentService, digitalFulfillmentService } from '../../services/digital/digital-fulfillment.service';
import { isOtherCategoryRecord } from '../categories/category.routes';
import { UrlSecurityUtil } from '../../utils/url-security.util';
import { AnalyticsCacheService } from '../analytics/services/analytics-cache.service';
import { SellerFinancialRiskService } from '../commission/seller-financial-risk.service';
import { SellerCodSettlementService } from '../commission/seller-cod-settlement.service';
import { RefundService } from '../refunds/services/refund.service';
import { notificationDispatcher } from '../notifications/services/notification-dispatcher';
import { NotificationEventFactory } from '../notifications/events/domain-events';
import { AdminNotificationRouterService } from '../notifications/services/admin-notification-router.service';
import { NotificationCategory, NotificationPriority } from '../notifications/notification.types';
import { sellerVerificationService } from './seller-verification.service';
import { interGovernorateTrackingService } from '../../services/delivery/inter-governorate-tracking.service';
import { WishlistAlertsJob } from '../../services/jobs/wishlist-alerts.job';
import { StorefrontInvalidatorService } from '../../services/storefront-invalidator.service';
import { invalidateHomeFeedCache } from '../home/home.routes';
import { formatProductForClient } from '../../utils/product-formatter.util';
import { parseNonNegativeMoney, parseYERAmount, parseYERAmountDecimal } from '../../utils/non-negative-money.util';
import { TaxMath } from '../tax/tax.math';
import {
  enqueueAdminWorkflowEventInTransaction,
  deliverQueuedAdminWorkflowNotifications,
} from '../notifications/services/admin-workflow-notification.service';
import {
  assertEmergencyModuleOperational,
  requireEmergencyModule,
} from '../emergency-operations/emergency-operations.middleware';

const router = Router();
router.use(authenticate, requireSeller);

function resolveSellerRequestBaseUrl(req: Request): string | undefined {
  if (process.env.RENDER_EXTERNAL_URL || process.env.BACKEND_PUBLIC_URL) {
    return undefined;
  }
  const host = req.get('host');
  return host ? `${req.protocol}://${host}` : undefined;
}

// Helper to get or assert seller (auto-provisions if user is authenticated SELLER)
async function getSeller(userId: string) {
  let seller = await prisma.seller.findUnique({
    where: { userId },
    include: {
      stores: {
        include: {
          addresses: true,
        },
      },
      balance: true,
      user: { select: { id: true, email: true, phone: true, firstName: true, lastName: true, avatar: true, isVerified: true, phoneVerifiedAt: true, role: true, isActive: true, createdAt: true, updatedAt: true } },
    },
  });

  if (!seller) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new AppError('المستخدم غير موجود', 404);

    const storeName = `${user.firstName} ${user.lastName}`.trim() || 'متجري';
    const storeSlug = `store-${userId.slice(0, 6)}-${Date.now().toString(36)}`;

    seller = await prisma.$transaction(async (tx) => {
      const createdSeller = await tx.seller.create({
        data: {
          userId: user.id,
          status: 'ACTIVE',
          commissionRate: 0.10,
        },
      });

      await tx.store.create({
        data: {
          sellerId: createdSeller.id,
          name: storeName,
          slug: storeSlug,
          isActive: true,
          isVerified: true,
        },
      });

      await tx.sellerBalance.create({
        data: {
          sellerId: createdSeller.id,
          availableBalance: 0.0,
          pendingBalance: 0.0,
          withdrawnBalance: 0.0,
        },
      });

      return await tx.seller.findUnique({
        where: { id: createdSeller.id },
        include: {
          stores: {
            include: {
              addresses: true,
            },
          },
          balance: true,
          user: { select: { id: true, email: true, phone: true, firstName: true, lastName: true, avatar: true, isVerified: true, phoneVerifiedAt: true, role: true, isActive: true, createdAt: true, updatedAt: true } },
        },
      });
    });
  }

  // Ensure balance exists
  if (seller && !seller.balance) {
    const bal = await prisma.sellerBalance.create({
      data: {
        sellerId: seller.id,
        availableBalance: 0.0,
        pendingBalance: 0.0,
        withdrawnBalance: 0.0,
      },
    });
    seller.balance = bal;
  }

  // Ensure at least one store exists
  if (seller && seller.stores.length === 0) {
    const storeName = `${seller.user.firstName} ${seller.user.lastName}`.trim() || 'متجري';
    const store = await prisma.store.create({
      data: {
        sellerId: seller.id,
        name: storeName,
        slug: `store-${seller.id.slice(0, 6)}-${Date.now().toString(36)}`,
        isActive: true,
        isVerified: true,
      },
      include: { addresses: true },
    });
    seller.stores.push(store);
  }

  if (seller && seller.user) {
    (seller.user as any).isPhoneVerified = AuthStateService.isPhoneVerifiedRecord(seller.user);
  }

  return seller!;
}

// ── 1. Profile & Verification ──────────────────────────────────────────────────
router.get('/me', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    ResponseUtil.success(res, seller);
  } catch (error) {
    next(error);
  }
});

// ── Seller Notifications Endpoints ───────────────────────────────────────────
router.get('/me/notifications', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const cursor = (req.query.cursor as string | undefined)?.trim();
    const isExplicitPage = req.query.page !== undefined && !cursor;
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string, 10) || 20));

    const seller = await prisma.seller.findUnique({
      where: { userId: req.user!.userId },
      select: { id: true },
    });

    const where: any = {
      OR: [
        { userId: req.user!.userId },
        ...(seller ? [{ userId: seller.id }] : []),
      ],
    };

    let items: any[] = [];
    let hasNext = false;
    let nextCursor: string | null = null;
    let total = 0;
    let totalPages = 1;
    let page = 1;

    if (cursor) {
      // Fast cursor pagination
      const fetched = await prisma.notification.findMany({
        where,
        take: limit + 1,
        skip: 1,
        cursor: { id: cursor },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      hasNext = fetched.length > limit;
      if (hasNext) fetched.pop();
      items = fetched;
      nextCursor = hasNext && items.length > 0 ? items[items.length - 1].id : null;
      total = items.length;
      totalPages = hasNext ? 2 : 1;
    } else if (isExplicitPage) {
      // Legacy offset pagination
      page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
      const skip = (page - 1) * limit;
      const [fetchedItems, countTotal] = await Promise.all([
        prisma.notification.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take: limit,
        }),
        prisma.notification.count({ where }),
      ]);
      items = fetchedItems;
      total = countTotal;
      totalPages = Math.ceil(total / limit) || 1;
      hasNext = page < totalPages;
      nextCursor = hasNext && items.length > 0 ? items[items.length - 1].id : null;
    } else {
      // Default page 1 without slow count scan
      const fetched = await prisma.notification.findMany({
        where,
        take: limit + 1,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      hasNext = fetched.length > limit;
      if (hasNext) fetched.pop();
      items = fetched;
      nextCursor = hasNext && items.length > 0 ? items[items.length - 1].id : null;
      total = items.length;
      totalPages = hasNext ? 2 : 1;
    }

    const unreadCount = await prisma.notification.count({
      where: {
        ...where,
        isRead: false,
      },
    });

    const parsedItems = items.map((item) => {
      let parsedData = item.data;
      if (typeof item.data === 'string') {
        try {
          parsedData = JSON.parse(item.data);
        } catch (_) {}
      }
      return {
        ...item,
        title: item.titleAr || item.titleEn || '',
        body: item.bodyAr || item.bodyEn || '',
        data: parsedData,
      };
    });

    ResponseUtil.success(res, {
      items: parsedItems,
      notifications: parsedItems,
      total,
      unreadCount,
      page,
      limit,
      totalPages,
      hasNext,
      nextCursor,
    });
  } catch (error) {
    next(error);
  }
});

router.patch('/me/notifications/:id/read', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const seller = await prisma.seller.findUnique({
      where: { userId: req.user!.userId },
      select: { id: true },
    });

    const where: any = {
      id,
      OR: [
        { userId: req.user!.userId },
        ...(seller ? [{ userId: seller.id }] : []),
      ],
    };

    const updateResult = await prisma.notification.updateMany({
      where,
      data: { isRead: true, readAt: new Date() },
    });

    if (updateResult.count > 0) {
      try {
        const remainingUnread = await prisma.notification.count({
          where: {
            OR: [
              { userId: req.user!.userId },
              ...(seller ? [{ userId: seller.id }] : []),
            ],
            isRead: false,
          },
        });
        SocketService.get()?.emitNotificationBadge(req.user!.userId, remainingUnread);
        SocketService.get()?.emitToUser(req.user!.userId, 'notification:read', { id, unreadCount: remainingUnread });
      } catch (_) {}
    }

    ResponseUtil.success(res, { success: true }, 'تم تحديث حالة الإشعار');
  } catch (error) {
    next(error);
  }
});

router.patch('/me/notifications/read-all', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await prisma.seller.findUnique({
      where: { userId: req.user!.userId },
      select: { id: true },
    });

    await prisma.notification.updateMany({
      where: {
        OR: [
          { userId: req.user!.userId },
          ...(seller ? [{ userId: seller.id }] : []),
        ],
        isRead: false,
      },
      data: { isRead: true, readAt: new Date() },
    });

    try {
      SocketService.get()?.emitNotificationBadge(req.user!.userId, 0);
      SocketService.get()?.emitToUser(req.user!.userId, 'notification:read_all', {});
    } catch (_) {}

    ResponseUtil.success(res, { success: true }, 'تم تحديد جميع الإشعارات كمقروءة');
  } catch (error) {
    next(error);
  }
});

router.get('/user/:userId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const targetUserId = String(req.params.userId);
    if (req.user!.userId !== targetUserId && req.user!.role !== 'ADMIN') {
      throw new AppError('Forbidden: Access denied to other seller resources', 403, 'FORBIDDEN');
    }
    const seller = await getSeller(targetUserId);
    ResponseUtil.success(res, seller);
  } catch (error) {
    next(error);
  }
});

router.patch('/me', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      firstName,
      lastName,
      email,
      phone,
      avatar,
      businessType,
      crNumber,
      taxNumber,
      idNumber,
      idFrontUrl,
      idBackUrl,
      idSelfieUrl,
      businessDocUrl,
    } = req.body;
    const seller = await getSeller(req.user!.userId);

    const userUpdateData: Record<string, any> = {};

    if (firstName !== undefined) {
      if (typeof firstName !== 'string' || firstName.trim().length === 0) {
        throw new AppError('الاسم الأول مطلوب', 400, 'VALIDATION_ERROR');
      }
      const cleanFirstName = firstName.trim();
      if (cleanFirstName.length < 2) {
        throw new AppError('الاسم الأول يجب أن يكون حرفين على الأقل', 400, 'VALIDATION_ERROR');
      }
      userUpdateData.firstName = cleanFirstName;
    }

    if (lastName !== undefined) {
      if (typeof lastName !== 'string' || lastName.trim().length === 0) {
        throw new AppError('اسم العائلة مطلوب', 400, 'VALIDATION_ERROR');
      }
      const cleanLastName = lastName.trim();
      if (cleanLastName.length < 2) {
        throw new AppError('اسم العائلة يجب أن يكون حرفين على الأقل', 400, 'VALIDATION_ERROR');
      }
      userUpdateData.lastName = cleanLastName;
    }

    if (email !== undefined) {
      if (typeof email !== 'string' || email.trim().length === 0) {
        throw new AppError('البريد الإلكتروني مطلوب', 400, 'VALIDATION_ERROR');
      }
      const cleanEmail = email.trim().toLowerCase();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(cleanEmail)) {
        throw new AppError('البريد الإلكتروني غير صالح', 400, 'INVALID_EMAIL');
      }
      if (cleanEmail !== seller.user.email) {
        const existingEmail = await prisma.user.findFirst({
          where: {
            email: cleanEmail,
            id: { not: seller.userId },
          },
        });
        if (existingEmail) {
          throw new AppError('البريد الإلكتروني مسجل مسبقاً بحساب آخر', 409, 'EMAIL_ALREADY_EXISTS');
        }
        userUpdateData.email = cleanEmail;

        // Verify if OTP was confirmed for this target email (atomic PostgreSQL consume)
        const otpVerifiedToken = await AuthStateService.consumeTempToken('otp_verified', cleanEmail);
        if (otpVerifiedToken) {
          userUpdateData.isVerified = true;
        } else {
          // Unverified email change must not be marked as verified
          userUpdateData.isVerified = false;
        }
      }
    }

    if (phone !== undefined) {
      if (phone === null || (typeof phone === 'string' && phone.trim() === '')) {
        userUpdateData.phone = null;
      } else if (typeof phone === 'string') {
        const cleanPhone = phone.trim().replace(/\s|-/g, '');
        const phoneRegex = /^\+?[0-9]{8,15}$/;
        if (!phoneRegex.test(cleanPhone)) {
          throw new AppError('رقم الهاتف غير صالح', 400, 'INVALID_PHONE');
        }
        if (cleanPhone !== seller.user.phone) {
          const existingPhone = await prisma.user.findFirst({
            where: {
              phone: cleanPhone,
              id: { not: seller.userId },
            },
          });
          if (existingPhone) {
            throw new AppError('رقم الجوال مسجل مسبقاً بحساب آخر', 409, 'PHONE_ALREADY_EXISTS');
          }
          userUpdateData.phone = cleanPhone;
          const phoneOtpVerifiedToken = await AuthStateService.consumeTempToken('otp_verified', cleanPhone.toLowerCase());
          if (phoneOtpVerifiedToken) {
            userUpdateData.phoneVerifiedAt = new Date();
          } else {
            userUpdateData.phoneVerifiedAt = null;
          }
        }
      }
    }

    if (avatar !== undefined) {
      userUpdateData.avatar = (typeof avatar === 'string' && avatar.trim().length > 0)
          ? avatar.trim()
          : null;
    }

    if (Object.keys(userUpdateData).length > 0) {
      await prisma.user.update({
        where: { id: seller.userId },
        data: userUpdateData,
      });
    }

    const hasSellerKycOrBusinessUpdates = [
      businessType,
      crNumber,
      taxNumber,
      idNumber,
      idFrontUrl,
      idBackUrl,
      idSelfieUrl,
      businessDocUrl,
    ].some((v) => v !== undefined);

    if (hasSellerKycOrBusinessUpdates) {
      await sellerVerificationService.updateVerificationBatch({
        sellerId: seller.id,
        actorUserId: req.user!.userId,
        payload: {
          businessType,
          crNumber,
          taxNumber,
          idNumber,
          idFrontUrl,
          idBackUrl,
          idSelfieUrl,
          businessDocUrl,
        },
        source: 'PROFILE',
      });
    }

    const canonicalSeller = await getSeller(req.user!.userId);
    ResponseUtil.success(res, canonicalSeller, 'تم تحديث بيانات البائع بنجاح');
  } catch (error) {
    next(error);
  }
});

router.get('/verification', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const view = await sellerVerificationService.getSellerVerificationView(
      seller.id,
      req.user!.userId,
      resolveSellerRequestBaseUrl(req)
    );
    ResponseUtil.success(res, view);
  } catch (error) {
    next(error);
  }
});

router.patch('/verification', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const {
      sellerName,
      storeName,
      phone,
      email,
      businessType,
      crNumber,
      taxNumber,
      idNumber,
      idFrontUrl,
      idBackUrl,
      idSelfieUrl,
      businessDocUrl,
      operationId,
    } = req.body;

    await sellerVerificationService.updateVerificationBatch({
      sellerId: seller.id,
      actorUserId: req.user!.userId,
      payload: {
        sellerName,
        storeName,
        phone,
        email,
        businessType,
        crNumber,
        taxNumber,
        idNumber,
        idFrontUrl,
        idBackUrl,
        idSelfieUrl,
        businessDocUrl,
      },
      source: 'VERIFICATION',
      operationId,
    });

    const view = await sellerVerificationService.getSellerVerificationView(
      seller.id,
      req.user!.userId,
      resolveSellerRequestBaseUrl(req)
    );

    ResponseUtil.success(res, view, 'تم إرسال مستندات التوثيق بنجاح للمراجعة والتدقيق');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sellers/verification/documents/:documentType/resubmit
router.post('/verification/documents/:documentType/resubmit', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const documentType = String(req.params.documentType);
    const {
      fileUrl,
      mimeType,
      fileSize,
      storeName,
      businessType,
      crNumber,
      taxNumber,
      idNumber,
      sellerName,
      phone,
      email,
      walletProvider,
      walletNumber,
      holderName,
      operationId,
    } = req.body || {};

    await sellerVerificationService.resubmitDocument({
      sellerId: seller.id,
      actorUserId: req.user!.userId,
      documentType,
      fileUrl,
      mimeType,
      fileSize,
      metadataUpdates: {
        storeName,
        businessType,
        crNumber,
        taxNumber,
        idNumber,
        sellerName,
        phone,
        email,
        walletProvider,
        walletNumber,
        holderName,
      },
      operationId,
    });

    const view = await sellerVerificationService.getSellerVerificationView(
      seller.id,
      req.user!.userId,
      resolveSellerRequestBaseUrl(req)
    );

    ResponseUtil.success(res, view, 'تم إعادة إرسال المستند للمراجعة والتدقيق بنجاح');
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/sellers/verification/documents/:documentType/signed-url
router.get('/verification/documents/:documentType/signed-url', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const signed = await sellerVerificationService.getSignedDocumentUrl({
      sellerId: seller.id,
      documentType: String(req.params.documentType),
      actorUserId: req.user!.userId,
      actorRole: req.user!.role,
      baseUrl: resolveSellerRequestBaseUrl(req),
    });
    ResponseUtil.success(res, signed);
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/sellers/me/onboarding-status
router.get('/me/onboarding-status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores.length > 0 ? seller.stores[0] : null;
    let address = null;
    if (store) {
      address = await prisma.address.findFirst({
        where: { storeId: store.id },
        include: { city: true, district: true },
      });
    }

    const view = await sellerVerificationService.getSellerVerificationView(
      seller.id,
      req.user!.userId,
      resolveSellerRequestBaseUrl(req)
    );

    ResponseUtil.success(res, {
      isOnboarded: (seller as any).isOnboarded ?? false,
      status: seller.status,
      hasStore: !!store,
      store,
      address,
      verification: {
        crNumber: seller.crNumber,
        taxNumber: seller.taxNumber,
        businessType: seller.businessType,
        idNumber: (seller as any).idNumber,
        idFrontUrl: (seller as any).idFrontUrl,
        idFrontSignedUrl: view.idFrontSignedUrl,
        idBackUrl: (seller as any).idBackUrl,
        idBackSignedUrl: view.idBackSignedUrl,
        idSelfieUrl: (seller as any).idSelfieUrl,
        idSelfieSignedUrl: view.idSelfieSignedUrl,
        businessDocUrl: (seller as any).businessDocUrl,
        businessDocSignedUrl: view.businessDocSignedUrl,
        rejectionReason: (seller as any).rejectionReason,
        rejectionReasonCode: (seller as any).rejectionReasonCode,
        correctiveInstructions: (seller as any).correctiveInstructions,
        verificationNotes: (seller as any).verificationNotes,
        verificationVersion: (seller as any).verificationVersion,
        documents: view.documents,
        verificationSummary: view.verificationSummary,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sellers/me/onboarding
// Step 1: Store & Address Setup
// Step 2: Business & Identity Registration
router.post('/me/onboarding', requireEmergencyModule('SELLER_REGISTRATION'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const {
      // Step 1: Store details & address
      storeName,
      storeDescription,
      storeLogo,
      governorate,
      city,
      district,
      street,
      buildingNumber,
      latitude,
      longitude,

      // Step 2: Business & Identity
      businessType,
      crNumber,
      taxNumber,
      idNumber,
      idFrontUrl,
      idBackUrl,
      idSelfieUrl,
      businessDocUrl,
    } = req.body;

    // 1. Create or update store
    let store: any = seller.stores.length > 0 ? seller.stores[0] : null;
    if (store) {
      store = await prisma.store.update({
        where: { id: store.id },
        data: {
          ...(storeName ? { name: storeName } : {}),
          ...(storeDescription !== undefined ? { description: storeDescription } : {}),
          ...(storeLogo ? { logo: storeLogo } : {}),
          ...(latitude !== undefined ? { latitude: Number(latitude) } : {}),
          ...(longitude !== undefined ? { longitude: Number(longitude) } : {}),
          ...(latitude !== undefined || longitude !== undefined ? { locationUpdatedAt: new Date() } : {}),
        },
      });
    } else if (storeName) {
      const slug = String(storeName).toLowerCase().replace(/[\s\W-]+/g, '-') + '-' + Date.now().toString().slice(-4);
      store = await prisma.store.create({
        data: {
          sellerId: seller.id,
          name: storeName,
          slug,
          description: storeDescription || null,
          logo: storeLogo || null,
          latitude: latitude !== undefined ? Number(latitude) : 15.3694,
          longitude: longitude !== undefined ? Number(longitude) : 44.1910,
          locationUpdatedAt: new Date(),
        },
      });
    }

    // 2. Store address
    const onboardingCity = (city ?? governorate)?.toString().trim();
    if (store && (street || onboardingCity)) {
      if (street !== undefined && containsCoordinates(String(street))) {
        throw new AppError(
          'يرجى عدم إدخال الإحداثيات في حقل اسم الشارع / المعلم البارز',
          400,
          'COORDINATES_IN_STREET_NOT_ALLOWED'
        );
      }
      const cleanedStreet = cleanAddressText(street);
      const cityRecord = await getOrCreateCity(onboardingCity);
      const districtRecord = await getOrCreateDistrict(cityRecord.id, district);

      const existingAddress = await prisma.address.findFirst({
        where: { storeId: store.id },
      });

      if (existingAddress) {
        await prisma.address.update({
          where: { id: existingAddress.id },
          data: {
            street: cleanedStreet || existingAddress.street,
            buildingNumber: buildingNumber ?? existingAddress.buildingNumber,
            cityId: cityRecord.id,
            districtId: districtRecord?.id ?? existingAddress.districtId,
            latitude: latitude !== undefined ? Number(latitude) : existingAddress.latitude,
            longitude: longitude !== undefined ? Number(longitude) : existingAddress.longitude,
          },
        });
      } else {
        await prisma.address.create({
          data: {
            storeId: store.id,
            userId: req.user!.userId,
            recipientName: store.name,
            recipientPhone: seller.user.phone || '+967770000000',
            street: cleanedStreet || 'الشارع الرئيسي',
            buildingNumber: buildingNumber || '1',
            cityId: cityRecord.id,
            districtId: districtRecord?.id ?? null,
            latitude: latitude !== undefined ? Number(latitude) : 15.3694,
            longitude: longitude !== undefined ? Number(longitude) : 44.1910,
            isDefault: true,
          },
        });
      }
    }

    // 3. Update Seller business details, documents, and mark onboarded atomically
    const updatedSeller = await sellerVerificationService.updateVerificationBatch({
      sellerId: seller.id,
      actorUserId: req.user!.userId,
      payload: {
        businessType,
        crNumber,
        taxNumber,
        idNumber,
        idFrontUrl,
        idBackUrl,
        idSelfieUrl,
        businessDocUrl,
        isOnboarded: true,
      },
      source: 'ONBOARDING',
      operationId: req.body?.operationId,
    });

    SocketService.get()?.emitToUser(seller.userId, 'seller:verification_submitted', {
      sellerId: seller.id,
    });
    void SocketService.get()?.emitToAdminsWithPermission('sellers:view', 'admin:seller_registered', {
      sellerId: seller.id,
      storeName: store?.name,
    });
    void SocketService.get()?.emitToAdminsWithPermission('sellers:view', 'admin:store_created', {
      storeId: store?.id,
      sellerId: seller.id,
    });

    ResponseUtil.success(res, {
      seller: updatedSeller,
      store,
    }, 'تم حفظ بيانات التسجيل والتوثيق بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── 2. Store Management & Pickup Location ──────────────────────────────────────
router.get('/me/store', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores.length > 0 ? seller.stores[0] : null;
    if (!store) {
      return ResponseUtil.success(res, null, 'لا يوجد متجر مسجل');
    }

    const storeWithDetails = await prisma.store.findUnique({
      where: { id: store.id },
      include: {
        addresses: true,
        enhancement: true,
      },
    });

    if (!storeWithDetails) {
      return ResponseUtil.success(res, null, 'لا يوجد متجر مسجل');
    }

    const effectiveCover = storeWithDetails.cover || storeWithDetails.enhancement?.bannerDesktop || storeWithDetails.enhancement?.bannerMobile || null;
    const effectiveLogo = storeWithDetails.logo || storeWithDetails.enhancement?.logoMedium || storeWithDetails.enhancement?.logoOriginal || null;

    ResponseUtil.success(res, {
      ...storeWithDetails,
      cover: effectiveCover,
      banner: effectiveCover,
      logo: effectiveLogo,
    });
  } catch (error) {
    next(error);
  }
});

router.post('/me/store', requireEmergencyModule('SELLER_REGISTRATION'), requireEmergencyModule('SELLER_OPERATIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { name, description, logo, cover } = req.body;

    const slug = (name as string).toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Date.now().toString().slice(-4);

    const store = await prisma.store.create({
      data: {
        sellerId: seller.id,
        name,
        slug,
        description,
        logo,
        cover,
      },
    });

    ResponseUtil.created(res, store, 'تم إنشاء المتجر بنجاح');
  } catch (error) {
    next(error);
  }
});

router.patch('/me/store', requireEmergencyModule('SELLER_OPERATIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('لا يوجد متجر لتعديله', 404);

    const {
      name,
      description,
      logo,
      cover,
      isActive,
      isOpen,
      openingTime,
      closingTime,
      acceptsExpress,
      acceptsScheduled,
      busyMode,
      closedReason,
    } = req.body;

    const updated = await prisma.store.update({
      where: { id: store.id },
      data: {
        // Store name cannot be altered directly by seller (preserves official registered store name)
        name: (store.name && store.name.trim().length > 0) ? store.name : ((name !== undefined && typeof name === 'string' && name.trim().length > 0) ? name.trim() : store.name),
        description: description !== undefined ? description : store.description,
        logo: logo !== undefined ? logo : store.logo,
        cover: cover !== undefined ? cover : store.cover,
        isActive: isActive !== undefined ? Boolean(isActive) : store.isActive,
        isOpen: isOpen !== undefined ? Boolean(isOpen) : store.isOpen,
        openingTime: openingTime !== undefined ? openingTime : store.openingTime,
        closingTime: closingTime !== undefined ? closingTime : store.closingTime,
        acceptsExpress: acceptsExpress !== undefined ? Boolean(acceptsExpress) : store.acceptsExpress,
        acceptsScheduled: acceptsScheduled !== undefined ? Boolean(acceptsScheduled) : store.acceptsScheduled,
        busyMode: busyMode !== undefined ? Boolean(busyMode) : store.busyMode,
        closedReason: closedReason !== undefined ? closedReason : store.closedReason,
      },
    });

    // Also synchronize storeEnhancement if cover or logo is provided
    if (cover !== undefined || logo !== undefined) {
      await prisma.storeEnhancement.upsert({
        where: { storeId: store.id },
        update: {
          ...(cover !== undefined && { bannerDesktop: cover, bannerMobile: cover }),
          ...(logo !== undefined && { logoOriginal: logo, logoMedium: logo }),
        },
        create: {
          storeId: store.id,
          ...(cover !== undefined && { bannerDesktop: cover, bannerMobile: cover }),
          ...(logo !== undefined && { logoOriginal: logo, logoMedium: logo }),
        },
      });
    }

    await Promise.all([
      redis.del(`storefront:${store.slug}`),
      redis.del(`storefront:${store.id}`),
    ]);

    ResponseUtil.success(res, {
      ...updated,
      cover: updated.cover,
      banner: updated.cover,
    }, 'تم تحديث بيانات وساعات عمل المتجر بنجاح');
  } catch (error) {
    next(error);
  }
});

async function getOrCreateCity(cityName?: string) {
  const isCityDiscoveryEnabled = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery');
  const name = cityName?.trim();
  if (!name) {
    throw new AppError(
      'يرجى اختيار المحافظة',
      400,
      'GOVERNORATE_REQUIRED'
    );
  }

  if (isCityDiscoveryEnabled) {
    const match = supportedAreasService.matchSupportedArea(name);
    if (!match.isSupported) {
      throw new AppError(
        match.rejectionReasonAr || 'موقع المتجر يجب أن يكون ضمن المناطق العشر المدعومة حصراً في اليمن',
        400,
        'UNSUPPORTED_SELLER_LOCATION'
      );
    }
    await supportedAreasService.ensureDatabaseSync();
    if (match.canonicalCityId) {
      const cityRec = await prisma.city.findUnique({ where: { id: match.canonicalCityId } });
      if (cityRec) return cityRec;
    }
  }

  let country = await prisma.country.findFirst({
    where: { OR: [{ code: 'YE' }, { code: 'SA' }] },
  });
  if (!country) {
    country = await prisma.country.create({
      data: {
        code: 'YE',
        nameAr: 'الجمهورية اليمنية',
        nameEn: 'Yemen',
        currency: 'YER',
        phoneCode: '+967',
        isActive: true,
      },
    });
  }

  const existing = await prisma.city.findFirst({
    where: {
      OR: [
        { nameAr: { contains: name, mode: 'insensitive' } },
        { nameEn: { contains: name, mode: 'insensitive' } },
      ],
    },
  });
  if (existing) return existing;

  return await prisma.city.create({
    data: {
      countryId: country.id,
      nameAr: name,
      nameEn: name,
      isActive: true,
    },
  });
}

async function getOrCreateDistrict(cityId: string, districtName?: string) {
  const name = districtName?.trim();
  if (!name) return null;

  const existing = await prisma.district.findFirst({
    where: {
      cityId,
      OR: [
        { nameAr: { contains: name, mode: 'insensitive' } },
        { nameEn: { contains: name, mode: 'insensitive' } },
      ],
    },
  });
  if (existing) return existing;

  return await prisma.district.create({
    data: {
      cityId,
      nameAr: name,
      nameEn: name,
      isActive: true,
    },
  });
}

router.patch('/me/store/address', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('لا يوجد متجر مسجل', 404);

    const { street, buildingNumber, latitude, longitude, city, governorate, district } = req.body;

    if (street !== undefined && containsCoordinates(String(street))) {
      throw new AppError(
        'يرجى عدم إدخال الإحداثيات في حقل اسم الشارع / المعلم البارز',
        400,
        'COORDINATES_IN_STREET_NOT_ALLOWED'
      );
    }
    const cleanedStreet = street !== undefined ? cleanAddressText(street) : undefined;
    if (street !== undefined && !cleanedStreet) {
      throw new AppError(
        'يرجى إدخال اسم الشارع / المعلم البارز',
        400,
        'STREET_REQUIRED'
      );
    }

    const cityRecord = await getOrCreateCity(city ?? governorate);
    const cityId = cityRecord.id;

    const districtRecord = await getOrCreateDistrict(cityId, district);
    const districtId = districtRecord?.id ?? null;

    const existing = await prisma.address.findFirst({
      where: { storeId: store.id },
    });

    let address;
    if (existing) {
      address = await prisma.address.update({
        where: { id: existing.id },
        data: {
          street: cleanedStreet ?? existing.street,
          buildingNumber: buildingNumber ?? existing.buildingNumber,
          cityId: cityId,
          districtId: districtId ?? existing.districtId,
          latitude: latitude !== undefined ? latitude : existing.latitude,
          longitude: longitude !== undefined ? longitude : existing.longitude,
        },
      });
    } else {
      address = await prisma.address.create({
        data: {
          storeId: store.id,
          userId: req.user!.userId,
          recipientName: store.name,
          recipientPhone: seller.user.phone || '+967770000000',
          street: cleanedStreet || 'الشارع الرئيسي',
          buildingNumber: buildingNumber || '1',
          cityId: cityId,
          districtId: districtId,
          latitude: latitude || 15.3694,
          longitude: longitude || 44.1910,
          isDefault: true,
        },
      });
    }

    ResponseUtil.success(res, address, 'تم حفظ موقع المتجر بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── 2b. Store Location (GPS / Map-based) ─────────────────────────────────────
// §9: Seller stores must have a geographic location
// §25: GET /api/v1/seller/store/location, PUT /api/v1/seller/store/location

router.get('/me/store/location', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('لا يوجد متجر مسجل', 404);

    const storeData = await prisma.store.findUnique({
      where: { id: store.id },
      select: {
        id: true,
        name: true,
        latitude: true,
        longitude: true,
        locationUpdatedAt: true,
      },
    });

    const address = await prisma.address.findFirst({
      where: { storeId: store.id },
      include: { city: true, district: true },
    });

    ResponseUtil.success(res, {
      storeId: storeData?.id,
      storeName: storeData?.name,
      latitude: storeData?.latitude ?? address?.latitude ?? null,
      longitude: storeData?.longitude ?? address?.longitude ?? null,
      hasLocation: !!((storeData?.latitude && storeData?.longitude) || (address?.latitude && address?.longitude)),
      locationUpdatedAt: storeData?.locationUpdatedAt ?? null,
      city: address?.city?.nameAr || address?.city?.nameEn || '',
      cityId: address?.cityId || '',
      district: cleanAddressText(address?.district?.nameAr || address?.district?.nameEn) || '',
      street: cleanAddressText(address?.street) || '',
      buildingNumber: address?.buildingNumber || '',
      apartmentNumber: address?.apartmentNumber || '',
      floorNumber: address?.floorNumber || '',
      postalCode: address?.postalCode || '',
      recipientName: address?.recipientName || store.name,
      recipientPhone: address?.recipientPhone || seller.user.phone || '',
    });
  } catch (error) {
    next(error);
  }
});

router.put('/me/store/location', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('لا يوجد متجر مسجل', 404);

    const {
      latitude,
      longitude,
      governorate,
      city,
      district,
      street,
      buildingNumber,
      apartmentNumber,
      floorNumber,
      postalCode,
      recipientPhone,
      recipientName,
    } = req.body;

    if (street !== undefined && containsCoordinates(String(street))) {
      throw new AppError(
        'يرجى عدم إدخال الإحداثيات في حقل اسم الشارع / المعلم البارز',
        400,
        'COORDINATES_IN_STREET_NOT_ALLOWED'
      );
    }
    const cleanedStreet = street !== undefined ? cleanAddressText(street) : undefined;
    if (street !== undefined && !cleanedStreet) {
      throw new AppError(
        'يرجى إدخال اسم الشارع / المعلم البارز',
        400,
        'STREET_REQUIRED'
      );
    }

    const lat = latitude !== undefined && latitude !== null ? parseFloat(String(latitude)) : null;
    const lng = longitude !== undefined && longitude !== null ? parseFloat(String(longitude)) : null;

    if (lat !== null && lng !== null) {
      if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        throw new AppError('إحداثيات غير صحيحة. خط العرض يجب أن يكون بين -90 و90، خط الطول بين -180 و180', 400);
      }
    }

    // Update store coordinates
    const updatedStore = await prisma.store.update({
      where: { id: store.id },
      data: {
        ...(lat !== null && lng !== null ? {
          latitude: lat,
          longitude: lng,
          locationUpdatedAt: new Date(),
        } : {}),
      },
      select: {
        id: true,
        name: true,
        latitude: true,
        longitude: true,
        locationUpdatedAt: true,
      },
    });

    // Ensure valid City and Country record exists
    const cityRecord = await getOrCreateCity(city ?? governorate);
    const targetCityId = cityRecord.id;

    // Ensure valid District record exists
    const districtRecord = await getOrCreateDistrict(targetCityId, district);
    const targetDistrictId = districtRecord?.id ?? null;

    // Upsert store dispatch address
    const existingAddress = await prisma.address.findFirst({ where: { storeId: store.id } });

    let address;
    if (existingAddress) {
      address = await prisma.address.update({
        where: { id: existingAddress.id },
        data: {
          recipientName: recipientName || existingAddress.recipientName || store.name,
          recipientPhone: recipientPhone || existingAddress.recipientPhone || seller.user.phone || '+967770000000',
          street: cleanedStreet ?? existingAddress.street,
          buildingNumber: buildingNumber !== undefined ? String(buildingNumber) : existingAddress.buildingNumber,
          apartmentNumber: apartmentNumber !== undefined ? String(apartmentNumber) : existingAddress.apartmentNumber,
          floorNumber: floorNumber !== undefined ? String(floorNumber) : existingAddress.floorNumber,
          postalCode: postalCode !== undefined ? String(postalCode) : existingAddress.postalCode,
          cityId: targetCityId,
          districtId: targetDistrictId !== null ? targetDistrictId : existingAddress.districtId,
          ...(lat !== null && lng !== null ? { latitude: lat, longitude: lng } : {}),
        },
      });
    } else {
      address = await prisma.address.create({
        data: {
          storeId: store.id,
          userId: req.user!.userId,
          recipientName: recipientName || store.name,
          recipientPhone: recipientPhone || seller.user.phone || '+967770000000',
          street: cleanedStreet || 'الشارع الرئيسي',
          buildingNumber: buildingNumber || null,
          apartmentNumber: apartmentNumber || null,
          floorNumber: floorNumber || null,
          postalCode: postalCode || null,
          cityId: targetCityId,
          districtId: targetDistrictId,
          latitude: lat ?? 15.3694,
          longitude: lng ?? 44.1910,
          isDefault: true,
        },
      });
    }

    await deliveryServiceabilityService.invalidateServiceabilityCache();
    ResponseUtil.success(res, {
      ...updatedStore,
      address,
    }, 'تم حفظ وتحديث بيانات عنوان وموقع المتجر بنجاح');
  } catch (error) {
    next(error);
  }
});




// GET /api/v1/sellers/me/location/search — geocoding for seller location picker
router.get('/me/location/search', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { q, limit = '5' } = req.query;

    if (!q || String(q).trim().length < 2) {
      throw new AppError('يجب أن تكون الكلمة المُبحَث عنها حرفين على الأقل', 400);
    }

    // Import geoService lazily to avoid circular deps
    const { geoService } = await import('../../services/geo/geo.service');

    if (!geoService.isConfigured()) {
      throw new AppError('خدمة البحث غير مُهيأة', 503);
    }

    const results = await geoService.geocoding().geocode(String(q), {
      limit: Math.min(parseInt(String(limit), 10) || 5, 10),
      lang: 'ar',
    });

    res.setHeader('Cache-Control', 'public, max-age=300');
    ResponseUtil.success(res, results);
  } catch (error) {
    next(error);
  }
});

// ── 3. Dashboard Metrics & Analytics ───────────────────────────────────────────

router.get('/dashboard', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);

    // Fast-path: Return cached dashboard metrics if fresh (prevents DB overload on multi-device or polling)
    const cacheKey = `seller_dashboard_metrics_${seller.id}`;
    const cached = AnalyticsCacheService.get(cacheKey);
    if (cached) {
      return ResponseUtil.success(res, cached.data);
    }

    const storeIds = seller.stores.map((s) => s.id);

    const paymentReadyCondition = {
      order: {
        OR: [
          { payment: { status: PaymentStatus.PAID } },
          { payment: { method: PaymentMethodType.CASH_ON_DELIVERY } },
          { payment: null },
        ],
      },
    };

    const [totalOrders, pendingOrders, totalProducts, balance] = await Promise.all([
      prisma.sellerOrder.count({ where: { sellerId: seller.id, ...paymentReadyCondition } }),
      prisma.sellerOrder.count({ where: { sellerId: seller.id, status: 'PENDING', ...paymentReadyCondition } }),
      prisma.product.count({ where: { storeId: { in: storeIds } } }),
      prisma.sellerBalance.findUnique({ where: { sellerId: seller.id } }),
    ]);

    const recentOrders = await prisma.sellerOrder.findMany({
      where: { sellerId: seller.id, ...paymentReadyCondition },
      take: 5,
      orderBy: { createdAt: 'desc' },
      include: {
        order: { select: { orderNumber: true, createdAt: true } },
        items: {
          include: {
            product: {
              select: {
                id: true,
                nameAr: true,
                nameEn: true,
                sellingUnit: true,
                unitDimensionsJson: true,
                fulfillmentType: true,
                digitalDeliveryType: true,
                digitalInstructions: true,
                images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
              },
            },
            variant: { select: { id: true, nameAr: true, nameEn: true, sku: true, price: true, image: true } },
            digitalFulfillment: {
              select: {
                id: true,
                status: true,
                deliveryType: true,
                maskedPayload: true,
                downloadUrl: true,
                photoUrl: true,
                notes: true,
                firstAccessedAt: true,
                sellerNotifiedOfAccess: true,
                downloadExpiresAt: true,
                failureReason: true,
                fulfilledAt: true,
              },
            },
          },
        },
      },
    });

    const earned = TaxMath.add(balance?.availableBalance, balance?.withdrawnBalance);

    const standing = await SellerFinancialRiskService.getSellerFinancialStanding(seller.id);
    const outstandingCommission = standing.outstandingCommission;
    const isFinanciallyRestricted = standing.isFinanciallyRestricted;
    let financialRestrictionLevel = standing.financialRestrictionLevel;
    const amountNeededToUnblock = standing.amountNeededToUnblock;

    // Self-heal: If seller is not restricted, normalize any inconsistent database state
    if (!isFinanciallyRestricted && (seller.financialRestrictionLevel === 'RESTRICTED' || seller.isFinanciallyRestricted)) {
      financialRestrictionLevel = 'NORMAL';
      await prisma.seller.update({
        where: { id: seller.id },
        data: {
          isFinanciallyRestricted: false,
          financialRestrictionLevel: 'NORMAL',
          financialRestrictionReason: null,
          financialRestrictedAt: null,
        },
      });
    }

    const enrichedRecentOrders = recentOrders.map((ro) => ({
      ...ro,
      items: (ro.items || []).map((item: any) => ({
        ...item,
        variantName: item.variant?.nameAr || item.variant?.nameEn || null,
        variantNameAr: item.variant?.nameAr || null,
        variantNameEn: item.variant?.nameEn || null,
        sku: item.variant?.sku || item.sku || item.product?.sku || null,
        productImage: item.variant?.image || item.product?.images?.[0]?.url || item.productImage || null,
      })),
    }));

    const payload = {
      revenue: earned,
      availableBalance: balance?.availableBalance || 0,
      pendingBalance: TaxMath.nonNegative(balance?.pendingBalance),
      withdrawnBalance: balance?.withdrawnBalance || 0,
      totalReservedBalance: standing.totalReservedBalance,
      outstandingCommission: standing.outstandingCommission,
      outstandingCod: standing.outstandingCod,
      outstandingRefundLiabilities: standing.outstandingRefundLiabilities,
      totalOutstandingLiabilities: standing.totalOutstandingLiabilities,
      netFinancialPosition: standing.netFinancialPosition,
      isFinanciallyRestricted,
      financialRestrictionLevel,
      financialRestrictionReason: isFinanciallyRestricted
        ? (seller.financialRestrictionReason || standing.primaryRestrictionReason || null)
        : null,
      primaryRestrictionCategory: standing.primaryRestrictionCategory,
      primaryRestrictionReason: standing.primaryRestrictionReason,
      amountNeededToUnblock,
      financialWarnings: standing.financialWarnings || [],
      cashOnDeliveryEnabled: seller.cashOnDeliveryEnabled ?? true,
      currency: (balance?.currency && balance.currency !== 'SAR') ? balance.currency : 'YER',
      totalOrders,
      pendingOrders,
      totalProducts,
      recentOrders: enrichedRecentOrders,
    };

    // Cache metrics for 30s in-memory (real-time enough for sellers, zero DB pressure)
    AnalyticsCacheService.set(cacheKey, payload, 30, 'REAL_TIME');

    ResponseUtil.success(res, payload);
  } catch (error) {
    next(error);
  }
});

router.get('/analytics', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);

    const orders = await prisma.sellerOrder.findMany({
      where: { sellerId: seller.id },
      select: {
        createdAt: true,
        sellerPayout: true,
        subtotal: true,
        status: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    ResponseUtil.success(res, {
      salesCount: orders.length,
      orders,
    });
  } catch (error) {
    next(error);
  }
});

// ── 4. Product Management (CRUD & Variants) Based on userId ───────────────────

function formatProductWithStock(product: any) {
  if (!product) return null;
  return formatProductForClient(product);
}

async function fetchSellerProducts(userId: string) {
  const seller = await getSeller(userId);
  const storeIds = seller.stores.map((s) => s.id);

  const products = await prisma.product.findMany({
    where: { storeId: { in: storeIds } },
    include: {
      images: { orderBy: { sortOrder: 'asc' } },
      variants: true,
      inventory: true,
      category: true,
      attributes: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  return products.map(formatProductWithStock);
}

async function fetchSellerProductById(userId: string, productId: string) {
  const seller = await getSeller(userId);
  const storeIds = seller.stores.map((s) => s.id);

  const product = await prisma.product.findFirst({
    where: { id: productId, storeId: { in: storeIds } },
    include: {
      images: { orderBy: { sortOrder: 'asc' } },
      variants: true,
      inventory: true,
      category: true,
      brand: true,
      attributes: true,
    },
  });

  if (!product) throw new AppError('المنتج غير موجود أو لا تملك صلاحية الوصول إليه', 404);
  return formatProductWithStock(product);
}

async function createSellerProduct(userId: string, body: any) {
  const seller = await getSeller(userId);
  const store = seller.stores[0];

  const {
    nameAr,
    nameEn,
    categoryId,
    otherProductType,
    brandId,
    price,
    compareAtPrice,
    sku,
    descriptionAr,
    descriptionEn,
    weight,
    hasWarranty,
    warrantyPeriod,
    warrantyPolicy,
    videoUrl,
    stock,
    images = [],
    variants = [],
    fulfillmentType,
    digitalDeliveryType,
    digitalInstructions,
    digitalFileUrl,
  } = body;

  let targetCategoryId = categoryId;
  if (!targetCategoryId) {
    const existingCat = await prisma.category.findFirst({ where: { isActive: true } });
    if (existingCat) {
      targetCategoryId = existingCat.id;
    } else {
      const defaultCat = await prisma.category.create({
        data: {
          nameAr: 'عام',
          nameEn: 'General',
          slug: `general-${Date.now()}`,
          isActive: true,
        },
      });
      targetCategoryId = defaultCat.id;
    }
  }

  let trimmedOtherProductType: string | null = null;
  if (targetCategoryId) {
    const selectedCat = await prisma.category.findUnique({ where: { id: targetCategoryId } });
    if (isOtherCategoryRecord(selectedCat)) {
      if (!otherProductType || typeof otherProductType !== 'string' || otherProductType.trim().length < 2 || otherProductType.trim().length > 100) {
        throw new AppError('يرجى تحديد نوع المنتج عند اختيار قسم (أخرى) بين 2 و 100 حرف / Please specify product type (2-100 characters)', 400);
      }
      trimmedOtherProductType = otherProductType.trim();
    }
  }

  let finalFulfillmentType: 'PHYSICAL' | 'DIGITAL' = 'PHYSICAL';
  let finalDigitalDeliveryType = digitalDeliveryType || 'CODE';
  let finalDigitalInstructions = digitalInstructions || null;
  let finalDigitalFileUrl = digitalFileUrl || null;

  if (fulfillmentType === 'DIGITAL') {
    const isEligible = await DigitalFulfillmentService.isCategoryEligibleForDigital(targetCategoryId);
    if (!isEligible) {
      throw new AppError('القسم المحدد غير مؤهل للمنتجات الرقمية والتسليم الفوري', 400);
    }
    if (finalDigitalFileUrl && !UrlSecurityUtil.isSafeUrl(finalDigitalFileUrl)) {
      throw new AppError('رابط الملف الرقمي غير صالح أو غير آمن', 400);
    }
    finalFulfillmentType = 'DIGITAL';
  }

  const baseSlug = (nameEn ? nameEn.toLowerCase().replace(/[^a-z0-9]+/g, '-') : 'prod').replace(/^-+|-+$/g, '') || 'prod';
  let finalSlug = `${baseSlug}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`;
  const existingSlug = await prisma.product.findUnique({ where: { slug: finalSlug } });
  if (existingSlug) {
    finalSlug = `${finalSlug}-${Date.now().toString().slice(-4)}`;
  }

  parseNonNegativeMoney(price || 0, 'Product price');
  if (compareAtPrice) parseNonNegativeMoney(compareAtPrice, 'Compare-at price');
  for (const variant of Array.isArray(variants) ? variants : []) {
    if (variant.price !== undefined && variant.price !== '') parseNonNegativeMoney(variant.price, 'Variant price');
    if (variant.compareAtPrice) parseNonNegativeMoney(variant.compareAtPrice, 'Variant compare-at price');
  }

  let finalSku = (sku || '').toString().trim();
  if (finalSku) {
    const existingProdWithSku = await prisma.product.findUnique({ where: { sku: finalSku } });
    if (existingProdWithSku) {
      finalSku = `${finalSku}-${Date.now().toString().slice(-4)}`;
    }
  } else {
    finalSku = `SKU-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 1000)}`;
  }

  const parsedVariants = Array.isArray(variants) ? variants : [];
  const totalVariantStock = parsedVariants.reduce((sum: number, v: any) => sum + (parseInt(v.stockQuantity || v.stock || '0', 10) || 0), 0);
  const finalStock = parsedVariants.length > 0 ? totalVariantStock : (stock ? parseInt(stock, 10) : 0);

  const existingVariantSkus = new Set(
    (await prisma.productVariant.findMany({ select: { sku: true } }))
      .map((v) => v.sku)
      .filter(Boolean) as string[]
  );

  const createdProduct = await prisma.$transaction(async (tx) => {
    const created = await tx.product.create({
      data: {
        storeId: store.id,
        categoryId: targetCategoryId,
        otherProductType: trimmedOtherProductType,
        brandId: brandId || null,
        nameAr: nameAr || 'منتج جديد',
        nameEn: nameEn || nameAr || 'New Product',
        slug: finalSlug,
        price: parseYERAmount(price || 0, 'Product price'),
        compareAtPrice: compareAtPrice ? parseYERAmount(compareAtPrice, 'Compare-at price') : null,
        sku: finalSku,
        descriptionAr: descriptionAr || null,
        descriptionEn: descriptionEn || null,
        weight: weight !== undefined && weight !== '' ? parseFloat(weight) : null,
        lengthCm: body.lengthCm ? parseFloat(String(body.lengthCm)) : null,
        widthCm: body.widthCm ? parseFloat(String(body.widthCm)) : null,
        heightCm: body.heightCm ? parseFloat(String(body.heightCm)) : null,
        packageLengthCm: body.packageLengthCm ? parseFloat(String(body.packageLengthCm)) : null,
        packageWidthCm: body.packageWidthCm ? parseFloat(String(body.packageWidthCm)) : null,
        packageHeightCm: body.packageHeightCm ? parseFloat(String(body.packageHeightCm)) : null,
        packageWeightKg: body.packageWeightKg ? parseFloat(String(body.packageWeightKg)) : null,
        palletCount: body.palletCount ? parseInt(String(body.palletCount), 10) : null,
        packagingType: body.packagingType ? String(body.packagingType) : null,
        isFragile: Boolean(body.isFragile),
        isOversized: Boolean(body.isOversized),
        requiresForklift: Boolean(body.requiresForklift),
        requiresCrane: Boolean(body.requiresCrane),
        requiresSpecialVehicle: Boolean(body.requiresSpecialVehicle),
        specialVehicleType: body.specialVehicleType ? String(body.specialVehicleType) : null,
        loadingRequirements: body.loadingRequirements ? String(body.loadingRequirements) : null,
        unloadingRequirements: body.unloadingRequirements ? String(body.unloadingRequirements) : null,
        sellingUnit: body.sellingUnit ? String(body.sellingUnit) : null,
        unitDimensionsJson: body.unitDimensionsJson ? (typeof body.unitDimensionsJson === 'object' ? JSON.stringify(body.unitDimensionsJson) : String(body.unitDimensionsJson)) : null,
        hasWarranty: Boolean(hasWarranty),
        warrantyPeriod: warrantyPeriod || null,
        warrantyPolicy: warrantyPolicy || null,
        videoUrl: videoUrl || null,
        isActive: true,
        fulfillmentType: finalFulfillmentType,
        digitalDeliveryType: finalFulfillmentType === 'DIGITAL' ? finalDigitalDeliveryType : null,
        digitalInstructions: finalFulfillmentType === 'DIGITAL' ? finalDigitalInstructions : null,
        digitalFileUrl: finalFulfillmentType === 'DIGITAL' ? finalDigitalFileUrl : null,
      },
    });

    await tx.inventory.create({
      data: {
        productId: created.id,
        quantity: finalStock,
        reserved: 0,
      },
    });

    if (Array.isArray(images) && images.length > 0) {
      await tx.productImage.createMany({
        data: images.map((url: string, index: number) => ({
          productId: created.id,
          url,
          isPrimary: index === 0,
          sortOrder: index,
        })),
      });
    }

    if (parsedVariants.length > 0) {
      const variantPayloads: any[] = [];
      for (let index = 0; index < parsedVariants.length; index++) {
        const v = parsedVariants[index];
        let vSku = (v.sku || '').toString().trim() || `${finalSku}-V${index + 1}`;
        if (existingVariantSkus.has(vSku)) {
          vSku = `${vSku}-${Date.now().toString().slice(-4)}-${index + 1}`;
        }
        existingVariantSkus.add(vSku);

        variantPayloads.push({
          productId: created.id,
          nameAr: v.nameAr || `متغير ${index + 1}`,
          nameEn: v.nameEn || v.nameAr || `Variant ${index + 1}`,
          sku: vSku,
          price: v.price !== undefined && v.price !== '' ? parseYERAmount(v.price, 'Variant price') : parseYERAmount(price || 0, 'Product price'),
          compareAtPrice: v.compareAtPrice ? parseYERAmount(v.compareAtPrice, 'Variant compare-at price') : null,
          stockQuantity: parseInt(v.stockQuantity || v.stock || '0', 10) || 0,
          image: v.image || null,
        });
      }

      await tx.productVariant.createMany({
        data: variantPayloads,
      });
    }

    if (Array.isArray(body.attributes) && body.attributes.length > 0) {
      await tx.productAttribute.createMany({
        data: body.attributes.map((a: any) => ({
          productId: created.id,
          keyAr: (a.keyAr || a.key || '').toString().trim(),
          keyEn: (a.keyEn || a.key || a.keyAr || '').toString().trim(),
          valueAr: (a.valueAr || a.value || '').toString().trim(),
          valueEn: (a.valueEn || a.value || a.valueAr || '').toString().trim(),
        })),
      });
    }

    return await tx.product.findUnique({
      where: { id: created.id },
      include: {
        store: { select: { id: true, name: true, slug: true, logo: true, sellerId: true, isActive: true, isVerified: true } },
        images: { orderBy: { sortOrder: 'asc' } },
        variants: true,
        inventory: true,
        category: true,
        brand: true,
        attributes: true,
      },
    });
  });

  if (createdProduct) {
    await invalidateHomeFeedCache().catch(() => {});
    await StorefrontInvalidatorService.onProductMutation({
      productId: createdProduct.id,
      slug: createdProduct.slug,
      storeId: store.id,
      storeSlug: store.slug,
      categoryId: createdProduct.categoryId,
    }).catch((err) => {
      console.warn('[createSellerProduct] Invalidation error:', err);
    });
  }

  return formatProductForClient(createdProduct);
}

async function updateSellerProduct(userId: string, productId: string, body: any) {
  const seller = await getSeller(userId);
  const storeIds = seller.stores.map((s) => s.id);

  const product = await prisma.product.findFirst({
    where: { id: productId, storeId: { in: storeIds } },
    include: { variants: true, images: true },
  });
  if (!product) throw new AppError('المنتج غير موجود أو لا تملك صلاحية تعديله', 404);

  const {
    nameAr,
    nameEn,
    categoryId,
    otherProductType,
    brandId,
    sku,
    price,
    compareAtPrice,
    descriptionAr,
    descriptionEn,
    weight,
    hasWarranty,
    warrantyPeriod,
    warrantyPolicy,
    videoUrl,
    isActive,
    stock,
    images,
    variants,
    fulfillmentType,
    digitalDeliveryType,
    digitalInstructions,
    digitalFileUrl,
  } = body;

  if (price !== undefined) parseNonNegativeMoney(price, 'Product price');
  if (compareAtPrice) parseNonNegativeMoney(compareAtPrice, 'Compare-at price');
  for (const variant of Array.isArray(variants) ? variants : []) {
    if (variant.price !== undefined && variant.price !== '') parseNonNegativeMoney(variant.price, 'Variant price');
    if (variant.compareAtPrice) parseNonNegativeMoney(variant.compareAtPrice, 'Variant compare-at price');
  }

  const targetCat = categoryId !== undefined ? categoryId : product.categoryId;
  let updatedFulfillmentType = product.fulfillmentType;
  let updatedDigitalDeliveryType = product.digitalDeliveryType;
  let updatedDigitalInstructions = product.digitalInstructions;
  let updatedDigitalFileUrl = product.digitalFileUrl;

  if (fulfillmentType === 'DIGITAL') {
    const isEligible = await DigitalFulfillmentService.isCategoryEligibleForDigital(targetCat);
    if (!isEligible) {
      throw new AppError('القسم المحدد غير مؤهل للمنتجات الرقمية والتسليم الفوري', 400);
    }
    if (digitalFileUrl && !UrlSecurityUtil.isSafeUrl(digitalFileUrl)) {
      throw new AppError('رابط الملف الرقمي غير صالح أو غير آمن', 400);
    }
    updatedFulfillmentType = 'DIGITAL';
    updatedDigitalDeliveryType = digitalDeliveryType || product.digitalDeliveryType || 'CODE';
    updatedDigitalInstructions = digitalInstructions !== undefined ? digitalInstructions : product.digitalInstructions;
    updatedDigitalFileUrl = digitalFileUrl !== undefined ? digitalFileUrl : product.digitalFileUrl;
  } else if (fulfillmentType === 'PHYSICAL') {
    updatedFulfillmentType = 'PHYSICAL';
    updatedDigitalDeliveryType = null;
    updatedDigitalInstructions = null;
    updatedDigitalFileUrl = null;
  }

  let trimmedOtherProductType: string | null | undefined = undefined;
  if (targetCat) {
    const selectedCat = await prisma.category.findUnique({ where: { id: targetCat } });
    if (isOtherCategoryRecord(selectedCat)) {
      if (otherProductType !== undefined) {
        if (!otherProductType || typeof otherProductType !== 'string' || otherProductType.trim().length < 2 || otherProductType.trim().length > 100) {
          throw new AppError('يرجى تحديد نوع المنتج عند اختيار قسم (أخرى) بين 2 و 100 حرف / Please specify product type (2-100 characters)', 400);
        }
        trimmedOtherProductType = otherProductType.trim();
      } else if (!product.otherProductType) {
        throw new AppError('يرجى تحديد نوع المنتج عند اختيار قسم (أخرى) بين 2 و 100 حرف / Please specify product type (2-100 characters)', 400);
      }
    } else {
      trimmedOtherProductType = null;
    }
  }

  const updatedProduct = await prisma.$transaction(async (tx) => {
    const prod = await tx.product.update({
      where: { id: productId },
      data: {
        nameAr: nameAr ?? product.nameAr,
        nameEn: nameEn ?? product.nameEn,
        categoryId: categoryId !== undefined ? categoryId : product.categoryId,
        otherProductType: trimmedOtherProductType !== undefined ? trimmedOtherProductType : product.otherProductType,
        brandId: brandId !== undefined ? brandId : product.brandId,
        sku: sku ?? product.sku,
        price: price !== undefined ? parseNonNegativeMoney(price, 'Product price') : product.price,
        compareAtPrice: compareAtPrice !== undefined ? (compareAtPrice ? parseNonNegativeMoney(compareAtPrice, 'Compare-at price') : null) : product.compareAtPrice,
        descriptionAr: descriptionAr !== undefined ? descriptionAr : product.descriptionAr,
        descriptionEn: descriptionEn !== undefined ? descriptionEn : product.descriptionEn,
        weight: weight !== undefined ? (weight ? parseFloat(weight) : null) : product.weight,
        lengthCm: body.lengthCm !== undefined ? (body.lengthCm ? parseFloat(String(body.lengthCm)) : null) : product.lengthCm,
        widthCm: body.widthCm !== undefined ? (body.widthCm ? parseFloat(String(body.widthCm)) : null) : product.widthCm,
        heightCm: body.heightCm !== undefined ? (body.heightCm ? parseFloat(String(body.heightCm)) : null) : product.heightCm,
        packageLengthCm: body.packageLengthCm !== undefined ? (body.packageLengthCm ? parseFloat(String(body.packageLengthCm)) : null) : product.packageLengthCm,
        packageWidthCm: body.packageWidthCm !== undefined ? (body.packageWidthCm ? parseFloat(String(body.packageWidthCm)) : null) : product.packageWidthCm,
        packageHeightCm: body.packageHeightCm !== undefined ? (body.packageHeightCm ? parseFloat(String(body.packageHeightCm)) : null) : product.packageHeightCm,
        packageWeightKg: body.packageWeightKg !== undefined ? (body.packageWeightKg ? parseFloat(String(body.packageWeightKg)) : null) : product.packageWeightKg,
        palletCount: body.palletCount !== undefined ? (body.palletCount ? parseInt(String(body.palletCount), 10) : null) : product.palletCount,
        packagingType: body.packagingType !== undefined ? (body.packagingType ? String(body.packagingType) : null) : product.packagingType,
        isFragile: body.isFragile !== undefined ? Boolean(body.isFragile) : product.isFragile,
        isOversized: body.isOversized !== undefined ? Boolean(body.isOversized) : product.isOversized,
        requiresForklift: body.requiresForklift !== undefined ? Boolean(body.requiresForklift) : product.requiresForklift,
        requiresCrane: body.requiresCrane !== undefined ? Boolean(body.requiresCrane) : product.requiresCrane,
        requiresSpecialVehicle: body.requiresSpecialVehicle !== undefined ? Boolean(body.requiresSpecialVehicle) : product.requiresSpecialVehicle,
        specialVehicleType: body.specialVehicleType !== undefined ? (body.specialVehicleType ? String(body.specialVehicleType) : null) : product.specialVehicleType,
        loadingRequirements: body.loadingRequirements !== undefined ? (body.loadingRequirements ? String(body.loadingRequirements) : null) : product.loadingRequirements,
        unloadingRequirements: body.unloadingRequirements !== undefined ? (body.unloadingRequirements ? String(body.unloadingRequirements) : null) : product.unloadingRequirements,
        sellingUnit: body.sellingUnit !== undefined ? (body.sellingUnit ? String(body.sellingUnit) : null) : product.sellingUnit,
        unitDimensionsJson: body.unitDimensionsJson !== undefined ? (body.unitDimensionsJson ? (typeof body.unitDimensionsJson === 'object' ? JSON.stringify(body.unitDimensionsJson) : String(body.unitDimensionsJson)) : null) : product.unitDimensionsJson,
        hasWarranty: hasWarranty !== undefined ? Boolean(hasWarranty) : product.hasWarranty,
        warrantyPeriod: warrantyPeriod !== undefined ? (warrantyPeriod || null) : product.warrantyPeriod,
        warrantyPolicy: warrantyPolicy !== undefined ? (warrantyPolicy || null) : product.warrantyPolicy,
        videoUrl: videoUrl !== undefined ? (videoUrl || null) : product.videoUrl,
        isActive: isActive !== undefined ? isActive : product.isActive,
        fulfillmentType: updatedFulfillmentType,
        digitalDeliveryType: updatedDigitalDeliveryType,
        digitalInstructions: updatedDigitalInstructions,
        digitalFileUrl: updatedDigitalFileUrl,
      },
    });

    // 2. Update Images if provided
    if (Array.isArray(images)) {
      await tx.productImage.deleteMany({ where: { productId } });
      if (images.length > 0) {
        await tx.productImage.createMany({
          data: images.map((url: string, index: number) => ({
            productId,
            url,
            isPrimary: index === 0,
            sortOrder: index,
          })),
        });
      }
    }

    // 3. Update Variants if provided
    if (Array.isArray(variants)) {
      await tx.productVariant.deleteMany({ where: { productId } });
      if (variants.length > 0) {
        await tx.productVariant.createMany({
          data: variants.map((v: any, index: number) => ({
            productId,
            nameAr: v.nameAr || `متغير ${index + 1}`,
            nameEn: v.nameEn || v.nameAr || `Variant ${index + 1}`,
            sku: v.sku || `${prod.sku}-V${index + 1}-${Date.now().toString().slice(-4)}`,
            price: v.price !== undefined && v.price !== '' ? parseNonNegativeMoney(v.price, 'Variant price') : prod.price,
            compareAtPrice: v.compareAtPrice ? parseNonNegativeMoney(v.compareAtPrice, 'Variant compare-at price') : null,
            stockQuantity: parseInt(v.stockQuantity || v.stock || '0', 10) || 0,
            image: v.image || null,
          })),
        });
      }
    }

    // 3.5. Update Attributes if provided
    if (Array.isArray(body.attributes)) {
      await tx.productAttribute.deleteMany({ where: { productId } });
      if (body.attributes.length > 0) {
        await tx.productAttribute.createMany({
          data: body.attributes.map((a: any) => ({
            productId,
            keyAr: (a.keyAr || a.key || '').toString().trim(),
            keyEn: (a.keyEn || a.key || a.keyAr || '').toString().trim(),
            valueAr: (a.valueAr || a.value || '').toString().trim(),
            valueEn: (a.valueEn || a.value || a.valueAr || '').toString().trim(),
          })),
        });
      }
    }

    // 4. Update Inventory
    const totalVarStock = Array.isArray(variants) && variants.length > 0
      ? variants.reduce((sum: number, v: any) => sum + (parseInt(v.stockQuantity || v.stock || '0', 10) || 0), 0)
      : (stock !== undefined ? parseInt(stock, 10) : undefined);

    if (totalVarStock !== undefined) {
      await tx.inventory.upsert({
        where: { productId },
        update: { quantity: totalVarStock },
        create: { productId, quantity: totalVarStock, reserved: 0 },
      });
    }

    return await tx.product.findUnique({
      where: { id: productId },
      include: {
        store: { select: { id: true, name: true, slug: true, logo: true, sellerId: true, isActive: true, isVerified: true } },
        images: { orderBy: { sortOrder: 'asc' } },
        variants: true,
        inventory: true,
        category: true,
        brand: true,
        attributes: true,
      },
    });
  });

  if (updatedProduct) {
    const store = seller.stores.find((s) => s.id === updatedProduct.storeId) || seller.stores[0];
    await invalidateHomeFeedCache().catch(() => {});
    await StorefrontInvalidatorService.onProductMutation({
      productId: updatedProduct.id,
      slug: updatedProduct.slug,
      storeId: store?.id,
      storeSlug: store?.slug,
      categoryId: updatedProduct.categoryId,
    }).catch((err) => {
      console.warn('[updateSellerProduct] Invalidation error:', err);
    });

    const inv = updatedProduct.inventory;
    if (inv) {
      try {
        const available = Math.max(0, inv.quantity - (inv.reserved || 0));
        const socket = SocketService.get();
        if (socket) {
          socket.emitGlobal('inventory:updated', {
            productId: updatedProduct.id,
            quantity: inv.quantity,
            available,
            reserved: inv.reserved,
            status: available <= 0 ? 'Out' : (available <= (inv.lowStockAlert || 5) ? 'Low' : 'Good'),
            timestamp: new Date().toISOString(),
          });
          socket.emitGlobal('product:stock_updated', {
            productId: updatedProduct.id,
            stock: available,
            totalStock: inv.quantity,
            reservedStock: inv.reserved,
            availableStock: available,
            isInStock: available > 0,
            timestamp: new Date().toISOString(),
          });
        }
      } catch (_) {}
    }
  }

  return formatProductForClient(updatedProduct);
}

async function deleteSellerProduct(userId: string, productId: string) {
  const seller = await getSeller(userId);
  const storeIds = seller.stores.map((s) => s.id);

  const product = await prisma.product.findFirst({
    where: { id: productId, storeId: { in: storeIds } },
  });
  if (!product) throw new AppError('المنتج غير موجود أو لا تملك صلاحية حذفه', 404);

  await prisma.product.delete({ where: { id: productId } });

  const store = seller.stores.find((s) => s.id === product.storeId) || seller.stores[0];
  await invalidateHomeFeedCache().catch(() => {});
  await StorefrontInvalidatorService.onProductMutation({
    productId: product.id,
    slug: product.slug,
    storeId: store?.id,
    storeSlug: store?.slug,
    categoryId: product.categoryId,
    isDelete: true,
  }).catch((err) => {
    console.warn('[deleteSellerProduct] Invalidation error:', err);
  });
}

// ── GET Endpoints ────────────────────────────────────────────────────────────
router.get('/me/products', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const products = await fetchSellerProducts(req.user!.userId);
    ResponseUtil.success(res, products);
  } catch (error) {
    next(error);
  }
});

router.get('/user/:userId/products', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const targetUserId = String(req.params.userId);
    if (req.user!.userId !== targetUserId && req.user!.role !== 'ADMIN') {
      throw new AppError('Forbidden: Access denied to other seller resources', 403, 'FORBIDDEN');
    }
    const products = await fetchSellerProducts(targetUserId);
    ResponseUtil.success(res, products);
  } catch (error) {
    next(error);
  }
});

router.get('/me/products/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const product = await fetchSellerProductById(req.user!.userId, String(req.params.id));
    ResponseUtil.success(res, product);
  } catch (error) {
    next(error);
  }
});

router.get('/user/:userId/products/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const targetUserId = String(req.params.userId);
    if (req.user!.userId !== targetUserId && req.user!.role !== 'ADMIN') {
      throw new AppError('Forbidden: Access denied to other seller resources', 403, 'FORBIDDEN');
    }
    const product = await fetchSellerProductById(targetUserId, String(req.params.id));
    ResponseUtil.success(res, product);
  } catch (error) {
    next(error);
  }
});

// ── POST Endpoints ───────────────────────────────────────────────────────────
router.post('/me/products', requireEmergencyModule('SELLER_OPERATIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const product = await createSellerProduct(req.user!.userId, req.body);
    ResponseUtil.created(res, product, 'تم إضافة المنتج والمتغيرات بنجاح');
  } catch (error) {
    next(error);
  }
});

router.post('/user/:userId/products', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const targetUserId = String(req.params.userId);
    if (req.user!.userId !== targetUserId && req.user!.role !== 'ADMIN') {
      throw new AppError('Forbidden: Access denied to other seller resources', 403, 'FORBIDDEN');
    }
    const product = await createSellerProduct(targetUserId, req.body);
    ResponseUtil.created(res, product, 'تم إضافة المنتج والمتغيرات بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── PATCH Endpoints ──────────────────────────────────────────────────────────
router.patch('/me/products/:id', requireEmergencyModule('SELLER_OPERATIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updated = await updateSellerProduct(req.user!.userId, String(req.params.id), req.body);
    ResponseUtil.success(res, updated, 'تم تعديل المنتج بنجاح');
  } catch (error) {
    next(error);
  }
});

router.patch('/user/:userId/products/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const targetUserId = String(req.params.userId);
    if (req.user!.userId !== targetUserId && req.user!.role !== 'ADMIN') {
      throw new AppError('Forbidden: Access denied to other seller resources', 403, 'FORBIDDEN');
    }
    const updated = await updateSellerProduct(targetUserId, String(req.params.id), req.body);
    ResponseUtil.success(res, updated, 'تم تعديل المنتج بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── DELETE Endpoints ─────────────────────────────────────────────────────────
router.delete('/me/products/:id', requireEmergencyModule('SELLER_OPERATIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await deleteSellerProduct(req.user!.userId, String(req.params.id));
    ResponseUtil.success(res, null, 'تم حذف المنتج بنجاح');
  } catch (error) {
    next(error);
  }
});

router.delete('/user/:userId/products/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const targetUserId = String(req.params.userId);
    if (req.user!.userId !== targetUserId && req.user!.role !== 'ADMIN') {
      throw new AppError('Forbidden: Access denied to other seller resources', 403, 'FORBIDDEN');
    }
    await deleteSellerProduct(targetUserId, String(req.params.id));
    ResponseUtil.success(res, null, 'تم حذف المنتج بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── 5. Inventory Stock Adjustments ─────────────────────────────────────────────
router.get('/me/inventory', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);

    const inventories = await prisma.inventory.findMany({
      where: { product: { storeId: { in: storeIds } } },
      include: {
        product: {
          select: {
            id: true,
            nameAr: true,
            nameEn: true,
            sku: true,
            price: true,
            images: { take: 1, orderBy: { sortOrder: 'asc' } },
          },
        },
      },
    });

    const formatted = inventories.map((inv) => {
      const quantity = inv.quantity;
      const reserved = inv.reserved;
      const available = Math.max(0, quantity - reserved);
      const lowStockAlert = inv.lowStockAlert || 5;

      let status = 'Good';
      if (available <= 0) {
        status = 'Out';
      } else if (available <= lowStockAlert) {
        status = 'Low';
      }

      return {
        id: inv.id,
        productId: inv.productId,
        product: inv.product,
        quantity,
        reserved,
        available,
        lowStockAlert,
        status,
        updatedAt: inv.updatedAt,
      };
    });

    ResponseUtil.success(res, formatted);
  } catch (error) {
    next(error);
  }
});

router.post('/me/inventory/adjust', requireEmergencyModule('SELLER_OPERATIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { productId, quantity } = req.body;
    const storeIds = seller.stores.map((s) => s.id);

    const product = await prisma.product.findFirst({
      where: { id: productId, storeId: { in: storeIds } },
    });
    if (!product) throw new AppError('المنتج غير موجود أو لا تملك صلاحية تعديله', 404);

    const parsedQty = parseInt(quantity, 10);
    if (isNaN(parsedQty) || parsedQty < 0) {
      throw new AppError('كمية المخزون يجب أن تكون رقماً موجباً', 400);
    }

    const prevInventory = await prisma.inventory.findUnique({ where: { productId } });
    const prevAvailable = prevInventory ? Math.max(0, prevInventory.quantity - prevInventory.reserved) : 0;

    const inventory = await prisma.inventory.upsert({
      where: { productId },
      update: { quantity: parsedQty },
      create: { productId, quantity: parsedQty, reserved: 0 },
      include: {
        product: { select: { id: true, nameAr: true, nameEn: true, sku: true, price: true } },
      },
    });

    // Synchronize default/single variant if exists
    try {
      const variants = await prisma.productVariant.findMany({ where: { productId } });
      if (variants.length === 1) {
        await prisma.productVariant.update({
          where: { id: variants[0].id },
          data: { stockQuantity: parsedQty },
        });
      }
    } catch (_) {}

    const available = Math.max(0, inventory.quantity - inventory.reserved);
    const status = available <= 0 ? 'Out' : available <= inventory.lowStockAlert ? 'Low' : 'Good';

    // Trigger restock notification ONLY if product transitioned from out-of-stock (<=0) to in-stock (>0)
    if (prevAvailable <= 0 && available > 0) {
      WishlistAlertsJob.onProductStockRestocked(productId).catch(() => {});
    }

    // Invalidate Redis home feed & storefront caches
    invalidateHomeFeedCache().catch(() => {});
    const store = seller.stores.find((s) => s.id === product.storeId) || seller.stores[0];
    StorefrontInvalidatorService.onProductMutation({
      productId: product.id,
      slug: product.slug,
      storeId: store?.id,
      storeSlug: store?.slug,
      categoryId: product.categoryId,
    }).catch((err) => {
      console.warn('[adjustInventory] Invalidation error:', err);
    });

    // Broadcast stock adjustment realtime across customer, seller, and admin platforms
    try {
      const socket = SocketService.get();
      if (socket) {
        socket.emitGlobal('inventory:updated', {
          productId,
          quantity: inventory.quantity,
          available,
          reserved: inventory.reserved,
          status,
          timestamp: new Date().toISOString(),
        });
        socket.emitGlobal('product:stock_updated', {
          productId,
          stock: available,
          totalStock: inventory.quantity,
          reservedStock: inventory.reserved,
          availableStock: available,
          isInStock: available > 0,
          timestamp: new Date().toISOString(),
        });
        socket.emitGlobal('catalog:updated', {
          productId,
          storeId: product.storeId,
          categoryId: product.categoryId,
          timestamp: Date.now(),
        });
      }
    } catch (_) {}

    ResponseUtil.success(res, {
      ...inventory,
      available,
      status,
    }, 'تم تحديث كمية المخزون بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── 6. Order State Machine ─────────────────────────────────────────────────────
router.get('/me/orders', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { status } = req.query;

    let statusFilter: any = undefined;
    if (status && status !== 'ALL') {
      const s = status.toString().toUpperCase();
      if (s === 'CANCELLED' || s === 'CANCELLED_BY_CUSTOMER' || s === 'CANCELLED_BY_SELLER' || s === 'REJECTED_BY_SELLER' || s === 'CANCELLED_BY_ADMIN') {
        statusFilter = { in: [SellerOrderStatus.CANCELLED_BY_CUSTOMER, SellerOrderStatus.CANCELLED_BY_SELLER, SellerOrderStatus.REJECTED_BY_SELLER, SellerOrderStatus.CANCELLED_BY_ADMIN] };
      } else if (s === 'RETURNS' || s === 'RETURN_REQUESTED' || s === 'RETURN_APPROVED' || s === 'RETURNED' || s === 'REFUND_PENDING' || s === 'REFUNDED') {
        statusFilter = { in: [SellerOrderStatus.RETURN_REQUESTED, SellerOrderStatus.RETURN_APPROVED, SellerOrderStatus.RETURNED, SellerOrderStatus.REFUND_PENDING, SellerOrderStatus.REFUNDED] };
      } else if (s === 'READY_FOR_PICKUP' || s === 'READY_FOR_SHIPMENT') {
        statusFilter = SellerOrderStatus.READY_TO_SHIP;
      } else if (s === 'ACCEPTED') {
        statusFilter = SellerOrderStatus.CONFIRMED;
      } else if (s === 'PREPARING') {
        statusFilter = SellerOrderStatus.PROCESSING;
      } else {
        statusFilter = s as any;
      }
    }

    const isCancelledTab = status && [
      'CANCELLED',
      'CANCELLED_BY_CUSTOMER',
      'CANCELLED_BY_SELLER',
      'REJECTED_BY_SELLER',
      'CANCELLED_BY_ADMIN',
    ].includes(status.toString().toUpperCase());

    const paymentFilter = isCancelledTab
      ? {}
      : {
          order: {
            OR: [
              { payment: { status: PaymentStatus.PAID } },
              { payment: { method: PaymentMethodType.CASH_ON_DELIVERY } },
              { payment: null },
            ],
          },
        };

    const page = req.query.page ? Math.max(1, parseInt(req.query.page as string, 10) || 1) : undefined;
    const limit = req.query.limit ? Math.min(100, Math.max(1, parseInt(req.query.limit as string, 10) || 20)) : undefined;
    const skip = page && limit ? (page - 1) * limit : undefined;

    const where = {
      sellerId: seller.id,
      ...(statusFilter ? { status: statusFilter } : {}),
      ...paymentFilter,
    };

    const [orders, total] = await Promise.all([
      prisma.sellerOrder.findMany({
        where,
        include: {
          order: {
            select: {
              orderNumber: true,
              displayOrderNumber: true,
              orderSequence: true,
              createdAt: true,
              deliveryScheduleType: true,
              deliveryDate: true,
              deliveryTimeSlot: true,
              deliveryMethod: true,
              slotBooking: { include: { timeSlot: true } },
              addressSnapshot: true,
              notes: true,
              user: { select: { firstName: true, lastName: true, phone: true } },
              returnRequests: { orderBy: { createdAt: 'desc' }, take: 1 },
              refundRequests: {
                include: { evidence: true },
                orderBy: { createdAt: 'desc' },
                take: 1,
              },
            },
          },
          items: {
            include: {
              product: {
                select: {
                  id: true,
                  nameAr: true,
                  nameEn: true,
                  sellingUnit: true,
                  unitDimensionsJson: true,
                  fulfillmentType: true,
                  digitalDeliveryType: true,
                  images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
                },
              },
              variant: { select: { id: true, nameAr: true, nameEn: true, sku: true, price: true, image: true } },
              digitalFulfillment: {
                select: {
                  id: true,
                  status: true,
                  deliveryType: true,
                  maskedPayload: true,
                  downloadUrl: true,
                  photoUrl: true,
                  notes: true,
                  fulfilledAt: true,
                },
              },
            },
          },
          deliveryMethod: true,
          deliveryQuoteSnapshot: true,
          cancellationRequests: true,
          statusHistory: { orderBy: { createdAt: 'desc' }, take: 1 },
          refundRequests: {
            include: { evidence: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
        orderBy: { createdAt: 'desc' },
        ...(skip !== undefined ? { skip } : {}),
        ...(limit !== undefined ? { take: limit } : {}),
      }),
      page && limit ? prisma.sellerOrder.count({ where }) : Promise.resolve(0),
    ]);

    const enrichedOrders = orders.map((o) => {
      const firstRefund = (o.refundRequests && o.refundRequests[0]) || (o.order?.refundRequests && o.order.refundRequests[0]);
      const firstReturn = (o.order?.returnRequests && o.order.returnRequests[0]);
      const evidenceUrls: string[] = [];
      if (firstRefund?.evidence) {
        firstRefund.evidence.forEach((ev: any) => {
          if (ev.fileUrl && !evidenceUrls.includes(ev.fileUrl)) {
            evidenceUrls.push(ev.fileUrl);
          }
        });
      }

      const isDigitalOnly = (o.items || []).length > 0 && (o.items || []).every((it: any) => it.fulfillmentType === 'DIGITAL' || it.product?.fulfillmentType === 'DIGITAL');
      const hasDigital = (o.items || []).some((it: any) => it.fulfillmentType === 'DIGITAL' || it.product?.fulfillmentType === 'DIGITAL');

      const delivMethod = o.deliveryMethod || o.order?.deliveryMethod;
      const scheduleType = String(o.order?.deliveryScheduleType || (o as any).deliveryScheduleType || '').toUpperCase();
      let deliveryMethodName = delivMethod?.nameAr || delivMethod?.nameEn || '';
      let deliveryMethodCode = delivMethod?.code || '';
      if (isDigitalOnly) {
        deliveryMethodName = 'تسليم رقمي فوري ⚡';
        deliveryMethodCode = 'digital';
      } else if (!deliveryMethodName) {
        if (scheduleType === 'EXPRESS') {
          deliveryMethodName = 'توصيل سريع — إكسبرس';
          deliveryMethodCode = 'express';
        } else if (scheduleType === 'SCHEDULED') {
          const slot = o.order?.deliveryTimeSlot || (o.order?.slotBooking as any)?.timeSlot;
          const slotText = slot?.nameAr || '';
          deliveryMethodName = slotText ? `توصيل مجدول (${slotText})` : 'توصيل مجدول';
          deliveryMethodCode = 'scheduled';
        } else {
          deliveryMethodName = 'توصيل قياسي';
          deliveryMethodCode = 'standard';
        }
      }

      return {
        ...o,
        isDigitalOnly,
        hasDigital,
        deliveryMethodName,
        deliveryMethodCode,
        items: (o.items || []).map((item: any) => {
          const isItemDigital = item.fulfillmentType === 'DIGITAL' || item.product?.fulfillmentType === 'DIGITAL';
          return {
            ...item,
            isDigital: isItemDigital,
            fulfillmentType: item.fulfillmentType || item.product?.fulfillmentType || 'PHYSICAL',
            digitalDeliveryType: item.digitalDeliveryType || item.product?.digitalDeliveryType || null,
            digitalFulfillment: item.digitalFulfillment || null,
            variantName: item.variant?.nameAr || item.variant?.nameEn || null,
            variantNameAr: item.variant?.nameAr || null,
            variantNameEn: item.variant?.nameEn || null,
            sku: item.variant?.sku || item.sku || item.product?.sku || null,
            productImage: item.variant?.image || item.product?.images?.[0]?.url || item.productImage || null,
          };
        }),
        notes: (o as any).notes || o.order?.notes || null,
        returnReason: firstRefund?.reasonText || firstReturn?.reason || (o as any).returnReason || null,
        returnDescription: firstRefund?.description || firstReturn?.description || (o as any).returnDescription || null,
        returnImages: evidenceUrls,
      };
    });

    const meta = page && limit ? {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    } : undefined;

    ResponseUtil.success(res, enrichedOrders, undefined, 200, meta);
  } catch (error) {
    next(error);
  }
});

// GET /me/orders/:id — Single seller order details
router.get('/me/orders/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);

    const order = await prisma.sellerOrder.findFirst({
      where: {
        sellerId: seller.id,
        OR: [
          { id },
          { sellerOrderNumber: id },
          { orderId: id },
          { order: { orderNumber: id } },
          { order: { displayOrderNumber: id } },
        ],
      },
      include: {
        order: {
          include: {
            addressSnapshot: true,
            deliveryMethod: true,
            deliveryTimeSlot: true,
            slotBooking: { include: { timeSlot: true } },
            user: { select: { firstName: true, lastName: true, phone: true, email: true } },
            payment: true,
            returnRequests: { orderBy: { createdAt: 'desc' } },
            refundRequests: {
              include: {
                evidence: true,
                items: true,
                reason: true,
              },
              orderBy: { createdAt: 'desc' },
            },
          },
        },
        items: {
          include: {
            product: {
              select: {
                id: true,
                nameAr: true,
                nameEn: true,
                sellingUnit: true,
                unitDimensionsJson: true,
                fulfillmentType: true,
                digitalDeliveryType: true,
                digitalInstructions: true,
                images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
              },
            },
            variant: { select: { id: true, nameAr: true, nameEn: true, sku: true, price: true, image: true } },
            digitalFulfillment: {
              select: {
                id: true,
                status: true,
                deliveryType: true,
                maskedPayload: true,
                downloadUrl: true,
                photoUrl: true,
                notes: true,
                firstAccessedAt: true,
                sellerNotifiedOfAccess: true,
                downloadExpiresAt: true,
                failureReason: true,
                fulfilledAt: true,
              },
            },
          },
        },
        deliveryMethod: true,
        deliveryQuoteSnapshot: true,
        cancellationRequests: { orderBy: { createdAt: 'desc' } },
        statusHistory: { orderBy: { createdAt: 'asc' } },
        refundRequests: {
          include: {
            evidence: true,
            items: true,
            reason: true,
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!order) throw new AppError('طلب المتجر غير موجود', 404);

    const firstRefund = (order.refundRequests && order.refundRequests[0]) || (order.order?.refundRequests && order.order.refundRequests[0]);
    const firstReturn = (order.order?.returnRequests && order.order.returnRequests[0]);
    const evidenceUrls: string[] = [];
    if (firstRefund?.evidence) {
      firstRefund.evidence.forEach((ev: any) => {
        if (ev.fileUrl && !evidenceUrls.includes(ev.fileUrl)) {
          evidenceUrls.push(ev.fileUrl);
        }
      });
    }

    const isDigitalOnly = (order.items || []).length > 0 && (order.items || []).every((it: any) => it.fulfillmentType === 'DIGITAL' || it.product?.fulfillmentType === 'DIGITAL');
    const hasDigital = (order.items || []).some((it: any) => it.fulfillmentType === 'DIGITAL' || it.product?.fulfillmentType === 'DIGITAL');

    const delivMethod = order.deliveryMethod || order.order?.deliveryMethod;
    const scheduleType = String(order.order?.deliveryScheduleType || (order as any).deliveryScheduleType || '').toUpperCase();
    let deliveryMethodName = delivMethod?.nameAr || delivMethod?.nameEn || '';
    let deliveryMethodCode = delivMethod?.code || '';
    if (isDigitalOnly) {
      deliveryMethodName = 'تسليم رقمي فوري ⚡';
      deliveryMethodCode = 'digital';
    } else if (!deliveryMethodName) {
      if (scheduleType === 'EXPRESS') {
        deliveryMethodName = 'توصيل سريع — إكسبرس';
        deliveryMethodCode = 'express';
      } else if (scheduleType === 'SCHEDULED') {
        const slot = order.order?.deliveryTimeSlot || (order.order?.slotBooking as any)?.timeSlot;
        const slotText = slot?.nameAr || (slot?.startTime && slot?.endTime ? `${slot.startTime} - ${slot.endTime}` : '');
        deliveryMethodName = slotText ? `توصيل مجدول (${slotText})` : 'توصيل مجدول';
        deliveryMethodCode = 'scheduled';
      } else {
        deliveryMethodName = 'توصيل قياسي';
        deliveryMethodCode = 'standard';
      }
    }

    const enrichedOrder = {
      ...order,
      isDigitalOnly,
      hasDigital,
      deliveryMethodName,
      deliveryMethodCode,
      items: (order.items || []).map((item: any) => {
        const isItemDigital = item.fulfillmentType === 'DIGITAL' || item.product?.fulfillmentType === 'DIGITAL';
        return {
          ...item,
          isDigital: isItemDigital,
          fulfillmentType: item.fulfillmentType || item.product?.fulfillmentType || 'PHYSICAL',
          digitalDeliveryType: item.digitalDeliveryType || item.product?.digitalDeliveryType || null,
          digitalFulfillment: item.digitalFulfillment || null,
          variantName: item.variant?.nameAr || item.variant?.nameEn || null,
          variantNameAr: item.variant?.nameAr || null,
          variantNameEn: item.variant?.nameEn || null,
          sku: item.variant?.sku || item.sku || item.product?.sku || null,
          productImage: item.variant?.image || item.product?.images?.[0]?.url || item.productImage || null,
        };
      }),
      notes: (order as any).notes || order.order?.notes || null,
      returnReason: firstRefund?.reasonText || firstReturn?.reason || (order as any).returnReason || null,
      returnDescription: firstRefund?.description || firstReturn?.description || (order as any).returnDescription || null,
      returnImages: evidenceUrls,
    };

    ResponseUtil.success(res, enrichedOrder);
  } catch (error) {
    next(error);
  }
});

// GET /me/orders/:id/print — Comprehensive Seller Order Printing & Invoice Engine
router.get(
  ['/me/orders/:id/print', '/me/orders/:id/invoice', '/me/orders/:id/receipt'],
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const seller = await getSeller(req.user!.userId);
      const id = String(req.params.id);

      const sellerOrder = await prisma.sellerOrder.findFirst({
        where: {
          sellerId: seller.id,
          OR: [
            { id },
            { sellerOrderNumber: id },
            { orderId: id },
            { order: { orderNumber: id } },
            { order: { displayOrderNumber: id } },
          ],
        },
        include: {
          seller: {
            include: {
              stores: { include: { addresses: true } },
              user: { select: { firstName: true, lastName: true, phone: true, email: true } },
            },
          },
          order: {
            include: {
              addressSnapshot: true,
              deliveryAddress: true,
              deliveryMethod: true,
              deliveryTimeSlot: true,
              slotBooking: { include: { timeSlot: true } },
              payment: true,
              user: { select: { firstName: true, lastName: true, phone: true } },
            },
          },
          deliveryMethod: true,
          deliveryQuoteSnapshot: true,
          items: {
            include: {
              product: { select: { nameAr: true, nameEn: true, sku: true, images: true } },
              variant: { select: { sku: true, nameAr: true, nameEn: true } },
            },
          },
          printLogs: {
            orderBy: { printedAt: 'desc' },
            take: 10,
          },
          settlementItems: {
            include: {
              settlement: {
                select: {
                  id: true,
                  settlementNumber: true,
                  status: true,
                  processedAt: true,
                  settlementDate: true,
                },
              },
            },
          },
          deliveryOrder: {
            select: {
              id: true,
              status: true,
              deliveryTime: true,
            },
          },
        },
      });

      if (!sellerOrder || !(sellerOrder as any).order) {
        throw new AppError('طلب المتجر غير موجود', 404);
      }

      // Determine requested document type & format
      const rawType = String(req.query.type || 'invoice').toLowerCase();
      let docType: PrintDocumentType = 'INVOICE';
      if (rawType === 'packing_slip' || rawType === 'packing' || rawType === 'slip') {
        docType = 'PACKING_SLIP';
      } else if (rawType === 'statement' || rawType === 'financial') {
        docType = 'STATEMENT';
      }

      const rawFormat = String(req.query.format || req.query.size || 'a4').toUpperCase();
      let format: PrintFormat = 'A4';
      if (rawFormat === '80MM' || rawFormat === '80') {
        format = '80MM';
      } else if (rawFormat === '58MM' || rawFormat === '58') {
        format = '58MM';
      }

      const autoPrint = req.query.autoPrint === 'true' || req.query.autoprint === '1';
      const isActionPrint = req.query.action === 'print';

      // Build safe normalized print document data
      const printData = await SellerOrderPrintService.buildPrintDocumentData(sellerOrder, docType, format);

      // Record print audit if action is print or autoPrint is requested
      if (isActionPrint || autoPrint) {
        const newCount = (sellerOrder.printCount || 0) + 1;
        printData.printAudit.printCount = newCount;
        printData.printAudit.lastPrintedAt = new Date().toISOString();

        await prisma.sellerOrder.update({
          where: { id: sellerOrder.id },
          data: {
            printCount: newCount,
            lastPrintedAt: new Date(),
          },
        });

        await prisma.sellerOrderPrintLog.create({
          data: {
            sellerId: seller.id,
            orderId: sellerOrder.orderId,
            sellerOrderId: sellerOrder.id,
            documentType: docType,
            format,
            printedBy: `${seller.user.firstName || ''} ${seller.user.lastName || ''}`.trim() || 'البائع',
          },
        });
      }

      // Output negotiation
      const wantsHtml =
        req.query.output === 'html' ||
        req.query.format === 'html' ||
        req.headers.accept?.includes('text/html');

      if (wantsHtml) {
        let baseFilename = `SOUQNAA-Order-${printData.sellerOrderNumber}`;
        if (docType === 'PACKING_SLIP') baseFilename = `SOUQNAA-Packing-${printData.sellerOrderNumber}`;
        if (docType === 'STATEMENT') baseFilename = `SOUQNAA-Statement-${printData.sellerOrderNumber}`;

        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self' 'unsafe-inline' data: https://fonts.googleapis.com https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; object-src 'none';"
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Disposition', `inline; filename="${baseFilename}.html"`);
        return res.send(SellerOrderPrintService.renderHtmlDocument(printData, autoPrint));
      }

      ResponseUtil.success(res, printData, 'تم استرجاع بيانات وثيقة الطباعة بنجاح');
    } catch (error) {
      next(error);
    }
  }
);

// POST /me/orders/:id/print/log — Record seller order reprint / print audit event
router.post('/me/orders/:id/print/log', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const { documentType = 'INVOICE', format = 'A4' } = req.body;

    const sellerOrder = await prisma.sellerOrder.findFirst({
      where: {
        sellerId: seller.id,
        OR: [
          { id },
          { sellerOrderNumber: id },
          { orderId: id },
          { order: { orderNumber: id } },
          { order: { displayOrderNumber: id } },
        ],
      },
    });

    if (!sellerOrder) throw new AppError('طلب المتجر غير موجود', 404);

    const newCount = (sellerOrder.printCount || 0) + 1;
    const now = new Date();

    const [updated] = await prisma.$transaction([
      prisma.sellerOrder.update({
        where: { id: sellerOrder.id },
        data: {
          printCount: newCount,
          lastPrintedAt: now,
        },
      }),
      prisma.sellerOrderPrintLog.create({
        data: {
          sellerId: seller.id,
          orderId: sellerOrder.orderId,
          sellerOrderId: sellerOrder.id,
          documentType: String(documentType).toUpperCase(),
          format: String(format).toUpperCase(),
          printedBy: `${seller.user.firstName || ''} ${seller.user.lastName || ''}`.trim() || 'البائع',
        },
      }),
    ]);

    ResponseUtil.success(
      res,
      {
        printCount: updated.printCount,
        lastPrintedAt: updated.lastPrintedAt,
      },
      'تم تسجيل عملية الطباعة في سجل التدقيق بنجاح'
    );
  } catch (error) {
    next(error);
  }
});

// GET /me/orders/:id/print/history — Print audit history for seller order
router.get('/me/orders/:id/print/history', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);

    const sellerOrder = await prisma.sellerOrder.findFirst({
      where: {
        sellerId: seller.id,
        OR: [
          { id },
          { sellerOrderNumber: id },
          { orderId: id },
          { order: { orderNumber: id } },
          { order: { displayOrderNumber: id } },
        ],
      },
      select: {
        id: true,
        sellerOrderNumber: true,
        printCount: true,
        lastPrintedAt: true,
        printLogs: {
          orderBy: { printedAt: 'desc' },
          take: 50,
        },
      },
    });

    if (!sellerOrder) throw new AppError('طلب المتجر غير موجود', 404);

    ResponseUtil.success(res, sellerOrder, 'تم استرجاع سجل طباعة الطلب بنجاح');
  } catch (error) {
    next(error);
  }
});

// Helper to resolve seller order ID from id / orderId / orderNumber
async function resolveSellerOrderId(sellerId: string, idParam: string): Promise<string> {
  const match = await prisma.sellerOrder.findFirst({
    where: {
      sellerId,
      OR: [
        { id: idParam },
        { sellerOrderNumber: idParam },
        { orderId: idParam },
        { order: { orderNumber: idParam } },
        { order: { displayOrderNumber: idParam } },
      ],
    },
    select: { id: true },
  });
  if (!match) throw new AppError('طلب المتجر غير موجود', 404);
  return match.id;
}

async function getFullSellerOrder(sellerOrderId: string) {
  return prisma.sellerOrder.findUnique({
    where: { id: sellerOrderId },
    include: {
      order: {
        include: {
          addressSnapshot: true,
          deliveryMethod: true,
          deliveryTimeSlot: true,
          slotBooking: { include: { timeSlot: true } },
          user: { select: { firstName: true, lastName: true, phone: true, email: true } },
          payment: true,
          returnRequests: { orderBy: { createdAt: 'desc' } },
          refundRequests: {
            include: { evidence: true, items: true, reason: true },
            orderBy: { createdAt: 'desc' },
          },
        },
      },
      items: {
        include: {
          product: {
            select: {
              id: true,
              nameAr: true,
              nameEn: true,
              sellingUnit: true,
              unitDimensionsJson: true,
              fulfillmentType: true,
              digitalDeliveryType: true,
              digitalInstructions: true,
              images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
            },
          },
          variant: { select: { id: true, nameAr: true, nameEn: true, sku: true, price: true, image: true } },
          digitalFulfillment: {
            select: {
              id: true,
              status: true,
              deliveryType: true,
              maskedPayload: true,
              downloadUrl: true,
              photoUrl: true,
              notes: true,
              firstAccessedAt: true,
              sellerNotifiedOfAccess: true,
              downloadExpiresAt: true,
              failureReason: true,
              fulfilledAt: true,
            },
          },
        },
      },
      deliveryMethod: true,
      deliveryQuoteSnapshot: true,
      cancellationRequests: { orderBy: { createdAt: 'desc' } },
      statusHistory: { orderBy: { createdAt: 'asc' } },
      refundRequests: {
        include: { evidence: true, items: true, reason: true },
        orderBy: { createdAt: 'desc' },
      },
    },
  });
}

// POST /me/orders/:id/accept — PENDING -> CONFIRMED
router.post('/me/orders/:id/accept', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const resolvedId = await resolveSellerOrderId(seller.id, String(req.params.id));

    const result = await OrderStateMachine.transitionSellerOrder({
      sellerOrderId: resolvedId,
      targetStatus: SellerOrderStatus.CONFIRMED,
      changedBy: req.user!.userId,
      changedByRole: 'SELLER',
      note: 'تم قبول الطلب وبدء التحضير',
    });

    const fullOrder = await getFullSellerOrder(resolvedId);
    ResponseUtil.success(res, fullOrder || result.sellerOrder, 'تم قبول الطلب وتأكيده بنجاح');
  } catch (error) {
    next(error);
  }
});

// POST /me/orders/:id/reject — PENDING -> REJECTED_BY_SELLER
router.post('/me/orders/:id/reject', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const resolvedId = await resolveSellerOrderId(seller.id, String(req.params.id));
    const { reason, note } = req.body;

    if (!reason) {
      throw new AppError('سبب رفض الطلب مطلوب (OUT_OF_STOCK, PRODUCT_UNAVAILABLE, PRICE_ERROR, OPERATIONAL_ISSUE, OTHER)', 400);
    }

    const result = await OrderStateMachine.transitionSellerOrder({
      sellerOrderId: resolvedId,
      targetStatus: SellerOrderStatus.REJECTED_BY_SELLER,
      changedBy: req.user!.userId,
      changedByRole: 'SELLER',
      reason,
      note: note || `تم رفض الطلب لسبب: ${reason}`,
    });

    const fullOrder = await getFullSellerOrder(resolvedId);
    ResponseUtil.success(res, fullOrder || result.sellerOrder, 'تم رفض الطلب وتحرير المخزون');
  } catch (error) {
    next(error);
  }
});

// POST /me/orders/:id/processing — CONFIRMED -> PROCESSING
router.post('/me/orders/:id/processing', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const resolvedId = await resolveSellerOrderId(seller.id, String(req.params.id));

    const result = await OrderStateMachine.transitionSellerOrder({
      sellerOrderId: resolvedId,
      targetStatus: SellerOrderStatus.PROCESSING,
      changedBy: req.user!.userId,
      changedByRole: 'SELLER',
      note: 'الطلب قيد التجهيز والتغليف الآن',
    });

    const fullOrder = await getFullSellerOrder(resolvedId);
    ResponseUtil.success(res, fullOrder || result.sellerOrder, 'تم تحويل الطلب إلى قيد التجهيز');
  } catch (error) {
    next(error);
  }
});

// POST /me/orders/:id/ready-to-ship (and /ready) — PROCESSING -> READY_TO_SHIP
router.post(['/me/orders/:id/ready-to-ship', '/me/orders/:id/ready'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const resolvedId = await resolveSellerOrderId(seller.id, String(req.params.id));

    const result = await OrderStateMachine.transitionSellerOrder({
      sellerOrderId: resolvedId,
      targetStatus: SellerOrderStatus.READY_TO_SHIP,
      changedBy: req.user!.userId,
      changedByRole: 'SELLER',
      note: 'الشحنة جاهزة للتسليم والشحن',
    });

    const fullOrder = await getFullSellerOrder(resolvedId);
    ResponseUtil.success(res, fullOrder || result.sellerOrder, 'تم تحديد الطلب كجاهز للشحن بنجاح');
  } catch (error) {
    next(error);
  }
});

// POST /me/orders/:id/shipped (and /ship) — READY_TO_SHIP -> SHIPPED
router.post(['/me/orders/:id/shipped', '/me/orders/:id/ship'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const resolvedId = await resolveSellerOrderId(seller.id, String(req.params.id));

    const result = await OrderStateMachine.transitionSellerOrder({
      sellerOrderId: resolvedId,
      targetStatus: SellerOrderStatus.SHIPPED,
      changedBy: req.user!.userId,
      changedByRole: 'SELLER',
      note: 'تم تسليم الشحنة للشحن وبانتظار تأكيد استلام العميل',
    });

    const fullOrder = await getFullSellerOrder(resolvedId);
    ResponseUtil.success(res, fullOrder || result.sellerOrder, 'تم شحن الطلب بنجاح وهو بانتظار استلام العميل');
  } catch (error) {
    next(error);
  }
});

// POST /me/orders/:id/fulfill-digital — Execute digital fulfillment for seller's digital order items
router.post('/me/orders/:id/fulfill-digital', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const resolvedId = await resolveSellerOrderId(seller.id, String(req.params.id));

    const sellerOrder = await prisma.sellerOrder.findUnique({
      where: { id: resolvedId },
      include: {
        order: { include: { payment: true } },
        items: {
          where: { fulfillmentType: 'DIGITAL' },
          include: { digitalFulfillment: true, product: true },
        },
      },
    });

    if (!sellerOrder) throw new AppError('طلب المتجر غير موجود', 404);

    if (sellerOrder.items.length === 0) {
      throw new AppError('لا يحتوي هذا الطلب على أي منتجات رقمية للتنفيذ', 400);
    }

    if (sellerOrder.order?.payment?.status !== PaymentStatus.PAID) {
      throw new AppError('لا يمكن تنفيذ التسليم الرقمي قبل تأكيد واعتماد سداد الطلب', 400, 'PAYMENT_VERIFICATION_REQUIRED');
    }

    const { itemId, manualPayload, photoUrl, downloadUrl, notes } = req.body;
    const itemsToFulfill = itemId
      ? sellerOrder.items.filter((it) => it.id === itemId)
      : sellerOrder.items.filter((it) => it.digitalFulfillmentStatus !== DigitalFulfillmentStatus.FULFILLED);

    if (itemsToFulfill.length === 0) {
      const fullOrder = await getFullSellerOrder(resolvedId);
      return ResponseUtil.success(res, fullOrder, 'جميع المنتجات الرقمية مسلّمة بالفعل');
    }

    const fulfillmentResults = [];
    for (const it of itemsToFulfill) {
      if ((manualPayload || photoUrl || downloadUrl || notes) && (it.id === itemId || itemsToFulfill.length === 1)) {
        // Manual override for code, voucher photo, download link, or fulfillment notes
        const enc = manualPayload ? digitalFulfillmentService.encryptSensitivePayload(manualPayload) : (it.digitalFulfillment?.encryptedPayload || null);
        const masked = manualPayload ? digitalFulfillmentService.maskCode(manualPayload) : (it.digitalFulfillment?.maskedPayload || null);
        const updatedDf = await prisma.digitalFulfillment.upsert({
          where: { orderItemId: it.id },
          update: {
            status: DigitalFulfillmentStatus.FULFILLED,
            ...(enc ? { encryptedPayload: enc } : {}),
            ...(masked ? { maskedPayload: masked } : {}),
            ...(photoUrl ? { photoUrl } : {}),
            ...(downloadUrl ? { downloadUrl } : {}),
            ...(notes ? { notes } : {}),
            failureReason: null,
            fulfilledAt: new Date(),
          },
          create: {
            orderItemId: it.id,
            orderId: sellerOrder.orderId,
            sellerOrderId: sellerOrder.id,
            productId: it.productId,
            customerId: sellerOrder.order.userId,
            deliveryType: it.product.digitalDeliveryType || (photoUrl ? DigitalDeliveryType.MANUAL_OR_EXTERNAL_API : DigitalDeliveryType.CODE),
            status: DigitalFulfillmentStatus.FULFILLED,
            idempotencyKey: `seller_ful_${it.id}_${Date.now()}`,
            encryptedPayload: enc,
            maskedPayload: masked,
            photoUrl: photoUrl || null,
            downloadUrl: downloadUrl || null,
            notes: notes || null,
            fulfilledAt: new Date(),
          },
        });
        await prisma.orderItem.update({
          where: { id: it.id },
          data: { digitalFulfillmentStatus: DigitalFulfillmentStatus.FULFILLED },
        });
        fulfillmentResults.push(updatedDf);
      } else {
        const resFmt = await digitalFulfillmentService.fulfillDigitalItem({
          orderItemId: it.id,
          actorId: req.user!.userId,
          actorRole: 'SELLER',
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'],
        });
        fulfillmentResults.push(resFmt.fulfillment);
      }
    }

    // If all items in this sellerOrder are digital and now fulfilled, transition seller order to DELIVERED
    const allSellerItems = await prisma.orderItem.findMany({
      where: { sellerOrderId: resolvedId },
    });
    const allAreDigitalAndFulfilled = allSellerItems.every(
      (it) => it.fulfillmentType === 'DIGITAL' && it.digitalFulfillmentStatus === DigitalFulfillmentStatus.FULFILLED
    );

    if (allAreDigitalAndFulfilled) {
      try {
        await OrderStateMachine.transitionSellerOrder({
          sellerOrderId: resolvedId,
          targetStatus: SellerOrderStatus.DELIVERED,
          changedBy: req.user!.userId,
          changedByRole: 'SELLER',
          note: 'تم إتمام التسليم الرقمي بنجاح للعميل',
        });
      } catch (transErr: any) {
        console.warn('[SellerDigitalFulfillment] failed to transition to DELIVERED:', transErr.message);
      }
    }

    const fullOrder = await getFullSellerOrder(resolvedId);
    ResponseUtil.success(res, fullOrder, 'تم إتمام التسليم الرقمي بنجاح');
  } catch (error) {
    next(error);
  }
});

// POST /me/orders/:id/handover — Inter-governorate shipment handover to approved carrier/hub
router.post('/me/orders/:id/handover', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const resolvedId = await resolveSellerOrderId(seller.id, String(req.params.id));
    const { carrierName, hubName } = req.body;
    const handoverNotes = req.body.handoverNotes || req.body.notes;

    const sellerOrder = await prisma.sellerOrder.findUnique({
      where: { id: resolvedId },
      include: { deliveryOrder: true },
    });

    if (!sellerOrder) throw new AppError('طلب التاجر غير موجود', 404);

    // Guard: Prevent seller from manipulating platform-calculated fees
    if (req.body.deliveryFee !== undefined || req.body.carrierCost !== undefined) {
      throw new AppError('غير مصرح للتاجر بتعديل رسوم الشحن أو تكلفة النقل المعتمدة للمنصة', 403);
    }

    const trackingNumber = sellerOrder.trackingNumber || sellerOrder.deliveryOrder?.trackingNumber;
    if (trackingNumber) {
      try {
        await interGovernorateTrackingService.recordCheckpoint({
          trackingNumber,
          status: 'PICKED_UP',
          locationName: hubName || 'مستودع التاجر',
          descriptionAr: `تم تسليم الشحنة رسمياً إلى مندوب شركة الشحن (${carrierName || sellerOrder.carrierName || 'الناقل المعتمد'})`,
          descriptionEn: `Parcel officially handed over to approved carrier`,
          actorType: 'SELLER',
          actorId: req.user!.userId,
          actorName: req.user!.email,
          notes: handoverNotes,
        });
      } catch (checkpointErr) {
        console.warn('[Handover Checkpoint Warning - Non-blocking]', checkpointErr);
      }
    }

    const result = await OrderStateMachine.transitionSellerOrder({
      sellerOrderId: resolvedId,
      targetStatus: SellerOrderStatus.SHIPPED,
      changedBy: req.user!.userId,
      changedByRole: 'SELLER',
      note: `تم تسليم الشحنة للناقل المعتمد ${carrierName ? `(${carrierName})` : ''}`,
    });

    const fullOrder = await getFullSellerOrder(resolvedId);
    ResponseUtil.success(res, fullOrder || result.sellerOrder, 'تم تسليم الشحنة لشركة النقل بنجاح وتحديث مسار التتبع');
  } catch (error) {
    next(error);
  }
});

// POST /me/orders/:id/cancel — Seller cancellation
router.post('/me/orders/:id/cancel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const resolvedId = await resolveSellerOrderId(seller.id, String(req.params.id));
    const { reason, note } = req.body;

    if (!reason) throw new AppError('سبب إلغاء الطلب مطلوب', 400);

    const result = await OrderStateMachine.transitionSellerOrder({
      sellerOrderId: resolvedId,
      targetStatus: SellerOrderStatus.CANCELLED_BY_SELLER,
      changedBy: req.user!.userId,
      changedByRole: 'SELLER',
      reason,
      note: note || `تم إلغاء الطلب من قبل المتجر: ${reason}`,
    });

    const fullOrder = await getFullSellerOrder(resolvedId);
    ResponseUtil.success(res, fullOrder || result.sellerOrder, 'تم إلغاء الطلب بنجاح');
  } catch (error) {
    next(error);
  }
});

// GET /me/cancellations — List cancellation requests for this seller
router.get('/me/cancellations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);

    const requests = await prisma.cancellationRequest.findMany({
      where: {
        OR: [
          { sellerOrder: { sellerId: seller.id } },
          { order: { sellerOrders: { some: { sellerId: seller.id } } } },
        ],
      },
      include: {
        order: { select: { orderNumber: true, total: true, user: { select: { firstName: true, lastName: true, phone: true } } } },
        sellerOrder: { select: { id: true, subtotal: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    ResponseUtil.success(res, requests);
  } catch (error) {
    next(error);
  }
});

// POST /me/cancellations/:id/approve — Seller approves customer cancellation request
router.post('/me/cancellations/:id/approve', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);

    const cancelReq = await prisma.cancellationRequest.findFirst({
      where: {
        id,
        OR: [
          { sellerOrder: { sellerId: seller.id } },
          { order: { sellerOrders: { some: { sellerId: seller.id } } } },
        ],
      },
      include: {
        sellerOrder: true,
        order: { include: { sellerOrders: true } },
      },
    });

    if (!cancelReq) {
      throw new AppError('طلب الإلغاء غير موجود أو لا يخص هذا المتجر', 404);
    }

    const targetSellerOrderId =
      cancelReq.sellerOrderId ||
      cancelReq.order.sellerOrders.find((s) => s.sellerId === seller.id)?.id;

    if (!targetSellerOrderId) {
      throw new AppError('طلب المتجر المرتبط بطلب الإلغاء غير موجود', 404);
    }

    await prisma.cancellationRequest.update({
      where: { id: cancelReq.id },
      data: {
        status: CancellationRequestStatus.APPROVED,
        resolvedBy: req.user!.userId,
        resolvedAt: new Date(),
      },
    });

    const result = await OrderStateMachine.transitionSellerOrder({
      sellerOrderId: targetSellerOrderId,
      targetStatus: SellerOrderStatus.CANCELLED_BY_CUSTOMER,
      changedBy: req.user!.userId,
      changedByRole: 'SELLER',
      reason: cancelReq.reason,
      note: 'موافقة المتجر على طلب إلغاء العميل وإرجاع كامل المبلغ لمحفظة العميل',
    });

    ResponseUtil.success(res, result.sellerOrder, 'تمت الموافقة على طلب الإلغاء وإرجاع كامل المبلغ لمحفظة العميل وتحرير المخزون');
  } catch (error) {
    next(error);
  }
});

// POST /me/cancellations/:id/reject — Seller rejects customer cancellation request
router.post('/me/cancellations/:id/reject', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const { note } = req.body;

    const cancelReq = await prisma.cancellationRequest.findFirst({
      where: {
        id,
        OR: [
          { sellerOrder: { sellerId: seller.id } },
          { order: { sellerOrders: { some: { sellerId: seller.id } } } },
        ],
      },
      include: {
        sellerOrder: true,
        order: { include: { sellerOrders: true } },
      },
    });

    if (!cancelReq) {
      throw new AppError('طلب الإلغاء غير موجود أو لا يخص هذا المتجر', 404);
    }

    const targetSellerOrderId =
      cancelReq.sellerOrderId ||
      cancelReq.order.sellerOrders.find((s) => s.sellerId === seller.id)?.id;

    if (!targetSellerOrderId) {
      throw new AppError('طلب المتجر المرتبط بطلب الإلغاء غير موجود', 404);
    }

    await prisma.cancellationRequest.update({
      where: { id: cancelReq.id },
      data: {
        status: CancellationRequestStatus.REJECTED,
        resolvedBy: req.user!.userId,
        resolvedAt: new Date(),
        adminNote: note,
      },
    });

    // Restore seller order status back to PROCESSING
    await prisma.sellerOrder.update({
      where: { id: targetSellerOrderId },
      data: { status: SellerOrderStatus.PROCESSING },
    });
    const parentStatus = await OrderStateMachine.syncParentOrderStatus(cancelReq.orderId);

    try {
      const orderData = await prisma.order.findUnique({
        where: { id: cancelReq.orderId },
        select: { orderNumber: true, displayOrderNumber: true, userId: true },
      });
      SocketService.get()?.emitOrderStatusUpdate({
        orderId: cancelReq.orderId,
        orderNumber: orderData?.orderNumber || '',
        displayOrderNumber: orderData?.displayOrderNumber || undefined,
        sellerOrderId: targetSellerOrderId,
        customerUserId: orderData?.userId,
        sellerUserIds: [seller.userId],
        status: parentStatus,
        changedByRole: 'SELLER',
        extra: { previousStatus: OrderStatus.CANCELLATION_REQUESTED },
      });

      if (orderData?.userId) {
        await prisma.notification.create({
          data: {
            userId: orderData.userId,
            recipientType: 'CUSTOMER',
            category: 'ORDER',
            priority: 'HIGH',
            type: NotificationType.ORDER_STATUS,
            titleAr: 'تم رفض طلب إلغاء الطلب ⚠️',
            titleEn: 'Cancellation Request Rejected ⚠️',
            bodyAr: `رفض المتجر طلب إلغاء طلبك #${orderData.displayOrderNumber || orderData.orderNumber}${note ? `: ${note}` : ''}. جارٍ استئناف تجهيز وشحن الطلب.`,
            bodyEn: `The seller rejected your cancellation request for order #${orderData.displayOrderNumber || orderData.orderNumber}${note ? `: ${note}` : ''}. Order fulfillment resumed.`,
            deepLink: `souqnaa://orders/${cancelReq.orderId}`,
            data: JSON.stringify({
              orderId: cancelReq.orderId,
              orderNumber: orderData.orderNumber,
              action: 'CANCELLATION_REJECTED',
              sellerOrderId: targetSellerOrderId,
              note: note || null,
            }),
            status: 'SENT',
          },
        }).catch(() => {});

        notificationDispatcher.dispatch(
          NotificationEventFactory.orderEvent({
            eventType: 'ORDER_PROCESSING',
            recipientId: orderData.userId,
            orderId: cancelReq.orderId,
            orderNumber: orderData.orderNumber,
          })
        ).catch(() => {});
      }
    } catch (_) {}

    ResponseUtil.success(res, null, 'تم رفض طلب الإلغاء واستئناف تجهيز الطلب');
  } catch (error) {
    next(error);
  }
});

// GET /me/returns — List return requests for this seller
router.get('/me/returns', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);

    const returns = await prisma.returnRequest.findMany({
      where: {
        OR: [
          { sellerOrder: { sellerId: seller.id } },
          { order: { sellerOrders: { some: { sellerId: seller.id } } } },
        ],
      },
      include: {
        order: { select: { orderNumber: true, total: true, user: { select: { firstName: true, lastName: true, phone: true } } } },
        sellerOrder: { select: { id: true, subtotal: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    ResponseUtil.success(res, returns);
  } catch (error) {
    next(error);
  }
});

// POST /me/returns/:id/approve
router.post('/me/returns/:id/approve', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);

    let returnReq = await prisma.returnRequest.findFirst({
      where: {
        OR: [{ id }, { sellerOrderId: id }, { orderId: id }],
        sellerOrder: { sellerId: seller.id },
      },
      include: { sellerOrder: true, order: { include: { sellerOrders: true } } },
    });

    if (!returnReq && id) {
      returnReq = await prisma.returnRequest.findFirst({
        where: {
          OR: [{ id }, { sellerOrderId: id }, { orderId: id }],
          order: { sellerOrders: { some: { sellerId: seller.id } } },
        },
        include: { sellerOrder: true, order: { include: { sellerOrders: true } } },
      });
    }

    if (returnReq) {
      await prisma.returnRequest.update({
        where: { id: returnReq.id },
        data: {
          status: ReturnRequestStatus.APPROVED,
          resolvedBy: req.user!.userId,
          resolvedAt: new Date(),
        },
      });
    }

    const sellerOrderId =
      returnReq?.sellerOrderId ||
      returnReq?.order?.sellerOrders?.find((s) => s.sellerId === seller.id)?.id ||
      id;

    // Check for associated RefundRequest first to execute full wallet credit
    const parentOrderId = returnReq?.orderId || returnReq?.sellerOrder?.orderId;
    let activeRefund: any = null;
    try {
      activeRefund = await prisma.refundRequest.findFirst({
        where: {
          OR: [
            { sellerOrderId },
            ...(parentOrderId ? [{ orderId: parentOrderId }] : []),
          ],
          status: { in: [RefundStatus.UNDER_SELLER_REVIEW, RefundStatus.REQUESTED, RefundStatus.SELLER_REVIEW, RefundStatus.SUBMITTED] },
        },
      });

      if (activeRefund) {
        await RefundService.sellerAccept(
          activeRefund.id,
          req.user!.userId,
          returnReq?.reason || 'موافقة المتجر على طلب الإرجاع'
        );
      } else {
        await OrderStateMachine.transitionSellerOrder({
          sellerOrderId,
          targetStatus: SellerOrderStatus.REFUNDED,
          changedBy: req.user!.userId,
          changedByRole: 'SELLER',
          reason: returnReq?.reason || 'موافقة المتجر على طلب الإرجاع',
          note: 'تمت الموافقة على طلب الإرجاع وإرجاع كامل المبلغ لمحفظة العميل',
        });
      }
    } catch (refErr) {
      console.error('[SellerReturnAccept] Error processing refund request:', refErr);
      await OrderStateMachine.transitionSellerOrder({
        sellerOrderId,
        targetStatus: SellerOrderStatus.REFUNDED,
        changedBy: req.user!.userId,
        changedByRole: 'SELLER',
        reason: returnReq?.reason || 'موافقة المتجر على طلب الإرجاع',
        note: 'تمت الموافقة على طلب الإرجاع وإرجاع كامل المبلغ لمحفظة العميل',
      });
    }

    const updated = await prisma.sellerOrder.findUnique({
      where: { id: sellerOrderId },
      include: {
        order: {
          include: {
            user: { select: { id: true, firstName: true, lastName: true, phone: true, email: true } },
            payment: true,
          },
        },
        items: true,
      },
    });

    try {
      const finalOrderId = updated?.orderId || parentOrderId;
      const socketSvc = SocketService.get();
      const eventPayload = {
        sellerOrderId,
        orderId: finalOrderId,
      };
      if (updated?.order?.userId) {
        socketSvc?.emitToUser(updated.order.userId, 'order:return_approved', eventPayload);
        socketSvc?.emitToUser(updated.order.userId, 'order:status', { orderId: finalOrderId, status: 'REFUNDED' });
        socketSvc?.emitToUser(updated.order.userId, 'order:refund_updated', { orderId: finalOrderId, status: 'REFUNDED' });
        socketSvc?.emitToUser(updated.order.userId, 'REFUND_COMPLETED', { orderId: finalOrderId });
        socketSvc?.emitToUser(updated.order.userId, 'refund:completed', { orderId: finalOrderId });
        socketSvc?.emitToUser(updated.order.userId, 'wallet:updated', { orderId: finalOrderId });
      }
      socketSvc?.emitToUser(req.user!.userId, 'order:return_approved', eventPayload);
      socketSvc?.emitToUser(req.user!.userId, 'order:status', {
        orderId: finalOrderId,
        status: 'REFUNDED',
      });
      socketSvc?.emitToUser(req.user!.userId, 'REFUND_COMPLETED', { orderId: finalOrderId });
    } catch (_) {}

    ResponseUtil.success(res, updated, 'تمت الموافقة على طلب الإرجاع واسترداد كامل المبلغ لمحفظة العميل بنجاح');
  } catch (error) {
    next(error);
  }
});

// POST /me/returns/:id/reject or /me/orders/:id/reject-return
router.post(['/me/returns/:id/reject', '/me/orders/:id/reject-return'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const { note } = req.body;

    let returnReq = await prisma.returnRequest.findFirst({
      where: {
        OR: [{ id }, { sellerOrderId: id }, { orderId: id }],
        sellerOrder: { sellerId: seller.id },
      },
      include: { sellerOrder: true },
    });

    if (returnReq) {
      await prisma.returnRequest.update({
        where: { id: returnReq.id },
        data: {
          status: ReturnRequestStatus.REJECTED,
          resolvedBy: req.user!.userId,
          resolvedAt: new Date(),
        },
      });
    }

    const sellerOrderId = returnReq?.sellerOrderId || id;
    await OrderStateMachine.transitionSellerOrder({
      sellerOrderId,
      targetStatus: SellerOrderStatus.DELIVERED,
      changedBy: req.user!.userId,
      changedByRole: 'SELLER',
      reason: note || 'تم رفض طلب الإرجاع من قبل التاجر',
      note: note || 'تم رفض طلب الإرجاع من قبل التاجر',
    });

    const targetOrderId = returnReq?.orderId || (await prisma.sellerOrder.findUnique({ where: { id: sellerOrderId }, select: { orderId: true } }))?.orderId;
    if (targetOrderId) {

      // Also update any related RefundRequest to REJECTED so customer can dispute
      await prisma.refundRequest.updateMany({
        where: {
          OR: [
            { orderId: targetOrderId },
            { sellerOrderId: sellerOrderId },
          ],
          status: { in: [RefundStatus.REQUESTED, RefundStatus.SELLER_REVIEW] },
        },
        data: {
          status: RefundStatus.REJECTED,
          sellerResponse: note || 'تم رفض طلب الإرجاع من قبل المتجر',
          sellerRejectionReason: note || 'تم رفض طلب الإرجاع من قبل المتجر',
        },
      });
    }

    try {
      const eventOrderId = targetOrderId || returnReq?.orderId;
      if (eventOrderId) {
        const orderData = await prisma.order.findUnique({
          where: { id: eventOrderId },
          select: { orderNumber: true, displayOrderNumber: true, userId: true },
        });
        const returnPayload = { sellerOrderId, orderId: eventOrderId, reason: note };
        if (orderData?.userId) SocketService.get()?.emitToUser(orderData.userId, 'order:return_rejected', returnPayload);
        SocketService.get()?.emitToUser(seller.userId, 'order:return_rejected', returnPayload);
        SocketService.get()?.emitOrderStatusUpdate({
          orderId: eventOrderId,
          orderNumber: orderData?.orderNumber || '',
          displayOrderNumber: orderData?.displayOrderNumber || undefined,
          sellerOrderId,
          customerUserId: orderData?.userId,
          sellerUserIds: [seller.userId],
          status: OrderStatus.DELIVERED,
          changedByRole: 'SELLER',
          extra: { previousStatus: OrderStatus.RETURN_REQUESTED },
        });

        if (orderData?.userId) {
          notificationDispatcher.dispatch(
            NotificationEventFactory.refundEvent({
              eventType: 'REFUND_REJECTED',
              recipientId: orderData.userId,
              refundId: returnReq?.id || sellerOrderId,
              refundNumber: `RET-${sellerOrderId.slice(0, 8)}`,
              orderId: eventOrderId,
              orderNumber: orderData.orderNumber,
              reason: note || undefined,
            })
          ).catch(() => {});
        }
      }
    } catch (_) {}

    ResponseUtil.success(res, null, 'تم رفض طلب الإرجاع والاحتفاظ بحالة الطلب كمكتمل');
  } catch (error) {
    next(error);
  }
});

// ── 7. Finance & Balance & Withdrawals ─────────────────────────────────────────
router.get('/me/balance', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const [standing, codSummary] = await Promise.all([
      SellerFinancialRiskService.getSellerFinancialStanding(seller.id),
      SellerCodSettlementService.getSellerCodSummary(seller.id),
    ]);

    // Calculate aggregated delivered payouts & commissions & taxes
    const stats = await prisma.sellerOrder.aggregate({
      where: { sellerId: seller.id, status: 'DELIVERED' },
      _sum: {
        sellerPayout: true,
        commissionAmount: true,
        taxAmount: true,
        subtotal: true,
        voucherDiscountAmount: true,
      },
    });

    const totalEarnings = stats._sum.sellerPayout ?? (standing.availableBalance + standing.withdrawnBalance);
    const totalCommissions = stats._sum.commissionAmount ?? 0;
    const totalTaxCollected = stats._sum.taxAmount ?? 0;

    ResponseUtil.success(res, {
      id: seller.balance?.id,
      sellerId: seller.id,
      availableBalance: standing.availableBalance,
      withdrawableBalance: standing.withdrawableBalance,
      withdrawableBalanceExact: standing.withdrawableBalanceExact,
      pendingBalance: Math.max(0, standing.pendingBalance),
      withdrawnBalance: standing.withdrawnBalance,
      outstandingCommission: standing.outstandingCommission,
      outstandingCod: standing.outstandingCod,
      outstandingRefundLiabilities: standing.outstandingRefundLiabilities,
      totalOutstandingLiabilities: standing.totalOutstandingLiabilities,
      netFinancialPosition: standing.netFinancialPosition,
      commissionSummary: standing.commissionSummary,
      codSummary: standing.codSummary,
      refundSummary: standing.refundSummary,
      financialWarnings: standing.financialWarnings || [],
      primaryRestrictionCategory: standing.primaryRestrictionCategory,
      primaryRestrictionReason: standing.primaryRestrictionReason,
      totalReservedBalance: standing.totalReservedBalance,
      unsecuredExposure: standing.unsecuredExposure,
      isFinanciallyRestricted: standing.isFinanciallyRestricted,
      financialRestrictionLevel: standing.financialRestrictionLevel,
      financialRestrictionReason: standing.financialRestrictionReason,
      financialRestrictedAt: standing.financialRestrictedAt,
      cashOnDeliveryEnabled: standing.cashOnDeliveryEnabled,
      newOrdersPaused: standing.newOrdersPaused,
      withdrawalsRestricted: standing.withdrawalsRestricted,
      riskTier: standing.riskTier,
      reservePercentage: standing.reservePercentage,
      reserveHoldingDays: standing.reserveHoldingDays,
      amountNeededToUnblock: standing.amountNeededToUnblock,
      thresholds: standing.thresholds,
      currency: standing.currency,
      totalEarnings,
      totalCommissions,
      totalTaxCollected,
      totalCodObligations: codSummary.totalObligationAmount,
      totalCodWalletDeductions: codSummary.totalWalletDeductions,
      totalCodVerifiedPayments: codSummary.totalVerifiedPayments,
      totalCodOutstanding: codSummary.totalOutstanding,
      codObligations: codSummary.obligations,
      reserveAllocations: standing.reserveAllocations,
      debtRecoveryAllocations: standing.debtRecoveryAllocations,
      activeRestrictions: standing.activeRestrictions,
      updatedAt: seller.balance?.updatedAt || new Date(),
    });
  } catch (error) {
    next(error);
  }
});

// ── GET /me/financial-standing ─────────────────────────────────────────────────
router.get('/me/financial-standing', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const standing = await SellerFinancialRiskService.getSellerFinancialStanding(seller.id);
    ResponseUtil.success(res, standing);
  } catch (error) {
    next(error);
  }
});

// ── GET /me/finance/reserves ───────────────────────────────────────────────────
router.get('/me/finance/reserves', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const page = parseInt(req.query.page as string, 10) || 1;
    const limit = parseInt(req.query.limit as string, 10) || 20;

    const [total, reserves] = await Promise.all([
      prisma.sellerReserveAllocation.count({ where: { sellerId: seller.id } }),
      prisma.sellerReserveAllocation.findMany({
        where: { sellerId: seller.id },
        include: {
          settlement: { select: { settlementNumber: true, periodStart: true, periodEnd: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    ResponseUtil.success(res, {
      items: reserves,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (error) {
    next(error);
  }
});

// ── GET /me/finance/debt-recoveries ────────────────────────────────────────────
router.get('/me/finance/debt-recoveries', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const page = parseInt(req.query.page as string, 10) || 1;
    const limit = parseInt(req.query.limit as string, 10) || 20;

    const [total, recoveries] = await Promise.all([
      prisma.debtRecoveryAllocation.count({ where: { sellerId: seller.id } }),
      prisma.debtRecoveryAllocation.findMany({
        where: { sellerId: seller.id },
        include: {
          settlement: { select: { settlementNumber: true } },
          outstanding: { select: { sourceType: true, sourceReference: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    ResponseUtil.success(res, {
      items: recoveries,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (error) {
    next(error);
  }
});

// ── POST /me/account-closure-request ──────────────────────────────────────────
router.post('/me/account-closure-request', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const check = await SellerFinancialRiskService.checkAccountClosureEligibility(seller.id);

    if (!check.eligible) {
      throw new AppError(
        `لا يمكن تقديم طلب إغلاق الحساب حالياً نظراً لوجود التزامات مالية أو تشغيلية قائمة:\n${check.reasons.join('\n')}`,
        400
      );
    }

    // Record closure pending status
    await prisma.seller.update({
      where: { id: seller.id },
      data: {
        status: 'SUSPENDED',
        verificationNotes: `طلب إغلاق حساب مقدم من البائع بتاريخ ${new Date().toISOString()}`,
      },
    });

    ResponseUtil.success(res, {
      message: 'تم التحقق من خلو الالتزامات المالية وتقديم طلب الإغلاق بنجاح',
      check,
    });
  } catch (error) {
    next(error);
  }
});

// ── GET /me/outstandings ────────────────────────────────────────────────────────
router.get('/me/outstandings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const page = parseInt(req.query.page as string, 10) || 1;
    const limit = parseInt(req.query.limit as string, 10) || 20;
    const status = req.query.status as string | undefined;

    const where: any = { sellerId: seller.id };
    if (status && status !== 'ALL') {
      where.status = status;
    }

    const [total, outstandings] = await Promise.all([
      prisma.sellerOutstanding.count({ where }),
      prisma.sellerOutstanding.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    ResponseUtil.success(res, {
      outstandings,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    next(error);
  }
});

// ── POST /me/outstandings/pay ──────────────────────────────────────────────────
router.post('/me/outstandings/pay', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { amount, notes } = req.body;

    const result = await SellerFinancialRiskService.payOutstandingFromWalletBalance({
      sellerId: seller.id,
      amount: amount !== undefined && amount !== null ? Number(amount) : undefined,
      notes,
    });

    // Invalidate dashboard metrics cache so UI updates immediately
    AnalyticsCacheService.invalidate(`seller_dashboard_metrics_${seller.id}`);

    ResponseUtil.success(res, {
      ...result,
      message: result.isAutoUnblocked
        ? 'تم سداد المديونية بنجاح ورفع التقييد المالي عن حسابك تلقائياً ✓'
        : 'تم سداد المبلغ بنجاح وتحديث رصيد المديونية المتبقي',
    });
  } catch (error) {
    next(error);
  }
});

// ── GET /me/cod-settings ───────────────────────────────────────────────────────
router.get('/me/cod-settings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const standing = await SellerFinancialRiskService.getSellerFinancialStanding(seller.id);
    ResponseUtil.success(res, {
      cashOnDeliveryEnabled: seller.cashOnDeliveryEnabled,
      isFinanciallyRestricted: standing.isFinanciallyRestricted,
      financialRestrictionLevel: standing.financialRestrictionLevel,
      financialRestrictionReason: seller.financialRestrictionReason,
      outstandingCommission: standing.outstandingCommission,
      amountNeededToUnblock: standing.amountNeededToUnblock,
      canEnableCod: !standing.isFinanciallyRestricted,
    });
  } catch (error) {
    next(error);
  }
});

// ── PATCH /me/cod-settings ─────────────────────────────────────────────────────
router.patch('/me/cod-settings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { enabled } = req.body;

    if (typeof enabled !== 'boolean') {
      throw new AppError('يرجى تحديد حالة التفعيل كقيمة منطقية (true/false)', 400);
    }

    if (enabled && seller.isFinanciallyRestricted) {
      throw new AppError(
        'لا يمكن تفعيل الدفع عند الاستلام لوجود تقييد مالي معلق على الحساب بسبب تجاوز حد المديونية. يرجى سداد المديونية أولاً.',
        400,
        'FINANCIAL_RESTRICTION'
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      const s = await tx.seller.update({
        where: { id: seller.id },
        data: { cashOnDeliveryEnabled: enabled },
      });

      // Synchronize all stores under this seller
      await tx.store.updateMany({
        where: { sellerId: seller.id },
        data: { cashOnDeliveryEnabled: enabled },
      });

      return s;
    });

    SocketService.get()?.emitToUser(seller.userId, 'seller:cod_updated', {
      cashOnDeliveryEnabled: enabled,
    });

    ResponseUtil.success(
      res,
      { cashOnDeliveryEnabled: updated.cashOnDeliveryEnabled },
      enabled ? 'تم تفعيل الدفع عند الاستلام بنجاح' : 'تم تعطيل الدفع عند الاستلام بنجاح'
    );
  } catch (error) {
    next(error);
  }
});


// ── GET /me/finance/statement ──────────────────────────────────────────────────
// Tax-aware seller statement strictly separating gross sales, tax collected, and net payout
router.get('/me/finance/statement', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { fromDate, toDate } = req.query;

    const where: any = { sellerId: seller.id };
    if (fromDate || toDate) {
      where.createdAt = {};
      if (fromDate) where.createdAt.gte = new Date(String(fromDate));
      if (toDate) where.createdAt.lte = new Date(String(toDate));
    }

    const [orderStats, refundStats] = await Promise.all([
      prisma.sellerOrder.aggregate({
        where,
        _sum: {
          subtotal: true,
          voucherDiscountAmount: true,
          taxAmount: true,
          deliveryFee: true,
          commissionAmount: true,
          sellerPayout: true,
        },
        _count: true,
      }),
      prisma.refundRequest.aggregate({
        where: { sellerId: seller.id, status: 'REFUND_COMPLETED' },
        _sum: { approvedAmount: true },
      }),
    ]);

    const grossSales = TaxMath.toDecimal(orderStats._sum.subtotal);
    const discounts = TaxMath.toDecimal(orderStats._sum.voucherDiscountAmount);
    const taxCollected = TaxMath.toDecimal(orderStats._sum.taxAmount);
    const shipping = TaxMath.toDecimal(orderStats._sum.deliveryFee);
    const commission = TaxMath.toDecimal(orderStats._sum.commissionAmount);
    const sellerGrossPayout = TaxMath.toDecimal(orderStats._sum.sellerPayout);
    const refunds = TaxMath.toDecimal(refundStats._sum.approvedAmount);
    const netSellerAmount = TaxMath.nonNegativeExact(TaxMath.subtractExact(sellerGrossPayout, refunds));

    return ResponseUtil.success(res, {
      currency: 'YER',
      period: { fromDate: fromDate || null, toDate: toDate || null },
      statement: {
        orderCount: orderStats._count,
        grossSales: TaxMath.toNumber(grossSales),
        discounts: TaxMath.toNumber(discounts),
        taxableBase: TaxMath.nonNegative(TaxMath.subtractExact(grossSales, discounts)),
        taxCollected: TaxMath.toNumber(taxCollected), // Separated - NOT seller revenue!
        shipping: TaxMath.toNumber(shipping),
        platformCommission: TaxMath.toNumber(commission),
        refunds: TaxMath.toNumber(refunds),
        netSellerAmount: TaxMath.toNumber(netSellerAmount),
      },
    });
  } catch (error) {
    next(error);
  }
});

// ── GET /me/wallets ─────────────────────────────────────────────────────────────
router.get('/me/wallets', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const wallets = await prisma.sellerSavedWallet.findMany({
      where: { sellerId: seller.id },
      orderBy: { createdAt: 'desc' },
    });
    ResponseUtil.success(res, wallets);
  } catch (error) {
    next(error);
  }
});

// ── POST /me/wallets ────────────────────────────────────────────────────────────
router.post('/me/wallets', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { provider, walletNumber, holderName } = req.body;

    if (!provider || !walletNumber) {
      throw new AppError('مزود الخدمة/المحفظة ورقم الحساب مطلوبان', 400);
    }

    let masked = walletNumber.trim();
    let normalized = walletNumber.trim();

    if (provider.toUpperCase() === 'BANK_TRANSFER') {
      if (normalized.length < 8) {
        throw new AppError('رقم الحساب البنكي أو الآيبان غير صحيح', 400);
      }
      masked = normalized.length > 8 ? normalized.slice(0, 4) + '****' + normalized.slice(-4) : normalized;
    } else {
      const adapter = WalletProviderRegistry.getAdapter(provider);
      const validation = adapter.validateWalletNumber(walletNumber);
      if (!validation.isValid) {
        throw new AppError(validation.error || 'رقم المحفظة غير صالح', 400);
      }
      normalized = validation.normalized || walletNumber.trim();
      masked = adapter.maskWalletNumber(normalized);
    }

    const saved = await prisma.sellerSavedWallet.create({
      data: {
        sellerId: seller.id,
        provider: provider.toUpperCase(),
        walletNumberMasked: masked,
        walletNumberFull: normalized,
        holderName: holderName ? holderName.trim() : null,
        isVerified: false,
      },
    });

    ResponseUtil.created(res, saved, 'تم ربط بيانات المحفظة بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── PUT /me/wallets/:id ─────────────────────────────────────────────────────────
router.put('/me/wallets/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const { provider, walletNumber, holderName } = req.body;

    const existing = await prisma.sellerSavedWallet.findFirst({
      where: { id, sellerId: seller.id },
    });
    if (!existing) {
      throw new AppError('المحفظة غير موجودة أو ليس لديك صلاحية تعديلها', 404);
    }

    const targetProvider = (provider || existing.provider).toUpperCase();
    let walletNumberFull = existing.walletNumberFull;
    let walletNumberMasked = existing.walletNumberMasked;

    if (walletNumber && walletNumber.trim() !== '') {
      if (targetProvider === 'BANK_TRANSFER') {
        const trimmed = walletNumber.trim();
        walletNumberFull = trimmed;
        walletNumberMasked = trimmed.length > 8
          ? trimmed.slice(0, 4) + '****' + trimmed.slice(-4)
          : trimmed;
      } else {
        const adapter = WalletProviderRegistry.getAdapter(targetProvider);
        const validation = adapter.validateWalletNumber(walletNumber);
        if (!validation.isValid) {
          throw new AppError(validation.error || 'رقم المحفظة غير صالح', 400);
        }
        walletNumberFull = validation.normalized || walletNumber.trim();
        walletNumberMasked = adapter.maskWalletNumber(walletNumberFull || '');
      }
    }

    const updated = await prisma.sellerSavedWallet.update({
      where: { id },
      data: {
        provider: targetProvider,
        walletNumberFull,
        walletNumberMasked,
        holderName: holderName !== undefined ? (holderName ? holderName.trim() : null) : existing.holderName,
      },
    });

    ResponseUtil.success(res, updated, 'تم تحديث بيانات المحفظة بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── DELETE /me/wallets/:id ──────────────────────────────────────────────────────
router.delete('/me/wallets/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);

    const existing = await prisma.sellerSavedWallet.findFirst({
      where: { id, sellerId: seller.id },
    });
    if (!existing) {
      throw new AppError('المحفظة غير موجودة أو تم حذفها مسبقاً', 404);
    }

    await prisma.sellerSavedWallet.delete({
      where: { id },
    });

    ResponseUtil.success(res, null, 'تم حذف المحفظة بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── GET /me/wallet-providers ────────────────────────────────────────────────────
router.get('/me/wallet-providers', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const providers = WalletProviderRegistry.listSupportedProviders();
    const allProviders = [
      ...providers,
      {
        code: 'BANK_TRANSFER',
        nameAr: 'تحويل بنكي مباشر (IBAN / حساب)',
        nameEn: 'Bank Account / IBAN Transfer',
        merchantWalletNumber: '',
        merchantAccountName: '',
        capabilities: {
          supportsPayment: false,
          supportsVerification: false,
          supportsRefund: false,
          supportsWebhook: false,
          supportsPayout: true,
          supportsWalletTransfer: true,
          supportsManualDeposit: false,
        },
      },
    ];
    ResponseUtil.success(res, allProviders);
  } catch (error) {
    next(error);
  }
});

// ── GET /me/withdrawals ─────────────────────────────────────────────────────────
router.get('/me/withdrawals', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);

    const withdrawals = await prisma.withdrawal.findMany({
      where: { sellerId: seller.id },
      include: { savedWallet: true },
      orderBy: { createdAt: 'desc' },
    });

    const mapped = withdrawals.map((w) => ({
      ...w,
      status: (w.status as string).toLowerCase(),
      rawStatus: w.status,
      walletProvider: w.walletProvider || w.savedWallet?.provider || (w.bankName ? 'BANK_TRANSFER' : 'KURAIMI'),
      walletNumberMasked: w.walletNumberMasked || w.savedWallet?.walletNumberMasked || (w.iban ? (w.iban.length > 8 ? w.iban.slice(0, 4) + '****' + w.iban.slice(-4) : w.iban) : ''),
      holderName: w.holderName || w.accountName || w.savedWallet?.holderName || '',
      bankDetails: {
        bankName: w.bankName || '',
        iban: w.iban || '',
        accountName: w.accountName || '',
      },
      proofImageUrl: w.proofImageUrl || null,
      externalRef: w.externalRef || null,
      adminNote: w.adminNote || null,
      rejectionReason: w.rejectionReason || w.adminNote || null,
    }));

    ResponseUtil.success(res, mapped);
  } catch (error) {
    next(error);
  }
});

// ── POST /me/withdrawals ────────────────────────────────────────────────────────
router.post('/me/withdrawals', requireEmergencyModule('WITHDRAWALS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { amount, savedWalletId, walletProvider, walletNumber, holderName, bankName, iban, accountName } = req.body;
    const minWithdrawal = 1000; // 1,000 YER minimum
    const withdrawAmount = parseYERAmountDecimal(amount, 'مبلغ السحب', {
      minMinorUnits: BigInt(minWithdrawal) * 100n,
    });

    if (!seller.balance) {
      throw new AppError('محفظة البائع غير موجودة', 400);
    }

    const currency = (seller.balance?.currency && seller.balance?.currency !== 'SAR') ? seller.balance?.currency : 'YER';

    const withdrawalResult = await prisma.$transaction(async (tx) => {
      // Transaction-scoped PostgreSQL advisory lock serializes concurrent withdrawal requests
      // per seller without depending on Redis. Automatically released on commit/rollback.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('seller:withdrawal:' || ${seller.id}))`;

      const standing = await SellerFinancialRiskService.getSellerFinancialStanding(seller.id, tx);
      if (standing.withdrawalsRestricted || standing.isFinanciallyRestricted) {
        throw new AppError(
          `سحب الأرباح مقيد حالياً بسبب التزامات مالية معلقة (${standing.financialRestrictionReason || 'تقييد مالي نشط'}). يرجى تسوية المديونية أولاً`,
          403
        );
      }

      if (withdrawAmount.gt(new Prisma.Decimal(standing.withdrawableBalanceExact))) {
        throw new AppError(
          `المبلغ المطلوب (${withdrawAmount.toFixed(2)} ${standing.currency}) يتجاوز الرصيد القابل للسحب (${standing.withdrawableBalanceExact} ${standing.currency}). يرجى ملاحظة أن هناك (${standing.totalReservedBalance} ${standing.currency}) محجوزة كاحتياطي مالي نظامي`,
          400
        );
      }

      let finalProvider = walletProvider;
      let finalMasked = walletNumber;
      let finalFull = walletNumber;
      let finalHolderName = holderName;
      let finalBankName = bankName;
      let finalIban = iban;
      let finalAccountName = accountName;

      if (savedWalletId) {
        const savedWallet = await tx.sellerSavedWallet.findFirst({
          where: { id: savedWalletId, sellerId: seller.id },
        });
        if (!savedWallet) {
          throw new AppError('المحفظة المحددة غير موجودة', 404);
        }
        finalProvider = savedWallet.provider;
        finalMasked = savedWallet.walletNumberMasked;
        finalFull = savedWallet.walletNumberFull;
        finalHolderName = savedWallet.holderName;
        if (finalProvider === 'BANK_TRANSFER') {
          finalBankName = 'تحويل بنكي';
          finalIban = savedWallet.walletNumberFull || savedWallet.walletNumberMasked;
          finalAccountName = savedWallet.holderName;
        }
      } else if (finalProvider && finalProvider !== 'BANK_TRANSFER' && finalFull) {
        const adapter = WalletProviderRegistry.getAdapter(finalProvider);
        const validation = adapter.validateWalletNumber(finalFull);
        if (!validation.isValid) {
          throw new AppError(validation.error || 'رقم المحفظة غير صالح', 400);
        }
        finalFull = validation.normalized || finalFull.trim();
        finalMasked = adapter.maskWalletNumber(finalFull);
      }

      // Atomic conditional update ensuring non-negative balance invariant without polluting order settlement pendingBalance
      const updatedBalanceRows: any = await tx.$queryRaw`
        UPDATE "SellerBalance"
        SET "availableBalance" = "availableBalance" - ${withdrawAmount},
            "updatedAt" = NOW()
        WHERE "id" = ${seller.balance!.id} AND "availableBalance" >= ${withdrawAmount}
        RETURNING "id", "availableBalance", "pendingBalance";
      `;

      if (!updatedBalanceRows || updatedBalanceRows.length === 0) {
        throw new AppError(
          'الرصيد المتاح غير كافٍ لإتمام عملية السحب بعد معالجة العمليات المتزامنة',
          400,
          'INSUFFICIENT_SELLER_BALANCE'
        );
      }

      const created = await tx.withdrawal.create({
        data: {
          sellerId: seller.id,
          amount: withdrawAmount,
          currency,
          savedWalletId: savedWalletId || null,
          walletProvider: finalProvider || null,
          walletNumberMasked: finalMasked || null,
          walletNumberFull: finalFull || null,
          holderName: finalHolderName || null,
          bankName: finalBankName || null,
          iban: finalIban || null,
          accountName: finalAccountName || null,
          status: 'PENDING',
        },
      });

      await tx.sellerTransaction.create({
        data: {
          sellerBalanceId: seller.balance!.id,
          amount: withdrawAmount.neg(),
          type: 'WITHDRAWAL',
          referenceId: created.id,
          idempotencyKey: `withdrawal:request:${created.id}`,
          description: `طلب سحب أرباح إلى ${finalProvider || finalBankName || 'محفظة رقمية'} (${finalMasked || finalIban || ''})`,
        },
      });

      const notificationIds = await enqueueAdminWorkflowEventInTransaction(tx, {
        module: 'SELLER_WITHDRAWALS',
        eventType: 'REQUESTED',
        entityId: created.id,
        idempotencyKey: `seller-withdrawal-requested:${created.id}`,
        requiredPermission: 'finance:withdrawals',
        category: NotificationCategory.WALLET,
        titleAr: 'طلب سحب جديد من تاجر',
        titleEn: 'New seller withdrawal request',
        messageAr: 'يوجد طلب سحب أرباح جديد من تاجر بانتظار المراجعة.',
        messageEn: 'A seller withdrawal request is waiting for review.',
        deepLink: `/admin/finance?tab=withdrawals&recordId=${encodeURIComponent(created.id)}`,
        subjectId: seller.id,
        subjectType: 'SELLER',
        subjectName: seller.stores?.[0]?.name,
      });
      return { withdrawal: created, notificationIds };
    });
    const withdrawal = withdrawalResult.withdrawal;
    await deliverQueuedAdminWorkflowNotifications(withdrawalResult.notificationIds);

    SocketService.get()?.emitToUser(req.user!.userId, 'withdrawal:created', withdrawal);
    SocketService.get()?.emitToUser(req.user!.userId, 'seller:finance_updated', { withdrawalId: withdrawal.id });
    void SocketService.get()?.emitToAdminsWithPermission('finance:withdrawals', 'admin:withdrawal_created', {
      withdrawalId: withdrawal.id,
      sellerId: withdrawal.sellerId,
      status: withdrawal.status,
    });
    ResponseUtil.created(res, withdrawal, 'تم تقديم طلب السحب بنجاح وسيتم معالجته من قبل الإدارة');
  } catch (error) {
    next(error);
  }
});

// ── POST /me/deposits ───────────────────────────────────────────────────────────
router.post('/me/deposits', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { amount, walletProvider, transferReference, proofImageUrl, senderName, senderPhone } = req.body;

    const parsedAmount = parseYERAmount(amount, 'مبلغ الشحن');
    if (parsedAmount < 500) {
      throw new AppError('الحد الأدنى لطلب الشحن هو 500 ريال يمني', 400);
    }
    if (!walletProvider || typeof walletProvider !== 'string') {
      throw new AppError('يرجى تحديد مزود المحفظة أو البنك المحول منه', 400);
    }
    if (!transferReference || typeof transferReference !== 'string' || !transferReference.trim()) {
      throw new AppError('رقم الحوالة أو مرجع العملية مطلوب', 400);
    }
    if (!proofImageUrl || typeof proofImageUrl !== 'string' || !proofImageUrl.trim()) {
      throw new AppError('صورة سند التحويل أو إشعار الإيداع مطلوبة', 400);
    }

    const { deposit, notificationIds } = await prisma.$transaction(async (tx) => {
      const createdDeposit = await tx.walletDeposit.create({
        data: {
          userType: 'SELLER',
          userId: seller.userId,
          sellerId: seller.id,
          amount: parsedAmount,
          currency: 'YER',
          walletProvider: walletProvider.trim().toUpperCase(),
          transferReference: transferReference.trim(),
          proofImageUrl: proofImageUrl.trim(),
          senderName: senderName ? String(senderName).trim() : null,
          senderPhone: senderPhone ? String(senderPhone).trim() : null,
          status: 'PENDING',
        },
      });
      const queuedIds = await enqueueAdminWorkflowEventInTransaction(tx, {
        module: 'SELLER_DEPOSITS',
        eventType: 'REQUESTED',
        entityId: createdDeposit.id,
        idempotencyKey: `seller-deposit-requested:${createdDeposit.id}`,
        requiredPermission: 'finance:payments',
        category: NotificationCategory.PAYMENT,
        titleAr: 'طلب إيداع جديد من تاجر',
        titleEn: 'New seller deposit request',
        messageAr: 'يوجد طلب إيداع جديد من تاجر بانتظار المراجعة.',
        messageEn: 'A seller deposit request is waiting for review.',
        deepLink: `/admin/finance?tab=deposits&recordId=${encodeURIComponent(createdDeposit.id)}`,
        subjectId: seller.id,
        subjectType: 'SELLER',
        subjectName: seller.stores?.[0]?.name,
      });
      return { deposit: createdDeposit, notificationIds: queuedIds };
    });
    await deliverQueuedAdminWorkflowNotifications(notificationIds);

    // Real-time broadcast
    SocketService.get()?.emitToUser(seller.userId, 'seller:deposit_created', deposit);
    void SocketService.get()?.emitToAdminsWithPermission('finance:payments', 'admin:deposit_created', {
      depositId: deposit.id,
      amount: deposit.amount,
      userType: deposit.userType,
    });

    ResponseUtil.created(res, deposit, 'تم إرسال طلب شحن رصيد المتجر بنجاح وهو الآن قيد مراجعة الإدارة');
  } catch (error) {
    next(error);
  }
});

// ── GET /me/deposits ────────────────────────────────────────────────────────────
router.get('/me/deposits', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const deposits = await prisma.walletDeposit.findMany({
      where: { sellerId: seller.id, userType: 'SELLER' },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    ResponseUtil.success(res, deposits);
  } catch (error) {
    next(error);
  }
});

// ── GET /me/platform-deposit-accounts ─────────────────────────────────────────
// Returns active platform wallet accounts for sellers to deposit store balance
router.get('/me/platform-deposit-accounts', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const accounts = await remoteConfigService.getPlatformWalletAccounts('SELLER_DEPOSIT');
    ResponseUtil.success(res, accounts, 'تم استرجاع حسابات منصة سوقناا لإيداع رصيد المتجر بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── GET /me/cod-obligations ─────────────────────────────────────────────────────
router.get('/me/cod-obligations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const summary = await SellerCodSettlementService.getSellerCodSummary(seller.id);
    ResponseUtil.success(res, summary, 'تم استرجاع سجل التزامات الدفع عند الاستلام بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── GET /me/cod-obligations/:id ─────────────────────────────────────────────────
router.get('/me/cod-obligations/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const obligation = await prisma.codFinancialObligation.findFirst({
      where: { id, sellerId: seller.id },
      include: { deposit: true, outstanding: true },
    });
    if (!obligation) {
      throw new AppError('التزام الدفع عند الاستلام غير موجود', 404);
    }
    ResponseUtil.success(res, obligation);
  } catch (error) {
    next(error);
  }
});

// ── POST /me/cod-obligations/:id/pay ────────────────────────────────────────────
router.post('/me/cod-obligations/:id/pay', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const { amount, walletProvider, transferReference, proofImageUrl, senderName, senderPhone } = req.body;

    const result = await SellerCodSettlementService.submitPaymentProof({
      obligationId: id,
      sellerUserId: seller.userId,
      amount: parseYERAmount(amount, 'مبلغ سداد التزام COD'),
      walletProvider: String(walletProvider),
      transferReference: String(transferReference),
      proofImageUrl: String(proofImageUrl),
      senderName,
      senderPhone,
    });

    ResponseUtil.created(res, result, 'تم تقديم إشعار سداد التزام COD بنجاح وهو الآن قيد المراجعة الإدارية');
  } catch (error) {
    next(error);
  }
});

// ── GET /me/transactions ────────────────────────────────────────────────────────
router.get('/me/transactions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const page = parseInt(req.query.page as string, 10) || 1;
    const limit = parseInt(req.query.limit as string, 10) || 20;
    const type = req.query.type as string | undefined;

    const where: any = {
      sellerBalanceId: seller.balance!.id,
    };

    if (type && type !== 'ALL') {
      where.type = type as TransactionType;
    }

    const [total, transactions] = await Promise.all([
      prisma.sellerTransaction.count({ where }),
      prisma.sellerTransaction.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const mapped = transactions.map((t) => ({
      id: t.id,
      amount: t.amount,
      type: t.type,
      description: t.description,
      referenceId: t.referenceId,
      createdAt: t.createdAt,
      isCredit: TaxMath.toDecimal(t.amount).gt(0),
      currency: (seller.balance?.currency && seller.balance.currency !== 'SAR') ? seller.balance.currency : 'YER',
    }));

    ResponseUtil.success(res, {
      transactions: mapped,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    next(error);
  }
});

// ── GET /me/transactions/:id ────────────────────────────────────────────────────
router.get('/me/transactions/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);

    const tx = await prisma.sellerTransaction.findFirst({
      where: {
        id,
        sellerBalanceId: seller.balance!.id,
      },
    });

    if (!tx) {
      throw new AppError('الحركة المالية غير موجودة أو غير مصرح بالوصول إليها', 404);
    }

    let orderInfo: any = null;
    let withdrawalInfo: any = null;
    let refundInfo: any = null;

    if (tx.referenceId) {
      const order = await prisma.order.findUnique({
        where: { id: tx.referenceId },
        select: {
          id: true,
          orderNumber: true,
          status: true,
          total: true,
          payment: { select: { method: true } },
        },
      });
      if (order) {
        orderInfo = {
          id: order.id,
          orderNumber: order.orderNumber,
          status: order.status,
          paymentMethod: order.payment?.method ?? null,
          totalAmount: order.total,
        };
      } else {
        const sellerOrder = await prisma.sellerOrder.findUnique({
          where: { id: tx.referenceId },
          include: {
            order: {
              select: {
                id: true,
                orderNumber: true,
                status: true,
                payment: { select: { method: true } },
              },
            },
          },
        });
        if (sellerOrder) {
          orderInfo = {
            id: sellerOrder.orderId,
            orderNumber: sellerOrder.order?.orderNumber ?? null,
            status: sellerOrder.status,
            paymentMethod: sellerOrder.order?.payment?.method ?? null,
            subtotal: sellerOrder.subtotal,
            commissionAmount: sellerOrder.commissionAmount,
          };
        } else {
          const withdrawal = await prisma.withdrawal.findUnique({
            where: { id: tx.referenceId },
            select: {
              id: true,
              amount: true,
              currency: true,
              status: true,
              walletProvider: true,
              walletNumberMasked: true,
              holderName: true,
              bankName: true,
              externalRef: true,
              adminNote: true,
              rejectionReason: true,
              createdAt: true,
              completedAt: true,
            },
          });
          if (withdrawal) {
            withdrawalInfo = withdrawal;
          } else {
            const refund = await prisma.refundRequest.findUnique({
              where: { id: tx.referenceId },
              select: {
                id: true,
                refundNumber: true,
                status: true,
                reason: true,
                order: { select: { id: true, orderNumber: true } },
              },
            });
            if (refund) {
              refundInfo = refund;
            }
          }
        }
      }
    }

    const detail = {
      id: tx.id,
      amount: tx.amount,
      type: tx.type,
      description: tx.description,
      referenceId: tx.referenceId,
      isCredit: TaxMath.toDecimal(tx.amount).gt(0),
      currency: (seller.balance?.currency && seller.balance.currency !== 'SAR') ? seller.balance.currency : 'YER',
      currentBalance: seller.balance?.availableBalance ?? null,
      pendingBalance: seller.balance?.pendingBalance ?? null,
      createdAt: tx.createdAt,
      order: orderInfo,
      withdrawal: withdrawalInfo,
      refund: refundInfo,
    };

    ResponseUtil.success(res, detail);
  } catch (error) {
    next(error);
  }
});

// ── 8. Customers Directory ─────────────────────────────────────────────────────
router.get('/me/customers', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);

    const orders = await prisma.sellerOrder.findMany({
      where: { sellerId: seller.id },
      include: {
        order: {
          select: {
            user: { select: { id: true, firstName: true, lastName: true, phone: true, email: true } },
            createdAt: true,
          },
        },
      },
    });

    const customerMap = new Map<string, any>();
    for (const so of orders) {
      const u = so.order.user;
      if (!customerMap.has(u.id)) {
        customerMap.set(u.id, {
          id: u.id,
          name: `${u.firstName} ${u.lastName}`,
          phone: u.phone,
          ordersCount: 1,
          totalSpent: TaxMath.toDecimal(so.sellerPayout),
          lastOrderAt: so.order.createdAt,
        });
      } else {
        const c = customerMap.get(u.id);
        c.ordersCount += 1;
        c.totalSpent = TaxMath.addExact(c.totalSpent, so.sellerPayout);
      }
    }

    ResponseUtil.success(
      res,
      Array.from(customerMap.values()).map((c) => ({
        ...c,
        totalSpent: TaxMath.toNumber(c.totalSpent),
      }))
    );
  } catch (error) {
    next(error);
  }
});

// ── 9. Reviews & Moderation ─────────────────────────────────────────────────
// Old /me/reviews and /me/reviews/:id/reply routes are now replaced by
// the full implementation using ProductReview appended at the bottom of this file.
// They delegate to reviews.service.ts (createSellerResponse etc.)




// ── 11. Coupons ─────────────────────────────────────────────────────────────────
router.get('/me/coupons', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);

    const coupons = await prisma.coupon.findMany({
      where: { storeId: { in: storeIds } } as any,
      orderBy: { createdAt: 'desc' },
    });
    ResponseUtil.success(res, coupons);
  } catch (error) {
    next(error);
  }
});

router.post('/me/coupons', requireEmergencyModule('SELLER_OPERATIONS'), requireEmergencyModule('PROMOTIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('يجب إنشاء متجر أولاً', 400);

    const { code, discountType, discountValue, minOrderValue, maxDiscount, usageLimit, validFrom, validUntil } = req.body;

    const coupon = await prisma.coupon.create({
      data: {
        code: (code as string).toUpperCase(),
        discountType: discountType || 'PERCENTAGE',
        discountValue: TaxMath.toDecimal(discountValue),
        minOrderValue: minOrderValue ? TaxMath.toDecimal(parseYERAmount(minOrderValue, 'minOrderValue')) : null,
        maxDiscount: maxDiscount ? TaxMath.toDecimal(parseYERAmount(maxDiscount, 'maxDiscount')) : null,
        usageLimit: usageLimit ? parseInt(usageLimit) : null,
        validFrom: new Date(validFrom),
        validUntil: new Date(validUntil),
        isActive: true,
        storeId: store.id,
      } as any,
    });

    ResponseUtil.created(res, coupon, 'تم إنشاء الكوبون بنجاح');
  } catch (error) {
    next(error);
  }
});

router.patch('/me/coupons/:id', requireEmergencyModule('SELLER_OPERATIONS'), requireEmergencyModule('PROMOTIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);
    const id = String(req.params.id);

    const coupon = await prisma.coupon.findFirst({ where: { id, storeId: { in: storeIds } } as any });
    if (!coupon) throw new AppError('الكوبون غير موجود', 404);

    const { discountValue, minOrderValue, maxDiscount, usageLimit, validFrom, validUntil, isActive } = req.body;

    const updated = await prisma.coupon.update({
      where: { id },
      data: {
        discountValue: discountValue !== undefined ? TaxMath.toDecimal(discountValue) : undefined,
        minOrderValue: minOrderValue !== undefined ? (minOrderValue ? TaxMath.toDecimal(parseYERAmount(minOrderValue, 'minOrderValue')) : null) : undefined,
        maxDiscount: maxDiscount !== undefined ? (maxDiscount ? TaxMath.toDecimal(parseYERAmount(maxDiscount, 'maxDiscount')) : null) : undefined,
        usageLimit: usageLimit !== undefined ? parseInt(usageLimit) : undefined,
        validFrom: validFrom ? new Date(validFrom) : undefined,
        validUntil: validUntil ? new Date(validUntil) : undefined,
        isActive: isActive !== undefined ? isActive : undefined,
      },
    });

    ResponseUtil.success(res, updated, 'تم تعديل الكوبون بنجاح');
  } catch (error) {
    next(error);
  }
});

router.delete('/me/coupons/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);
    const id = String(req.params.id);

    const coupon = await prisma.coupon.findFirst({ where: { id, storeId: { in: storeIds } } as any });
    if (!coupon) throw new AppError('الكوبون غير موجود', 404);

    await prisma.coupon.delete({ where: { id } });
    ResponseUtil.success(res, null, 'تم حذف الكوبون بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── 12. Analytics with date period ─────────────────────────────────────────────
router.get('/me/analytics', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);
    const period = (req.query.period as string) || '30d';

    let fromDate = new Date();
    if (period === '7d') fromDate.setDate(fromDate.getDate() - 7);
    else if (period === '30d') fromDate.setDate(fromDate.getDate() - 30);
    else if (period === 'today') fromDate.setHours(0, 0, 0, 0);
    else if (req.query.from) fromDate = new Date(req.query.from as string);

    const toDate = req.query.to ? new Date(req.query.to as string) : new Date();

    const [orders, topProducts, totalProductsCount] = await Promise.all([
      prisma.sellerOrder.findMany({
        where: { sellerId: seller.id, createdAt: { gte: fromDate, lte: toDate } },
        select: { createdAt: true, sellerPayout: true, subtotal: true, status: true, commissionAmount: true },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.orderItem.groupBy({
        by: ['productId'],
        where: { sellerOrder: { sellerId: seller.id, createdAt: { gte: fromDate, lte: toDate } } },
        _sum: { quantity: true, totalPrice: true },
        orderBy: { _sum: { totalPrice: 'desc' } },
        take: 10,
      }),
      prisma.product.count({ where: { storeId: { in: storeIds } } }),
    ]);

    const totalRevenue = TaxMath.sumExact(orders.map((o) => o.sellerPayout));
    const totalOrders = orders.length;
    const aov = totalOrders > 0 ? TaxMath.divide(totalRevenue, totalOrders) : 0;

    // Group by date for chart
    const dailyMap = new Map<string, { date: string; revenue: Prisma.Decimal; orders: number }>();
    for (const o of orders) {
      const dateKey = o.createdAt.toISOString().split('T')[0];
      const existing = dailyMap.get(dateKey) || { date: dateKey, revenue: new Prisma.Decimal(0), orders: 0 };
      existing.revenue = TaxMath.addExact(existing.revenue, o.sellerPayout);
      existing.orders += 1;
      dailyMap.set(dateKey, existing);
    }

    ResponseUtil.success(res, {
      summary: { totalRevenue: TaxMath.toNumber(totalRevenue), totalOrders, aov, totalProducts: totalProductsCount },
      chartData: Array.from(dailyMap.values()).map((d) => ({ ...d, revenue: TaxMath.toNumber(d.revenue) })),
      topProducts,
    });
  } catch (error) {
    next(error);
  }
});

// ── 13. Product Images ──────────────────────────────────────────────────────────
router.post('/me/products/:id/images', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const storeIds = seller.stores.map((s) => s.id);

    const product = await prisma.product.findFirst({ where: { id, storeId: { in: storeIds } } });
    if (!product) throw new AppError('المنتج غير موجود', 404);

    const { urls } = req.body; // Array of URLs from upload service
    if (!Array.isArray(urls) || urls.length === 0) throw new AppError('يجب إرسال روابط الصور', 400);

    const currentCount = await prisma.productImage.count({ where: { productId: id } });

    await prisma.productImage.createMany({
      data: urls.map((url: string, i: number) => ({
        productId: id,
        url,
        isPrimary: currentCount === 0 && i === 0,
        sortOrder: currentCount + i,
      })),
    });

    const images = await prisma.productImage.findMany({ where: { productId: id }, orderBy: { sortOrder: 'asc' } });
    ResponseUtil.success(res, images, 'تم رفع الصور بنجاح');
  } catch (error) {
    next(error);
  }
});

router.delete('/me/products/:id/images/:imageId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);
    const productId = String(req.params.id);
    const imageId = String(req.params.imageId);

    const product = await prisma.product.findFirst({ where: { id: productId, storeId: { in: storeIds } } });
    if (!product) throw new AppError('المنتج غير موجود', 404);

    await prisma.productImage.delete({ where: { id: imageId } });
    ResponseUtil.success(res, null, 'تم حذف الصورة بنجاح');
  } catch (error) {
    next(error);
  }
});

router.patch('/me/products/:id/images/reorder', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);
    const productId = String(req.params.id);

    const product = await prisma.product.findFirst({ where: { id: productId, storeId: { in: storeIds } } });
    if (!product) throw new AppError('المنتج غير موجود', 404);

    const { order } = req.body; // Array of { id, sortOrder }
    await Promise.all(
      (order as { id: string; sortOrder: number }[]).map((item) =>
        prisma.productImage.update({ where: { id: item.id }, data: { sortOrder: item.sortOrder } })
      )
    );

    ResponseUtil.success(res, null, 'تم تحديث ترتيب الصور بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── 14. Product Variants ────────────────────────────────────────────────────────
router.post('/me/products/:id/variants', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);
    const productId = String(req.params.id);

    const product = await prisma.product.findFirst({ where: { id: productId, storeId: { in: storeIds } } });
    if (!product) throw new AppError('المنتج غير موجود', 404);

    const { nameAr, nameEn, sku, price, compareAtPrice, stockQuantity, image } = req.body;

    const variant = await prisma.productVariant.create({
      data: {
        productId,
        nameAr: nameAr || product.nameAr,
        nameEn: nameEn || product.nameEn,
        sku: sku || null,
        price: price !== undefined ? parseNonNegativeMoney(price, 'Variant price') : product.price,
        compareAtPrice: compareAtPrice ? parseNonNegativeMoney(compareAtPrice, 'Variant compare-at price') : null,
        stockQuantity: stockQuantity ? parseInt(stockQuantity) : 0,
        image: image || null,
      },
    });

    ResponseUtil.created(res, variant, 'تم إضافة المتغير بنجاح');
  } catch (error) {
    next(error);
  }
});

router.patch('/me/products/:id/variants/:variantId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);
    const productId = String(req.params.id);
    const variantId = String(req.params.variantId);

    const product = await prisma.product.findFirst({ where: { id: productId, storeId: { in: storeIds } } });
    if (!product) throw new AppError('المنتج غير موجود', 404);

    const { nameAr, nameEn, sku, price, compareAtPrice, stockQuantity, image } = req.body;

    const prevVariant = stockQuantity !== undefined
      ? await prisma.productVariant.findUnique({ where: { id: variantId } })
      : null;
    const prevQty = prevVariant?.stockQuantity ?? 0;

    const updated = await prisma.productVariant.update({
      where: { id: variantId },
      data: {
        nameAr: nameAr ?? undefined,
        nameEn: nameEn ?? undefined,
        sku: sku ?? undefined,
        price: price !== undefined ? parseNonNegativeMoney(price, 'Variant price') : undefined,
        compareAtPrice: compareAtPrice !== undefined ? parseNonNegativeMoney(compareAtPrice, 'Variant compare-at price') : undefined,
        stockQuantity: stockQuantity !== undefined ? parseInt(stockQuantity) : undefined,
        image: image ?? undefined,
      },
    });

    if (stockQuantity !== undefined && prevQty <= 0 && updated.stockQuantity > 0) {
      WishlistAlertsJob.onProductStockRestocked(productId, variantId).catch(() => {});
    }

    ResponseUtil.success(res, updated, 'تم تعديل المتغير بنجاح');
  } catch (error) {
    next(error);
  }
});

router.delete('/me/products/:id/variants/:variantId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);
    const productId = String(req.params.id);
    const variantId = String(req.params.variantId);

    const product = await prisma.product.findFirst({ where: { id: productId, storeId: { in: storeIds } } });
    if (!product) throw new AppError('المنتج غير موجود', 404);

    await prisma.productVariant.delete({ where: { id: variantId } });
    ResponseUtil.success(res, null, 'تم حذف المتغير بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── 15. Order State Machine (single unified endpoint) ──────────────────────────
router.patch('/me/orders/:id/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const resolvedId = await resolveSellerOrderId(seller.id, id);
    const { status: newStatus, note, reason } = req.body;

    const result = await OrderStateMachine.transitionSellerOrder({
      sellerOrderId: resolvedId,
      targetStatus: newStatus as SellerOrderStatus,
      changedBy: req.user!.userId,
      changedByRole: 'SELLER',
      reason,
      note,
    });
    ResponseUtil.success(res, result.sellerOrder, 'تم تحديث حالة الطلب بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── 15.1 Approve Return (Seller order return acceptance & financial refund) ──
router.post('/me/orders/:id/approve-return', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const { reason, note } = req.body;

    // Locate the target seller order
    const sellerOrder = await prisma.sellerOrder.findFirst({
      where: {
        OR: [{ id }, { orderId: id }],
        sellerId: seller.id,
      },
      include: { order: true },
    });

    if (!sellerOrder) throw new AppError('الطلب غير موجود أو غير تابع لمتجرك', 404);

    // Look for pending RefundRequest first
    const refundRequest = await prisma.refundRequest.findFirst({
      where: {
        orderId: sellerOrder.orderId,
        sellerId: seller.id,
        status: {
          in: [
            RefundStatus.SUBMITTED,
            RefundStatus.UNDER_SELLER_REVIEW,
            RefundStatus.REQUESTED,
            RefundStatus.SELLER_REVIEW,
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (refundRequest) {
      await RefundService.sellerAccept(refundRequest.id, req.user!.userId, reason || note || 'موافقة المتجر على طلب الإرجاع');
    } else {
      // Transition directly via OrderStateMachine to REFUNDED
      await OrderStateMachine.transitionSellerOrder({
        sellerOrderId: sellerOrder.id,
        targetStatus: SellerOrderStatus.REFUNDED,
        changedBy: req.user!.userId,
        changedByRole: 'SELLER',
        reason: reason || 'موافقة المتجر على طلب الإرجاع واسترداد كامل المبلغ للمحفظة',
        note: note || 'تمت الموافقة على الإرجاع وإيداع المبلغ في محفظة العميل',
      });
    }

    // Fetch the updated seller order
    const updated = await prisma.sellerOrder.findUnique({
      where: { id: sellerOrder.id },
      include: {
        order: {
          include: {
            user: { select: { firstName: true, lastName: true, phone: true, email: true } },
            payment: true,
          },
        },
        items: true,
      },
    });

    // Realtime broadcast to connected clients
    try {
      const socketSvc = SocketService.get();
      const payload = {
        orderId: sellerOrder.orderId,
        sellerOrderId: sellerOrder.id,
      };
      const statusPayload = { orderId: sellerOrder.orderId, status: 'REFUNDED' };
      socketSvc?.emitToUser(sellerOrder.order.userId, 'order:return_approved', payload);
      socketSvc?.emitToUser(sellerOrder.order.userId, 'order:status', statusPayload);
      socketSvc?.emitToUser(sellerOrder.order.userId, 'order:refund_updated', statusPayload);
      socketSvc?.emitToUser(sellerOrder.order.userId, 'REFUND_COMPLETED', { orderId: sellerOrder.orderId });
      socketSvc?.emitToUser(sellerOrder.order.userId, 'refund:completed', { orderId: sellerOrder.orderId });
      socketSvc?.emitToUser(sellerOrder.order.userId, 'wallet:updated', { orderId: sellerOrder.orderId });
      socketSvc?.emitToUser(req.user!.userId, 'order:return_approved', payload);
      socketSvc?.emitToUser(req.user!.userId, 'order:status', statusPayload);
      socketSvc?.emitToUser(req.user!.userId, 'REFUND_COMPLETED', { orderId: sellerOrder.orderId });
    } catch (_) {}

    ResponseUtil.success(res, updated, 'تمت الموافقة على طلب الإرجاع وإيداع المبلغ في محفظة العميل بنجاح ✓');
  } catch (error) {
    next(error);
  }
});

// ── 15.2 Reject Return (Seller order return rejection) ──────────────────────
router.post('/me/orders/:id/reject-return', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const { reason, rejectionReason, note } = req.body;
    const finalReason = rejectionReason || reason || note;

    if (!finalReason || finalReason.trim().length < 5) {
      throw new AppError('سبب رفض الإرجاع إلزامي ويجب ألا يقل عن 5 أحرف', 400);
    }

    const sellerOrder = await prisma.sellerOrder.findFirst({
      where: {
        OR: [{ id }, { orderId: id }],
        sellerId: seller.id,
      },
      include: { order: true },
    });

    if (!sellerOrder) throw new AppError('الطلب غير موجود أو غير تابع لمتجرك', 404);

    const refundRequest = await prisma.refundRequest.findFirst({
      where: {
        orderId: sellerOrder.orderId,
        sellerId: seller.id,
        status: {
          in: [
            RefundStatus.SUBMITTED,
            RefundStatus.UNDER_SELLER_REVIEW,
            RefundStatus.REQUESTED,
            RefundStatus.SELLER_REVIEW,
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (refundRequest) {
      await RefundService.sellerReject(refundRequest.id, req.user!.userId, finalReason);
    } else {
      await prisma.$transaction(async (tx) => {
        await tx.returnRequest.updateMany({
          where: { orderId: sellerOrder.orderId, status: ReturnRequestStatus.PENDING },
          data: {
            status: ReturnRequestStatus.REJECTED,
            resolvedBy: req.user!.userId,
            resolvedAt: new Date(),
          },
        });
        await tx.sellerOrder.update({
          where: { id: sellerOrder.id },
          data: { status: SellerOrderStatus.DELIVERED },
        });
        await tx.order.update({
          where: { id: sellerOrder.orderId },
          data: { status: OrderStatus.DELIVERED },
        });
        await tx.orderStatusHistory.create({
          data: {
            orderId: sellerOrder.orderId,
            sellerOrderId: sellerOrder.id,
            fromStatus: 'RETURN_REQUESTED',
            toStatus: 'DELIVERED',
            status: OrderStatus.DELIVERED,
            changedBy: req.user!.userId,
            changedByRole: 'SELLER',
            reason: finalReason,
            note: `تم رفض طلب الإرجاع: ${finalReason}`,
          },
        });
      });
    }

    const updated = await prisma.sellerOrder.findUnique({
      where: { id: sellerOrder.id },
      include: {
        order: {
          include: {
            user: { select: { firstName: true, lastName: true, phone: true, email: true } },
            payment: true,
          },
        },
        items: true,
      },
    });

    try {
      const payload = {
        orderId: sellerOrder.orderId,
        sellerOrderId: sellerOrder.id,
      };
      const statusPayload = { orderId: sellerOrder.orderId, status: 'DELIVERED' };
      SocketService.get()?.emitToUser(sellerOrder.order.userId, 'order:return_rejected', payload);
      SocketService.get()?.emitToUser(sellerOrder.order.userId, 'order:status', statusPayload);
      SocketService.get()?.emitToUser(sellerOrder.order.userId, 'order:refund_updated', { orderId: sellerOrder.orderId, status: 'CLOSED' });
      SocketService.get()?.emitToUser(req.user!.userId, 'order:return_rejected', payload);
      SocketService.get()?.emitToUser(req.user!.userId, 'order:status', statusPayload);
    } catch (_) {}

    ResponseUtil.success(res, updated, 'تم تسجيل رفض طلب الإرجاع بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── 16. Order Detail ────────────────────────────────────────────────────────────
router.get('/me/orders/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const id = String(req.params.id);
    const resolvedId = await resolveSellerOrderId(seller.id, id);
    const sellerOrder = await getFullSellerOrder(resolvedId);

    if (!sellerOrder) throw new AppError('الطلب غير موجود', 404);

    const delivMethod = sellerOrder.deliveryMethod || sellerOrder.order?.deliveryMethod;
    const scheduleType = String(sellerOrder.order?.deliveryScheduleType || (sellerOrder as any).deliveryScheduleType || '').toUpperCase();
    let deliveryMethodName = delivMethod?.nameAr || delivMethod?.nameEn || '';
    let deliveryMethodCode = delivMethod?.code || '';
    if (!deliveryMethodName) {
      if (scheduleType === 'EXPRESS') {
        deliveryMethodName = 'توصيل سريع — إكسبرس';
        deliveryMethodCode = 'express';
      } else if (scheduleType === 'SCHEDULED') {
        const slot = sellerOrder.order?.deliveryTimeSlot || (sellerOrder.order?.slotBooking as any)?.timeSlot;
        const slotText = slot?.nameAr || (slot?.startTime && slot?.endTime ? `${slot.startTime} - ${slot.endTime}` : '');
        deliveryMethodName = slotText ? `توصيل مجدول (${slotText})` : 'توصيل مجدول';
        deliveryMethodCode = 'scheduled';
      } else {
        deliveryMethodName = 'توصيل قياسي';
        deliveryMethodCode = 'standard';
      }
    }

    ResponseUtil.success(res, {
      ...sellerOrder,
      items: (sellerOrder.items || []).map((item: any) => ({
        ...item,
        variantName: item.variant?.nameAr || item.variant?.nameEn || null,
        variantNameAr: item.variant?.nameAr || null,
        variantNameEn: item.variant?.nameEn || null,
        sku: item.variant?.sku || item.sku || item.product?.sku || null,
        productImage: item.variant?.image || item.product?.images?.[0]?.url || item.productImage || null,
      })),
      deliveryMethodName,
      deliveryMethodCode,
    });
  } catch (error) {
    next(error);
  }
});

// ── 17. Flash Sales (available campaigns) ──────────────────────────────────────
router.get('/me/flash-sales', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const now = new Date();
    const flashSales = await prisma.flashSale.findMany({
      where: { isActive: true, endsAt: { gte: now } },
      include: { products: { select: { productId: true } } },
      orderBy: { startsAt: 'asc' },
    });
    ResponseUtil.success(res, flashSales);
  } catch (error) {
    next(error);
  }
});

router.post('/me/flash-sales/:flashSaleId/products', requireEmergencyModule('SELLER_OPERATIONS'), requireEmergencyModule('PROMOTIONS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const storeIds = seller.stores.map((s) => s.id);
    const flashSaleId = String(req.params.flashSaleId);
    const { productId, discountPrice, limitPerUser } = req.body;

    const product = await prisma.product.findFirst({ where: { id: productId, storeId: { in: storeIds } } });
    if (!product) throw new AppError('المنتج غير موجود', 404);

    const flashSale = await prisma.flashSale.findUnique({ where: { id: flashSaleId } });
    if (!flashSale || !flashSale.isActive) throw new AppError('حملة Flash Sale غير موجودة أو منتهية', 404);

    const parsedDiscountPrice = parseNonNegativeMoney(discountPrice, 'Discount price');
    if (TaxMath.toDecimal(parsedDiscountPrice).gte(product.price)) {
      throw new AppError('سعر البيع في Flash Sale يجب أن يكون أقل من السعر الأصلي', 400);
    }

    const discountPercent = Math.round(
      TaxMath.multiply(
        TaxMath.divideExact(TaxMath.subtractExact(product.price, parsedDiscountPrice), product.price, 6),
        100
      )
    );

    const item = await prisma.flashSaleProduct.create({
      data: {
        flashSaleId,
        productId,
        discountPrice: parsedDiscountPrice,
        discountPercent,
        limitPerUser: limitPerUser ? parseInt(limitPerUser) : 1,
      },
    });

    ResponseUtil.created(res, item, 'تم إضافة منتجك إلى حملة Flash Sale');
  } catch (error) {
    next(error);
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// SELLER REVIEWS  (protected by authenticate + requireSeller via router.use)
// ══════════════════════════════════════════════════════════════════════════════

// GET /api/v1/sellers/me/reviews/stats — aggregated stats for seller dashboard
router.get('/me/reviews/stats', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { ReviewStatus } = await import('@prisma/client');

    const [total, published, pending, avgAgg, verified, withResponse, distribution] = await Promise.all([
      prisma.productReview.count({ where: { sellerId: seller.id, status: { not: ReviewStatus.DELETED } } }),
      prisma.productReview.count({ where: { sellerId: seller.id, status: ReviewStatus.PUBLISHED } }),
      prisma.productReview.count({ where: { sellerId: seller.id, status: ReviewStatus.PENDING } }),
      prisma.productReview.aggregate({ where: { sellerId: seller.id, status: ReviewStatus.PUBLISHED }, _avg: { rating: true } }),
      prisma.productReview.count({ where: { sellerId: seller.id, status: ReviewStatus.PUBLISHED, verifiedPurchase: true } }),
      prisma.productReview.count({ where: { sellerId: seller.id, status: ReviewStatus.PUBLISHED, sellerResponseExists: false } }),
      prisma.productReview.groupBy({
        by: ['rating'],
        where: { sellerId: seller.id, status: ReviewStatus.PUBLISHED },
        _count: { id: true },
      }),
    ]);

    const dist = new Map(distribution.map((d) => [d.rating, d._count.id]));

    ResponseUtil.success(res, {
      totalReviews: total,
      publishedReviews: published,
      pendingReviews: pending,
      averageRating: avgAgg._avg.rating ? parseFloat(avgAgg._avg.rating.toFixed(2)) : 0,
      verifiedReviews: verified,
      unansweredReviews: withResponse,
      distribution: { 1: dist.get(1) ?? 0, 2: dist.get(2) ?? 0, 3: dist.get(3) ?? 0, 4: dist.get(4) ?? 0, 5: dist.get(5) ?? 0 },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/sellers/me/reviews — paginated review list
router.get('/me/reviews', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const { ReviewStatus, ReviewMediaModerationStatus, ReviewSellerResponseStatus } = await import('@prisma/client');

    const page = parseInt(req.query.page as string, 10) || 1;
    const limit = Math.min(parseInt(req.query.limit as string, 10) || 20, 50);
    const skip = (page - 1) * limit;
    const rating = req.query.rating ? parseInt(req.query.rating as string, 10) : undefined;
    const verified = req.query.verified === 'true' ? true : req.query.verified === 'false' ? false : undefined;
    const unanswered = req.query.unanswered === 'true';
    const search = (req.query.search as string)?.trim();

    const where: any = {
      sellerId: seller.id,
      status: ReviewStatus.PUBLISHED,
    };
    if (rating) where.rating = rating;
    if (verified !== undefined) where.verifiedPurchase = verified;
    if (unanswered) where.sellerResponseExists = false;
    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { body: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [total, reviews] = await Promise.all([
      prisma.productReview.count({ where }),
      prisma.productReview.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          productId: true,
          rating: true,
          title: true,
          body: true,
          verifiedPurchase: true,
          status: true,
          helpfulCount: true,
          reportCount: true,
          sellerResponseExists: true,
          createdAt: true,
          user: { select: { firstName: true, lastName: true, avatar: true } },
          product: { select: { id: true, nameAr: true, nameEn: true, images: { where: { isPrimary: true }, take: 1, select: { url: true } } } },
          media: {
            where: { moderationStatus: ReviewMediaModerationStatus.APPROVED },
            select: { id: true, mediaType: true, url: true, thumbnailUrl: true, sortOrder: true },
            orderBy: { sortOrder: 'asc' },
          },
          sellerResponse: {
            where: { status: ReviewSellerResponseStatus.PUBLISHED },
            select: { id: true, body: true, createdAt: true, updatedAt: true },
          },
        },
      }),
    ]);

    ResponseUtil.success(res, {
      reviews,
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sellers/me/reviews/:reviewId/reply  (legacy compat)
router.post('/me/reviews/:reviewId/reply', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const reviewId = String(req.params.reviewId);
    const { reply } = req.body;
    if (!reply?.trim()) throw new AppError('نص الرد مطلوب', 400);

    const seller = await getSeller(req.user!.userId);
    const { createSellerResponse: createResp } = await import('../reviews/reviews.service');
    const response = await createResp(reviewId, seller.id, reply);
    ResponseUtil.created(res, response, 'تم نشر ردك بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── Store Enhancement: Banner & Logo Management ──────────────────────────────────
// GET  /api/v1/sellers/me/store/enhancement
router.get('/me/store/enhancement', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('لا يوجد متجر مسجل', 404);

    const enhancement = await prisma.storeEnhancement.findUnique({
      where: { storeId: store.id },
    });

    ResponseUtil.success(res, enhancement ?? {
      storeId: store.id,
      bannerDesktop: null, bannerTablet: null, bannerMobile: null,
      bannerTitleAr: null, bannerTitleEn: null,
      bannerSubtitleAr: null, bannerSubtitleEn: null,
      bannerCtaTextAr: null, bannerCtaTextEn: null, bannerCtaUrl: null,
      logoOriginal: store.logo, logoThumbnail: null, logoSmall: null, logoMedium: null,
      followerCount: 0, followingCount: 0,
      joinedDate: store.createdAt,
      responseRate: null, responseTimeMinutes: null,
      totalSoldCount: 0,
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/sellers/me/store/enhancement  — Update text fields / CTA
router.patch('/me/store/enhancement', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('لا يوجد متجر مسجل', 404);

    const {
      bannerTitleAr, bannerTitleEn, bannerSubtitleAr, bannerSubtitleEn,
      bannerCtaTextAr, bannerCtaTextEn, bannerCtaUrl,
      responseRate, responseTimeMinutes,
    } = req.body;

    const enhancement = await prisma.storeEnhancement.upsert({
      where: { storeId: store.id },
      update: {
        ...(bannerTitleAr !== undefined && { bannerTitleAr }),
        ...(bannerTitleEn !== undefined && { bannerTitleEn }),
        ...(bannerSubtitleAr !== undefined && { bannerSubtitleAr }),
        ...(bannerSubtitleEn !== undefined && { bannerSubtitleEn }),
        ...(bannerCtaTextAr !== undefined && { bannerCtaTextAr }),
        ...(bannerCtaTextEn !== undefined && { bannerCtaTextEn }),
        ...(bannerCtaUrl !== undefined && { bannerCtaUrl }),
        ...(responseRate !== undefined && { responseRate: parseFloat(responseRate) }),
        ...(responseTimeMinutes !== undefined && { responseTimeMinutes: parseInt(responseTimeMinutes, 10) }),
      },
      create: {
        storeId: store.id,
        bannerTitleAr, bannerTitleEn, bannerSubtitleAr, bannerSubtitleEn,
        bannerCtaTextAr, bannerCtaTextEn, bannerCtaUrl,
        responseRate: responseRate ? parseFloat(responseRate) : null,
        responseTimeMinutes: responseTimeMinutes ? parseInt(responseTimeMinutes, 10) : null,
      },
    });

    // Invalidate storefront cache
    await Promise.all([
      redis.del(`storefront:${store.slug}`),
      redis.del(`storefront:${store.id}`),
    ]);

    ResponseUtil.success(res, enhancement, 'تم تحديث بيانات المتجر المحسّن بنجاح');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sellers/me/store/banner — Upload banner image
// Accepts: device=desktop|tablet|mobile, imageUrl (pre-uploaded R2 URL or multipart)
router.post('/me/store/banner', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('لا يوجد متجر مسجل', 404);

    const { device = 'desktop', imageUrl } = req.body;
    if (!imageUrl) throw new AppError('imageUrl مطلوب', 400);
    if (!['desktop', 'tablet', 'mobile'].includes(device)) {
      throw new AppError('device يجب أن يكون: desktop, tablet, mobile', 400);
    }

    const fieldMap: Record<string, any> = {
      desktop: { bannerDesktop: imageUrl },
      tablet:  { bannerTablet: imageUrl },
      mobile:  { bannerMobile: imageUrl },
    };

    const enhancement = await prisma.storeEnhancement.upsert({
      where: { storeId: store.id },
      update: fieldMap[device],
      create: { storeId: store.id, ...fieldMap[device] },
    });

    await Promise.all([
      redis.del(`storefront:${store.slug}`),
      redis.del(`storefront:${store.id}`),
    ]);

    ResponseUtil.success(res, enhancement, `تم تحديث البانر (${device}) بنجاح`);
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/sellers/me/store/banner/:device — Remove banner image
router.delete('/me/store/banner/:device', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('لا يوجد متجر مسجل', 404);

    const device = String(req.params.device);
    if (!['desktop', 'tablet', 'mobile'].includes(device)) {
      throw new AppError('device غير صحيح', 400);
    }

    const fieldMap: Record<string, any> = {
      desktop: { bannerDesktop: null },
      tablet:  { bannerTablet: null },
      mobile:  { bannerMobile: null },
    };

    await prisma.storeEnhancement.upsert({
      where: { storeId: store.id },
      update: fieldMap[device],
      create: { storeId: store.id },
    });

    await Promise.all([
      redis.del(`storefront:${store.slug}`),
      redis.del(`storefront:${store.id}`),
    ]);

    ResponseUtil.success(res, null, `تم حذف البانر (${device}) بنجاح`);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/sellers/me/store/logo — Upload logo (multi-size URLs provided by client after R2 upload)
// Expects: { logoOriginal, logoThumbnail, logoSmall, logoMedium } — all R2 URLs
// The Flutter seller app uploads to R2 first (via /upload endpoint), then calls this endpoint.
router.post('/me/store/logo', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('لا يوجد متجر مسجل', 404);

    const { logoOriginal, logoThumbnail, logoSmall, logoMedium } = req.body;
    if (!logoOriginal) throw new AppError('logoOriginal مطلوب', 400);

    const enhancement = await prisma.storeEnhancement.upsert({
      where: { storeId: store.id },
      update: {
        ...(logoOriginal   && { logoOriginal }),
        ...(logoThumbnail  && { logoThumbnail }),
        ...(logoSmall      && { logoSmall }),
        ...(logoMedium     && { logoMedium }),
      },
      create: {
        storeId: store.id,
        logoOriginal,
        logoThumbnail: logoThumbnail ?? null,
        logoSmall: logoSmall ?? null,
        logoMedium: logoMedium ?? null,
      },
    });

    // Update the main store logo field with the medium variant for backward compat
    await prisma.store.update({
      where: { id: store.id },
      data: { logo: logoMedium ?? logoSmall ?? logoOriginal },
    });

    await Promise.all([
      redis.del(`storefront:${store.slug}`),
      redis.del(`storefront:${store.id}`),
    ]);

    ResponseUtil.success(res, enhancement, 'تم تحديث شعار المتجر بنجاح');
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/sellers/me/store/logo — Remove logo
router.delete('/me/store/logo', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seller = await getSeller(req.user!.userId);
    const store = seller.stores[0];
    if (!store) throw new AppError('لا يوجد متجر مسجل', 404);

    await prisma.storeEnhancement.upsert({
      where: { storeId: store.id },
      update: { logoOriginal: null, logoThumbnail: null, logoSmall: null, logoMedium: null },
      create: { storeId: store.id },
    });

    await prisma.store.update({ where: { id: store.id }, data: { logo: null } });

    await Promise.all([
      redis.del(`storefront:${store.slug}`),
      redis.del(`storefront:${store.id}`),
    ]);

    ResponseUtil.success(res, null, 'تم حذف شعار المتجر بنجاح');
  } catch (error) {
    next(error);
  }
});

export const sellerRoutes = router;



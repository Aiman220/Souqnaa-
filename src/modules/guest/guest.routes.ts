import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../../middleware/auth.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { AppError } from '../../middleware/error.middleware';
import { cleanAddressText, containsCoordinates } from '../locations/address-sanitizer.util';
import { config } from '../../config';
import { hashClientIp, isLoopbackIp, resolveClientIp } from '../../utils/client-ip.util';
import {
  createSharedRateLimitStore,
  sendRateLimitResponse,
} from '../../middleware/rate-limiter.middleware';
import { GuestService } from './guest.service';

const router = Router();

// Anti-abuse rate limiter for public guest APIs (§26) — shared Redis store with CGNAT-safe headroom
const guestWindowMs = 60 * 1000;
const guestLimiter = rateLimit({
  windowMs: guestWindowMs,
  max: config.env === 'development' ? 5000 : (config.rateLimits.guestPerMinute || 180),
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  store: createSharedRateLimitStore({ prefix: 'guest', windowMs: guestWindowMs, pgFallback: false }),
  keyGenerator: (req) => {
    const guestId = String(req.headers['x-guest-session-id'] || '').trim();
    if (guestId && guestId.length >= 6 && guestId.length <= 128) return `g:${guestId}`;
    return `ip:${hashClientIp(resolveClientIp(req))}`;
  },
  skip: (req) => {
    if (config.env === 'development') return true;
    return isLoopbackIp(resolveClientIp(req));
  },
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'GUEST_RATE_LIMITED',
      ar: 'تم تجاوز معدل الطلبات المسموح به كزائر. يرجى الانتظار {seconds} ثانية والمحاولة مجدداً.',
      en: 'Too many guest requests. Please wait {seconds} seconds and try again.',
      fallbackWindowMs: guestWindowMs,
    });
  },
});

router.use(guestLimiter);

/**
 * POST /api/v1/guest/session — Create or restore guest shopping session (§3, §27)
 */
router.post('/session', (req: Request, res: Response, next: NextFunction) => {
  try {
    const clientSessionId = (
      (req.headers['x-guest-session-id'] as string) ||
      req.body.guestSessionId ||
      req.body.sessionId ||
      ''
    ).trim();

    const session = GuestService.createOrRestoreSession(clientSessionId);
    ResponseUtil.success(res, session, 'تم إنشاء / استعادة جلسة الزائر بنجاح');
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/guest/cart/validate — Validate local guest cart against DB (§7, §8, §27)
 */
router.post('/cart/validate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { items = [], couponCode } = req.body;
    const result = await GuestService.validateCart({ items, couponCode });
    ResponseUtil.success(res, result, 'تم التحقق من سلة الزائر بنجاح');
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/guest/wishlist/validate — Validate local guest wishlist against DB (§11, §12)
 */
router.post('/wishlist/validate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { items = [] } = req.body;
    const result = await GuestService.validateWishlist(items);
    ResponseUtil.success(res, result, 'تم التحقق من قائمة أمنيات الزائر بنجاح');
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/guest/checkout/prepare — Prepare guest checkout draft with live delivery calculation (§14-§20)
 */
router.post('/checkout/prepare', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      guestSessionId = '',
      items = [],
      contact,
      address,
      deliveryMethodCode,
      isExpress,
      deliveryScheduleType,
      deliveryDate,
      deliveryTimeSlotId,
      couponCode,
      paymentMethod,
    } = req.body;

    if (!items || items.length === 0) {
      throw new AppError('سلة المشتريات فارغة', 400);
    }
    if (!contact || !contact.fullName || !contact.phoneNumber) {
      throw new AppError('يرجى تقديم بيانات الاتصال الأساسية (الاسم الكامل ورقم الهاتف)', 400);
    }
    if (!address || (!address.governorate && !address.city)) {
      throw new AppError('يرجى تحديد المحافظة والمدينة في عنوان التوصيل', 400);
    }
    if (!address.street || containsCoordinates(address.street) || !cleanAddressText(address.street)) {
      throw new AppError('يرجى إدخال اسم الشارع / المعلم البارز بدون إحداثيات', 400);
    }

    const result = await GuestService.prepareCheckout({
      guestSessionId,
      items,
      contact,
      address,
      deliveryMethodCode,
      isExpress,
      deliveryScheduleType,
      deliveryDate,
      deliveryTimeSlotId,
      couponCode,
      paymentMethod,
    });

    ResponseUtil.success(res, result, 'تم تجهيز مسودة الدفع للزائر بنجاح');
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/guest/merge — Merge guest session data into authenticated account (§21, §22, §23, §24)
 * Requires customer JWT token.
 */
router.post('/merge', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { guestSessionId, cartItems = [], wishlistItems = [] } = req.body;

    if (!guestSessionId || !GuestService.isValidGuestSessionId(guestSessionId)) {
      throw new AppError('معرف جلسة الزائر غير صالح أو محجوز', 400, 'INVALID_GUEST_SESSION');
    }

    const result = await GuestService.mergeSession(req.user!.userId, {
      guestSessionId: String(guestSessionId).trim(),
      cartItems,
      wishlistItems,
    });

    ResponseUtil.success(res, result, 'تم دمج بيانات سلة ومفضلة الزائر بنجاح');
  } catch (error) {
    next(error);
  }
});

export const guestRoutes = router;

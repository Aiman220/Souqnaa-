import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../database/prisma';
import { authenticate, optionalAuth } from '../../middleware/auth.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { AppError } from '../../middleware/error.middleware';
import { flashSaleService } from './flash-sale.service';
import { FlashSaleStatus, FlashSaleItemStatus, FlashSaleReservationStatus } from '@prisma/client';
import rateLimit from 'express-rate-limit';
import { RemoteConfigService } from '../remote-config/remote-config.service';
import { deliveryServiceabilityService } from '../../services/delivery/delivery-serviceability.service';
import { config } from '../../config';
import { hashClientIp, resolveClientIp } from '../../utils/client-ip.util';
import {
  createSharedRateLimitStore,
  sendRateLimitResponse,
} from '../../middleware/rate-limiter.middleware';
import { requireEmergencyModule } from '../emergency-operations/emergency-operations.middleware';

const router = Router();

// Anti-bot & high-traffic rate limiter for reservations (shared Redis + PG fallback)
const reservationWindowMs = 15 * 1000;
const reservationLimiter = rateLimit({
  windowMs: reservationWindowMs,
  max: config.env === 'development' ? 1000 : (config.rateLimits.flashSaleReservationPer15Sec || 15),
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  store: createSharedRateLimitStore({ prefix: 'flash_sale_res', windowMs: reservationWindowMs, pgFallback: true }),
  keyGenerator: (req) => {
    const userId = (req as any).user?.userId;
    if (userId) return `u:${userId}`;
    return `ip:${hashClientIp(resolveClientIp(req))}`;
  },
  handler: (req, res) => {
    sendRateLimitResponse(req, res, {
      code: 'FLASH_SALE_RATE_LIMITED',
      ar: 'تم إرسال طلبات حجز كثيرة خلال فترة قصيرة. يرجى الانتظار {seconds} ثانية.',
      en: 'Too many reservation requests. Please wait {seconds} seconds and try again.',
      fallbackWindowMs: reservationWindowMs,
    });
  },
});

// GET /api/v1/flash-sales — List all public campaigns
router.get('/', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isCityDiscoveryActive = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
      userId: (req as any).user?.userId,
    });
    const destination = isCityDiscoveryActive ? await deliveryServiceabilityService.resolveCustomerDestination(req) : null;
    let storeFilter: any = {};
    if (isCityDiscoveryActive && destination) {
      if (!destination.isSupported) {
        storeFilter = { id: '__none__' };
      } else {
        const serviceableIds = await deliveryServiceabilityService.getServiceableStoreIds(destination);
        storeFilter = { id: { in: Array.from(serviceableIds) } };
      }
    }

    const campaigns = await prisma.flashSaleCampaign.findMany({
      where: {
        status: { in: [FlashSaleStatus.ACTIVE, FlashSaleStatus.SCHEDULED] },
        ...(storeFilter.id ? { items: { some: { product: { storeId: storeFilter.id } } } } : {}),
      },
      orderBy: [{ priority: 'desc' }, { startAt: 'asc' }],
      include: {
        items: {
          where: {
            status: { in: [FlashSaleItemStatus.ACTIVE, FlashSaleItemStatus.SOLD_OUT] },
            ...(storeFilter.id ? { product: { storeId: storeFilter.id } } : {}),
          },
          take: 8,
          include: {
            product: {
              include: {
                images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }], take: 5 },
                store: { select: { id: true, sellerId: true, name: true, logo: true, cashOnDeliveryEnabled: true } },
              },
            },
            variant: true,
          },
        },
      },
    });

    const isStoreAllowed = (storeId?: string | null) => {
      if (!storeFilter.id) return true;
      if (!storeId) return false;
      if (storeFilter.id === '__none__') return false;
      if (storeFilter.id.in && Array.isArray(storeFilter.id.in)) {
        return storeFilter.id.in.includes(storeId);
      }
      return storeFilter.id === storeId;
    };

    const filteredCampaigns = campaigns
      .map((c) => ({
        ...c,
        items: c.items.filter((item) => item.product != null && isStoreAllowed(item.product.storeId)),
      }))
      .filter((c) => c.items.length > 0);

    ResponseUtil.success(res, {
      serverTime: new Date().toISOString(),
      campaigns: filteredCampaigns,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/flash-sales/active — Currently live campaigns
router.get('/active', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const now = new Date();
    const isCityDiscoveryActive = await RemoteConfigService.getInstance().isFeatureActive('city_based_product_discovery', {
      userId: (req as any).user?.userId,
    });
    const destination = isCityDiscoveryActive ? await deliveryServiceabilityService.resolveCustomerDestination(req) : null;
    let storeFilter: any = {};
    if (isCityDiscoveryActive && destination) {
      if (!destination.isSupported) {
        storeFilter = { id: '__none__' };
      } else {
        const serviceableIds = await deliveryServiceabilityService.getServiceableStoreIds(destination);
        storeFilter = { id: { in: Array.from(serviceableIds) } };
      }
    }

    const campaigns = await prisma.flashSaleCampaign.findMany({
      where: {
        status: FlashSaleStatus.ACTIVE,
        startAt: { lte: now },
        endAt: { gt: now },
        ...(storeFilter.id ? { items: { some: { product: { storeId: storeFilter.id } } } } : {}),
      },
      orderBy: [{ priority: 'desc' }, { displayOrder: 'asc' }],
      include: {
        items: {
          where: {
            status: { in: [FlashSaleItemStatus.ACTIVE, FlashSaleItemStatus.SOLD_OUT] },
            ...(storeFilter.id ? { product: { storeId: storeFilter.id } } : {}),
          },
          include: {
            product: {
              include: {
                images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }], take: 5 },
                store: { select: { id: true, sellerId: true, name: true, logo: true, cashOnDeliveryEnabled: true } },
                inventory: { select: { quantity: true } },
              },
            },
            variant: true,
          },
        },
      },
    });

    const isStoreAllowed = (storeId?: string | null) => {
      if (!storeFilter.id) return true;
      if (!storeId) return false;
      if (storeFilter.id === '__none__') return false;
      if (storeFilter.id.in && Array.isArray(storeFilter.id.in)) {
        return storeFilter.id.in.includes(storeId);
      }
      return storeFilter.id === storeId;
    };

    const filteredCampaigns = campaigns
      .map((c) => ({
        ...c,
        items: c.items.filter((item) => item.product != null && isStoreAllowed(item.product.storeId)),
      }))
      .filter((c) => c.items.length > 0);

    ResponseUtil.success(res, {
      serverTime: now.toISOString(),
      campaigns: filteredCampaigns,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/flash-sales/upcoming — Scheduled campaigns starting soon
router.get('/upcoming', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const now = new Date();
    const campaigns = await prisma.flashSaleCampaign.findMany({
      where: {
        status: { in: [FlashSaleStatus.SCHEDULED, FlashSaleStatus.ACTIVE] },
        startAt: { gt: now },
      },
      orderBy: { startAt: 'asc' },
      include: {
        items: {
          take: 6,
          include: {
            product: {
              include: {
                images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }], take: 5 },
                store: { select: { id: true, sellerId: true, name: true, logo: true, cashOnDeliveryEnabled: true } },
              },
            },
            variant: true,
          },
        },
      },
    });

    ResponseUtil.success(res, {
      serverTime: now.toISOString(),
      campaigns,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/flash-sales/:id — Single campaign details
router.get('/:id', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const campaign = await prisma.flashSaleCampaign.findUnique({
      where: { id },
      include: {
        items: {
          where: { status: { in: [FlashSaleItemStatus.ACTIVE, FlashSaleItemStatus.SOLD_OUT] } },
          include: {
            product: {
              include: {
                images: true,
                store: { select: { id: true, name: true, logo: true, rating: true } },
              },
            },
            variant: true,
          },
        },
      },
    });

    if (!campaign) {
      throw new AppError('Campaign not found', 404, 'FLASH_SALE_NOT_FOUND');
    }

    ResponseUtil.success(res, {
      serverTime: new Date().toISOString(),
      campaign,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/flash-sales/:id/items — Items in campaign
router.get('/:id/items', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = String(req.params.id);
    const items = await prisma.flashSaleItem.findMany({
      where: {
        campaignId,
        status: { in: [FlashSaleItemStatus.ACTIVE, FlashSaleItemStatus.SOLD_OUT] },
      },
      include: {
        product: {
          include: {
            images: true,
            store: { select: { id: true, name: true, logo: true } },
          },
        },
        variant: true,
      },
      orderBy: { soldStock: 'desc' },
    });

    ResponseUtil.success(res, {
      serverTime: new Date().toISOString(),
      items,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/flash-sales/items/:itemId/reserve — Atomic stock reservation
router.post(
  '/items/:itemId/reserve',
  authenticate,
  reservationLimiter,
  requireEmergencyModule('PROMOTIONS'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const itemId = String(req.params.itemId);
      const { quantity = 1, idempotencyKey, cartId } = req.body;

      const reservation = await flashSaleService.reserveStock({
        flashSaleItemId: itemId,
        customerId: req.user!.userId,
        quantity: parseInt(String(quantity), 10),
        idempotencyKey: idempotencyKey ? String(idempotencyKey) : undefined,
        cartId: cartId ? String(cartId) : undefined,
      });

      ResponseUtil.success(res, reservation, 'Stock reserved successfully');
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/flash-sales/reservations/:id/release — Release stock reservation
router.post(
  '/reservations/:id/release',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const reservationId = String(req.params.id);
      const released = await flashSaleService.releaseReservation(
        reservationId,
        req.user!.userId,
        'MANUAL_RELEASE'
      );

      ResponseUtil.success(res, released, 'Reservation released');
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/flash-sales/reservations/:id — Get single reservation status
router.get(
  '/reservations/:id',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = String(req.params.id);
      const reservation = await prisma.flashSaleReservation.findUnique({
        where: { id },
        include: {
          flashSaleItem: {
            include: {
              product: { select: { id: true, nameAr: true, nameEn: true } },
            },
          },
        },
      });

      if (!reservation) {
        throw new AppError('Reservation not found', 404, 'FLASH_SALE_RESERVATION_NOT_FOUND');
      }

      if (reservation.customerId !== req.user!.userId) {
        throw new AppError('Access denied', 403, 'FLASH_SALE_PERMISSION_DENIED');
      }

      const isExpired =
        reservation.status === FlashSaleReservationStatus.RESERVED &&
        reservation.expiresAt < new Date();

      ResponseUtil.success(res, {
        ...reservation,
        isExpired,
        serverTime: new Date().toISOString(),
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/flash-sales/:itemId/validate — Authoritative validation check
router.post(
  '/:itemId/validate',
  optionalAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const itemId = String(req.params.itemId);
      const { quantity = 1 } = req.body;
      const qty = parseInt(String(quantity), 10);

      const item = await prisma.flashSaleItem.findUnique({
        where: { id: itemId },
        include: { campaign: true },
      });

      if (!item) {
        throw new AppError('Flash sale item not found', 404, 'FLASH_SALE_ITEM_NOT_FOUND');
      }

      const now = new Date();
      const isCampaignActive =
        item.campaign.status === FlashSaleStatus.ACTIVE &&
        now >= item.campaign.startAt &&
        now <= item.campaign.endAt;

      const remaining = item.allocatedStock - item.reservedStock - item.soldStock;
      const isAvailable = isCampaignActive && remaining >= qty && item.status === FlashSaleItemStatus.ACTIVE;

      ResponseUtil.success(res, {
        itemId: item.id,
        productId: item.productId,
        isCampaignActive,
        isAvailable,
        remainingStock: Math.max(0, remaining),
        allocatedStock: item.allocatedStock,
        originalPrice: item.originalPrice,
        flashSalePrice: item.flashSalePrice,
        perCustomerLimit: item.perCustomerLimit,
        campaignEndsAt: item.campaign.endAt,
        serverTime: now.toISOString(),
      });
    } catch (error) {
      next(error);
    }
  }
);

export const customerFlashSaleRoutes = router;

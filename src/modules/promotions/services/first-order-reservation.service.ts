/**
 * SOUQNA — FIRST ORDER FREE SHIPPING ENGINE
 * Authoritative Promotion Reservation & Consumption Service
 * Concurrency-Safe with Transactions & Atomic Updates
 * Version: 1.0.0
 */

import { prisma } from '../../../database/prisma';
import { AppError } from '../../../middleware/error.middleware';
import {
  PromotionReservationStatus,
  ShippingPromotionCostBearer,
} from '@prisma/client';
import { FirstOrderShippingCalculationService } from './first-order-shipping-calculation.service';
import { FirstOrderShippingConfigService } from './first-order-shipping-config.service';
import { FirstOrderFreeShippingEligibilityService } from './first-order-eligibility.service';
import { FirstOrderEligibilityStatus, FirstOrderShippingCalculation } from '../first-order-shipping.types';
import { TaxMath } from '../../tax/tax.math';

export class FirstOrderPromotionReservationService {
  public static readonly DEFAULT_RESERVATION_TTL_MINUTES = 15;

  /**
   * Cleans up expired reservations
   */
  public static async cleanupExpiredReservations(tx?: any): Promise<number> {
    const client = tx || prisma;
    const now = new Date();

    const expired = await client.promotionReservation.findMany({
      where: {
        promotionType: 'FIRST_ORDER_FREE_SHIPPING',
        status: PromotionReservationStatus.RESERVED,
        expiresAt: { lt: now },
      },
      select: { id: true },
    });

    if (expired.length === 0) return 0;

    await client.promotionReservation.updateMany({
      where: {
        id: { in: expired.map((e: { id: string }) => e.id) },
      },
      data: {
        status: PromotionReservationStatus.EXPIRED,
      },
    });

    return expired.length;
  }

  /**
   * Concurrency-safe atomic reservation of the First-Order Free Shipping benefit.
   * Prevents simultaneous checkouts on multiple tabs/devices from consuming the benefit twice.
   */
  public static async reservePromotion(params: {
    customerId: string;
    cartId?: string;
    checkoutId?: string;
    cartSubtotal: number;
    originalShippingAmount: number;
    deliveryMethod?: string;
    deliveryZoneId?: string | null;
    deliveryZoneName?: string | null;
    sellerQuotes?: Array<{ sellerId: string; deliveryFee: number }>;
    idempotencyKey?: string;
    ttlMinutes?: number;
  }): Promise<{
    reservationId: string;
    calculation: FirstOrderShippingCalculation;
  }> {
    const config = await FirstOrderShippingConfigService.getConfig();

    return await prisma.$transaction(async (tx) => {
      // 1. Expire outdated reservations first
      await this.cleanupExpiredReservations(tx);

      // 2. Check for existing consumed promotion
      const priorConsumed = await tx.promotionUsage.findFirst({
        where: {
          customerId: params.customerId,
          promotionType: 'FIRST_ORDER_FREE_SHIPPING',
          status: 'CONSUMED',
        },
      });

      if (priorConsumed) {
        throw new AppError('تمت الاستفادة مسبقاً من عرض الشحن المجاني للطلب الأول', 400);
      }

      // 3. Check for existing active reservation
      const activeReservation = await tx.promotionReservation.findFirst({
        where: {
          customerId: params.customerId,
          promotionType: 'FIRST_ORDER_FREE_SHIPPING',
          status: PromotionReservationStatus.RESERVED,
          expiresAt: { gt: new Date() },
        },
      });

      // 4. Calculate Authoritative Shipping Discount & Allocation
      const calculation = FirstOrderShippingCalculationService.calculateShippingPromotion({
        originalShippingAmount: params.originalShippingAmount,
        config,
        sellerQuotes: params.sellerQuotes,
      });

      // 5. If active reservation exists for the same checkout/idempotency, reuse or update it
      if (activeReservation) {
        if (
          (params.idempotencyKey && activeReservation.idempotencyKey === params.idempotencyKey) ||
          (params.cartId && activeReservation.cartId === params.cartId)
        ) {
          const updated = await tx.promotionReservation.update({
            where: { id: activeReservation.id },
            data: {
              originalShippingAmount: calculation.originalShippingAmount,
              discountAmount: calculation.shippingPromotionDiscount,
              platformSubsidy: calculation.platformShippingSubsidy,
              sellerContribution: calculation.sellerShippingContribution,
              costBearer: calculation.costBearer,
              expiresAt: new Date(Date.now() + (params.ttlMinutes || this.DEFAULT_RESERVATION_TTL_MINUTES) * 60 * 1000),
            },
          });
          return { reservationId: updated.id, calculation };
        } else {
          // Simultaneous checkout on another tab/device detected
          throw new AppError(
            'يوجد حجز نشط لعرض الشحن المجاني قيد المعالجة في جلسة دفع أخرى. يرجى الانتظار أو إتمام الطلب السابق.',
            409
          );
        }
      }

      // 6. Check campaign budget
      if (config.platformBudget !== null && calculation.platformShippingSubsidy > 0) {
        const remainingBudget = TaxMath.subtract(config.platformBudget, config.consumedBudget);
        if (remainingBudget < calculation.platformShippingSubsidy) {
          throw new AppError('عذراً، نفدت ميزانية الشحن المجاني الترويجي المخصصة للمنصة', 400);
        }
      }

      // 7. Create new atomic reservation
      const ttlMinutes = params.ttlMinutes || this.DEFAULT_RESERVATION_TTL_MINUTES;
      const reservation = await tx.promotionReservation.create({
        data: {
          customerId: params.customerId,
          promotionType: 'FIRST_ORDER_FREE_SHIPPING',
          cartId: params.cartId || null,
          checkoutId: params.checkoutId || null,
          status: PromotionReservationStatus.RESERVED,
          originalShippingAmount: calculation.originalShippingAmount,
          discountAmount: calculation.shippingPromotionDiscount,
          platformSubsidy: calculation.platformShippingSubsidy,
          sellerContribution: calculation.sellerShippingContribution,
          costBearer: calculation.costBearer,
          reservedAt: new Date(),
          expiresAt: new Date(Date.now() + ttlMinutes * 60 * 1000),
          idempotencyKey: params.idempotencyKey || null,
        },
      });

      return {
        reservationId: reservation.id,
        calculation,
      };
    });
  }

  /**
   * Consumes an existing reservation during final order creation.
   * Atomically transitions status to CONSUMED and records permanent PromotionUsage snapshot.
   */
  public static async consumeReservation(
    tx: any,
    params: {
      reservationId: string;
      orderId: string;
      calculation: FirstOrderShippingCalculation;
    }
  ): Promise<any> {
    const reservation = await tx.promotionReservation.findUnique({
      where: { id: params.reservationId },
    });

    if (!reservation) {
      throw new AppError('حجز عرض الشحن المجاني غير موجود', 404);
    }

    if (reservation.status !== PromotionReservationStatus.RESERVED) {
      throw new AppError(
        `حالة حجز الشحن المجاني غير صالحة للاستخدام (${reservation.status})`,
        400
      );
    }

    if (new Date() > reservation.expiresAt) {
      throw new AppError('انتهت صلاحية حجز عرض الشحن المجاني، يرجى إعادة المحاولة', 400);
    }

    // 1. Mark reservation as CONSUMED
    const updatedReservation = await tx.promotionReservation.update({
      where: { id: reservation.id },
      data: {
        status: PromotionReservationStatus.CONSUMED,
        orderId: params.orderId,
        consumedAt: new Date(),
      },
    });

    // 2. Create immutable PromotionUsage record
    const usage = await tx.promotionUsage.create({
      data: {
        customerId: reservation.customerId,
        promotionType: 'FIRST_ORDER_FREE_SHIPPING',
        orderId: params.orderId,
        reservationId: reservation.id,
        costBearer: params.calculation.costBearer,
        originalShippingAmount: params.calculation.originalShippingAmount,
        discountAmount: params.calculation.shippingPromotionDiscount,
        platformSubsidy: params.calculation.platformShippingSubsidy,
        sellerContribution: params.calculation.sellerShippingContribution,
        sellerDeliveryReimbursement: params.calculation.sellerDeliveryReimbursement,
        status: 'CONSUMED',
        consumedAt: new Date(),
      },
    });

    // 3. Atomically consume campaign budget if platform subsidy applied
    if (params.calculation.platformShippingSubsidy > 0) {
      const activeConfig = await tx.firstOrderFreeShippingConfig.findFirst({
        orderBy: { createdAt: 'asc' },
      });
      if (activeConfig) {
        await tx.firstOrderFreeShippingConfig.update({
          where: { id: activeConfig.id },
          data: {
            consumedBudget: { increment: params.calculation.platformShippingSubsidy },
          },
        });
      }
    }

    return { reservation: updatedReservation, usage };
  }

  /**
   * Releases an active reservation if checkout is cancelled/abandoned before qualification.
   */
  public static async releaseReservation(
    reservationId: string,
    reason?: string,
    tx?: any
  ): Promise<boolean> {
    const client = tx || prisma;
    const reservation = await client.promotionReservation.findUnique({
      where: { id: reservationId },
    });

    if (!reservation || reservation.status !== PromotionReservationStatus.RESERVED) {
      return false;
    }

    await client.promotionReservation.update({
      where: { id: reservationId },
      data: {
        status: PromotionReservationStatus.RELEASED,
        releasedAt: new Date(),
      },
    });

    return true;
  }

  private static buildPhoneCandidates(rawInput: string): string[] {
    const trimmed = rawInput.trim();
    const candidates = new Set<string>([trimmed]);
    const digitsOnly = trimmed.replace(/[^\d]/g, '');
    if (digitsOnly.length >= 6) {
      candidates.add(digitsOnly);
      candidates.add(`+${digitsOnly}`);
      if (digitsOnly.startsWith('00967') && digitsOnly.length > 5) {
        const local = digitsOnly.slice(5);
        candidates.add(local);
        candidates.add(`0${local}`);
        candidates.add(`967${local}`);
        candidates.add(`+967${local}`);
      } else if (digitsOnly.startsWith('967') && digitsOnly.length > 3) {
        const local = digitsOnly.slice(3);
        candidates.add(local);
        candidates.add(`0${local}`);
        candidates.add(`967${local}`);
        candidates.add(`+967${local}`);
      } else if (digitsOnly.startsWith('0') && digitsOnly.length > 1) {
        const local = digitsOnly.slice(1);
        candidates.add(local);
        candidates.add(`967${local}`);
        candidates.add(`+967${local}`);
      } else {
        candidates.add(`0${digitsOnly}`);
        candidates.add(`967${digitsOnly}`);
        candidates.add(`+967${digitsOnly}`);
      }
    }
    return Array.from(candidates);
  }

  private static sanitizeUsageRecord(
    usage: any,
    restoredByMap?: Map<string, { id: string; name: string }>
  ) {
    const customerName = usage.customer
      ? `${usage.customer.firstName || ''} ${usage.customer.lastName || ''}`.trim()
      : null;
    const restoredByInfo =
      usage.restoredBy && restoredByMap ? restoredByMap.get(usage.restoredBy) : undefined;

    return {
      id: usage.id,
      customerId: usage.customerId,
      promotionType: usage.promotionType,
      orderId: usage.orderId,
      reservationId: usage.reservationId,
      costBearer: usage.costBearer,
      originalShippingAmount: TaxMath.toNumber(usage.originalShippingAmount),
      discountAmount: TaxMath.toNumber(usage.discountAmount),
      platformSubsidy: TaxMath.toNumber(usage.platformSubsidy),
      sellerContribution: TaxMath.toNumber(usage.sellerContribution),
      sellerDeliveryReimbursement: TaxMath.toNumber(usage.sellerDeliveryReimbursement),
      status: usage.status,
      consumedAt: usage.consumedAt instanceof Date ? usage.consumedAt.toISOString() : usage.consumedAt,
      restoredAt: usage.restoredAt instanceof Date ? usage.restoredAt.toISOString() : usage.restoredAt,
      restoredBy: usage.restoredBy,
      restoredByName: restoredByInfo?.name || null,
      restorationReason: usage.restorationReason,
      customer: usage.customer
        ? {
            id: usage.customer.id,
            name: customerName || usage.customer.email || usage.customer.phone || usage.customer.id,
            firstName: usage.customer.firstName,
            lastName: usage.customer.lastName,
            phone: usage.customer.phone,
            email: usage.customer.email,
          }
        : null,
      order: usage.order
        ? {
            id: usage.order.id,
            orderNumber: usage.order.orderNumber,
            status: usage.order.status,
            subtotal: TaxMath.toNumber(usage.order.subtotal),
            deliveryFee: TaxMath.toNumber(usage.order.deliveryFee),
            total: TaxMath.toNumber(usage.order.total),
          }
        : null,
    };
  }

  /**
   * Lists real first-order free shipping usage records for the Admin Restoration UI.
   * Supports search by usageId, customerId, phone, email, customer name, or orderNumber.
   */
  public static async listPromotionUsages(params: {
    search?: string;
    status?: string;
    limit?: number;
  } = {}): Promise<any[]> {
    const safeLimit = Math.min(100, Math.max(1, Number(params.limit) || 25));
    const where: any = {
      promotionType: 'FIRST_ORDER_FREE_SHIPPING',
    };

    const normalizedStatus = params.status?.trim().toUpperCase();
    if (normalizedStatus && normalizedStatus !== 'ALL') {
      where.status = normalizedStatus;
    }

    const search = params.search?.trim();
    if (search) {
      const phoneCandidates = this.buildPhoneCandidates(search);
      where.OR = [
        { id: search },
        { customerId: search },
        { orderId: search },
        { order: { orderNumber: { contains: search, mode: 'insensitive' } } },
        { customer: { email: { contains: search, mode: 'insensitive' } } },
        { customer: { phone: { in: phoneCandidates } } },
        { customer: { phone: { contains: search } } },
        { customer: { firstName: { contains: search, mode: 'insensitive' } } },
        { customer: { lastName: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const usages = await prisma.promotionUsage.findMany({
      where,
      take: safeLimit,
      orderBy: [{ consumedAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        customerId: true,
        promotionType: true,
        orderId: true,
        reservationId: true,
        costBearer: true,
        originalShippingAmount: true,
        discountAmount: true,
        platformSubsidy: true,
        sellerContribution: true,
        sellerDeliveryReimbursement: true,
        status: true,
        consumedAt: true,
        restoredAt: true,
        restoredBy: true,
        restorationReason: true,
        customer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            email: true,
          },
        },
        order: {
          select: {
            id: true,
            orderNumber: true,
            status: true,
            subtotal: true,
            deliveryFee: true,
            total: true,
          },
        },
      },
    });

    const restoredByIds = Array.from(
      new Set(usages.map((u) => u.restoredBy).filter((id): id is string => Boolean(id)))
    );
    const restoredByMap = new Map<string, { id: string; name: string }>();
    if (restoredByIds.length > 0) {
      const admins = await prisma.user.findMany({
        where: { id: { in: restoredByIds } },
        select: { id: true, firstName: true, lastName: true, email: true },
      });
      for (const a of admins) {
        restoredByMap.set(a.id, {
          id: a.id,
          name: `${a.firstName || ''} ${a.lastName || ''}`.trim() || a.email || a.id,
        });
      }
    }

    return usages.map((u) => this.sanitizeUsageRecord(u, restoredByMap));
  }

  /**
   * Admin-only exceptional restoration of first-order free shipping eligibility.
   * Accepts either an explicit usageId or a customerId (UUID / phone / email).
   * Requires elevated RBAC and an immutable sanitized audit log entry.
   */
  public static async restorePromotionUsage(params: {
    actorId: string;
    usageId?: string;
    customerId?: string;
    reason: string;
  }): Promise<any> {
    const trimmedReason = params.reason?.trim() || '';
    if (trimmedReason.length < 5) {
      throw new AppError('سبب إعادة منح العرض إلزامي ويجب أن لا يقل عن 5 أحرف للتوثيق المحاسبي', 400);
    }

    const usageId = params.usageId?.trim() || '';
    const customerIdentifier = params.customerId?.trim() || '';

    if (!usageId && !customerIdentifier) {
      throw new AppError('يجب إدخال معرّف سجل الاستخدام أو معرّف العميل / رقم الهاتف', 400);
    }

    const usageSelect = {
      id: true,
      customerId: true,
      promotionType: true,
      orderId: true,
      reservationId: true,
      costBearer: true,
      originalShippingAmount: true,
      discountAmount: true,
      platformSubsidy: true,
      sellerContribution: true,
      sellerDeliveryReimbursement: true,
      status: true,
      consumedAt: true,
      restoredAt: true,
      restoredBy: true,
      restorationReason: true,
      customer: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          phone: true,
          email: true,
        },
      },
      order: {
        select: {
          id: true,
          orderNumber: true,
          status: true,
          subtotal: true,
          deliveryFee: true,
          total: true,
        },
      },
    } as const;

    let usage: any = null;

    if (usageId) {
      usage = await prisma.promotionUsage.findUnique({
        where: { id: usageId },
        select: usageSelect,
      });

      if (!usage || usage.promotionType !== 'FIRST_ORDER_FREE_SHIPPING') {
        throw new AppError('سجل استخدام عرض الشحن المجاني للطلب الأول غير موجود', 404);
      }
    } else {
      const phoneCandidates = this.buildPhoneCandidates(customerIdentifier);
      const user = await prisma.user.findFirst({
        where: {
          OR: [
            { id: customerIdentifier },
            { email: { equals: customerIdentifier, mode: 'insensitive' } },
            { phone: { in: phoneCandidates } },
          ],
        },
        select: { id: true, firstName: true, lastName: true, phone: true, email: true },
      });

      if (!user) {
        throw new AppError('لم يتم العثور على عميل مطابق للمعرف أو رقم الهاتف أو البريد المدخل', 404);
      }

      usage = await prisma.promotionUsage.findFirst({
        where: {
          customerId: user.id,
          promotionType: 'FIRST_ORDER_FREE_SHIPPING',
          status: 'CONSUMED',
        },
        orderBy: [{ consumedAt: 'desc' }, { createdAt: 'desc' }],
        select: usageSelect,
      });

      if (!usage) {
        const latestUsage = await prisma.promotionUsage.findFirst({
          where: {
            customerId: user.id,
            promotionType: 'FIRST_ORDER_FREE_SHIPPING',
          },
          orderBy: [{ consumedAt: 'desc' }, { createdAt: 'desc' }],
          select: { id: true, status: true },
        });
        if (latestUsage) {
          throw new AppError(
            `لا يوجد سجل استخدام مستهلك قابل للاستعادة لهذا العميل (آخر سجل بحالة: ${latestUsage.status})`,
            400
          );
        }
        throw new AppError('لا يوجد سجل استخدام لعرض الشحن المجاني للطلب الأول لهذا العميل', 404);
      }
    }

    if (usage.status !== 'CONSUMED') {
      throw new AppError(`لا يمكن تعديل حالة الاستخدام الحالية (${usage.status})`, 400);
    }

    const sanitizedPrevious = this.sanitizeUsageRecord(usage);

    const restored = await prisma.$transaction(async (tx) => {
      const updateResult = await tx.promotionUsage.updateMany({
        where: { id: usage.id, status: 'CONSUMED' },
        data: {
          status: 'RESTORED',
          restoredAt: new Date(),
          restoredBy: params.actorId,
          restorationReason: trimmedReason,
        },
      });

      if (updateResult.count === 0) {
        throw new AppError('تم تعديل حالة هذا السجل مسبقاً. يرجى تحديث القائمة والمحاولة مجدداً', 409);
      }

      const updated = await tx.promotionUsage.findUniqueOrThrow({
        where: { id: usage.id },
        select: usageSelect,
      });

      const sanitizedNew = this.sanitizeUsageRecord(updated);

      // Immutable sanitized Audit Log (no sensitive user fields like passwordHash)
      await tx.promotionConfigAuditLog.create({
        data: {
          actorId: params.actorId,
          promotionType: 'FIRST_ORDER_FREE_SHIPPING',
          action: 'RESTORE_PROMOTION_USAGE',
          reason: trimmedReason,
          previousValue: JSON.stringify(sanitizedPrevious),
          newValue: JSON.stringify(sanitizedNew),
        },
      });

      return sanitizedNew;
    });

    return restored;
  }
}

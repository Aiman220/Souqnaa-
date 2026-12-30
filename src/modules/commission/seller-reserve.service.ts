/**
 * SOUQNAA Marketplace — Authoritative Seller Reserve Holding & Release Engine
 * Manages risk-based reserve allocations for confirmed prepaid orders ONLY,
 * strictly enforcing a 72-hour (3-day) post-delivery holding period, dispute/refund/
 * reversal protections, FIFO debt recovery, and auditable reserve releases.
 * Version: 2.2.0
 */

import { prisma } from '../../database/prisma';
import { Prisma } from '@prisma/client';
import { AppError } from '../../middleware/error.middleware';
import { SocketService } from '../../services/websocket/socket.service';
import { notificationEventBus } from '../notifications/services/event-bus';
import { NotificationEventFactory } from '../notifications/events/domain-events';
import { remoteConfigService } from '../remote-config/remote-config.service';
import { SellerFinancialRiskService } from './seller-financial-risk.service';
import { TaxMath } from '../tax/tax.math';
import {
  RESERVE_POLICY_VERSION,
  RESERVE_HOLDING_HOURS,
  RESERVE_HOLDING_DAYS,
  RESERVE_HOLDING_MS,
  ACTIVE_REFUND_HOLD_STATUSES,
  isOrderEligibleForReserve,
  calculateReleaseEligibleAt,
  formatReservePercentLabel,
  formatReserveDurationAr,
  ReservePaymentSnapshot,
} from './seller-reserve-policy';

export {
  RESERVE_POLICY_VERSION,
  RESERVE_HOLDING_HOURS,
  RESERVE_HOLDING_DAYS,
  RESERVE_HOLDING_MS,
  isOrderEligibleForReserve,
  calculateReleaseEligibleAt,
};

export interface ReserveAllocationResult {
  allocationId: string;
  sellerId: string;
  settlementId?: string;
  amount: number;
  reservePercentage: number;
  holdingDays: number;
  holdingHours: number;
  releaseEligibleAt: Date;
  status: string;
}

export interface EffectiveReservePolicy {
  enabled: boolean;
  reservePercentage: number;
  holdingDays: number;
  holdingHours: number;
  policyVersion: string;
  riskTier: string;
}

export class SellerReserveService {
  public static readonly POLICY_VERSION = RESERVE_POLICY_VERSION;
  public static readonly HOLDING_HOURS = RESERVE_HOLDING_HOURS;
  public static readonly HOLDING_DAYS = RESERVE_HOLDING_DAYS;
  public static readonly HOLDING_MS = RESERVE_HOLDING_MS;

  public static isOrderEligibleForReserve(payment?: ReservePaymentSnapshot | null): boolean {
    return isOrderEligibleForReserve(payment);
  }

  public static calculateReleaseEligibleAt(qualifyingDeliveredAt: Date): Date {
    return calculateReleaseEligibleAt(qualifyingDeliveredAt);
  }

  /**
   * Single authoritative reserve policy resolver shared by OrderStateMachine,
   * SettlementEngine, Admin endpoints, Seller Dashboard, Finance & Wallet.
   *
   * - Gates NEW reserve creation consistently via `seller_financial_risk_enabled`
   *   AND `seller_risk_based_reserve_enabled`.
   * - Preserves the existing configured reserve percentage per seller/system.
   * - Strictly enforces a 72-hour (3-day) holding period from qualifying delivery.
   */
  public static async resolveEffectiveReservePolicy(
    tx: any,
    sellerId: string
  ): Promise<EffectiveReservePolicy> {
    const [riskProfile, thresholds, riskEnabled, riskBasedReserveEnabled] = await Promise.all([
      tx.sellerRiskProfile.findUnique({ where: { sellerId } }),
      SellerFinancialRiskService.getRiskThresholds(),
      remoteConfigService.isFeatureActive('seller_financial_risk_enabled'),
      remoteConfigService.isFeatureActive('seller_risk_based_reserve_enabled'),
    ]);

    const enabled = Boolean(riskEnabled && riskBasedReserveEnabled);
    const holdingDays = RESERVE_HOLDING_DAYS;
    const holdingHours = RESERVE_HOLDING_HOURS;
    const riskTier = String(riskProfile?.riskTier ?? 'NORMAL');

    if (!enabled) {
      return {
        enabled: false,
        reservePercentage: 0,
        holdingDays,
        holdingHours,
        policyVersion: RESERVE_POLICY_VERSION,
        riskTier,
      };
    }

    const rawReservePercentage = riskProfile?.reservePercentage ?? thresholds.baseReservePercentage;
    const reserveDec = TaxMath.toDecimal(rawReservePercentage);
    if (
      (typeof rawReservePercentage === 'number' && !Number.isFinite(rawReservePercentage)) ||
      reserveDec.lt(0) ||
      reserveDec.gt(thresholds.maxReservePercentage)
    ) {
      throw new AppError('نسبة الاحتياطي المسجلة غير صالحة للتسوية.', 409, 'INVALID_SELLER_RESERVE_POLICY');
    }

    return {
      enabled: true,
      reservePercentage: TaxMath.toNumber(reserveDec, 8),
      holdingDays,
      holdingHours,
      policyVersion: RESERVE_POLICY_VERSION,
      riskTier,
    };
  }

  /**
   * Calculates required reserve with exact rounding: netSettlement * percentage
   */
  public static calculateRequiredReserve(
    amount: number | Prisma.Decimal,
    percentage: number | Prisma.Decimal = 0.10
  ): number {
    return TaxMath.multiply(amount, percentage, 2);
  }

  /**
   * Creates an authoritative reserve allocation from an eligible seller settlement.
   * Atomic, idempotent, and non-duplicative.
   */
  public static async allocateReserveFromSettlement(
    tx: any,
    params: {
      sellerId: string;
      settlementId: string;
      eligibleSettlementAmount: number;
      reservePercentage: number;
      reserveAmountOverride?: number;
      holdingDays?: number;
      qualifyingDeliveredAt?: Date;
      riskTier: string;
      currency?: string;
      metadata?: Record<string, any>;
    }
  ): Promise<ReserveAllocationResult> {
    const {
      sellerId,
      settlementId,
      eligibleSettlementAmount,
      reservePercentage,
      reserveAmountOverride,
      qualifyingDeliveredAt,
      riskTier,
      currency = 'YER',
      metadata,
    } = params;
    // Unified policy: holding period is strictly 72 hours (3 days) from qualifying delivery
    const holdingDays = RESERVE_HOLDING_DAYS;
    const deliveredAt = qualifyingDeliveredAt instanceof Date && Number.isFinite(qualifyingDeliveredAt.getTime())
      ? qualifyingDeliveredAt
      : new Date();

    // Guard against negative or zero allocation
    if (eligibleSettlementAmount <= 0 || reservePercentage <= 0) {
      return {
        allocationId: '',
        sellerId,
        settlementId,
        amount: 0,
        reservePercentage: 0,
        holdingDays,
        holdingHours: RESERVE_HOLDING_HOURS,
        releaseEligibleAt: deliveredAt,
        status: 'SKIPPED',
      };
    }

    const idempotencyKey = `reserve:settlement:${settlementId}`;
    const existing = await tx.sellerReserveAllocation.findFirst({
      where: { OR: [{ idempotencyKey }, { settlementId }] },
    });
    if (existing) {
      return {
        allocationId: existing.id,
        sellerId: existing.sellerId,
        settlementId: existing.settlementId,
        amount: TaxMath.toNumber(existing.amount),
        reservePercentage: TaxMath.toNumber(existing.reservePercentage, 8),
        holdingDays: existing.holdingDays,
        holdingHours: existing.holdingDays * 24,
        releaseEligibleAt: existing.releaseEligibleAt,
        status: existing.status,
      };
    }

    const calculatedReserve = reserveAmountOverride === undefined
      ? TaxMath.multiply(eligibleSettlementAmount, reservePercentage, 2)
      : TaxMath.round(reserveAmountOverride);
    const releaseEligibleAt = calculateReleaseEligibleAt(deliveredAt);
    const pctLabel = formatReservePercentLabel(reservePercentage);
    const durationLabel = formatReserveDurationAr(holdingDays, RESERVE_HOLDING_HOURS);

    const allocation = await tx.sellerReserveAllocation.create({
      data: {
        sellerId,
        settlementId,
        idempotencyKey,
        amount: calculatedReserve,
        currency,
        reservePercentage,
        riskTier,
        holdingDays,
        releaseEligibleAt,
        status: 'RESERVED',
        reason: `استقطاع احتياطي مالي بنسبة ${pctLabel}% لمدة ${durationLabel} من التسليم لتغطية التزامات الاسترجاع المحتملة`,
        metadata: JSON.stringify({
          eligibleSettlementAmount,
          settlementId,
          holdingHours: RESERVE_HOLDING_HOURS,
          deliveredAt: deliveredAt.toISOString(),
          policyVersion: RESERVE_POLICY_VERSION,
          ...(metadata || {}),
          createdAt: new Date().toISOString(),
        }),
      },
    });

    // Update SellerRiskProfile totalReservedBalance
    await tx.sellerRiskProfile.upsert({
      where: { sellerId },
      create: {
        sellerId,
        riskTier: (riskTier as any) || 'NORMAL',
        reservePercentage,
        reserveHoldingDays: holdingDays,
        totalReservedBalance: calculatedReserve,
        policyVersion: RESERVE_POLICY_VERSION,
      },
      update: {
        totalReservedBalance: { increment: calculatedReserve },
        lastEvaluatedAt: new Date(),
      },
    });

    return {
      allocationId: allocation.id,
      sellerId,
      settlementId,
      amount: calculatedReserve,
      reservePercentage,
      holdingDays,
      holdingHours: RESERVE_HOLDING_HOURS,
      releaseEligibleAt,
      status: allocation.status,
    };
  }

  /**
   * Creates an authoritative reserve allocation from a delivered, confirmed prepaid order.
   * Strictly rejects COD and unpaid/unconfirmed prepaid orders.
   * Holding period is strictly 72 hours (3 days) from qualifying order delivery.
   */
  public static async allocateReserveFromDeliveredOrder(
    tx: any,
    params: {
      sellerId: string;
      sellerOrderId: string;
      orderNumber: string;
      payoutAmount: number;
      reserveAmount: number;
      reservePercentage: number;
      holdingDays?: number;
      deliveredAt?: Date;
      currency?: string;
    }
  ): Promise<ReserveAllocationResult> {
    const {
      sellerId,
      sellerOrderId,
      orderNumber,
      payoutAmount,
      reserveAmount,
      reservePercentage,
      deliveredAt: explicitDeliveredAt,
      currency = 'YER',
    } = params;
    // Unified policy: holding period is strictly 72 hours (3 days) from qualifying delivery
    const holdingDays = RESERVE_HOLDING_DAYS;

    if (reserveAmount <= 0 || reservePercentage <= 0) {
      return {
        allocationId: '',
        sellerId,
        amount: 0,
        reservePercentage: 0,
        holdingDays,
        holdingHours: RESERVE_HOLDING_HOURS,
        releaseEligibleAt: explicitDeliveredAt ?? new Date(),
        status: 'SKIPPED',
      };
    }

    // Enforce prepaid confirmed payment eligibility directly inside the transaction
    const sourceOrder = await tx.sellerOrder.findUnique({
      where: { id: sellerOrderId },
      select: {
        id: true,
        status: true,
        deliveredAt: true,
        order: {
          select: {
            payment: {
              select: { method: true, status: true, paidAt: true },
            },
          },
        },
      },
    });
    if (sourceOrder && !isOrderEligibleForReserve(sourceOrder.order?.payment)) {
      return {
        allocationId: '',
        sellerId,
        amount: 0,
        reservePercentage: 0,
        holdingDays,
        holdingHours: RESERVE_HOLDING_HOURS,
        releaseEligibleAt: sourceOrder.deliveredAt ?? explicitDeliveredAt ?? new Date(),
        status: 'SKIPPED',
      };
    }

    const idempotencyKey = `reserve:seller-order:${sellerOrderId}`;
    const existing = await tx.sellerReserveAllocation.findFirst({
      where: {
        OR: [
          { originatingSellerOrderId: sellerOrderId },
          // Compatibility lookup for pre-migration allocations. New records
          // always use the structured foreign key and idempotency key.
          { sellerId, reason: { endsWith: `#${orderNumber}` } },
        ],
      },
    });

    if (existing) {
      return {
        allocationId: existing.id,
        sellerId: existing.sellerId,
        settlementId: existing.settlementId,
        amount: TaxMath.toNumber(existing.amount),
        reservePercentage: TaxMath.toNumber(existing.reservePercentage, 8),
        holdingDays: existing.holdingDays,
        holdingHours: existing.holdingDays * 24,
        releaseEligibleAt: existing.releaseEligibleAt,
        status: existing.status,
      };
    }

    const qualifyingDeliveredAt =
      (explicitDeliveredAt instanceof Date && Number.isFinite(explicitDeliveredAt.getTime())
        ? explicitDeliveredAt
        : null) ??
      (sourceOrder?.deliveredAt instanceof Date && Number.isFinite(sourceOrder.deliveredAt.getTime())
        ? sourceOrder.deliveredAt
        : null) ??
      new Date();
    const releaseEligibleAt = calculateReleaseEligibleAt(qualifyingDeliveredAt);
    const pctLabel = formatReservePercentLabel(reservePercentage);
    const durationLabel = formatReserveDurationAr(holdingDays, RESERVE_HOLDING_HOURS);

    const allocation = await tx.sellerReserveAllocation.create({
      data: {
        sellerId,
        originatingSellerOrderId: sellerOrderId,
        idempotencyKey,
        amount: reserveAmount,
        currency,
        reservePercentage,
        riskTier: 'NORMAL',
        holdingDays,
        releaseEligibleAt,
        status: 'RESERVED',
        reason: `احتياطي ضمان الالتزامات (${pctLabel}% لمدة ${durationLabel} من التسليم) للطلب #${orderNumber}`,
        metadata: JSON.stringify({
          sellerOrderId,
          orderNumber,
          payoutAmount,
          reserveAmount,
          holdingHours: RESERVE_HOLDING_HOURS,
          deliveredAt: qualifyingDeliveredAt.toISOString(),
          policyVersion: RESERVE_POLICY_VERSION,
          paymentMethod: sourceOrder?.order?.payment?.method ?? null,
          paymentStatus: sourceOrder?.order?.payment?.status ?? null,
          createdAt: new Date().toISOString(),
        }),
      },
    });

    // Update SellerRiskProfile totalReservedBalance
    await tx.sellerRiskProfile.upsert({
      where: { sellerId },
      create: {
        sellerId,
        riskTier: 'NORMAL',
        reservePercentage,
        reserveHoldingDays: holdingDays,
        totalReservedBalance: reserveAmount,
        policyVersion: RESERVE_POLICY_VERSION,
      },
      update: {
        totalReservedBalance: { increment: reserveAmount },
        lastEvaluatedAt: new Date(),
      },
    });

    return {
      allocationId: allocation.id,
      sellerId,
      amount: reserveAmount,
      reservePercentage,
      holdingDays,
      holdingHours: RESERVE_HOLDING_HOURS,
      releaseEligibleAt,
      status: allocation.status,
    };
  }

  /**
   * Processes mature reserves whose holding period has elapsed.
   * Releases undisputed funds to seller available balance or applies to confirmed debt.
   */
  public static async processEligibleReserveReleases(adminUserId?: string): Promise<{
    processedCount: number;
    releasedAmount: number;
    appliedToDebtAmount: number;
    failedCount: number;
    allocations: any[];
  }> {
    // IMPORTANT: Do NOT gate the release of ALREADY-CREATED mature reserves behind
    // `seller_financial_risk_enabled`. Disabling that flag stops NEW reserve withholding,
    // but existing mature seller funds must still be released when eligible unless a
    // legitimate dispute or debt applies.
    const now = new Date();

    // Find all mature allocations
    const matureAllocations = await prisma.sellerReserveAllocation.findMany({
      where: {
        status: { in: ['RESERVED', 'EXTENDED', 'DISPUTED'] },
        releaseEligibleAt: { lte: now },
      },
      include: {
        seller: {
          include: {
            balance: true,
            user: { select: { id: true, firstName: true, lastName: true } },
            outstandings: {
              where: { status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
              orderBy: { createdAt: 'asc' },
            },
            disputes: {
              where: { status: { in: ['OPEN', 'UNDER_REVIEW'] } },
            },
          },
        },
      },
    });

    let processedCount = 0;
    let failedCount = 0;
    let releasedAmountDec = new Prisma.Decimal(0);
    let appliedToDebtAmountDec = new Prisma.Decimal(0);
    const processedAllocations: any[] = [];

    for (const alloc of matureAllocations) {
      let didProcess = false;
      let releasedForSeller = 0;
      let appliedDebtForSeller = 0;
      try {
        await prisma.$transaction(async (tx) => {
          // Concurrency safeguard: acquire row-level lock and re-verify status post-lock
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "SellerReserveAllocation" WHERE "id" = ${alloc.id} FOR UPDATE
          `;

          const freshAlloc = await tx.sellerReserveAllocation.findUnique({
            where: { id: alloc.id },
          });
          if (
            !freshAlloc ||
            !['RESERVED', 'EXTENDED', 'DISPUTED'].includes(freshAlloc.status) ||
            freshAlloc.releaseEligibleAt > now
          ) {
            // Concurrency safety: Already released or modified by concurrent cycle/admin
            return;
          }

          // 1. Hold if seller has any open/under-review disputes
          const activeDisputes = await tx.dispute.findMany({
            where: {
              sellerId: freshAlloc.sellerId,
              status: { in: ['OPEN', 'UNDER_REVIEW'] },
            },
            select: { id: true },
          });
          if (activeDisputes.length > 0) {
            await tx.sellerReserveAllocation.updateMany({
              where: { id: freshAlloc.id, status: freshAlloc.status },
              data: {
                status: 'DISPUTED',
                reason: `تعليق الإفراج عن الاحتياطي لوجود نزاعات قائمة مفتوحة (${activeDisputes.length} نزاع)`,
              },
            });
            return;
          }

          // 2. Protect against reversed originating settlement
          if (freshAlloc.settlementId) {
            const settlement = await tx.settlement.findUnique({
              where: { id: freshAlloc.settlementId },
              select: { status: true },
            });
            if (settlement && settlement.status === 'REVERSED') {
              await tx.sellerReserveAllocation.updateMany({
                where: { id: freshAlloc.id, status: freshAlloc.status },
                data: {
                  status: 'REVERSED',
                  reason: 'إيقاف الإفراج بسبب عكس التسوية المصدرية',
                },
              });
              const rp = await tx.sellerRiskProfile.findUnique({
                where: { sellerId: freshAlloc.sellerId },
                select: { id: true, totalReservedBalance: true },
              });
              if (rp) {
                await tx.sellerRiskProfile.update({
                  where: { id: rp.id },
                  data: {
                    totalReservedBalance: TaxMath.nonNegativeExact(
                      TaxMath.subtractExact(rp.totalReservedBalance, freshAlloc.amount)
                    ),
                    lastEvaluatedAt: new Date(),
                  },
                });
              }
              return;
            }
          }

          // 3. Protect against refunded/returned or active-refund originating order
          if (freshAlloc.originatingSellerOrderId) {
            const srcOrder = await tx.sellerOrder.findUnique({
              where: { id: freshAlloc.originatingSellerOrderId },
              select: {
                id: true,
                status: true,
                refundRequests: {
                  where: { status: { in: ACTIVE_REFUND_HOLD_STATUSES as any } },
                  select: { id: true, status: true },
                },
              },
            });
            if (srcOrder && ['REFUNDED', 'RETURNED'].includes(String(srcOrder.status))) {
              await tx.sellerReserveAllocation.updateMany({
                where: { id: freshAlloc.id, status: freshAlloc.status },
                data: {
                  status: 'REVERSED',
                  reason: `عكس/إلغاء الاحتياطي نظراً لاسترجاع/رد الطلب المصدري (${srcOrder.status})`,
                },
              });
              const rp = await tx.sellerRiskProfile.findUnique({
                where: { sellerId: freshAlloc.sellerId },
                select: { id: true, totalReservedBalance: true },
              });
              if (rp) {
                await tx.sellerRiskProfile.update({
                  where: { id: rp.id },
                  data: {
                    totalReservedBalance: TaxMath.nonNegativeExact(
                      TaxMath.subtractExact(rp.totalReservedBalance, freshAlloc.amount)
                    ),
                    lastEvaluatedAt: new Date(),
                  },
                });
              }
              return;
            }
            if (srcOrder && (srcOrder.refundRequests || []).length > 0) {
              // Hold release until active refund request resolves
              return;
            }
          }

          let remainingReserveDec = TaxMath.toDecimal(freshAlloc.amount);
          if (remainingReserveDec.lte(0)) {
            throw new AppError(
              `مبلغ الاحتياطي غير صالح للإفراج (${remainingReserveDec.toFixed(2)})`,
              409,
              'INVALID_RESERVE_ALLOCATION_AMOUNT'
            );
          }
          let appliedDebtDec = new Prisma.Decimal(0);

          const sellerBalance = await tx.sellerBalance.findUnique({
            where: { sellerId: freshAlloc.sellerId },
          });
          if (!sellerBalance) {
            throw new AppError('محفظة البائع غير موجودة لمعالجة الإفراج عن الاحتياطي', 409, 'SELLER_BALANCE_MISSING');
          }
          // Serialize reserve recovery for this seller before reading debt rows.
          await tx.$queryRaw`SELECT "id" FROM "SellerBalance" WHERE "id" = ${sellerBalance.id} FOR UPDATE`;

          const durationLabel = formatReserveDurationAr(freshAlloc.holdingDays);
          // Check if seller has confirmed collectible debt (strict deterministic FIFO)
          // RESV-002: Query fresh debts inside transaction to avoid stale pre-fetched debt snapshots
          const openDebts = await tx.sellerOutstanding.findMany({
            where: {
              sellerId: freshAlloc.sellerId,
              status: { in: ['OPEN', 'PARTIALLY_PAID'] },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          });

          if (openDebts.length > 0) {
            for (const debt of openDebts) {
              if (remainingReserveDec.lte(0)) break;

              const debtRemainingDec = TaxMath.toDecimal(debt.remainingAmount);
              const payableDec = Prisma.Decimal.min(remainingReserveDec, debtRemainingDec);
              const newPaidDec = TaxMath.addExact(debt.paidAmount, payableDec);
              const newRemainingDec = TaxMath.subtractExact(debtRemainingDec, payableDec);
              const newStatus = newRemainingDec.lte(0.001) ? 'PAID' : 'PARTIALLY_PAID';
              const payable = TaxMath.toNumber(payableDec);

              await tx.sellerOutstanding.update({
                where: { id: debt.id },
                data: {
                  paidAmount: newPaidDec,
                  remainingAmount: TaxMath.nonNegativeExact(newRemainingDec),
                  status: newStatus,
                },
              });

              // Create DebtRecoveryAllocation
              await tx.debtRecoveryAllocation.create({
                data: {
                  sellerId: freshAlloc.sellerId,
                  outstandingId: debt.id,
                  amount: payableDec,
                  currency: freshAlloc.currency,
                  recoveredFrom: 'RESERVE',
                  transactionRef: freshAlloc.id,
                  idempotencyKey: `reserve:debt:${freshAlloc.id}:${debt.id}`,
                  notes: `استيفاء مديونية تلقائي (FIFO) من الاحتياطي المنتهي فترة حجزه (${durationLabel})`,
                },
              });

              // Ledger entry
              await tx.sellerTransaction.create({
                data: {
                  sellerBalanceId: sellerBalance.id,
                  amount: payableDec,
                  type: 'OUTSTANDING_PAYMENT',
                  referenceId: freshAlloc.id,
                  idempotencyKey: `reserve:debt:${freshAlloc.id}:${debt.id}`,
                  description: `سداد مديونية عبر الاحتياطي المنتهي فترة حجزه (${payable} ${freshAlloc.currency})`,
                },
              });

              await tx.sellerBalance.update({
                where: { id: sellerBalance.id },
                data: {
                  outstandingCommission: { decrement: payableDec },
                },
              });

              remainingReserveDec = TaxMath.subtractExact(remainingReserveDec, payableDec);
              appliedDebtDec = TaxMath.addExact(appliedDebtDec, payableDec);
            }
          }

          // Release remaining reserve to seller available balance
          let releasedDec = new Prisma.Decimal(0);
          if (remainingReserveDec.gt(0)) {
            releasedDec = remainingReserveDec;
            await tx.sellerBalance.update({
              where: { id: sellerBalance.id },
              data: {
                availableBalance: { increment: releasedDec },
              },
            });

            await tx.sellerTransaction.create({
              data: {
                sellerBalanceId: sellerBalance.id,
                amount: releasedDec,
                type: 'CREDIT',
                referenceId: freshAlloc.id,
                idempotencyKey: `reserve:release:${freshAlloc.id}`,
                description: `إفراج عن الاحتياطي المالي بعد انقضاء فترة الحجز (${durationLabel}) - مرجع: ${freshAlloc.id.substring(0, 8)}`,
              },
            });
          }

          const appliedDebt = TaxMath.toNumber(appliedDebtDec);
          const released = TaxMath.toNumber(releasedDec);

          // Update allocation record
          const updatedAlloc = await tx.sellerReserveAllocation.update({
            where: { id: freshAlloc.id },
            data: {
              status: appliedDebtDec.gt(0) && remainingReserveDec.lte(0) ? 'APPLIED_TO_DEBT' : 'RELEASED',
              releasedAt: new Date(),
              releasedByAdminId: adminUserId || 'SYSTEM_AUTO_RELEASE',
              appliedToDebtAt: appliedDebtDec.gt(0) ? new Date() : null,
              reason: appliedDebtDec.gt(0)
                ? `تم تطبيق ${appliedDebt} ر.ي لسداد المديونية (FIFO) والإفراج عن ${released} ر.ي للرصيد المتاح`
                : `إفراج دوري نظامي بعد اكتمال فترة الحجز (${durationLabel})`,
            },
          });

          // Decrement totalReservedBalance in SellerRiskProfile safely (clamped >= 0)
          const riskProfile = await tx.sellerRiskProfile.findUnique({
            where: { sellerId: freshAlloc.sellerId },
            select: { id: true, totalReservedBalance: true },
          });
          if (riskProfile) {
            const nextReserved = TaxMath.nonNegativeExact(
              TaxMath.subtractExact(riskProfile.totalReservedBalance, freshAlloc.amount)
            );
            await tx.sellerRiskProfile.update({
              where: { id: riskProfile.id },
              data: {
                totalReservedBalance: nextReserved,
                totalDebtRecovered: { increment: appliedDebtDec },
                lastEvaluatedAt: new Date(),
              },
            });
          }

          // Validate AuditLog userId FK safely while preserving exact actor in details JSON
          let auditUserId: string | null = null;
          if (
            adminUserId &&
            adminUserId !== 'SYSTEM_SCHEDULER' &&
            adminUserId !== 'SYSTEM_AUTO_RELEASE' &&
            adminUserId !== 'SYSTEM'
          ) {
            const exists = await tx.user.findUnique({
              where: { id: adminUserId },
              select: { id: true },
            });
            if (exists) auditUserId = exists.id;
          } else if (alloc.seller.user?.id) {
            auditUserId = alloc.seller.user.id;
          }

          // Audit log
          await tx.auditLog.create({
            data: {
              userId: auditUserId,
              action: appliedDebtDec.gt(0) ? 'SELLER_RESERVE_APPLIED_AND_RELEASED' : 'SELLER_RESERVE_RELEASED_AUTO',
              resource: 'sellers',
              details: JSON.stringify({
                allocationId: freshAlloc.id,
                sellerId: freshAlloc.sellerId,
                actor: adminUserId || 'SYSTEM_AUTO_RELEASE',
                originalAmount: TaxMath.toNumber(freshAlloc.amount),
                appliedDebt,
                releasedAmount: released,
                idempotencyKey: `reserve:release:${freshAlloc.id}`,
                timestamp: new Date().toISOString(),
              }),
            },
          });

          if (appliedDebtDec.gt(0)) {
            await SellerFinancialRiskService.evaluateAndApplyRestrictions(tx, freshAlloc.sellerId);
          }

          processedCount++;
          releasedForSeller = released;
          appliedDebtForSeller = appliedDebt;
          releasedAmountDec = TaxMath.addExact(releasedAmountDec, releasedDec);
          appliedToDebtAmountDec = TaxMath.addExact(appliedToDebtAmountDec, appliedDebtDec);
          processedAllocations.push(updatedAlloc);
          didProcess = true;
        });
      } catch (allocErr) {
        failedCount++;
        console.error(`[SellerReserveService] Failed to release reserve allocation ${alloc.id}:`, allocErr);
        continue;
      }

      // Real-time notification to seller (both reserve event and generic finance refresh)
      try {
        const userId = alloc.seller.user?.id;
        if (didProcess && userId) {
          const releasedPayload = {
            allocationId: alloc.id,
            amount: TaxMath.toNumber(alloc.amount),
            releasedAmount: releasedForSeller,
            appliedToDebtAmount: appliedDebtForSeller,
            releasedAt: new Date().toISOString(),
          };
          SocketService.get()?.emitToUser(userId, 'seller:reserve_released', releasedPayload);
          SocketService.get()?.emitToUser(userId, 'seller:finance_updated', {
            source: 'RESERVE_RELEASED',
            ...releasedPayload,
          });
        }
      } catch (_) {}
    }

    return {
      processedCount,
      releasedAmount: TaxMath.toNumber(releasedAmountDec),
      appliedToDebtAmount: TaxMath.toNumber(appliedToDebtAmountDec),
      failedCount,
      allocations: processedAllocations,
    };
  }

  /**
   * Manual administrative reserve adjustment with full maker-checker audit trail.
   */
  public static async manualAdjustReserve(
    adminUserId: string,
    params: {
      allocationId: string;
      action: 'RELEASE' | 'EXTEND' | 'OFFSET_DEBT';
      extendDays?: number;
      reason: string;
    }
  ): Promise<any> {
    const { allocationId, action, extendDays = RESERVE_HOLDING_DAYS, reason } = params;

    if (typeof reason !== 'string' || !reason.trim()) {
      throw new AppError('سبب تعديل الاحتياطي مطلوب إجبارياً للتدقيق المحاسبي', 400);
    }
    if (reason.trim().length > 1000) {
      throw new AppError('سبب تعديل الاحتياطي يتجاوز الحد المسموح به', 400);
    }
    if (action !== 'RELEASE' && action !== 'EXTEND') {
      throw new AppError('إجراء تعديل الاحتياطي غير مدعوم', 400, 'INVALID_RESERVE_ACTION');
    }
    if (action === 'EXTEND' && (!Number.isSafeInteger(extendDays) || extendDays <= 0 || extendDays > 3650)) {
      throw new AppError('عدد أيام التمديد يجب أن يكون عدداً صحيحاً بين 1 و3650', 400);
    }

    return await prisma.$transaction(async (tx) => {
      const allocation = await tx.sellerReserveAllocation.findUnique({ where: { id: allocationId } });
      if (!allocation) {
        throw new AppError('سجل الاحتياطي غير موجود', 404);
      }
      if (!['RESERVED', 'EXTENDED', 'DISPUTED'].includes(allocation.status)) {
        throw new AppError(`لا يمكن تعديل هذا الاحتياطي نظراً لحالته الحالية (${allocation.status})`, 400);
      }

      if (action === 'EXTEND') {
        const newEligibleAt = new Date(allocation.releaseEligibleAt.getTime() + extendDays * 24 * 60 * 60 * 1000);
        const claim = await tx.sellerReserveAllocation.updateMany({
          where: { id: allocationId, status: allocation.status },
          data: {
            status: 'EXTENDED',
            holdingDays: allocation.holdingDays + extendDays,
            releaseEligibleAt: newEligibleAt,
            reason: `تمديد فترة الحجز بقرار إداري (${extendDays} يوماً إضافية): ${reason.trim()}`,
          },
        });
        if (claim.count !== 1) {
          throw new AppError('تم تعديل هذا الاحتياطي بالتزامن. أعد تحميل السجل وحاول مجدداً.', 409, 'RESERVE_ALREADY_PROCESSED');
        }
      } else if (action === 'RELEASE') {
        // Claim the allocation first. A concurrent worker/admin request must
        // not post a second credit; any later failure rolls the claim back.
        const claim = await tx.sellerReserveAllocation.updateMany({
          where: { id: allocationId, status: allocation.status },
          data: {
            status: 'RELEASED',
            releasedAt: new Date(),
            releasedByAdminId: adminUserId,
            reason: `إفراج إداري استثنائي: ${reason.trim()}`,
          },
        });
        if (claim.count !== 1) {
          throw new AppError('تم تعديل هذا الاحتياطي بالتزامن. أعد تحميل السجل وحاول مجدداً.', 409, 'RESERVE_ALREADY_PROCESSED');
        }

        const balance = await tx.sellerBalance.findUnique({ where: { sellerId: allocation.sellerId } });
        if (!balance) {
          throw new AppError('محفظة البائع غير موجودة لمعالجة الإفراج عن الاحتياطي', 409, 'SELLER_BALANCE_MISSING');
        }
        await tx.sellerBalance.update({
          where: { id: balance.id },
          data: { availableBalance: { increment: allocation.amount } },
        });
        await tx.sellerTransaction.create({
          data: {
            sellerBalanceId: balance.id,
            amount: allocation.amount,
            type: 'CREDIT',
            referenceId: allocation.id,
            idempotencyKey: `reserve:release:${allocation.id}`,
            description: `إفراج إداري استثنائي عن الاحتياطي المالي (${reason.trim()})`,
          },
        });

        await tx.sellerRiskProfile.updateMany({
          where: { sellerId: allocation.sellerId },
          data: {
            totalReservedBalance: { decrement: allocation.amount },
            lastEvaluatedAt: new Date(),
          },
        });
      }

      const updated = await tx.sellerReserveAllocation.findUnique({ where: { id: allocationId } });
      await tx.auditLog.create({
        data: {
          userId: adminUserId,
          action: `SELLER_RESERVE_MANUAL_${action}`,
          resource: 'sellers',
          details: JSON.stringify({
            allocationId,
            sellerId: allocation.sellerId,
            action,
            reason: reason.trim(),
            adminUserId,
            timestamp: new Date().toISOString(),
          }),
        },
      });

      return updated;
    });
  }
}

/**
 * SOUQNAA Marketplace — Authoritative Seller Reserve Holding & Release Engine
 * Manages risk-based reserve allocations, 30-day holding periods, maturity checks,
 * lawful debt offsets, and auditable reserve releases.
 * Version: 2.1.0
 */

import { prisma } from '../../database/prisma';
import { AppError } from '../../middleware/error.middleware';
import { SocketService } from '../../services/websocket/socket.service';
import { notificationEventBus } from '../notifications/services/event-bus';
import { NotificationEventFactory } from '../notifications/events/domain-events';
import { remoteConfigService } from '../remote-config/remote-config.service';
import { SellerFinancialRiskService } from './seller-financial-risk.service';
import { TaxMath } from '../tax/tax.math';

export interface ReserveAllocationResult {
  allocationId: string;
  sellerId: string;
  settlementId?: string;
  amount: number;
  reservePercentage: number;
  holdingDays: number;
  releaseEligibleAt: Date;
  status: string;
}

export class SellerReserveService {
  /**
   * Calculates required reserve with exact rounding: netSettlement * percentage
   */
  public static calculateRequiredReserve(amount: number, percentage = 0.10): number {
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
      holdingDays: number;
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
      holdingDays,
      riskTier,
      currency = 'YER',
      metadata,
    } = params;

    // Guard against negative or zero allocation
    if (eligibleSettlementAmount <= 0 || reservePercentage <= 0) {
      return {
        allocationId: '',
        sellerId,
        settlementId,
        amount: 0,
        reservePercentage: 0,
        holdingDays,
        releaseEligibleAt: new Date(),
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
        amount: existing.amount,
        reservePercentage: existing.reservePercentage,
        holdingDays: existing.holdingDays,
        releaseEligibleAt: existing.releaseEligibleAt,
        status: existing.status,
      };
    }

    const calculatedReserve = reserveAmountOverride === undefined
      ? TaxMath.multiply(eligibleSettlementAmount, reservePercentage, 2)
      : TaxMath.round(reserveAmountOverride);
    const releaseEligibleAt = new Date(Date.now() + holdingDays * 24 * 60 * 60 * 1000);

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
        reason: `استقطاع احتياطي مالي بنسبة ${(reservePercentage * 100).toFixed(0)}% لمدة ${holdingDays} يوماً لتغطية التزامات الاسترجاع المحتملة`,
        metadata: JSON.stringify({
          eligibleSettlementAmount,
          settlementId,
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
      releaseEligibleAt,
      status: allocation.status,
    };
  }

  /**
   * Creates an authoritative reserve allocation from a delivered prepaid order payout (10% held for 30 days).
   * Atomic, idempotent, and non-duplicative.
   */
  public static async allocateReserveFromDeliveredOrder(
    tx: any,
    params: {
      sellerId: string;
      sellerOrderId: string;
      orderNumber: string;
      payoutAmount: number;
      reserveAmount: number;
      reservePercentage?: number;
      holdingDays?: number;
      currency?: string;
    }
  ): Promise<ReserveAllocationResult> {
    const {
      sellerId,
      sellerOrderId,
      orderNumber,
      payoutAmount,
      reserveAmount,
      reservePercentage = 0.10,
      holdingDays = 30,
      currency = 'YER',
    } = params;

    if (reserveAmount <= 0) {
      return {
        allocationId: '',
        sellerId,
        amount: 0,
        reservePercentage,
        holdingDays,
        releaseEligibleAt: new Date(),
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
        amount: existing.amount,
        reservePercentage: existing.reservePercentage,
        holdingDays: existing.holdingDays,
        releaseEligibleAt: existing.releaseEligibleAt,
        status: existing.status,
      };
    }

    const releaseEligibleAt = new Date(Date.now() + holdingDays * 24 * 60 * 60 * 1000);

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
        reason: `احتياطي ضمان الالتزامات (10% لمدة ${holdingDays} يوماً) للطلب #${orderNumber}`,
        metadata: JSON.stringify({
          sellerOrderId,
          orderNumber,
          payoutAmount,
          reserveAmount,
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
    allocations: any[];
  }> {
    const isReserveActive = await remoteConfigService.isFeatureActive('seller_financial_risk_enabled');
    if (!isReserveActive) {
      return { processedCount: 0, releasedAmount: 0, appliedToDebtAmount: 0, allocations: [] };
    }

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
    let releasedAmount = 0;
    let appliedToDebtAmount = 0;
    const processedAllocations: any[] = [];

    for (const alloc of matureAllocations) {
      let didProcess = false;
      await prisma.$transaction(async (tx) => {
        // Concurrency safeguard: acquire row-level lock and re-verify status post-lock
        await tx.sellerReserveAllocation.update({
          where: { id: alloc.id },
          data: { updatedAt: new Date() },
        });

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

        let remainingReserve = freshAlloc.amount;
        let appliedDebt = 0;

        const sellerBalance = await tx.sellerBalance.findUnique({
          where: { sellerId: freshAlloc.sellerId },
        });
        if (!sellerBalance) {
          throw new AppError('محفظة البائع غير موجودة لمعالجة الإفراج عن الاحتياطي', 409, 'SELLER_BALANCE_MISSING');
        }
        // Serialize reserve recovery for this seller before reading debt rows.
        await tx.$queryRaw`SELECT "id" FROM "SellerBalance" WHERE "id" = ${sellerBalance.id} FOR UPDATE`;

        // Check if seller has confirmed collectible debt
        // RESV-002: Query fresh debts inside transaction to avoid stale pre-fetched debt snapshots
        const openDebts = await tx.sellerOutstanding.findMany({
          where: {
            sellerId: freshAlloc.sellerId,
            status: { in: ['OPEN', 'PARTIALLY_PAID'] },
          },
          orderBy: { createdAt: 'asc' },
        });

        if (openDebts.length > 0) {
          for (const debt of openDebts) {
            if (remainingReserve <= 0) break;

            const payable = Math.min(remainingReserve, debt.remainingAmount);
            const newPaid = debt.paidAmount + payable;
            const newRemaining = debt.remainingAmount - payable;
            const newStatus = newRemaining <= 0.001 ? 'PAID' : 'PARTIALLY_PAID';

            await tx.sellerOutstanding.update({
              where: { id: debt.id },
              data: {
                paidAmount: newPaid,
                remainingAmount: Math.max(0, newRemaining),
                status: newStatus,
              },
            });

            // Create DebtRecoveryAllocation
            await tx.debtRecoveryAllocation.create({
              data: {
                sellerId: freshAlloc.sellerId,
                outstandingId: debt.id,
                amount: payable,
                currency: freshAlloc.currency,
                recoveredFrom: 'RESERVE',
                transactionRef: freshAlloc.id,
                idempotencyKey: `reserve:debt:${freshAlloc.id}:${debt.id}`,
                notes: `استيفاء مديونية تلقائي من الاحتياطي المنتهي فترة حجزه (${freshAlloc.holdingDays} يوماً)`,
              },
            });

            // Ledger entry
            if (sellerBalance) {
              await tx.sellerTransaction.create({
                data: {
                  sellerBalanceId: sellerBalance.id,
                  amount: payable,
                  type: 'OUTSTANDING_PAYMENT',
                  referenceId: freshAlloc.id,
                  idempotencyKey: `reserve:debt:${freshAlloc.id}:${debt.id}`,
                  description: `سداد مديونية عبر الاحتياطي المنتهي فترة حجزه (${payable} ${freshAlloc.currency})`,
                },
              });

              await tx.sellerBalance.update({
                where: { id: sellerBalance.id },
                data: {
                  outstandingCommission: { decrement: payable },
                },
              });
            }

            remainingReserve -= payable;
            appliedDebt += payable;
          }
        }

        // Release remaining reserve to seller available balance
        let released = 0;
        if (remainingReserve > 0) {
          released = remainingReserve;
          await tx.sellerBalance.update({
            where: { id: sellerBalance.id },
            data: {
              availableBalance: { increment: released },
            },
          });

          await tx.sellerTransaction.create({
            data: {
              sellerBalanceId: sellerBalance.id,
              amount: released,
              type: 'CREDIT',
              referenceId: freshAlloc.id,
              idempotencyKey: `reserve:release:${freshAlloc.id}`,
              description: `إفراج عن الاحتياطي المالي بعد انقضاء فترة الحجز (${freshAlloc.holdingDays} يوماً) - مرجع: ${freshAlloc.id.substring(0, 8)}`,
            },
          });
        }

        // Update allocation record
        const updatedAlloc = await tx.sellerReserveAllocation.update({
          where: { id: freshAlloc.id },
          data: {
            status: appliedDebt > 0 && remainingReserve <= 0 ? 'APPLIED_TO_DEBT' : 'RELEASED',
            releasedAt: new Date(),
            releasedByAdminId: adminUserId || 'SYSTEM_AUTO_RELEASE',
            appliedToDebtAt: appliedDebt > 0 ? new Date() : null,
            reason: appliedDebt > 0
              ? `تم تطبيق ${appliedDebt} ر.ي لسداد المديونية والإفراج عن ${released} ر.ي للرصيد المتاح`
              : `إفراج دوري نظامي بعد اكتمال فترة الحجز (${freshAlloc.holdingDays} يوماً)`,
          },
        });

        // Decrement totalReservedBalance in SellerRiskProfile
        await tx.sellerRiskProfile.updateMany({
          where: { sellerId: freshAlloc.sellerId },
          data: {
            totalReservedBalance: { decrement: freshAlloc.amount },
            totalDebtRecovered: { increment: appliedDebt },
            lastEvaluatedAt: new Date(),
          },
        });

        // Audit log
        await tx.auditLog.create({
          data: {
            userId: adminUserId || alloc.seller.user?.id || 'SYSTEM',
            action: appliedDebt > 0 ? 'SELLER_RESERVE_APPLIED_AND_RELEASED' : 'SELLER_RESERVE_RELEASED_AUTO',
            resource: 'sellers',
            details: JSON.stringify({
              allocationId: freshAlloc.id,
              sellerId: freshAlloc.sellerId,
              originalAmount: freshAlloc.amount,
              appliedDebt,
              releasedAmount: released,
              timestamp: new Date().toISOString(),
            }),
          },
        });

        if (appliedDebt > 0) {
          await SellerFinancialRiskService.evaluateAndApplyRestrictions(tx, freshAlloc.sellerId);
        }

        processedCount++;
        releasedAmount += released;
        appliedToDebtAmount += appliedDebt;
        processedAllocations.push(updatedAlloc);
        didProcess = true;
      });

      // Real-time notification to seller
      try {
        const userId = alloc.seller.user?.id;
        if (didProcess && userId) {
          SocketService.get()?.emitToUser(userId, 'seller:reserve_released', {
            allocationId: alloc.id,
            amount: alloc.amount,
            releasedAt: new Date().toISOString(),
          });
        }
      } catch (_) {}
    }

    return {
      processedCount,
      releasedAmount,
      appliedToDebtAmount,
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
    const { allocationId, action, extendDays = 30, reason } = params;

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

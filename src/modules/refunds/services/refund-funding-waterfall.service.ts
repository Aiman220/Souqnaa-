/**
 * SOUQNAA Marketplace — Authoritative Refund Funding Waterfall Engine
 * 
 * Production-grade waterfall engine for refund funding, zero/insufficient balance
 * liability management, marketplace protection limits, and atomic concurrency protection.
 * 
 * Strict Waterfall Priority:
 * 1. Seller Unsettled Delivered Proceeds (delivered orders pending settlement)
 * 2. Seller Eligible Available Balance (unreserved wallet balance)
 * 3. Seller Mature, Undisputed Reserves (holdingDays elapsed, no open disputes)
 * 4. Future Eligible Seller Settlement Offsets (recorded in SellerOutstanding as REFUND_LIABILITY)
 * 5. Seller Repayment via Approved Deposit (WalletDeposit)
 * 6. Authorized SOUQNA Marketplace Protection Funding (when required by policy)
 * 
 * Mathematical Invariants:
 * - sellerFundedAmount = MIN(eligibleSellerFunding, approvedSellerLiability)
 * - marketplaceFunding = MAX(0, approvedRefundAmount - sellerFundedAmount)
 * - Available balance NEVER goes below 0 (Zero unbacked negative wallet debits)
 * - Atomic row-level reservations prevent double-spending against concurrent withdrawals/payouts
 * 
 * Version: 2.1.0
 */

import { prisma } from '../../../database/prisma';
import { AppError } from '../../../middleware/error.middleware';
import {
  Prisma,
  SellerOrderStatus,
  TransactionType,
  FinancialTransactionType,
  RefundStatus,
} from '@prisma/client';
import { TaxMath } from '../../tax/tax.math';
import { SellerFinancialRiskService } from '../../commission/seller-financial-risk.service';

export interface FundingAllocationItem {
  source: 'UNSETTLED_PROCEEDS' | 'AVAILABLE_BALANCE' | 'MATURE_RESERVE' | 'FUTURE_SETTLEMENT_LIABILITY' | 'MARKETPLACE_PROTECTION';
  amount: number;
  referenceId?: string | null;
  description: string;
}

export interface WaterfallFundingResult {
  refundId: string;
  approvedAmount: number;
  sellerId: string;
  sellerCommissionRate: number;
  commissionReversalAmount: number;
  sellerNetLiability: number;
  sellerFundedAmount: number;
  marketplaceFundedAmount: number;
  fundingSources: FundingAllocationItem[];
  sellerOutstandingCreated: boolean;
  outstandingId?: string;
  requiresMarketplaceEscalation: boolean;
  escalationReason?: string;
  isFullyFunded: boolean;
}

export class RefundFundingWaterfallService {
  public static readonly VERSION = '2.1.0';

  /**
   * Evaluates available eligible seller funding across all waterfall levels without mutating state.
   */
  public static async assessAvailableSellerFunding(
    sellerId: string,
    client: any = prisma
  ): Promise<{
    availableWalletBalance: number;
    unsettledDeliveredProceeds: number;
    matureUndisputedReserves: number;
    totalImmediateSellerFunding: number;
    openDisputesCount: number;
    isFinanciallyRestricted: boolean;
  }> {
    const [balance, seller, unsettledOrders, matureReserves, openDisputes] = await Promise.all([
      client.sellerBalance.findUnique({ where: { sellerId } }),
      client.seller.findUnique({ where: { id: sellerId }, select: { isFinanciallyRestricted: true } }),
      client.sellerOrder.findMany({
        where: {
          sellerId,
          status: SellerOrderStatus.DELIVERED,
          settlementItems: { none: {} },
        },
        select: {
          subtotal: true,
          commissionAmount: true,
          sellerDeliveryReimbursement: true,
          deliveryFee: true,
          sellerPayout: true,
        },
      }),
      client.sellerReserveAllocation.findMany({
        where: {
          sellerId,
          status: { in: ['RESERVED', 'EXTENDED', 'DISPUTED'] },
          releaseEligibleAt: { lte: new Date() },
        },
        select: { id: true, amount: true },
      }),
      client.dispute.count({
        where: { sellerId, status: { in: ['OPEN', 'UNDER_REVIEW'] } },
      }),
    ]);

    const availableWalletBalance = TaxMath.toNumber(TaxMath.nonNegativeExact(balance?.availableBalance ?? 0));

    // Calculate unsettled net proceeds: sum of (subtotal - commission + delivery) for delivered unsettled orders
    const unsettledDeliveredProceeds = TaxMath.toNumber(
      TaxMath.sumExact(
        unsettledOrders.map((so: any) => TaxMath.nonNegativeExact(so.sellerPayout ?? 0))
      )
    );

    // Mature reserves can only be applied if seller has no open disputes
    const matureUndisputedReserves = openDisputes === 0
      ? TaxMath.toNumber(TaxMath.sumExact(matureReserves.map((r: any) => r.amount ?? 0)))
      : 0;

    const totalImmediateSellerFunding = TaxMath.add(
      TaxMath.add(availableWalletBalance, unsettledDeliveredProceeds),
      matureUndisputedReserves
    );

    return {
      availableWalletBalance,
      unsettledDeliveredProceeds,
      matureUndisputedReserves,
      totalImmediateSellerFunding,
      openDisputesCount: openDisputes,
      isFinanciallyRestricted: seller?.isFinanciallyRestricted || false,
    };
  }

  /**
   * Atomically allocates refund funding according to the strict priority waterfall.
   * Runs within an existing database transaction with row-level locks.
   */
  public static async allocateRefundFunding(
    tx: Prisma.TransactionClient,
    params: {
      refundId: string;
      orderId: string;
      sellerId: string;
      approvedAmount: number;
      currency?: string;
      orderNumber?: string;
      sellerOrderNumber?: string;
      bypassExposureLimit?: boolean;
      adminUserId?: string;
    }
  ): Promise<WaterfallFundingResult> {
    const {
      refundId,
      orderId,
      sellerId,
      approvedAmount: rawApprovedAmount,
      currency = 'YER',
      orderNumber = '',
      sellerOrderNumber = '',
      bypassExposureLimit = false,
      adminUserId,
    } = params;

    const approvedAmount = TaxMath.round(rawApprovedAmount);

    // 1. Fetch Seller & calculate commission reversal
    const seller = await tx.seller.findUnique({
      where: { id: sellerId },
      include: {
        balance: true,
        riskProfile: true,
      },
    });

    if (!seller) {
      throw new AppError('حساب البائع غير موجود', 404);
    }

    const commissionRate = seller.commissionRate ?? new Prisma.Decimal('0.10');
    // Platform reverses its commission on refunded amount
    const commissionReversalAmount = TaxMath.multiply(approvedAmount, commissionRate);
    // Seller net liability for this refund = approvedAmount - commissionReversal
    const sellerNetLiability = TaxMath.nonNegative(TaxMath.subtract(approvedAmount, commissionReversalAmount));

    // 2. Lock SellerBalance with SELECT FOR UPDATE to prevent race conditions with withdrawals
    let sellerBalance = seller.balance;
    if (!sellerBalance) {
      sellerBalance = await tx.sellerBalance.create({
        data: {
          sellerId,
          availableBalance: 0,
          pendingBalance: 0,
          withdrawnBalance: 0,
          outstandingCommission: 0,
          currency,
        },
      });
    }

    // Row-level lock on SellerBalance table
    await tx.$queryRaw<Array<{ id: string; availableBalance: number }>>`
      SELECT "id", "availableBalance"
      FROM "SellerBalance"
      WHERE "id" = ${sellerBalance.id}
      FOR UPDATE
    `;

    // Re-read authoritative locked balance
    const lockedBalanceRecord = await tx.sellerBalance.findUnique({
      where: { id: sellerBalance.id },
    });
    const currentAvailable = TaxMath.toNumber(TaxMath.nonNegativeExact(lockedBalanceRecord?.availableBalance ?? 0));

    // 3. Evaluate Waterfall Priority Allocation
    let remainingSellerLiabilityToCover = sellerNetLiability;
    let sellerFundedAmount = 0;
    const fundingSources: FundingAllocationItem[] = [];

    // Priority 1: Seller's Unsettled Delivered Proceeds (delivered orders pending settlement, including active return/refund flow)
    const unsettledSuborder = await tx.sellerOrder.findFirst({
      where: {
        orderId,
        sellerId,
        status: {
          in: [
            SellerOrderStatus.DELIVERED,
            SellerOrderStatus.RETURN_REQUESTED,
            SellerOrderStatus.RETURN_APPROVED,
            SellerOrderStatus.RETURNED,
            SellerOrderStatus.REFUND_PENDING,
          ],
        },
        settlementItems: { none: {} },
      },
    });

    const availablePayout = unsettledSuborder?.sellerPayout
      ? TaxMath.toNumber(TaxMath.nonNegativeExact(unsettledSuborder.sellerPayout))
      : 0;
    if (unsettledSuborder && availablePayout > 0 && remainingSellerLiabilityToCover > 0) {
      const payoutToDeduct = Math.min(availablePayout, remainingSellerLiabilityToCover);
      const newPayout = TaxMath.subtract(availablePayout, payoutToDeduct);

      await tx.sellerOrder.update({
        where: { id: unsettledSuborder.id },
        data: {
          sellerPayout: newPayout,
        },
      });

      sellerFundedAmount = TaxMath.add(sellerFundedAmount, payoutToDeduct);
      remainingSellerLiabilityToCover = TaxMath.subtract(remainingSellerLiabilityToCover, payoutToDeduct);

      fundingSources.push({
        source: 'UNSETTLED_PROCEEDS',
        amount: payoutToDeduct,
        referenceId: unsettledSuborder.id,
        description: `استقطاع مباشر من أرباح الطلب المسلم المعلقة قبل التسوية (${payoutToDeduct} ${currency})`,
      });
    }

    // Priority 2: Seller Available Wallet Balance
    if (currentAvailable > 0 && remainingSellerLiabilityToCover > 0) {
      const balanceToUse = Math.min(currentAvailable, remainingSellerLiabilityToCover);
      const newAvailable = TaxMath.subtract(currentAvailable, balanceToUse);

      // Update SellerBalance with atomic decrement
      await tx.sellerBalance.update({
        where: { id: sellerBalance.id },
        data: {
          availableBalance: newAvailable,
        },
      });

      // Post Seller Transaction
      await tx.sellerTransaction.create({
        data: {
          sellerBalanceId: sellerBalance.id,
          amount: -balanceToUse,
          type: TransactionType.REFUND,
          referenceId: refundId,
          description: `خصم استرجاع من رصيد المحفظة المتاح - الطلب: ${orderNumber} (مرجع: ${refundId})`,
        },
      });

      sellerFundedAmount = TaxMath.add(sellerFundedAmount, balanceToUse);
      remainingSellerLiabilityToCover = TaxMath.subtract(remainingSellerLiabilityToCover, balanceToUse);

      fundingSources.push({
        source: 'AVAILABLE_BALANCE',
        amount: balanceToUse,
        description: `تم الخصم من الرصيد المتاح بالمحفظة (${balanceToUse} ${currency})`,
      });
    }

    // Priority 2: Matured, Undisputed Reserves (only if contractually mature & no open legal disputes)
    if (remainingSellerLiabilityToCover > 0) {
      const openDisputes = await tx.dispute.count({
        where: { sellerId, status: { in: ['OPEN', 'UNDER_REVIEW'] } },
      });

      if (openDisputes === 0) {
        const matureReserves = await tx.sellerReserveAllocation.findMany({
          where: {
            sellerId,
            status: { in: ['RESERVED', 'EXTENDED', 'DISPUTED'] },
            releaseEligibleAt: { lte: new Date() },
          },
          orderBy: { releaseEligibleAt: 'asc' },
        });

        for (const reserve of matureReserves) {
          if (remainingSellerLiabilityToCover <= 0) break;
          const reserveAmount = TaxMath.toNumber(reserve.amount ?? 0);
          if (reserveAmount <= 0) continue;

          const toUse = Math.min(reserveAmount, remainingSellerLiabilityToCover);

          if (toUse >= reserveAmount) {
            await tx.sellerReserveAllocation.update({
              where: { id: reserve.id },
              data: {
                status: 'APPLIED_TO_DEBT',
                appliedToDebtAt: new Date(),
                reason: `استخدام الاحتياطي المنتهي لتغطية التزام استرجاع للطلب #${orderNumber}`,
              },
            });
          } else {
            // Partial reserve split
            await tx.sellerReserveAllocation.update({
              where: { id: reserve.id },
              data: {
                amount: TaxMath.subtract(reserveAmount, toUse),
              },
            });
          }

          // Decrement totalReservedBalance in SellerRiskProfile
          await tx.sellerRiskProfile.upsert({
            where: { sellerId },
            create: { sellerId, totalReservedBalance: 0 },
            update: { totalReservedBalance: { decrement: toUse } },
          });

          sellerFundedAmount = TaxMath.add(sellerFundedAmount, toUse);
          remainingSellerLiabilityToCover = TaxMath.subtract(remainingSellerLiabilityToCover, toUse);

          fundingSources.push({
            source: 'MATURE_RESERVE',
            amount: toUse,
            referenceId: reserve.id,
            description: `استخدام رصيد احتياطي مالي منتهٍ لتغطية الاسترجاع (${toUse} ${currency})`,
          });
        }
      }
    }

    // Priority 3 & 4: Future Settlement Offset via Tracked SellerOutstanding
    // (Seller has insufficient/zero balance -> Record official SellerOutstanding liability, NO negative wallet)
    let sellerOutstandingCreated = false;
    let outstandingRecordId: string | undefined;

    if (remainingSellerLiabilityToCover > 0) {
      const unbackedLiability = remainingSellerLiabilityToCover;

      const outstanding = await tx.sellerOutstanding.create({
        data: {
          sellerId,
          sourceType: 'REFUND_LIABILITY',
          sourceReference: orderNumber || orderId,
          amount: unbackedLiability,
          paidAmount: 0,
          remainingAmount: unbackedLiability,
          currency,
          status: 'OPEN',
          warningLevel: 'NORMAL',
          metadata: JSON.stringify({
            refundId,
            orderId,
            orderNumber,
            sellerOrderNumber,
            approvedAmount,
            sellerNetLiability,
            sellerFundedPortion: sellerFundedAmount,
            unbackedLiability,
            createdAt: new Date().toISOString(),
          }),
        },
      });

      // Increment outstandingCommission on SellerBalance as tracked liability
      await tx.sellerBalance.update({
        where: { id: sellerBalance.id },
        data: {
          outstandingCommission: { increment: unbackedLiability },
        },
      });

      // Record transaction in ledger for visibility
      await tx.sellerTransaction.create({
        data: {
          sellerBalanceId: sellerBalance.id,
          amount: -unbackedLiability,
          type: TransactionType.OUTSTANDING_PAYMENT,
          referenceId: refundId,
          description: `تسجيل مديونية استرجاع مستحقة على التاجر - الطلب: ${orderNumber} (مرجع: ${refundId})`,
        },
      });

      sellerOutstandingCreated = true;
      outstandingRecordId = outstanding.id;

      fundingSources.push({
        source: 'FUTURE_SETTLEMENT_LIABILITY',
        amount: unbackedLiability,
        referenceId: outstanding.id,
        description: `تسجيل التزام مديونية معلق للاستقطاع من التسويات المستقبلية (${unbackedLiability} ${currency})`,
      });
    }

    // Priority 5: Marketplace Protection Funding (if customer refund needs immediate execution)
    // Customer legitimate rights are protected: marketplace funds the shortfall if seller cannot cover it immediately
    const marketplaceFundedAmount = TaxMath.nonNegative(TaxMath.subtract(approvedAmount, sellerFundedAmount));

    let requiresMarketplaceEscalation = false;
    let escalationReason: string | undefined;

    if (marketplaceFundedAmount > 0) {
      // Check marketplace exposure controls
      const thresholds = await SellerFinancialRiskService.getRiskThresholds();
      const currentUnsecuredExposure = seller.riskProfile?.totalUnsecuredExposure ?? 0;
      const newExposure = TaxMath.add(currentUnsecuredExposure, marketplaceFundedAmount);

      if (!bypassExposureLimit && newExposure > thresholds.maxExposureLimit) {
        requiresMarketplaceEscalation = true;
        escalationReason = `تجاوز الحد الأقصى لمخاطر تعويض المنصة للتاجر (${thresholds.maxExposureLimit} ${currency}). التعريض المطلوب: ${newExposure} ${currency}`;
      }

      fundingSources.push({
        source: 'MARKETPLACE_PROTECTION',
        amount: marketplaceFundedAmount,
        description: `تمويل حماية استرجاع سوقناا لضمان حق العميل (${marketplaceFundedAmount} ${currency})`,
      });

      // Record in FinancialTransaction ledger as platform audit
      const txNum = `FT-MKT-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
      await tx.financialTransaction.create({
        data: {
          transactionNumber: txNum,
          type: FinancialTransactionType.REFUND_CUSTOMER,
          orderId,
          refundRequestId: refundId,
          sellerId,
          amount: marketplaceFundedAmount,
          currency,
          direction: 'CREDIT',
          referenceId: refundId,
          description: `تمويل حماية المنصة لاسترجاع العميل للطلب #${orderNumber} (مديونية التاجر مسجلة)`,
          metadata: JSON.stringify({
            refundId,
            orderNumber,
            sellerId,
            sellerFundedAmount,
            marketplaceFundedAmount,
            bypassExposureLimit,
            adminUserId,
            timestamp: new Date().toISOString(),
          }),
        },
      });
    }

    // 4. Update RefundSnapshot or RefundRequest metadata, strictly preserving any pre-existing policy audit snapshot
    const existingSnapshot = await tx.refundSnapshot.findUnique({
      where: { refundRequestId: refundId },
    });

    const snapshotContext = await tx.order.findUnique({
      where: { id: orderId },
      select: {
        total: true,
        status: true,
        payment: { select: { method: true, status: true } },
        sellerOrders: {
          where: { sellerId },
          select: {
            subtotal: true,
            customerDeliveryCharge: true,
            deliveryFee: true,
            taxAmount: true,
            voucherDiscountAmount: true,
            status: true,
          },
        },
      },
    });
    if (!snapshotContext) throw new AppError('الطلب غير موجود', 404);
    const sourceSellerOrder = snapshotContext.sellerOrders[0];
    if (!sourceSellerOrder) throw new AppError('لا يوجد طلب فرعي للبائع المرتبط بالاسترجاع', 409);

    const storedCustomerDeliveryCharge = new Prisma.Decimal(String(sourceSellerOrder.customerDeliveryCharge || 0));
    const legacyDeliveryFee = new Prisma.Decimal(String(sourceSellerOrder.deliveryFee || 0));
    const sellerDeliveryCharge = storedCustomerDeliveryCharge.greaterThan(0) || legacyDeliveryFee.lessThanOrEqualTo(0)
      ? storedCustomerDeliveryCharge
      : legacyDeliveryFee;
    const sellerCollected = new Prisma.Decimal(String(sourceSellerOrder.subtotal || 0))
      .plus(sellerDeliveryCharge)
      .plus(new Prisma.Decimal(String(sourceSellerOrder.taxAmount || 0)))
      .minus(new Prisma.Decimal(String(sourceSellerOrder.voucherDiscountAmount || 0)))
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const collectedForSeller = sellerCollected.greaterThan(0) && (
      (snapshotContext.payment?.method === 'CASH_ON_DELIVERY' &&
        (sourceSellerOrder.status === SellerOrderStatus.DELIVERED || snapshotContext.status === 'DELIVERED')) ||
      (snapshotContext.payment?.method !== 'CASH_ON_DELIVERY' &&
        (snapshotContext.payment?.status === 'PAID' || snapshotContext.payment?.status === 'PARTIALLY_REFUNDED'))
    ) ? sellerCollected : new Prisma.Decimal(0);

    const waterfallData = {
      sellerFundedAmount,
      marketplaceFundedAmount,
      commissionReversalAmount,
      fundingSources,
      sellerOutstandingId: outstandingRecordId,
      waterfallAllocatedAt: new Date().toISOString(),
    };

    if (existingSnapshot) {
      // Preserve existing policy audit metadata (policyId, policyVersion, appliedRule, etc.)
      let mergedMetadata: any = { ...waterfallData };
      if (existingSnapshot.metadata) {
        try {
          const parsed = JSON.parse(existingSnapshot.metadata);
          mergedMetadata = {
            ...parsed,
            waterfall: waterfallData,
          };
        } catch (_) {
          mergedMetadata = {
            legacyMetadata: existingSnapshot.metadata,
            ...waterfallData,
          };
        }
      }

      await tx.refundSnapshot.update({
        where: { refundRequestId: refundId },
        data: {
          approvedAmount,
          commissionReversal: commissionReversalAmount,
          sellerAdjustment: sellerFundedAmount,
          metadata: JSON.stringify(mergedMetadata),
        },
      });
    } else {
      await tx.refundSnapshot.create({
        data: {
          refundRequestId: refundId,
          originalOrderAmount: snapshotContext.total,
          originalPaidAmount: collectedForSeller,
          requestedAmount: approvedAmount,
          approvedAmount,
          commissionAmount: commissionReversalAmount,
          commissionReversal: commissionReversalAmount,
          sellerAdjustment: sellerFundedAmount,
          refundMethod: 'WATERFALL',
          currency,
          metadata: JSON.stringify(waterfallData),
        },
      });
    }

    // Reconcile risk and outstanding-balance snapshots in the same transaction
    // as the refund liability. Deferring this write can race the caller's commit
    // and overwrite a newly created liability with a stale zero total.
    await SellerFinancialRiskService.evaluateAndApplyRestrictions(tx, sellerId);

    return {
      refundId,
      approvedAmount,
      sellerId,
      sellerCommissionRate: TaxMath.toNumber(commissionRate, 4),
      commissionReversalAmount,
      sellerNetLiability,
      sellerFundedAmount,
      marketplaceFundedAmount,
      fundingSources,
      sellerOutstandingCreated,
      outstandingId: outstandingRecordId,
      requiresMarketplaceEscalation,
      escalationReason,
      isFullyFunded: !requiresMarketplaceEscalation,
    };
  }

  /**
   * Safely releases or compensates a funding reservation in the event of a failed or cancelled refund.
   */
  public static async releaseRefundReservation(
    tx: Prisma.TransactionClient,
    params: {
      refundId: string;
      sellerId: string;
      amountToRelease: number;
      reason: string;
    }
  ): Promise<void> {
    const { refundId, sellerId, amountToRelease, reason } = params;
    if (amountToRelease <= 0) return;

    const balance = await tx.sellerBalance.findUnique({ where: { sellerId } });
    if (!balance) return;

    // Restore seller available balance
    await tx.sellerBalance.update({
      where: { id: balance.id },
      data: {
        availableBalance: { increment: amountToRelease },
      },
    });

    // Record compensating transaction
    await tx.sellerTransaction.create({
      data: {
        sellerBalanceId: balance.id,
        amount: amountToRelease,
        type: TransactionType.CREDIT,
        referenceId: refundId,
        description: `إلغاء حجز استرجاع وإعادة الرصيد للمحفظة - السبب: ${reason}`,
      },
    });
  }
}

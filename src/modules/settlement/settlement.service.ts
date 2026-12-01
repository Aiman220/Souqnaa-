/**
 * SOUQNAA Marketplace — Authoritative Settlement Engine
 * Manages seller settlement calculation, order item linking, settlement lifecycle
 * (PENDING -> PROCESSING -> COMPLETED / FAILED / REVERSED / CANCELLED), risk-based
 * reserve retention (10% baseline / 30-day holding), and automatic debt recovery.
 * Version: 2.1.0
 */

import { prisma } from '../../database/prisma';
import { AppError } from '../../middleware/error.middleware';
import { SettlementStatus, SellerOrderStatus, Prisma, WithdrawalStatus } from '@prisma/client';
import { TaxMath } from '../tax/tax.math';
import { config } from '../../config';
import { SellerFinancialRiskService } from '../commission/seller-financial-risk.service';
import { SellerReserveService } from '../commission/seller-reserve.service';
import { remoteConfigService } from '../remote-config/remote-config.service';

export interface CreateSettlementInput {
  sellerId: string;
  periodStart: Date;
  periodEnd: Date;
  orderIds?: string[]; // Specific sub-order IDs or all eligible completed orders in the period
  payoutMethod?: string;
  paymentReference?: string;
  notes?: string;
}

export interface TransitionSettlementStatusInput {
  settlementId: string;
  targetStatus: SettlementStatus;
  actorId?: string;
  paymentReference?: string;
  withdrawalId?: string;
  notes?: string;
  reversalReason?: string;
}

export class SettlementEngine {
  public static readonly VERSION = '2.1.0';

  /**
   * Generates a unique, concurrency-safe Settlement Number: SET-YYYY-XXXXXX
   */
  public static async generateSettlementNumber(tx?: Prisma.TransactionClient): Promise<string> {
    const client = tx || prisma;
    const year = new Date().getFullYear();
    const prefix = `SET-${year}-`;

    if (tx) {
      try {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('settlement_number_generation'))`;
      } catch (_) {}
    }

    const latest = await client.settlement.findFirst({
      where: {
        settlementNumber: {
          startsWith: prefix,
        },
      },
      orderBy: {
        settlementNumber: 'desc',
      },
      select: {
        settlementNumber: true,
      },
    });

    let nextSeq = 1;
    if (latest && latest.settlementNumber) {
      const parts = latest.settlementNumber.split('-');
      const parsed = parseInt(parts[2] || '', 10);
      if (!isNaN(parsed)) {
        nextSeq = parsed + 1;
      }
    }

    let candidate = `${prefix}${String(nextSeq).padStart(6, '0')}`;
    while (await client.settlement.findUnique({ where: { settlementNumber: candidate } })) {
      nextSeq++;
      candidate = `${prefix}${String(nextSeq).padStart(6, '0')}`;
    }
    return candidate;
  }

  /**
   * Authoritative calculation and creation of a seller settlement.
   * Consumes completed/delivered SellerOrders and calculates risk-based reserve and debt recovery.
   */
  public static async createSettlement(input: CreateSettlementInput) {
    const seller = await prisma.seller.findUnique({
      where: { id: input.sellerId },
      include: { stores: true },
    });
    if (!seller) throw new AppError('البائع غير موجود', 404);

    const currency = config.marketplace.currency || 'YER';

    // 1. Find eligible delivered seller orders within the period that haven't been settled yet
    const orderWhere: any = {
      sellerId: input.sellerId,
      status: SellerOrderStatus.DELIVERED,
      createdAt: {
        gte: input.periodStart,
        lte: input.periodEnd,
      },
    };

    if (input.orderIds && input.orderIds.length > 0) {
      orderWhere.id = { in: input.orderIds };
    }

    const sellerOrders = await prisma.sellerOrder.findMany({
      where: orderWhere,
      include: {
        order: { select: { id: true, orderNumber: true, createdAt: true } },
        refundRequests: { where: { status: 'REFUND_COMPLETED' } },
        settlementItems: true,
      },
    });

    // Filter out orders that already belong to an active/completed settlement
    const eligibleOrders = sellerOrders.filter(
      (so) => !so.settlementItems || so.settlementItems.length === 0
    );

    let grossSales = 0;
    let discounts = 0;
    let refunds = 0;
    let commissionAmount = 0;
    let taxAdjustments = 0;
    let feeAmount = 0;
    let deliveryReimbursementTotal = 0;
    let sellerShippingContributionTotal = 0;
    let netSettlementAmount = 0;

    const itemsData: Array<{
      sellerOrderId: string;
      orderId: string;
      orderNumber: string;
      orderDate: Date;
      grossSales: number;
      discount: number;
      refund: number;
      tax: number;
      commission: number;
      otherFees: number;
      originalDeliveryFee: number;
      deliveryReimbursement: number;
      sellerShippingContribution: number;
      netSellerAmount: number;
      currency: string;
    }> = [];

    for (const so of eligibleOrders) {
      const orderGross = so.subtotal;
      const orderDiscount = Number(so.sellerFundedDiscount || 0);
      const orderTax = so.taxAmount;
      const orderCommission = so.commissionAmount;
      const orderRefund = (so.refundRequests || []).reduce(
        (sum, r) => TaxMath.add(sum, r.approvedAmount || 0),
        0
      );

      // Authoritative Delivery Reimbursement & Seller Contribution
      const originalDeliveryFee = so.originalDeliveryFee ?? so.deliveryFee ?? 0;
      const customerDeliveryFee = so.deliveryFee ?? 0;
      const platformDeliverySubsidy = so.sellerDeliveryReimbursement ?? 0;
      const totalDeliveryCompensation = TaxMath.add(customerDeliveryFee, platformDeliverySubsidy);
      const sellerShippingContribution = so.sellerShippingContribution ?? 0;

      // Net Seller Settlement per order:
      // When sellerPayout is maintained authoritatively on SellerOrder (including waterfall refund deductions
      // and platform commission reversals), sellerPayout represents the true remaining payable amount.
      const orderNet =
        so.sellerPayout !== undefined && so.sellerPayout !== null
          ? Math.max(0, Number(so.sellerPayout))
          : Math.max(
              0,
              TaxMath.subtract(
                TaxMath.add(
                  TaxMath.subtract(TaxMath.subtract(orderGross, orderDiscount), orderCommission),
                  totalDeliveryCompensation
                ),
                orderRefund
              )
            );

      grossSales = TaxMath.add(grossSales, orderGross);
      discounts = TaxMath.add(discounts, orderDiscount);
      refunds = TaxMath.add(refunds, orderRefund);
      commissionAmount = TaxMath.add(commissionAmount, orderCommission);
      taxAdjustments = TaxMath.add(taxAdjustments, orderTax);
      deliveryReimbursementTotal = TaxMath.add(deliveryReimbursementTotal, platformDeliverySubsidy);
      sellerShippingContributionTotal = TaxMath.add(sellerShippingContributionTotal, sellerShippingContribution);
      netSettlementAmount = TaxMath.add(netSettlementAmount, orderNet);

      itemsData.push({
        sellerOrderId: so.id,
        orderId: so.orderId,
        orderNumber: so.order.orderNumber,
        orderDate: so.order.createdAt,
        grossSales: orderGross,
        discount: orderDiscount,
        refund: orderRefund,
        tax: orderTax,
        commission: orderCommission,
        otherFees: 0,
        originalDeliveryFee,
        deliveryReimbursement: platformDeliverySubsidy,
        sellerShippingContribution,
        netSellerAmount: orderNet,
        currency,
      });
    }

    // 2. Risk-Based Reserve Calculation
    const thresholds = await SellerFinancialRiskService.getRiskThresholds();
    const riskProfile = await prisma.sellerRiskProfile.findUnique({
      where: { sellerId: input.sellerId },
    });

    const isRiskReserveActive = await remoteConfigService.isFeatureActive('seller_risk_based_reserve_enabled');
    const reserveRate = isRiskReserveActive
      ? (riskProfile?.reservePercentage ?? thresholds.baseReservePercentage)
      : 0;

    const reserveAmount = TaxMath.multiply(netSettlementAmount, reserveRate);
    const availableForDebtRecovery = Math.max(0, TaxMath.subtract(netSettlementAmount, reserveAmount));

    // 3. Collectible Debt Recovery Calculation
    let debtRecoveredAmount = 0;
    const isAutoDebtRecoveryActive = await remoteConfigService.isFeatureActive('seller_automatic_debt_recovery_enabled');

    if (isAutoDebtRecoveryActive && availableForDebtRecovery > 0) {
      const openDebts = await prisma.sellerOutstanding.findMany({
        where: { sellerId: input.sellerId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
        orderBy: { createdAt: 'asc' },
      });

      let remainingCapacity = availableForDebtRecovery;
      for (const debt of openDebts) {
        if (remainingCapacity <= 0) break;
        const toRecover = Math.min(remainingCapacity, debt.remainingAmount);
        debtRecoveredAmount = TaxMath.add(debtRecoveredAmount, toRecover);
        remainingCapacity -= toRecover;
      }
    }

    // Remaining Payable Settlement
    const payableSettlementAmount = Math.max(
      0,
      TaxMath.subtract(TaxMath.subtract(netSettlementAmount, reserveAmount), debtRecoveredAmount)
    );

    let maxRetries = 3;
    let lastError: any = null;

    while (maxRetries > 0) {
      maxRetries--;

      try {
        return await prisma.$transaction(async (tx) => {
          // Re-verify that none of the candidate orders have been settled concurrently
          if (itemsData.length > 0) {
            const candidateOrderIds = itemsData.map((item) => item.sellerOrderId);

            // Acquire row-level locks on candidate SellerOrders to serialize concurrent settlement/refund executions (§1)
            for (const soId of candidateOrderIds) {
              await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "SellerOrder" WHERE "id" = ${soId} FOR UPDATE`;
            }

            const alreadySettledItem = await tx.settlementItem.findFirst({
              where: {
                sellerOrderId: { in: candidateOrderIds },
              },
              select: {
                sellerOrderId: true,
                settlement: { select: { settlementNumber: true } },
              },
            });

            if (alreadySettledItem) {
              throw new AppError(
                `تعارض متزامن: الطلب [${alreadySettledItem.sellerOrderId}] تمت تسويته مسبقاً في التسوية [${alreadySettledItem.settlement?.settlementNumber || ''}]`,
                409,
                'SETTLEMENT_ORDER_ALREADY_SETTLED'
              );
            }
          }

          const settlementNumber = await this.generateSettlementNumber(tx);

          const settlement = await tx.settlement.create({
            data: {
              settlementNumber,
              sellerId: input.sellerId,
              periodStart: input.periodStart,
              periodEnd: input.periodEnd,
              settlementDate: new Date(),
              currency,
              status: SettlementStatus.PENDING,
              grossSales,
              discounts,
              refunds,
              commissionAmount,
              taxAdjustments,
              feeAmount,
              authorizedAdjustments: 0,
              deliveryReimbursementTotal,
              sellerShippingContributionTotal,
              netSettlementAmount,
              reserveAmount,
              debtRecoveredAmount,
              payableSettlementAmount,
              payoutMethod: input.payoutMethod || 'WALLET',
              paymentReference: input.paymentReference,
              notes: input.notes,
              items: {
                create: itemsData,
              },
            },
            include: {
              items: true,
              seller: { include: { stores: true } },
            },
          });

          return settlement;
        });
      } catch (err: any) {
        lastError = err;
        if (err?.code === 'P2002' && maxRetries > 0) {
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  }

  /**
   * Retrieves authoritative settlement by ID
   */
  public static async getSettlementById(settlementId: string) {
    const settlement = await prisma.settlement.findUnique({
      where: { id: settlementId },
      include: {
        items: true,
        seller: {
          include: {
            stores: true,
            user: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
          },
        },
        statements: true,
        reserveAllocations: true,
        debtRecoveryAllocations: true,
      },
    });

    if (!settlement) throw new AppError('التسوية غير موجودة', 404);
    return settlement;
  }

  /**
   * Transitions settlement through lifecycle:
   * PENDING -> PROCESSING -> COMPLETED / FAILED / REVERSED / CANCELLED.
   * Atomically executes reserve hold, debt recovery, and net payout upon COMPLETED.
   */
  public static async transitionStatus(input: TransitionSettlementStatusInput) {
    if (input.targetStatus === SettlementStatus.REVERSED) {
      return this.reverseCompletedSettlement({
        settlementId: input.settlementId,
        actorId: input.actorId,
        reason: input.reversalReason ?? input.notes ?? '',
      });
    }

    const settlement = await prisma.settlement.findUnique({
      where: { id: input.settlementId },
      include: { items: true },
    });
    if (!settlement) throw new AppError('التسوية غير موجودة', 404);

    // Validate lifecycle transitions
    const validTransitions: Record<SettlementStatus, SettlementStatus[]> = {
      PENDING: [SettlementStatus.PROCESSING, SettlementStatus.CANCELLED, SettlementStatus.FAILED],
      PROCESSING: [SettlementStatus.COMPLETED, SettlementStatus.FAILED, SettlementStatus.CANCELLED],
      // Completed settlements are reversed through reverseCompletedSettlement.
      COMPLETED: [],
      FAILED: [SettlementStatus.PROCESSING, SettlementStatus.CANCELLED],
      REVERSED: [],
      CANCELLED: [],
    };

    if (!validTransitions[settlement.status].includes(input.targetStatus)) {
      throw new AppError(
        `لا يمكن تحويل حالة التسوية من ${settlement.status} إلى ${input.targetStatus}`,
        400
      );
    }

    const updateData: any = {
      status: input.targetStatus,
      updatedAt: new Date(),
    };

    if (input.targetStatus === SettlementStatus.COMPLETED) {
      updateData.processedAt = new Date();
      if (input.paymentReference) updateData.paymentReference = input.paymentReference;
      if (input.withdrawalId) updateData.withdrawalId = input.withdrawalId;

      return await prisma.$transaction(async (tx) => {
        // Claim the completion transition before posting any financial entries.
        // A concurrent retry can pass the earlier read, so the persisted status
        // must be compared and changed atomically inside this transaction.
        const completionClaim = await tx.settlement.updateMany({
          where: { id: input.settlementId, status: settlement.status },
          data: updateData,
        });
        if (completionClaim.count !== 1) {
          throw new AppError(
            'تمت معالجة التسوية مسبقاً أو تغيرت حالتها بالتزامن.',
            409,
            'SETTLEMENT_ALREADY_PROCESSED'
          );
        }

      if (settlement.items.length === 0 || settlement.items.some((item) => !item.sellerOrderId)) {
        throw new AppError(
          'لا يمكن تنفيذ تسوية قديمة دون ربط موثق بكل طلب مصدر. أعد إعدادها للمراجعة.',
          409,
          'SETTLEMENT_SOURCE_REFERENCE_MISSING'
        );
      }

        // Serialize settlement execution with wallet, reserve, and debt
        // workflows, then validate that the prepared order values are still
        // current before using them as the settlement basis.
        const lockedBalanceRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "SellerBalance" WHERE "sellerId" = ${settlement.sellerId} FOR UPDATE
        `;
        if (!lockedBalanceRows?.length) {
          throw new AppError('لا يمكن تنفيذ التسوية لعدم وجود محفظة مالية للبائع.', 409, 'SELLER_BALANCE_MISSING');
        }
        const sellerBal = await tx.sellerBalance.findUnique({ where: { id: lockedBalanceRows[0].id } });
        if (!sellerBal) {
          throw new AppError('لا يمكن تنفيذ التسوية لعدم وجود محفظة مالية للبائع.', 409, 'SELLER_BALANCE_MISSING');
        }

        const settlementOrderIds = settlement.items
          .map((item) => item.sellerOrderId)
          .filter((id): id is string => Boolean(id));
        const freshOrders = await tx.sellerOrder.findMany({
          where: { id: { in: settlementOrderIds }, sellerId: settlement.sellerId },
          select: {
            id: true,
            status: true,
            sellerPayout: true,
            order: { select: { payment: { select: { method: true } } } },
          },
        });
        if (freshOrders.length !== settlementOrderIds.length) {
          throw new AppError(
            'تعذر التحقق من طلبات التسوية الحالية. أعد إنشاء التسوية بعد مراجعة الطلبات.',
            409,
            'SETTLEMENT_RECALCULATION_REQUIRED'
          );
        }
        const preparedAmountByOrder = new Map(
          settlement.items.map((item) => [item.sellerOrderId, item.netSellerAmount])
        );
        const orderAmountsChanged = freshOrders.some((order) => {
          const preparedAmount = preparedAmountByOrder.get(order.id);
          return order.status !== SellerOrderStatus.DELIVERED ||
            preparedAmount === undefined ||
            Math.abs(TaxMath.subtract(order.sellerPayout ?? 0, preparedAmount)) > 0.01;
        });
        if (orderAmountsChanged) {
          throw new AppError(
            'تغيرت حالة أحد الطلبات أو قيمته منذ إعداد التسوية. أعد إنشاء التسوية قبل التنفيذ.',
            409,
            'SETTLEMENT_RECALCULATION_REQUIRED'
          );
        }

        const authoritativeNetAmount = settlement.items.reduce(
          (sum: number, item) => TaxMath.add(sum, item.netSellerAmount),
          0
        );
        const [riskProfile, thresholds, reserveFeatureEnabled, debtRecoveryEnabled] = await Promise.all([
          tx.sellerRiskProfile.findUnique({ where: { sellerId: settlement.sellerId } }),
          SellerFinancialRiskService.getRiskThresholds(),
          remoteConfigService.isFeatureActive('seller_risk_based_reserve_enabled'),
          remoteConfigService.isFeatureActive('seller_automatic_debt_recovery_enabled'),
        ]);
        const reservePercentage = reserveFeatureEnabled
          ? (riskProfile?.reservePercentage ?? thresholds.baseReservePercentage)
          : 0;
        if (
          !Number.isFinite(reservePercentage) ||
          reservePercentage < 0 ||
          reservePercentage > thresholds.maxReservePercentage
        ) {
          throw new AppError('نسبة الاحتياطي المسجلة غير صالحة للتسوية.', 409, 'INVALID_SELLER_RESERVE_POLICY');
        }
        const itemOrderNumbers = settlement.items
          .map((item) => item.orderNumber)
          .filter((number): number is string => Boolean(number));
        const historicalOrderReserves = await tx.sellerReserveAllocation.findMany({
          where: {
            sellerId: settlement.sellerId,
            OR: [
              { originatingSellerOrderId: { in: settlementOrderIds } },
              ...itemOrderNumbers.map((number) => ({ reason: { endsWith: `#${number}` } })),
            ],
          },
          select: { originatingSellerOrderId: true, amount: true, reason: true },
        });
        const priorOrderReserveAmount = historicalOrderReserves.reduce(
          (sum, allocation) => TaxMath.add(sum, allocation.amount),
          0
        );
        const priorSettlementReserves = await tx.sellerReserveAllocation.findMany({
          where: { sellerId: settlement.sellerId, settlementId: settlement.id },
          select: { amount: true },
        });
        const priorSettlementReserveAmount = priorSettlementReserves.reduce(
          (sum, allocation) => TaxMath.add(sum, allocation.amount),
          0
        );
        const codOrderIds = new Set(
          freshOrders
            .filter((order) => order.order?.payment?.method === 'CASH_ON_DELIVERY')
            .map((order) => order.id)
        );
        const requiredReserveAmount = settlement.items.reduce((sum, item) =>
          codOrderIds.has(item.sellerOrderId!)
            ? sum
            : TaxMath.add(sum, SellerReserveService.calculateRequiredReserve(item.netSellerAmount, reservePercentage)),
        0);
        const deliveredCredits = await tx.sellerTransaction.findMany({
          where: { referenceId: { in: settlementOrderIds }, type: 'CREDIT' },
          select: { amount: true },
        });
        const alreadyDisbursedAmount = deliveredCredits.reduce(
          (sum, transaction) => TaxMath.add(sum, transaction.amount),
          0
        );
        const codCoveredAmount = freshOrders
          .filter((order) => codOrderIds.has(order.id))
          .reduce((sum, order) => TaxMath.add(sum, order.sellerPayout || 0), 0);
        const unallocatedFunds = Math.max(
          0,
          TaxMath.subtract(
            TaxMath.subtract(
              TaxMath.subtract(authoritativeNetAmount, alreadyDisbursedAmount),
              codCoveredAmount
            ),
            TaxMath.add(priorOrderReserveAmount, priorSettlementReserveAmount)
          )
        );
        const additionalReserveAmount = Math.min(
          unallocatedFunds,
          Math.max(
            0,
            TaxMath.subtract(
              TaxMath.subtract(requiredReserveAmount, priorOrderReserveAmount),
              priorSettlementReserveAmount
            )
          )
        );
        const authoritativeReserveAmount = TaxMath.add(
          TaxMath.add(priorOrderReserveAmount, priorSettlementReserveAmount),
          additionalReserveAmount
        );
        const debtCapacity = Math.max(0, TaxMath.subtract(unallocatedFunds, additionalReserveAmount));
        const openDebts = debtRecoveryEnabled && debtCapacity > 0
          ? await tx.sellerOutstanding.findMany({
              where: { sellerId: settlement.sellerId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            })
          : [];
        const debtRecoveryPlan: Array<{ debt: (typeof openDebts)[number]; amount: number }> = [];
        let remainingDebtCapacity = debtCapacity;
        for (const debt of openDebts) {
          if (remainingDebtCapacity <= 0) break;
          const amount = Math.min(remainingDebtCapacity, debt.remainingAmount);
          if (amount > 0) debtRecoveryPlan.push({ debt, amount });
          remainingDebtCapacity = Math.max(0, TaxMath.subtract(remainingDebtCapacity, amount));
        }
        const authoritativeDebtRecoveredAmount = debtRecoveryPlan.reduce(
          (sum, recovery) => TaxMath.add(sum, recovery.amount),
          0
        );
        if (TaxMath.subtract(sellerBal.outstandingCommission, authoritativeDebtRecoveredAmount) < -0.01) {
          throw new AppError(
            'رصيد التزامات المحفظة لا يغطي مبالغ استرداد الدين المحسوبة. أوقف التنفيذ للمطابقة.',
            409,
            'SELLER_LIABILITY_BALANCE_MISMATCH'
          );
        }
        const authoritativePayableAmount = Math.max(
          0,
          TaxMath.subtract(
            TaxMath.subtract(authoritativeNetAmount, authoritativeReserveAmount),
            authoritativeDebtRecoveredAmount
          )
        );

        await tx.settlement.update({
          where: { id: settlement.id },
          data: {
            netSettlementAmount: authoritativeNetAmount,
            reserveAmount: authoritativeReserveAmount,
            debtRecoveredAmount: authoritativeDebtRecoveredAmount,
            payableSettlementAmount: authoritativePayableAmount,
          },
        });

        // 1. Allocate Reserve if reserveAmount > 0
        // SETL-001: Deduplicate against orders that already had reserves allocated upon delivery
        if (priorSettlementReserveAmount > 0 && additionalReserveAmount > 0) {
          throw new AppError(
            'توجد حركة احتياطي سابقة مرتبطة بهذه التسوية وتحتاج إلى مطابقة يدوية.',
            409,
            'SETTLEMENT_RESERVE_LEDGER_MISMATCH'
          );
        }
        if (additionalReserveAmount > 0) {
          const riskProfile = await tx.sellerRiskProfile.findUnique({
            where: { sellerId: settlement.sellerId },
          });
          const holdingDays = riskProfile?.reserveHoldingDays ?? 30;
          const riskTier = riskProfile?.riskTier ?? 'NORMAL';
          await SellerReserveService.allocateReserveFromSettlement(tx, {
            sellerId: settlement.sellerId,
            settlementId: settlement.id,
            eligibleSettlementAmount: authoritativeNetAmount,
            reservePercentage,
            reserveAmountOverride: additionalReserveAmount,
            holdingDays,
            riskTier,
            currency: settlement.currency,
          });
        }

        // 2. Recover confirmed debt if debtRecoveredAmount > 0
        if (authoritativeDebtRecoveredAmount > 0) {
          for (const recovery of debtRecoveryPlan) {
            const { debt, amount: toPay } = recovery;
            const newPaid = TaxMath.add(debt.paidAmount, toPay);
            const newRemaining = Math.max(0, TaxMath.subtract(debt.remainingAmount, toPay));
            const newStatus = newRemaining <= 0 ? 'PAID' : 'PARTIALLY_PAID';

            await tx.sellerOutstanding.update({
              where: { id: debt.id },
              data: {
                paidAmount: newPaid,
                remainingAmount: Math.max(0, newRemaining),
                status: newStatus,
              },
            });

            await tx.debtRecoveryAllocation.create({
              data: {
                sellerId: settlement.sellerId,
                settlementId: settlement.id,
                outstandingId: debt.id,
                amount: toPay,
                currency: settlement.currency,
                recoveredFrom: 'SETTLEMENT',
                transactionRef: settlement.settlementNumber,
                idempotencyKey: `settlement:debt:${settlement.id}:${debt.id}`,
                notes: `استقطاع سداد مديونية تلقائي من تسوية الطلبات #${settlement.settlementNumber}`,
              },
            });

            await tx.sellerTransaction.create({
              data: {
                sellerBalanceId: sellerBal.id,
                settlementId: settlement.id,
                amount: toPay,
                type: 'OUTSTANDING_PAYMENT',
                referenceId: settlement.id,
                idempotencyKey: `settlement:debt:${settlement.id}:${debt.id}`,
                description: `سداد مديونية عبر تسوية #${settlement.settlementNumber} (${toPay} ${settlement.currency})`,
              },
            });
          }

          await tx.sellerBalance.update({
            where: { id: sellerBal.id },
            data: { outstandingCommission: { decrement: authoritativeDebtRecoveredAmount } },
          });
        }

        // 3. Credit remaining payable settlement to seller available balance
        // SETL-001: Check if payouts for these orders were already disbursed upon delivery
        // (order.state-machine.ts:567) or collected in cash (COD), preventing double payouts.
        const effectivePayableAmount = Math.max(
          0,
          TaxMath.subtract(
            TaxMath.subtract(authoritativePayableAmount, alreadyDisbursedAmount),
            codCoveredAmount
          )
        );

        if (effectivePayableAmount > 0) {
          await tx.sellerBalance.update({
            where: { id: sellerBal.id },
            data: { availableBalance: { increment: effectivePayableAmount } },
          });

          await tx.sellerTransaction.create({
            data: {
              sellerBalanceId: sellerBal.id,
              settlementId: settlement.id,
              amount: effectivePayableAmount,
              type: 'CREDIT',
              referenceId: settlement.id,
              idempotencyKey: `settlement:payout:${settlement.id}`,
              description: `إيداع صافي أرباح تسوية مبيعات #${settlement.settlementNumber} (بعد استقطاع الاحتياطي والمديونيات وما تم صرفه مسبقاً)`,
            },
          });
        }

        // 4. Update settlement status
        const updatedSettlement = await tx.settlement.update({
          where: { id: input.settlementId },
          data: updateData,
          include: {
            items: true,
            seller: { include: { stores: true } },
          },
        });

        // 5. Re-evaluate restrictions
        await SellerFinancialRiskService.evaluateAndApplyRestrictions(tx, settlement.sellerId);

        return updatedSettlement;
      });
    }

    if (input.notes) updateData.notes = input.notes;

    return await prisma.settlement.update({
      where: { id: input.settlementId },
      data: updateData,
      include: {
        items: true,
        seller: { include: { stores: true } },
      },
    });
  }

  /**
   * Reverses a completed settlement using append-only compensating entries.
   * The seller balance and source rows are locked in a consistent order. Any
   * unsupported reserve or debt state aborts the entire transaction.
   */
  public static async reverseCompletedSettlement(input: {
    settlementId: string;
    actorId?: string;
    reason: string;
  }) {
    const actorId = input.actorId?.trim();
    const reason = input.reason.trim();
    if (!actorId || reason.length < 8 || reason.length > 1000) {
      throw new AppError('عكس التسوية يتطلب مسؤولاً مصادقاً وسبباً من 8 إلى 1000 حرف.', 400, 'SETTLEMENT_REVERSAL_AUDIT_REQUIRED');
    }

    return prisma.$transaction(async (tx) => {
      const lockedSettlement = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Settlement" WHERE "id" = ${input.settlementId} FOR UPDATE
      `;
      if (!lockedSettlement.length) throw new AppError('التسوية غير موجودة', 404);

      const settlement = await tx.settlement.findUnique({ where: { id: input.settlementId } });
      if (!settlement) throw new AppError('التسوية غير موجودة', 404);

      const priorReversal = await tx.settlementReversal.findUnique({
        where: { settlementId: settlement.id },
        include: { transactions: true, reserveEntries: true, debtEntries: true, createdLiability: true },
      });
      if (priorReversal) {
        if (settlement.status === SettlementStatus.REVERSED) {
          return { settlement, reversal: priorReversal, idempotent: true };
        }
        throw new AppError('توجد قيود عكس سابقة لكن حالة التسوية غير متطابقة؛ أوقف العملية للمطابقة.', 409, 'SETTLEMENT_REVERSAL_STATE_MISMATCH');
      }
      if (settlement.status !== SettlementStatus.COMPLETED) {
        throw new AppError('لا يمكن عكس إلا تسوية مكتملة.', 409, 'SETTLEMENT_NOT_COMPLETED');
      }

      // Reserve release claims reserve rows before it locks the balance; use the
      // same order to avoid reversal/release deadlocks.
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "SellerReserveAllocation"
        WHERE "settlementId" = ${settlement.id}
        ORDER BY "id" FOR UPDATE
      `;
      const reserveAllocations = await tx.sellerReserveAllocation.findMany({
        where: { settlementId: settlement.id },
        orderBy: { id: 'asc' },
      });
      if (reserveAllocations.some((allocation) => !['RESERVED', 'EXTENDED', 'DISPUTED'].includes(allocation.status))) {
        throw new AppError('تم تحرير أو استخدام احتياطي التسوية؛ لا يمكن عكسه بأمان بعد هذه الحركة.', 409, 'SETTLEMENT_RESERVE_ALREADY_CONSUMED');
      }

      const lockedBalance = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "SellerBalance" WHERE "sellerId" = ${settlement.sellerId} FOR UPDATE
      `;
      if (!lockedBalance.length) throw new AppError('محفظة البائع غير موجودة.', 409, 'SELLER_BALANCE_MISSING');
      const sellerBalance = await tx.sellerBalance.findUnique({ where: { id: lockedBalance[0].id } });
      if (!sellerBalance || !Number.isFinite(sellerBalance.availableBalance) || sellerBalance.availableBalance < 0) {
        throw new AppError('رصيد المحفظة غير صالح؛ أوقف العكس للمطابقة.', 409, 'SELLER_BALANCE_INVALID');
      }

      const sourceTransactions = await tx.sellerTransaction.findMany({
        where: {
          sellerBalanceId: sellerBalance.id,
          settlementReversalId: null,
          OR: [{ settlementId: settlement.id }, { settlementId: null, referenceId: settlement.id }],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const payoutTransactions = sourceTransactions.filter((entry) => entry.type === 'CREDIT');
      if (payoutTransactions.length > 0) {
        const payoutPostedAt = payoutTransactions.reduce(
          (earliest, entry) => entry.createdAt < earliest ? entry.createdAt : earliest,
          payoutTransactions[0].createdAt,
        );
        // Withdrawal rows are not linked directly to settlement payouts. Until
        // the ledger can prove source-lot attribution, any active or completed
        // withdrawal created after this payout makes the funds ambiguous. Fail
        // closed instead of using later credits to reverse an already consumed
        // payout or creating an unsupported liability.
        const withdrawalsAfterPayout = await tx.withdrawal.findMany({
          where: {
            sellerId: settlement.sellerId,
            createdAt: { gte: payoutPostedAt },
            status: {
              in: [WithdrawalStatus.PENDING, WithdrawalStatus.PROCESSING, WithdrawalStatus.APPROVED, WithdrawalStatus.COMPLETED],
            },
          },
          select: { id: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        if (withdrawalsAfterPayout.length > 0) {
          throw new AppError(
            'توجد حركة سحب نشطة أو مكتملة بعد دفع التسوية؛ أوقف العكس للمطابقة المالية اليدوية.',
            409,
            'SETTLEMENT_REVERSAL_WITHDRAWAL_ACTIVITY',
          );
        }
      }
      const debtTransactions = sourceTransactions.filter((entry) => entry.type === 'OUTSTANDING_PAYMENT');
      const debtAllocations = await tx.debtRecoveryAllocation.findMany({
        where: { settlementId: settlement.id, recoveredFrom: 'SETTLEMENT' },
        orderBy: [{ outstandingId: 'asc' }, { id: 'asc' }],
      });
      const amountOf = (value: number) => {
        if (!Number.isFinite(value) || value < 0) throw new AppError('قيمة قيد التسوية غير صالحة؛ أوقف العكس للمطابقة.', 409, 'SETTLEMENT_LEDGER_INVALID');
        return TaxMath.round(value);
      };
      const payoutAmount = payoutTransactions.reduce((sum, entry) => TaxMath.add(sum, amountOf(entry.amount)), 0);
      const debtAmount = debtAllocations.reduce((sum, allocation) => TaxMath.add(sum, amountOf(allocation.amount)), 0);
      const transactionDebtAmount = debtTransactions.reduce((sum, entry) => TaxMath.add(sum, amountOf(entry.amount)), 0);
      if (
        Math.abs(TaxMath.subtract(debtAmount, transactionDebtAmount)) > 0.01 ||
        Math.abs(TaxMath.subtract(debtAmount, settlement.debtRecoveredAmount)) > 0.01
      ) {
        throw new AppError('قيود استرداد الدين لا تطابق مخصصات التسوية؛ أوقف العكس للمطابقة.', 409, 'SETTLEMENT_DEBT_LEDGER_MISMATCH');
      }

      const allocationIdsByDebt = new Map<string, string[]>();
      for (const allocation of debtAllocations) {
        allocationIdsByDebt.set(allocation.outstandingId, [...(allocationIdsByDebt.get(allocation.outstandingId) ?? []), allocation.id]);
      }
      const debtIds = [...allocationIdsByDebt.keys()].sort();
      if (debtIds.length) {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "SellerOutstanding"
          WHERE "id" IN (${Prisma.join(debtIds)}) ORDER BY "id" FOR UPDATE
        `);
      }
      const debts = debtIds.length ? await tx.sellerOutstanding.findMany({ where: { id: { in: debtIds } } }) : [];
      if (debts.length !== debtIds.length || debts.some((debt) => debt.sellerId !== settlement.sellerId)) {
        throw new AppError('تعذر التحقق من الالتزامات المرتبطة بالتسوية.', 409, 'SETTLEMENT_DEBT_REFERENCE_INVALID');
      }
      const restoredDebtById = new Map<string, number>();
      for (const allocation of debtAllocations) {
        restoredDebtById.set(allocation.outstandingId, TaxMath.add(restoredDebtById.get(allocation.outstandingId) ?? 0, amountOf(allocation.amount)));
      }
      for (const debt of debts) {
        const restored = restoredDebtById.get(debt.id) ?? 0;
        if (debt.status === 'ADJUSTED' || debt.status === 'WAIVED' || debt.paidAmount + 0.01 < restored || debt.remainingAmount + restored > debt.amount + 0.01) {
          throw new AppError('تغيرت حالة الدين بعد الاسترداد الأصلي؛ لا يمكن استعادته بأمان.', 409, 'SETTLEMENT_DEBT_ALREADY_ADJUSTED');
        }
      }

      const profile = await tx.sellerRiskProfile.findUnique({ where: { sellerId: settlement.sellerId } });
      const reserveAmount = reserveAllocations.reduce((sum, allocation) => TaxMath.add(sum, amountOf(allocation.amount)), 0);
      if (reserveAmount > 0 && (!profile || profile.totalReservedBalance + 0.01 < reserveAmount)) {
        throw new AppError('رصيد الاحتياطي لا يغطي عكس مخصصات التسوية.', 409, 'SETTLEMENT_RESERVE_BALANCE_MISMATCH');
      }

      const payoutDebited = Math.min(sellerBalance.availableBalance, payoutAmount);
      const payoutLiability = Math.max(0, TaxMath.subtract(payoutAmount, payoutDebited));
      if (payoutLiability > 0) {
        if (!profile || !Number.isFinite(profile.maxExposureLimit) || profile.maxExposureLimit <= 0) {
          throw new AppError('الأموال المصروفة لا يمكن استردادها من الرصيد ولا يوجد حد انكشاف موثق لدعم مديونية جديدة.', 409, 'SETTLEMENT_REVERSAL_UNFUNDED');
        }
        const existingOpen = await tx.sellerOutstanding.aggregate({
          where: { sellerId: settlement.sellerId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
          _sum: { remainingAmount: true },
        });
        if (TaxMath.add(existingOpen._sum.remainingAmount ?? 0, payoutLiability) > profile.maxExposureLimit + 0.01) {
          throw new AppError('عكس التسوية سيتجاوز حد الانكشاف المعتمد بعد احتساب الأموال المصروفة.', 409, 'SETTLEMENT_REVERSAL_EXPOSURE_LIMIT');
        }
      }

      const reversal = await tx.settlementReversal.create({
        data: {
          settlementId: settlement.id,
          sellerId: settlement.sellerId,
          createdById: actorId,
          reason,
          idempotencyKey: `settlement:reversal:${settlement.id}`,
          payoutDebited,
          payoutLiability,
          debtRestored: debtAmount,
          reserveReversed: reserveAmount,
        },
      });

      let remainingAvailableDebit = payoutDebited;
      for (const original of payoutTransactions) {
        const originalAmount = amountOf(original.amount);
        const debit = Math.min(remainingAvailableDebit, originalAmount);
        const liability = Math.max(0, TaxMath.subtract(originalAmount, debit));
        if (debit > 0) {
          await tx.sellerTransaction.create({
            data: {
              sellerBalanceId: sellerBalance.id,
              settlementId: settlement.id,
              settlementReversalId: reversal.id,
              reversalOfTransactionId: original.id,
              amount: debit,
              type: 'DEBIT',
              referenceId: settlement.id,
              idempotencyKey: `settlement:reversal:${reversal.id}:payout:${original.id}:debit`,
              description: `Compensating debit for settlement ${settlement.settlementNumber}`,
            },
          });
        }
        if (liability > 0) {
          await tx.sellerTransaction.create({
            data: {
              sellerBalanceId: sellerBalance.id,
              settlementId: settlement.id,
              settlementReversalId: reversal.id,
              reversalOfTransactionId: original.id,
              amount: liability,
              type: 'SETTLEMENT_REVERSAL_LIABILITY',
              referenceId: settlement.id,
              idempotencyKey: `settlement:reversal:${reversal.id}:payout:${original.id}:liability`,
              description: `Receivable for previously disbursed settlement ${settlement.settlementNumber}`,
            },
          });
        }
        remainingAvailableDebit = Math.max(0, TaxMath.subtract(remainingAvailableDebit, debit));
      }

      const matchedDebtTransactionIds = new Set<string>();
      for (const originalAllocation of debtAllocations) {
        const originalTransaction = originalAllocation.idempotencyKey
          ? debtTransactions.find((entry) => entry.idempotencyKey === originalAllocation.idempotencyKey && !matchedDebtTransactionIds.has(entry.id))
          : debtTransactions.find((entry) => !matchedDebtTransactionIds.has(entry.id) && amountOf(entry.amount) === amountOf(originalAllocation.amount));
        if (!originalTransaction) {
          throw new AppError('تعذر ربط استرداد الدين بقيد المحفظة الأصلي.', 409, 'SETTLEMENT_DEBT_LEDGER_LINK_MISSING');
        }
        matchedDebtTransactionIds.add(originalTransaction.id);
        await tx.debtRecoveryAllocation.create({
          data: {
            sellerId: settlement.sellerId,
            settlementReversalId: reversal.id,
            reversalOfAllocationId: originalAllocation.id,
            outstandingId: originalAllocation.outstandingId,
            amount: amountOf(originalAllocation.amount),
            currency: originalAllocation.currency,
            recoveredFrom: 'SETTLEMENT_REVERSAL',
            transactionRef: settlement.settlementNumber,
            idempotencyKey: `settlement:reversal:${reversal.id}:debt:${originalAllocation.id}`,
            notes: `Compensating debt recovery entry for settlement ${settlement.settlementNumber}`,
          },
        });
        await tx.sellerTransaction.create({
          data: {
            sellerBalanceId: sellerBalance.id,
            settlementId: settlement.id,
            settlementReversalId: reversal.id,
            reversalOfTransactionId: originalTransaction.id,
            amount: amountOf(originalTransaction.amount),
            type: 'OUTSTANDING_PAYMENT_REVERSAL',
            referenceId: settlement.id,
            idempotencyKey: `settlement:reversal:${reversal.id}:debt-ledger:${originalTransaction.id}`,
            description: `Compensating debt recovery for settlement ${settlement.settlementNumber}`,
          },
        });
      }
      if (matchedDebtTransactionIds.size !== debtTransactions.length) {
        throw new AppError('توجد قيود استرداد غير مرتبطة بمخصصات الدين؛ أوقف العكس للمطابقة.', 409, 'SETTLEMENT_DEBT_LEDGER_MISMATCH');
      }

      for (const debt of debts) {
        const restored = restoredDebtById.get(debt.id) ?? 0;
        const paidAmount = Math.max(0, TaxMath.subtract(debt.paidAmount, restored));
        const remainingAmount = TaxMath.add(debt.remainingAmount, restored);
        await tx.sellerOutstanding.update({
          where: { id: debt.id },
          data: {
            paidAmount,
            remainingAmount,
            status: paidAmount <= 0 ? 'OPEN' : 'PARTIALLY_PAID',
          },
        });
      }

      for (const allocation of reserveAllocations) {
        await tx.sellerReserveAllocation.update({ where: { id: allocation.id }, data: { status: 'REVERSED' } });
        await tx.sellerReserveAllocation.create({
          data: {
            sellerId: allocation.sellerId,
            settlementReversalId: reversal.id,
            reversalOfAllocationId: allocation.id,
            amount: allocation.amount,
            currency: allocation.currency,
            reservePercentage: allocation.reservePercentage,
            riskTier: allocation.riskTier,
            holdingDays: allocation.holdingDays,
            releaseEligibleAt: allocation.releaseEligibleAt,
            status: 'REVERSED',
            reason: `Compensating reserve entry for settlement ${settlement.settlementNumber}`,
            idempotencyKey: `settlement:reversal:${reversal.id}:reserve:${allocation.id}`,
          },
        });
      }

      await tx.sellerBalance.update({
        where: { id: sellerBalance.id },
        data: {
          availableBalance: { decrement: payoutDebited },
          outstandingCommission: { increment: TaxMath.add(debtAmount, payoutLiability) },
        },
      });
      if (payoutLiability > 0) {
        await tx.sellerOutstanding.create({
          data: {
            sellerId: settlement.sellerId,
            sourceType: 'SETTLEMENT_REVERSAL',
            sourceReference: settlement.id,
            amount: payoutLiability,
            paidAmount: 0,
            remainingAmount: payoutLiability,
            currency: settlement.currency,
            status: 'OPEN',
            warningLevel: 'CRITICAL',
            metadata: JSON.stringify({ settlementId: settlement.id, reversalId: reversal.id }),
            settlementReversalId: reversal.id,
          },
        });
      }
      if (reserveAmount > 0) {
        await tx.sellerRiskProfile.update({
          where: { sellerId: settlement.sellerId },
          data: { totalReservedBalance: { decrement: reserveAmount }, lastEvaluatedAt: new Date() },
        });
      }
      const updatedSettlement = await tx.settlement.update({
        where: { id: settlement.id },
        data: { status: SettlementStatus.REVERSED, updatedAt: new Date() },
      });
      await SellerFinancialRiskService.evaluateAndApplyRestrictions(tx, settlement.sellerId);
      const persistedReversal = await tx.settlementReversal.findUniqueOrThrow({
        where: { id: reversal.id },
        include: { transactions: true, reserveEntries: true, debtEntries: true, createdLiability: true },
      });
      return { settlement: updatedSettlement, reversal: persistedReversal, idempotent: false };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  /** Lists settlements with filtering and pagination */
  public static async listSettlements(params: {
    sellerId?: string;
    status?: SettlementStatus;
    startDate?: Date;
    endDate?: Date;
    page?: number;
    limit?: number;
  }) {
    const where: any = {};
    if (params.sellerId) where.sellerId = params.sellerId;
    if (params.status) where.status = params.status;
    if (params.startDate || params.endDate) {
      where.createdAt = {};
      if (params.startDate) where.createdAt.gte = params.startDate;
      if (params.endDate) where.createdAt.lte = params.endDate;
    }

    const page = params.page || 1;
    const limit = params.limit || 20;

    const [total, settlements] = await Promise.all([
      prisma.settlement.count({ where }),
      prisma.settlement.findMany({
        where,
        include: {
          seller: { select: { id: true, stores: { select: { name: true } } } },
          _count: { select: { items: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      settlements,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }
}

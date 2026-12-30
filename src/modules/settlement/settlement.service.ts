/**
 * SOUQNAA Marketplace — Authoritative Settlement Engine
 * Manages seller settlement calculation, order item linking, settlement lifecycle
 * (PENDING -> PROCESSING -> COMPLETED / FAILED / REVERSED / CANCELLED), risk-based
 * reserve retention (configured % / 72-hour post-delivery holding, confirmed prepaid only), and automatic debt recovery.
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
        order: {
          select: {
            id: true,
            orderNumber: true,
            createdAt: true,
            payment: { select: { method: true, status: true, paidAt: true } },
          },
        },
        refundRequests: { where: { status: 'REFUND_COMPLETED' } },
        settlementItems: true,
      },
    });

    // Filter out orders that already belong to an active/completed settlement
    const eligibleOrders = sellerOrders.filter(
      (so) => !so.settlementItems || so.settlementItems.length === 0
    );

    let grossSalesDec = new Prisma.Decimal(0);
    let discountsDec = new Prisma.Decimal(0);
    let refundsDec = new Prisma.Decimal(0);
    let commissionAmountDec = new Prisma.Decimal(0);
    let taxAdjustmentsDec = new Prisma.Decimal(0);
    const feeAmountDec = new Prisma.Decimal(0);
    let deliveryReimbursementTotalDec = new Prisma.Decimal(0);
    let sellerShippingContributionTotalDec = new Prisma.Decimal(0);
    let netSettlementAmountDec = new Prisma.Decimal(0);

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
      const orderGrossDec = TaxMath.toDecimal(so.subtotal);
      const orderDiscountDec = TaxMath.toDecimal(so.sellerFundedDiscount || 0);
      const orderTaxDec = TaxMath.toDecimal(so.taxAmount);
      const orderCommissionDec = TaxMath.toDecimal(so.commissionAmount);
      const orderRefundDec = (so.refundRequests || []).reduce(
        (sum, r) => TaxMath.addExact(sum, r.approvedAmount || 0),
        new Prisma.Decimal(0)
      );

      // Authoritative Delivery Reimbursement & Seller Contribution
      const originalDeliveryFeeDec = TaxMath.toDecimal(so.originalDeliveryFee ?? so.deliveryFee ?? 0);
      const customerDeliveryFeeDec = TaxMath.toDecimal(so.deliveryFee ?? 0);
      const platformDeliverySubsidyDec = TaxMath.toDecimal(so.sellerDeliveryReimbursement ?? 0);
      const totalDeliveryCompensationDec = TaxMath.addExact(customerDeliveryFeeDec, platformDeliverySubsidyDec);
      const sellerShippingContributionDec = TaxMath.toDecimal(so.sellerShippingContribution ?? 0);

      // Net Seller Settlement per order:
      // When sellerPayout is maintained authoritatively on SellerOrder (including waterfall refund deductions
      // and platform commission reversals), sellerPayout represents the true remaining payable amount.
      const orderNetDec =
        so.sellerPayout !== undefined && so.sellerPayout !== null
          ? TaxMath.nonNegativeExact(so.sellerPayout)
          : TaxMath.nonNegativeExact(
              TaxMath.subtractExact(
                TaxMath.addExact(
                  TaxMath.subtractExact(TaxMath.subtractExact(orderGrossDec, orderDiscountDec), orderCommissionDec),
                  totalDeliveryCompensationDec
                ),
                orderRefundDec
              )
            );

      grossSalesDec = TaxMath.addExact(grossSalesDec, orderGrossDec);
      discountsDec = TaxMath.addExact(discountsDec, orderDiscountDec);
      refundsDec = TaxMath.addExact(refundsDec, orderRefundDec);
      commissionAmountDec = TaxMath.addExact(commissionAmountDec, orderCommissionDec);
      taxAdjustmentsDec = TaxMath.addExact(taxAdjustmentsDec, orderTaxDec);
      deliveryReimbursementTotalDec = TaxMath.addExact(deliveryReimbursementTotalDec, platformDeliverySubsidyDec);
      sellerShippingContributionTotalDec = TaxMath.addExact(sellerShippingContributionTotalDec, sellerShippingContributionDec);
      netSettlementAmountDec = TaxMath.addExact(netSettlementAmountDec, orderNetDec);

      itemsData.push({
        sellerOrderId: so.id,
        orderId: so.orderId,
        orderNumber: so.order.orderNumber,
        orderDate: so.order.createdAt,
        grossSales: TaxMath.toNumber(orderGrossDec),
        discount: TaxMath.toNumber(orderDiscountDec),
        refund: TaxMath.toNumber(orderRefundDec),
        tax: TaxMath.toNumber(orderTaxDec),
        commission: TaxMath.toNumber(orderCommissionDec),
        otherFees: 0,
        originalDeliveryFee: TaxMath.toNumber(originalDeliveryFeeDec),
        deliveryReimbursement: TaxMath.toNumber(platformDeliverySubsidyDec),
        sellerShippingContribution: TaxMath.toNumber(sellerShippingContributionDec),
        netSellerAmount: TaxMath.toNumber(orderNetDec),
        currency,
      });
    }

    // 2. Risk-Based Reserve Calculation (shared authoritative policy: confirmed prepaid ONLY, 72h post-delivery)
    const reservePolicy = await SellerReserveService.resolveEffectiveReservePolicy(prisma, input.sellerId);
    const reserveRateDec = TaxMath.toDecimal(reservePolicy.reservePercentage);
    const eligibleReserveBaseDec = eligibleOrders.reduce((sum, so, idx) => {
      if (!SellerReserveService.isOrderEligibleForReserve(so.order?.payment)) {
        return sum;
      }
      return TaxMath.addExact(sum, itemsData[idx].netSellerAmount);
    }, new Prisma.Decimal(0));

    const reserveAmountDec = reservePolicy.enabled
      ? TaxMath.multiplyExact(eligibleReserveBaseDec, reserveRateDec)
      : new Prisma.Decimal(0);
    const availableForDebtRecoveryDec = TaxMath.nonNegativeExact(
      TaxMath.subtractExact(netSettlementAmountDec, reserveAmountDec)
    );

    // 3. Collectible Debt Recovery Calculation
    let debtRecoveredAmountDec = new Prisma.Decimal(0);
    const isAutoDebtRecoveryActive = await remoteConfigService.isFeatureActive('seller_automatic_debt_recovery_enabled');

    if (isAutoDebtRecoveryActive && availableForDebtRecoveryDec.gt(0)) {
      const openDebts = await prisma.sellerOutstanding.findMany({
        where: { sellerId: input.sellerId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
        orderBy: { createdAt: 'asc' },
      });

      let remainingCapacityDec = availableForDebtRecoveryDec;
      for (const debt of openDebts) {
        if (remainingCapacityDec.lte(0)) break;
        const toRecoverDec = Prisma.Decimal.min(remainingCapacityDec, TaxMath.toDecimal(debt.remainingAmount));
        debtRecoveredAmountDec = TaxMath.addExact(debtRecoveredAmountDec, toRecoverDec);
        remainingCapacityDec = TaxMath.subtractExact(remainingCapacityDec, toRecoverDec);
      }
    }

    // Remaining Payable Settlement
    const payableSettlementAmountDec = TaxMath.nonNegativeExact(
      TaxMath.subtractExact(TaxMath.subtractExact(netSettlementAmountDec, reserveAmountDec), debtRecoveredAmountDec)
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
              grossSales: grossSalesDec,
              discounts: discountsDec,
              refunds: refundsDec,
              commissionAmount: commissionAmountDec,
              taxAdjustments: taxAdjustmentsDec,
              feeAmount: feeAmountDec,
              authorizedAdjustments: 0,
              deliveryReimbursementTotal: deliveryReimbursementTotalDec,
              sellerShippingContributionTotal: sellerShippingContributionTotalDec,
              netSettlementAmount: netSettlementAmountDec,
              reserveAmount: reserveAmountDec,
              debtRecoveredAmount: debtRecoveredAmountDec,
              payableSettlementAmount: payableSettlementAmountDec,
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
            deliveredAt: true,
            order: {
              select: {
                payment: { select: { method: true, status: true, paidAt: true } },
              },
            },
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
            TaxMath.subtractExact(order.sellerPayout ?? 0, preparedAmount).abs().gt(0.01);
        });
        if (orderAmountsChanged) {
          throw new AppError(
            'تغيرت حالة أحد الطلبات أو قيمته منذ إعداد التسوية. أعد إنشاء التسوية قبل التنفيذ.',
            409,
            'SETTLEMENT_RECALCULATION_REQUIRED'
          );
        }

        const authoritativeNetAmountDec = settlement.items.reduce(
          (sum: Prisma.Decimal, item) => TaxMath.addExact(sum, item.netSellerAmount),
          new Prisma.Decimal(0)
        );
        const [reservePolicy, debtRecoveryEnabled] = await Promise.all([
          SellerReserveService.resolveEffectiveReservePolicy(tx, settlement.sellerId),
          remoteConfigService.isFeatureActive('seller_automatic_debt_recovery_enabled'),
        ]);
        const reservePercentage = reservePolicy.reservePercentage;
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
        const priorOrderReserveAmountDec = historicalOrderReserves.reduce(
          (sum, allocation) => TaxMath.addExact(sum, allocation.amount),
          new Prisma.Decimal(0)
        );
        const priorSettlementReserves = await tx.sellerReserveAllocation.findMany({
          where: { sellerId: settlement.sellerId, settlementId: settlement.id },
          select: { amount: true },
        });
        const priorSettlementReserveAmountDec = priorSettlementReserves.reduce(
          (sum, allocation) => TaxMath.addExact(sum, allocation.amount),
          new Prisma.Decimal(0)
        );
        const codOrderIds = new Set(
          freshOrders
            .filter((order) => order.order?.payment?.method === 'CASH_ON_DELIVERY')
            .map((order) => order.id)
        );
        const reserveEligibleOrderIds = new Set(
          freshOrders
            .filter((order) => SellerReserveService.isOrderEligibleForReserve(order.order?.payment))
            .map((order) => order.id)
        );
        const requiredReserveAmountDec = settlement.items.reduce((sum, item) =>
          !reserveEligibleOrderIds.has(item.sellerOrderId!) || !reservePolicy.enabled
            ? sum
            : TaxMath.addExact(sum, SellerReserveService.calculateRequiredReserve(item.netSellerAmount, reservePercentage)),
        new Prisma.Decimal(0));
        const qualifyingDeliveredDates = freshOrders
          .filter((order) => reserveEligibleOrderIds.has(order.id) && order.deliveredAt)
          .map((order) => order.deliveredAt!.getTime());
        const qualifyingDeliveredAt = qualifyingDeliveredDates.length > 0
          ? new Date(Math.max(...qualifyingDeliveredDates))
          : new Date();
        const deliveredCredits = await tx.sellerTransaction.findMany({
          where: { referenceId: { in: settlementOrderIds }, type: 'CREDIT' },
          select: { amount: true },
        });
        const alreadyDisbursedAmountDec = deliveredCredits.reduce(
          (sum, transaction) => TaxMath.addExact(sum, transaction.amount),
          new Prisma.Decimal(0)
        );
        const codCoveredAmountDec = freshOrders
          .filter((order) => codOrderIds.has(order.id))
          .reduce((sum, order) => TaxMath.addExact(sum, order.sellerPayout || 0), new Prisma.Decimal(0));
        const unallocatedFundsDec = TaxMath.nonNegativeExact(
          TaxMath.subtractExact(
            TaxMath.subtractExact(
              TaxMath.subtractExact(authoritativeNetAmountDec, alreadyDisbursedAmountDec),
              codCoveredAmountDec
            ),
            TaxMath.addExact(priorOrderReserveAmountDec, priorSettlementReserveAmountDec)
          )
        );
        const additionalReserveAmountDec = Prisma.Decimal.min(
          unallocatedFundsDec,
          TaxMath.nonNegativeExact(
            TaxMath.subtractExact(
              TaxMath.subtractExact(requiredReserveAmountDec, priorOrderReserveAmountDec),
              priorSettlementReserveAmountDec
            )
          )
        );
        const authoritativeReserveAmountDec = TaxMath.addExact(
          TaxMath.addExact(priorOrderReserveAmountDec, priorSettlementReserveAmountDec),
          additionalReserveAmountDec
        );
        const debtCapacityDec = TaxMath.nonNegativeExact(
          TaxMath.subtractExact(unallocatedFundsDec, additionalReserveAmountDec)
        );
        const openDebts = debtRecoveryEnabled && debtCapacityDec.gt(0)
          ? await tx.sellerOutstanding.findMany({
              where: { sellerId: settlement.sellerId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            })
          : [];
        const debtRecoveryPlan: Array<{ debt: (typeof openDebts)[number]; amount: Prisma.Decimal }> = [];
        let remainingDebtCapacityDec = debtCapacityDec;
        for (const debt of openDebts) {
          if (remainingDebtCapacityDec.lte(0)) break;
          const amountDec = Prisma.Decimal.min(remainingDebtCapacityDec, TaxMath.toDecimal(debt.remainingAmount));
          if (amountDec.gt(0)) debtRecoveryPlan.push({ debt, amount: amountDec });
          remainingDebtCapacityDec = TaxMath.nonNegativeExact(TaxMath.subtractExact(remainingDebtCapacityDec, amountDec));
        }
        const authoritativeDebtRecoveredAmountDec = debtRecoveryPlan.reduce(
          (sum, recovery) => TaxMath.addExact(sum, recovery.amount),
          new Prisma.Decimal(0)
        );
        if (TaxMath.subtractExact(sellerBal.outstandingCommission, authoritativeDebtRecoveredAmountDec).lt(-0.01)) {
          throw new AppError(
            'رصيد التزامات المحفظة لا يغطي مبالغ استرداد الدين المحسوبة. أوقف التنفيذ للمطابقة.',
            409,
            'SELLER_LIABILITY_BALANCE_MISMATCH'
          );
        }
        const authoritativePayableAmountDec = TaxMath.nonNegativeExact(
          TaxMath.subtractExact(
            TaxMath.subtractExact(authoritativeNetAmountDec, authoritativeReserveAmountDec),
            authoritativeDebtRecoveredAmountDec
          )
        );

        await tx.settlement.update({
          where: { id: settlement.id },
          data: {
            netSettlementAmount: authoritativeNetAmountDec,
            reserveAmount: authoritativeReserveAmountDec,
            debtRecoveredAmount: authoritativeDebtRecoveredAmountDec,
            payableSettlementAmount: authoritativePayableAmountDec,
          },
        });

        // 1. Allocate Reserve if reserveAmount > 0
        // SETL-001: Deduplicate against orders that already had reserves allocated upon delivery
        if (priorSettlementReserveAmountDec.gt(0) && additionalReserveAmountDec.gt(0)) {
          throw new AppError(
            'توجد حركة احتياطي سابقة مرتبطة بهذه التسوية وتحتاج إلى مطابقة يدوية.',
            409,
            'SETTLEMENT_RESERVE_LEDGER_MISMATCH'
          );
        }
        if (additionalReserveAmountDec.gt(0)) {
          await SellerReserveService.allocateReserveFromSettlement(tx, {
            sellerId: settlement.sellerId,
            settlementId: settlement.id,
            eligibleSettlementAmount: TaxMath.toNumber(authoritativeNetAmountDec),
            reservePercentage,
            reserveAmountOverride: TaxMath.toNumber(additionalReserveAmountDec),
            holdingDays: reservePolicy.holdingDays,
            qualifyingDeliveredAt,
            riskTier: reservePolicy.riskTier,
            currency: settlement.currency,
          });
        }

        // 2. Recover confirmed debt if debtRecoveredAmount > 0
        if (authoritativeDebtRecoveredAmountDec.gt(0)) {
          for (const recovery of debtRecoveryPlan) {
            const { debt, amount: toPayDec } = recovery;
            const newPaidDec = TaxMath.addExact(debt.paidAmount, toPayDec);
            const newRemainingDec = TaxMath.nonNegativeExact(TaxMath.subtractExact(debt.remainingAmount, toPayDec));
            const newStatus = newRemainingDec.lte(0) ? 'PAID' : 'PARTIALLY_PAID';
            const toPayNum = TaxMath.toNumber(toPayDec);

            await tx.sellerOutstanding.update({
              where: { id: debt.id },
              data: {
                paidAmount: newPaidDec,
                remainingAmount: newRemainingDec,
                status: newStatus,
              },
            });

            await tx.debtRecoveryAllocation.create({
              data: {
                sellerId: settlement.sellerId,
                settlementId: settlement.id,
                outstandingId: debt.id,
                amount: toPayDec,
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
                amount: toPayDec,
                type: 'OUTSTANDING_PAYMENT',
                referenceId: settlement.id,
                idempotencyKey: `settlement:debt:${settlement.id}:${debt.id}`,
                description: `سداد مديونية عبر تسوية #${settlement.settlementNumber} (${toPayNum} ${settlement.currency})`,
              },
            });
          }

          await tx.sellerBalance.update({
            where: { id: sellerBal.id },
            data: { outstandingCommission: { decrement: authoritativeDebtRecoveredAmountDec } },
          });
        }

        // 3. Credit remaining payable settlement to seller available balance
        // SETL-001: Check if payouts for these orders were already disbursed upon delivery
        // (order.state-machine.ts:567) or collected in cash (COD), preventing double payouts.
        const effectivePayableAmountDec = TaxMath.nonNegativeExact(
          TaxMath.subtractExact(
            TaxMath.subtractExact(authoritativePayableAmountDec, alreadyDisbursedAmountDec),
            codCoveredAmountDec
          )
        );

        if (effectivePayableAmountDec.gt(0)) {
          await tx.sellerBalance.update({
            where: { id: sellerBal.id },
            data: { availableBalance: { increment: effectivePayableAmountDec } },
          });

          await tx.sellerTransaction.create({
            data: {
              sellerBalanceId: sellerBal.id,
              settlementId: settlement.id,
              amount: effectivePayableAmountDec,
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
      if (
        !sellerBalance ||
        !sellerBalance.availableBalance.isFinite() ||
        sellerBalance.availableBalance.lt(0)
      ) {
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
      const amountOf = (value: Prisma.Decimal | number): Prisma.Decimal => {
        const dec = typeof value === 'number'
          ? (Number.isFinite(value) ? TaxMath.toDecimal(value) : null)
          : (value && value.isFinite() ? TaxMath.toDecimal(value) : null);
        if (!dec || dec.lt(0)) {
          throw new AppError('قيمة قيد التسوية غير صالحة؛ أوقف العكس للمطابقة.', 409, 'SETTLEMENT_LEDGER_INVALID');
        }
        return dec.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
      };
      const payoutAmountDec = payoutTransactions.reduce(
        (sum, entry) => TaxMath.addExact(sum, amountOf(entry.amount)),
        new Prisma.Decimal(0)
      );
      const debtAmountDec = debtAllocations.reduce(
        (sum, allocation) => TaxMath.addExact(sum, amountOf(allocation.amount)),
        new Prisma.Decimal(0)
      );
      const transactionDebtAmountDec = debtTransactions.reduce(
        (sum, entry) => TaxMath.addExact(sum, amountOf(entry.amount)),
        new Prisma.Decimal(0)
      );
      if (
        TaxMath.subtractExact(debtAmountDec, transactionDebtAmountDec).abs().gt(0.01) ||
        TaxMath.subtractExact(debtAmountDec, settlement.debtRecoveredAmount).abs().gt(0.01)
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
      const restoredDebtById = new Map<string, Prisma.Decimal>();
      for (const allocation of debtAllocations) {
        restoredDebtById.set(
          allocation.outstandingId,
          TaxMath.addExact(restoredDebtById.get(allocation.outstandingId) ?? 0, amountOf(allocation.amount))
        );
      }
      for (const debt of debts) {
        const restored = restoredDebtById.get(debt.id) ?? new Prisma.Decimal(0);
        if (
          debt.status === 'ADJUSTED' ||
          debt.status === 'WAIVED' ||
          TaxMath.addExact(debt.paidAmount, 0.01).lt(restored) ||
          TaxMath.addExact(debt.remainingAmount, restored).gt(TaxMath.addExact(debt.amount, 0.01))
        ) {
          throw new AppError('تغيرت حالة الدين بعد الاسترداد الأصلي؛ لا يمكن استعادته بأمان.', 409, 'SETTLEMENT_DEBT_ALREADY_ADJUSTED');
        }
      }

      const profile = await tx.sellerRiskProfile.findUnique({ where: { sellerId: settlement.sellerId } });
      const reserveAmountDec = reserveAllocations.reduce(
        (sum, allocation) => TaxMath.addExact(sum, amountOf(allocation.amount)),
        new Prisma.Decimal(0)
      );
      if (reserveAmountDec.gt(0) && (!profile || TaxMath.addExact(profile.totalReservedBalance, 0.01).lt(reserveAmountDec))) {
        throw new AppError('رصيد الاحتياطي لا يغطي عكس مخصصات التسوية.', 409, 'SETTLEMENT_RESERVE_BALANCE_MISMATCH');
      }

      const payoutDebitedDec = Prisma.Decimal.min(TaxMath.toDecimal(sellerBalance.availableBalance), payoutAmountDec);
      const payoutLiabilityDec = TaxMath.nonNegativeExact(TaxMath.subtractExact(payoutAmountDec, payoutDebitedDec));
      if (payoutLiabilityDec.gt(0)) {
        if (!profile || !profile.maxExposureLimit.isFinite() || profile.maxExposureLimit.lte(0)) {
          throw new AppError('الأموال المصروفة لا يمكن استردادها من الرصيد ولا يوجد حد انكشاف موثق لدعم مديونية جديدة.', 409, 'SETTLEMENT_REVERSAL_UNFUNDED');
        }
        const existingOpen = await tx.sellerOutstanding.aggregate({
          where: { sellerId: settlement.sellerId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
          _sum: { remainingAmount: true },
        });
        if (
          TaxMath.addExact(existingOpen._sum.remainingAmount ?? 0, payoutLiabilityDec).gt(
            TaxMath.addExact(profile.maxExposureLimit, 0.01)
          )
        ) {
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
          payoutDebited: payoutDebitedDec,
          payoutLiability: payoutLiabilityDec,
          debtRestored: debtAmountDec,
          reserveReversed: reserveAmountDec,
        },
      });

      let remainingAvailableDebitDec = payoutDebitedDec;
      for (const original of payoutTransactions) {
        const originalAmountDec = amountOf(original.amount);
        const debitDec = Prisma.Decimal.min(remainingAvailableDebitDec, originalAmountDec);
        const liabilityDec = TaxMath.nonNegativeExact(TaxMath.subtractExact(originalAmountDec, debitDec));
        if (debitDec.gt(0)) {
          await tx.sellerTransaction.create({
            data: {
              sellerBalanceId: sellerBalance.id,
              settlementId: settlement.id,
              settlementReversalId: reversal.id,
              reversalOfTransactionId: original.id,
              amount: debitDec,
              type: 'DEBIT',
              referenceId: settlement.id,
              idempotencyKey: `settlement:reversal:${reversal.id}:payout:${original.id}:debit`,
              description: `Compensating debit for settlement ${settlement.settlementNumber}`,
            },
          });
        }
        if (liabilityDec.gt(0)) {
          await tx.sellerTransaction.create({
            data: {
              sellerBalanceId: sellerBalance.id,
              settlementId: settlement.id,
              settlementReversalId: reversal.id,
              reversalOfTransactionId: original.id,
              amount: liabilityDec,
              type: 'SETTLEMENT_REVERSAL_LIABILITY',
              referenceId: settlement.id,
              idempotencyKey: `settlement:reversal:${reversal.id}:payout:${original.id}:liability`,
              description: `Receivable for previously disbursed settlement ${settlement.settlementNumber}`,
            },
          });
        }
        remainingAvailableDebitDec = TaxMath.nonNegativeExact(TaxMath.subtractExact(remainingAvailableDebitDec, debitDec));
      }

      const matchedDebtTransactionIds = new Set<string>();
      for (const originalAllocation of debtAllocations) {
        const originalTransaction = originalAllocation.idempotencyKey
          ? debtTransactions.find((entry) => entry.idempotencyKey === originalAllocation.idempotencyKey && !matchedDebtTransactionIds.has(entry.id))
          : debtTransactions.find((entry) => !matchedDebtTransactionIds.has(entry.id) && amountOf(entry.amount).eq(amountOf(originalAllocation.amount)));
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
        const restored = restoredDebtById.get(debt.id) ?? new Prisma.Decimal(0);
        const paidAmount = TaxMath.nonNegativeExact(TaxMath.subtractExact(debt.paidAmount, restored));
        const remainingAmount = TaxMath.addExact(debt.remainingAmount, restored);
        await tx.sellerOutstanding.update({
          where: { id: debt.id },
          data: {
            paidAmount,
            remainingAmount,
            status: paidAmount.lte(0) ? 'OPEN' : 'PARTIALLY_PAID',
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
          availableBalance: { decrement: payoutDebitedDec },
          outstandingCommission: { increment: TaxMath.addExact(debtAmountDec, payoutLiabilityDec) },
        },
      });
      if (payoutLiabilityDec.gt(0)) {
        await tx.sellerOutstanding.create({
          data: {
            sellerId: settlement.sellerId,
            sourceType: 'SETTLEMENT_REVERSAL',
            sourceReference: settlement.id,
            amount: payoutLiabilityDec,
            paidAmount: 0,
            remainingAmount: payoutLiabilityDec,
            currency: settlement.currency,
            status: 'OPEN',
            warningLevel: 'CRITICAL',
            metadata: JSON.stringify({ settlementId: settlement.id, reversalId: reversal.id }),
            settlementReversalId: reversal.id,
          },
        });
      }
      if (reserveAmountDec.gt(0)) {
        await tx.sellerRiskProfile.update({
          where: { sellerId: settlement.sellerId },
          data: { totalReservedBalance: { decrement: reserveAmountDec }, lastEvaluatedAt: new Date() },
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

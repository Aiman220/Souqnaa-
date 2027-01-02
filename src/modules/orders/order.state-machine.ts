import { prisma } from '../../database/prisma';
import { redis } from '../../database/redis';
import { AppError } from '../../middleware/error.middleware';
import {
  OrderStatus,
  SellerOrderStatus,
  PaymentStatus,
  TransactionType,
  CancellationRequestStatus,
  ReturnRequestStatus,
  RefundStatus,
  NotificationType,
  WalletTxType,
} from '@prisma/client';
import { SocketService } from '../../services/websocket/socket.service';
import { CustomerWalletService } from '../wallet/customer-wallet.service';
import { RewardsEarningService } from '../rewards/services/rewards-earning.service';
import { RewardsReversalService } from '../rewards/services/rewards-reversal.service';
import { NotificationEventFactory } from '../notifications/events/domain-events';
import { notificationDispatcher } from '../notifications/services/notification-dispatcher';
import { ShippingPromotionBudgetService } from '../promotions/services/shipping-promotion-budget.service';
import { MembershipEligibilityService } from '../membership/membership-eligibility.service';
import { SellerFinancialRiskService } from '../commission/seller-financial-risk.service';
import { SellerReserveService } from '../commission/seller-reserve.service';
import { CustomerCodEligibilityService } from '../payments/customer-cod-eligibility.service';
import { TaxMath } from '../tax/tax.math';
import { FinancialAdjustmentService } from '../financial-adjustments/financial-adjustment.service';
import { AnalyticsCacheService } from '../analytics/services/analytics-cache.service';
import { assertEmergencyModuleOperational } from '../emergency-operations/emergency-operations.middleware';

/**
 * Valid transitions for Seller Orders / Orders based on current status.
 */
export const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  PENDING: [
    'CONFIRMED',
    'DELIVERED',
    'CANCELLED_BY_CUSTOMER',
    'CANCELLED_BY_SELLER',
    'REJECTED_BY_SELLER',
    'CANCELLED_BY_ADMIN',
  ],
  CONFIRMED: [
    'PROCESSING',
    'READY_TO_SHIP',
    'SHIPPED',
    'DELIVERED',
    'CANCELLATION_REQUESTED',
    'CANCELLED_BY_SELLER',
    'CANCELLED_BY_ADMIN',
  ],
  PROCESSING: [
    'READY_TO_SHIP',
    'SHIPPED',
    'DELIVERED',
    'CANCELLATION_REQUESTED',
    'CANCELLED_BY_SELLER',
    'CANCELLED_BY_ADMIN',
  ],
  READY_TO_SHIP: [
    'SHIPPED',
    'DELIVERED',
    'CANCELLED_BY_ADMIN',
  ],
  SHIPPED: [
    'DELIVERED',
    'RETURN_REQUESTED',
  ],
  DELIVERED: [
    'RETURN_REQUESTED',
  ],
  CANCELLATION_REQUESTED: [
    'CANCELLED_BY_CUSTOMER',
    'CANCELLED_BY_SELLER',
    'CANCELLED_BY_ADMIN',
    'CONFIRMED',
    'PROCESSING',
    'READY_TO_SHIP',
  ],
  RETURN_REQUESTED: [
    'RETURN_APPROVED',
    'DELIVERED',
    'REFUND_PENDING',
    'REFUNDED',
  ],
  RETURN_APPROVED: [
    'RETURNED',
    'REFUND_PENDING',
    'REFUNDED',
  ],
  RETURNED: [
    'REFUND_PENDING',
    'REFUNDED',
  ],
  REFUND_PENDING: [
    'REFUNDED',
  ],
  REFUNDED: [],
  CANCELLED_BY_CUSTOMER: [],
  CANCELLED_BY_SELLER: [],
  REJECTED_BY_SELLER: [],
  CANCELLED_BY_ADMIN: [],
};

export class OrderStateMachine {
  /**
   * Acquires a PostgreSQL row-level lock on `SellerBalance` for `sellerId` inside
   * a transaction, preventing concurrent lost-update races on `pendingBalance`
   * and `availableBalance`. Creates the balance row if missing.
   */
  private static async lockAndReadSellerBalance(tx: any, sellerId: string) {
    let lockedRows: Array<{ id: string }> = [];
    if (typeof tx.$queryRaw === 'function') {
      lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "SellerBalance" WHERE "sellerId" = ${sellerId} FOR UPDATE
      `;
    }
    if (lockedRows && lockedRows.length > 0) {
      return tx.sellerBalance.findUnique({ where: { id: lockedRows[0].id } });
    }
    const existing = await tx.sellerBalance.findUnique({ where: { sellerId } });
    if (existing) {
      return existing;
    }
    const created = await tx.sellerBalance.upsert({
      where: { sellerId },
      update: {},
      create: {
        sellerId,
        pendingBalance: 0,
        availableBalance: 0,
        withdrawnBalance: 0,
      },
    });
    if (typeof tx.$queryRaw === 'function') {
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "SellerBalance" WHERE "id" = ${created.id} FOR UPDATE
      `;
      return tx.sellerBalance.findUnique({ where: { id: created.id } });
    }
    return created;
  }

  /**
   * Validate if a transition from `currentStatus` to `targetStatus` is permitted.
   */
  static isValidTransition(currentStatus: string, targetStatus: string): boolean {
    const allowed = ALLOWED_TRANSITIONS[currentStatus] || [];
    return allowed.includes(targetStatus);
  }

  /**
   * Recalculate and update parent Order status from all its child SellerOrders.
   * Partitions sub-orders into active fulfillment vs terminal states to prevent
   * premature confirmation and erroneous reversion to PENDING when partial deliveries occur.
   */
  static async syncParentOrderStatus(orderId: string, tx: any = prisma): Promise<OrderStatus> {
    const allSellerOrders = await tx.sellerOrder.findMany({
      where: { orderId },
      select: { status: true },
    });

    if (allSellerOrders.length === 0) return OrderStatus.PENDING;

    const statuses: string[] = allSellerOrders.map((so: any) => String(so.status));

    const isTerminalCancelled = (s: string) =>
      s.startsWith('CANCELLED_') || s === 'REJECTED_BY_SELLER';
    const isTerminalRefundedOrReturned = (s: string) =>
      s === 'REFUNDED' || s === 'RETURNED';
    const isTerminal = (s: string) =>
      isTerminalCancelled(s) || isTerminalRefundedOrReturned(s);

    const activeStatuses = statuses.filter((s) => !isTerminal(s));

    let parentStatus: OrderStatus = OrderStatus.PENDING;

    if (activeStatuses.length === 0) {
      // All sub-orders have reached terminal states
      if (statuses.every((s: string) => s === 'CANCELLED_BY_CUSTOMER')) {
        parentStatus = OrderStatus.CANCELLED_BY_CUSTOMER;
      } else if (statuses.every((s: string) => s === 'REJECTED_BY_SELLER')) {
        parentStatus = OrderStatus.REJECTED_BY_SELLER;
      } else if (statuses.every((s: string) => s === 'CANCELLED_BY_ADMIN')) {
        parentStatus = OrderStatus.CANCELLED_BY_ADMIN;
      } else if (statuses.every((s: string) => s === 'REFUNDED')) {
        parentStatus = OrderStatus.REFUNDED;
      } else if (statuses.every((s: string) => s === 'RETURNED')) {
        parentStatus = OrderStatus.RETURNED;
      } else if (statuses.some((s: string) => s === 'REFUNDED')) {
        parentStatus = OrderStatus.REFUNDED;
      } else {
        parentStatus = OrderStatus.CANCELLED_BY_SELLER;
      }
    } else {
      // At least one sub-order is in active fulfillment
      if (activeStatuses.every((s: string) => s === 'DELIVERED')) {
        parentStatus = OrderStatus.DELIVERED;
      } else if (activeStatuses.some((s: string) => s === 'SHIPPED')) {
        parentStatus = OrderStatus.SHIPPED;
      } else if (activeStatuses.some((s: string) => s === 'READY_TO_SHIP')) {
        parentStatus = OrderStatus.READY_TO_SHIP;
      } else if (activeStatuses.some((s: string) => s === 'PROCESSING')) {
        parentStatus = OrderStatus.PROCESSING;
      } else if (activeStatuses.some((s: string) => s === 'PENDING')) {
        // If any active seller sub-order is still pending acceptance,
        // the parent order must NOT prematurely appear confirmed.
        parentStatus = OrderStatus.PENDING;
      } else if (activeStatuses.every((s: string) => s === 'CONFIRMED' || s === 'DELIVERED')) {
        parentStatus = OrderStatus.CONFIRMED;
      } else if (activeStatuses.some((s: string) => s === 'RETURN_REQUESTED')) {
        parentStatus = OrderStatus.RETURN_REQUESTED;
      } else if (activeStatuses.some((s: string) => s === 'RETURN_APPROVED')) {
        parentStatus = OrderStatus.RETURN_APPROVED;
      } else if (activeStatuses.some((s: string) => s === 'CANCELLATION_REQUESTED')) {
        parentStatus = OrderStatus.CANCELLATION_REQUESTED;
      } else {
        parentStatus = OrderStatus.PENDING;
      }
    }

    const currentOrder = typeof tx.order?.findUnique === 'function'
      ? await tx.order.findUnique({
          where: { id: orderId },
          select: { status: true },
        })
      : null;

    if (currentOrder && currentOrder.status !== parentStatus && typeof tx.orderStatusHistory?.create === 'function') {
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          sellerOrderId: null,
          fromStatus: currentOrder.status,
          toStatus: parentStatus,
          status: parentStatus,
          changedBy: 'SYSTEM',
          changedByRole: 'SYSTEM',
          note: `تحديث الحالة العامة للطلب إلى ${parentStatus}`,
        },
      });
    }

    await tx.order.update({
      where: { id: orderId },
      data: {
        status: parentStatus,
        ...(parentStatus === OrderStatus.DELIVERED ? { deliveredAt: new Date() } : {}),
      },
    });

    return parentStatus;
  }

  /**
   * Execute state transition on a SellerOrder with inventory, finance, and history handling.
   */
  static async transitionSellerOrder(params: {
    sellerOrderId: string;
    targetStatus: SellerOrderStatus;
    changedBy: string;
    changedByRole: 'CUSTOMER' | 'SELLER' | 'ADMIN' | 'SYSTEM';
    reason?: string;
    note?: string;
    metadata?: Record<string, any>;
  }) {
    const {
      sellerOrderId,
      targetStatus,
      changedBy,
      changedByRole,
      reason,
      note,
      metadata,
    } = params;

    const sellerOrder = await prisma.sellerOrder.findUnique({
      where: { id: sellerOrderId },
      include: {
        items: true,
        seller: {
          select: {
            id: true,
            userId: true,
            stores: { select: { id: true, name: true }, take: 1 },
          },
        },
        order: {
          include: {
            payment: true,
            user: { select: { id: true, firstName: true, lastName: true } },
          },
        },
      },
    });

    if (!sellerOrder) throw new AppError('طلب المتجر غير موجود', 404);

    // Defense-in-depth authorization check: Ensure sellers can only act on their own sub-orders
    if (changedByRole === 'SELLER') {
      const isAuthorizedSeller =
        sellerOrder.seller?.userId === changedBy ||
        sellerOrder.sellerId === changedBy;
      if (!isAuthorizedSeller) {
        throw new AppError('غير مصرح لك بتعديل هذا الطلب لأنه تابع لمتجر آخر', 403, 'FORBIDDEN');
      }
    } else if (changedByRole === 'CUSTOMER') {
      if (sellerOrder.order?.userId !== changedBy) {
        throw new AppError('غير مصرح لك بتعديل هذا الطلب', 403, 'FORBIDDEN');
      }
    }

    const currentStatus = sellerOrder.status as string;
    const targetStatusStr = targetStatus as string;

    if (currentStatus === targetStatusStr) {
      // Idempotent: Already in target status, return current order state gracefully
      return {
        sellerOrder,
        parentStatus: sellerOrder.order?.status || currentStatus,
        soldCountUpdates: [],
      };
    }

    if (!this.isValidTransition(currentStatus, targetStatusStr)) {
      throw new AppError(
        `لا يمكن تحويل حالة الطلب من [${currentStatus}] إلى [${targetStatusStr}]`,
        422
      );
    }

    if (
      changedByRole === 'SELLER' &&
      currentStatus === 'PENDING' &&
      ['CONFIRMED', 'PROCESSING', 'READY_TO_SHIP', 'DELIVERED'].includes(targetStatusStr)
    ) {
      await assertEmergencyModuleOperational('SELLER_ORDER_ACCEPTANCE');
    }
    if (['PROCESSING', 'READY_TO_SHIP'].includes(targetStatusStr)) {
      await assertEmergencyModuleOperational('ORDER_PROCESSING');
    }
    if (
      targetStatusStr === 'SHIPPED' ||
      (targetStatusStr === 'DELIVERED' && changedByRole !== 'CUSTOMER')
    ) {
      await assertEmergencyModuleOperational('ORDER_FULFILLMENT');
    }

    const isCancellationOrRejection =
      targetStatusStr.startsWith('CANCELLED_') || targetStatusStr === 'REJECTED_BY_SELLER';

    const result = await prisma.$transaction(async (tx) => {
      const soldCountUpdates: Array<{ productId: string; soldCount: number; delta: number }> = [];

      // 0. Concurrency & TOCTOU Protection: Re-read authoritative status inside transaction
      const currentSubOrder = await tx.sellerOrder.findUnique({
        where: { id: sellerOrderId },
        select: { status: true },
      });

      if (!currentSubOrder) throw new AppError('طلب المتجر غير موجود', 404);

      const latestStatus = currentSubOrder.status as string;

      // Idempotent: Already transitioned by another concurrent request
      if (latestStatus === targetStatusStr) {
        return {
          sellerOrder,
          parentStatus: sellerOrder.order?.status || latestStatus,
          soldCountUpdates: [],
        };
      }

      // Re-verify transition validity against the latest database state
      if (!this.isValidTransition(latestStatus, targetStatusStr)) {
        throw new AppError(
          `تعارض في التحديث المتزامن: لا يمكن تحويل حالة الطلب الحالية [${latestStatus}] إلى [${targetStatusStr}]`,
          409,
          'CONCURRENT_TRANSITION_CONFLICT'
        );
      }

      // 1. Update Seller Order Status using atomic CAS guard
      const casUpdate = await tx.sellerOrder.updateMany({
        where: {
          id: sellerOrderId,
          status: currentSubOrder.status,
        },
        data: {
          status: targetStatus,
          ...(targetStatusStr === 'DELIVERED' ? { deliveredAt: new Date() } : {}),
        },
      });

      if (casUpdate.count === 0) {
        throw new AppError(
          'تعارض في التحديث المتزامن للطلب. يرجى إعادة المحاولة.',
          409,
          'CONCURRENT_TRANSITION_CONFLICT'
        );
      }

      const updatedSellerOrder = await tx.sellerOrder.findUnique({
        where: { id: sellerOrderId },
      });
      if (!updatedSellerOrder) throw new AppError('طلب المتجر غير موجود', 404);

      // 2. Manage Inventory & Balance based on target status
      if (isCancellationOrRejection) {
        // Release reserved stock back to available safely
        for (const item of sellerOrder.items) {
          if (item.variantId) {
            await tx.productVariant.update({
              where: { id: item.variantId },
              data: { stockQuantity: { increment: item.quantity } },
            });
          } else if (item.fulfillmentType !== 'DIGITAL') {
            const inv = await tx.inventory.findUnique({ where: { productId: item.productId } });
            if (inv) {
              if (currentStatus === 'DELIVERED') {
                // Already delivered: reserved was already decremented upon delivery. Restock quantity.
                await tx.inventory.update({
                  where: { productId: item.productId },
                  data: {
                    quantity: { increment: item.quantity },
                    reserved: Math.max(0, inv.reserved),
                  },
                });
              } else {
                // Pre-delivery cancellation: release reserved stock safely without going negative
                await tx.inventory.update({
                  where: { productId: item.productId },
                  data: { reserved: Math.max(0, inv.reserved - item.quantity) },
                });
              }
            }
          }
        }

        // Revert seller pending balance atomically under row-level FOR UPDATE lock
        const payout = TaxMath.toDecimal(sellerOrder.sellerPayout ?? 0);
        if (payout.greaterThan(0) && currentStatus !== 'DELIVERED') {
          const currentBal = await this.lockAndReadSellerBalance(tx, sellerOrder.sellerId);
          const currentPending = TaxMath.nonNegativeExact(currentBal?.pendingBalance ?? 0);
          const newPending = TaxMath.nonNegativeExact(TaxMath.subtractExact(currentPending, payout));

          await tx.sellerBalance.update({
            where: { id: currentBal.id },
            data: {
              pendingBalance: newPending,
            },
          });
        }

        // If order was PAID (via Card, Online, SOUQNApay Wallet, etc.) -> directly credit back customer's local wallet with full payment
        const isPaid = Boolean(
          sellerOrder.order.payment &&
          (sellerOrder.order.payment.status === PaymentStatus.PAID ||
            sellerOrder.order.payment.status === PaymentStatus.PARTIALLY_REFUNDED ||
            sellerOrder.order.payment.paidAt !== null)
        );
        let cancellationRefundAmount = TaxMath.toDecimal(0);
        let refundLedgerEntryId: string | null = null;

        if (isPaid) {
          // Query sibling seller orders for this parent order
          const allSubOrders = await tx.sellerOrder.findMany({
            where: { orderId: sellerOrder.orderId },
            select: {
              id: true,
              status: true,
              subtotal: true,
              deliveryFee: true,
              customerDeliveryCharge: true,
              taxAmount: true,
              voucherDiscountAmount: true,
            },
          });

          const isSingleSubOrder = allSubOrders.length <= 1;
          const otherSubOrders = allSubOrders.filter((s) => s.id !== sellerOrder.id);
          const allOthersTerminated = otherSubOrders.every((s) => {
            const st = String(s.status);
            return (
              st.startsWith('CANCELLED_') ||
              st === 'REJECTED_BY_SELLER' ||
              st === 'CANCELLED' ||
              st === 'RETURN_APPROVED' ||
              st === 'RETURNED' ||
              st === 'REFUNDED'
            );
          });

          // Sum all previous wallet refunds for this parent order to avoid over-refunding
          const priorRefundLedgers = await tx.walletLedgerEntry.findMany({
            where: {
              referenceId: sellerOrder.orderId,
              type: WalletTxType.ORDER_REFUND,
              direction: 'CREDIT',
            },
            select: { amount: true },
          });
          const priorRefundTotal = TaxMath.sumExact(priorRefundLedgers.map((l: any) => l.amount ?? 0));
          const fullOrderPayment = TaxMath.toDecimal(sellerOrder.order.total ?? 0);
          const maxRemainingToRefund = TaxMath.nonNegativeExact(TaxMath.subtractExact(fullOrderPayment, priorRefundTotal));

          let refundAmount = 0;
          if (isSingleSubOrder || allOthersTerminated) {
            // Full remaining payment of the order returned to customer wallet
            refundAmount = TaxMath.toNumber(maxRemainingToRefund);
          } else {
            // Proportional full payment for this seller sub-order:
            // subtotal + customer delivery charge + tax - voucher discount
            const custDelivery = sellerOrder.customerDeliveryCharge ?? sellerOrder.deliveryFee ?? 0;
            const custTax = sellerOrder.taxAmount ?? 0;
            const custDiscount = sellerOrder.voucherDiscountAmount ?? 0;
            const subOrderFullAmount = TaxMath.nonNegative(
              TaxMath.subtract(TaxMath.add(TaxMath.add(sellerOrder.subtotal, custDelivery), custTax), custDiscount)
            );
            refundAmount = Math.min(subOrderFullAmount, TaxMath.toNumber(maxRemainingToRefund));
          }

          if (refundAmount > 0) {
            const refundCredit = await CustomerWalletService.creditForOrderRefund(
              {
                customerId: sellerOrder.order.userId,
                orderId: sellerOrder.orderId,
                orderNumber: sellerOrder.order.orderNumber,
                amount: refundAmount,
                reason:
                  reason ||
                  (targetStatusStr === 'REJECTED_BY_SELLER'
                    ? 'رفض الطلب من قبل المتجر واسترداد كامل المبلغ للمحفظة'
                    : 'إلغاء الطلب واسترداد كامل المبلغ للمحفظة'),
                referenceType: `SELLER_ORDER_${sellerOrderId}`,
              },
              tx
            );
            refundLedgerEntryId = (refundCredit as any).ledgerEntry?.id || null;
            cancellationRefundAmount = TaxMath.toDecimal(refundAmount);

            const isOrderFullyRefunded = TaxMath.subtract(maxRemainingToRefund, refundAmount) <= 0.01;
            await tx.payment.update({
              where: { orderId: sellerOrder.orderId },
              data: {
                status: isOrderFullyRefunded ? PaymentStatus.REFUNDED : PaymentStatus.PARTIALLY_REFUNDED,
              },
            });

            if (isSingleSubOrder || allOthersTerminated) {
              await OrderStateMachine.releasePromotionsAndVouchersOnCancellation(tx, sellerOrder.orderId);
            }
          }

        }

        const cancelledValue = TaxMath.nonNegativeExact(
          TaxMath.subtractExact(
            TaxMath.addExact(
              TaxMath.addExact(sellerOrder.subtotal, sellerOrder.customerDeliveryCharge ?? sellerOrder.deliveryFee ?? 0),
              sellerOrder.taxAmount ?? 0
            ),
            sellerOrder.voucherDiscountAmount ?? 0
          )
        );
        await FinancialAdjustmentService.record(tx, {
          kind: 'ORDER_CANCELLED',
          idempotencyKey: `order-cancel:seller-order:${sellerOrder.id}`,
          orderId: sellerOrder.orderId,
          sellerId: sellerOrder.sellerId,
          amount: cancellationRefundAmount,
          currency: sellerOrder.order.currency || 'YER',
          referenceId: refundLedgerEntryId,
          description: `Seller order cancellation adjustment ${sellerOrder.sellerOrderNumber || sellerOrder.id}`,
          metadata: {
            sellerOrderId: sellerOrder.id,
            cancelledValueExact: cancelledValue.toFixed(2),
            customerRefundExact: cancellationRefundAmount.toFixed(2),
            status: targetStatusStr,
            changedBy,
            changedByRole,
          },
        });
      } else if (targetStatusStr === 'DELIVERED') {
        const wasDelivered = currentStatus === 'DELIVERED';
        // Permanent stock deduction & sold count increment (Idempotent: only if not previously delivered)
        if (!wasDelivered) {
          for (const item of sellerOrder.items) {
            if (!item.variantId && item.fulfillmentType !== 'DIGITAL') {
              const inv = await tx.inventory.findUnique({ where: { productId: item.productId } });
              if (inv) {
                await tx.inventory.update({
                  where: { productId: item.productId },
                  data: {
                    quantity: Math.max(0, inv.quantity - item.quantity),
                    reserved: Math.max(0, inv.reserved - item.quantity),
                  },
                });
              }
            }
            if (item.productId) {
              const updatedProduct = await tx.product.update({
                where: { id: item.productId },
                data: {
                  soldCount: { increment: item.quantity },
                },
                select: { id: true, soldCount: true },
              });
              soldCountUpdates.push({
                productId: updatedProduct.id,
                soldCount: updatedProduct.soldCount,
                delta: item.quantity,
              });
            }
          }
        }

        const isCodOrder = sellerOrder.order.payment?.method === 'CASH_ON_DELIVERY';
        const payout = TaxMath.toDecimal(sellerOrder.sellerPayout ?? 0);

        if (!wasDelivered) {
          // Lock SellerBalance row first to eliminate lost-update races across concurrent deliveries
          const currentBal = await this.lockAndReadSellerBalance(tx, sellerOrder.sellerId);
          const currentPending = TaxMath.nonNegativeExact(currentBal?.pendingBalance ?? 0);
          const newPending = TaxMath.nonNegativeExact(TaxMath.subtractExact(currentPending, payout));

          if (isCodOrder) {
            // COD: Cash is collected in person by seller/courier upon delivery.
            // Marketplace does NOT credit availableBalance to prevent double payout.
            await tx.sellerBalance.update({
              where: { id: currentBal.id },
              data: {
                pendingBalance: newPending,
              },
            });
          } else {
            // Prepaid: Use unified authoritative reserve policy (feature-flag consistent with SettlementEngine).
            const reservePolicy = await SellerReserveService.resolveEffectiveReservePolicy(tx, sellerOrder.sellerId);
            const reservePercentage = reservePolicy.reservePercentage;
            const holdingDays = reservePolicy.holdingDays;
            const reserveAmount =
              reservePolicy.enabled && payout.greaterThan(0) && reservePercentage > 0
                ? TaxMath.multiply(payout, reservePercentage)
                : 0;
            const liquidPayout = TaxMath.subtract(payout, reserveAmount);

            const bal = await tx.sellerBalance.update({
              where: { id: currentBal.id },
              data: {
                pendingBalance: newPending,
                availableBalance: { increment: liquidPayout },
              },
            });

            if (reserveAmount > 0) {
              await SellerReserveService.allocateReserveFromDeliveredOrder(tx, {
                sellerId: sellerOrder.sellerId,
                sellerOrderId: sellerOrder.id,
                orderNumber: sellerOrder.order.orderNumber,
                payoutAmount: TaxMath.toNumber(payout),
                reserveAmount,
                reservePercentage,
                holdingDays,
              });
            }

            // Record credit transaction (idempotent per sellerOrderId)
            if (liquidPayout > 0) {
              const reservePctLabel = Math.round(reservePercentage * 100);
              await tx.sellerTransaction.create({
                data: {
                  sellerBalanceId: bal.id,
                  amount: liquidPayout,
                  type: TransactionType.CREDIT,
                  referenceId: sellerOrder.id,
                  idempotencyKey: `seller-order:payout:${sellerOrder.id}`,
                  description: `أرباح الطلب #${sellerOrder.order.orderNumber}${reserveAmount > 0 ? ` (صافي بعد حجز ${reservePctLabel}% احتياطي ${holdingDays} يوماً)` : ''}`,
                },
              });
            }
          }
        }

        // Update payment status to PAID if it was CASH_ON_DELIVERY and PENDING
        if (sellerOrder.order.payment && sellerOrder.order.payment.status === PaymentStatus.PENDING) {
          await tx.payment.update({
            where: { orderId: sellerOrder.orderId },
            data: { status: PaymentStatus.PAID, paidAt: new Date() },
          });
        }

        // Authoritative Platform Commission collection & Outstanding liability handling
        await SellerFinancialRiskService.processDeliveredOrderCommission(tx, {
          sellerOrderId: sellerOrder.id,
          orderNumber: sellerOrder.order.orderNumber,
          sellerId: sellerOrder.sellerId,
          commissionAmount: TaxMath.toNumber(sellerOrder.commissionAmount),
          isCod: isCodOrder,
        });
      } else if (targetStatusStr === 'RETURN_APPROVED' || targetStatusStr === 'REFUNDED') {
        // If order had previously been delivered or in return flow, adjust seller balance and liabilities
        const wasDelivered =
          currentStatus === 'DELIVERED' ||
          currentStatus === 'RETURN_REQUESTED' ||
          currentStatus === 'RETURN_APPROVED' ||
          Boolean(sellerOrder.deliveredAt || (sellerOrder.order as any)?.deliveredAt);
        const sellerBalance = await tx.sellerBalance.findUnique({
          where: { sellerId: sellerOrder.sellerId },
        });

        if (sellerBalance && wasDelivered) {
          // Revert sold count for returned delivered items
          for (const item of sellerOrder.items) {
            if (item.productId) {
              const currentProd = await tx.product.findUnique({
                where: { id: item.productId },
                select: { soldCount: true },
              });
              if (currentProd && currentProd.soldCount > 0) {
                const newSoldCount = Math.max(0, currentProd.soldCount - item.quantity);
                const updatedProduct = await tx.product.update({
                  where: { id: item.productId },
                  data: { soldCount: newSoldCount },
                  select: { id: true, soldCount: true },
                });
                soldCountUpdates.push({
                  productId: updatedProduct.id,
                  soldCount: updatedProduct.soldCount,
                  delta: -item.quantity,
                });
              }
            }
          }

          // RFND-004: Revert / Release active reserve allocations held for this returned seller order
          const activeAllocations = await tx.sellerReserveAllocation.findMany({
            where: {
              sellerId: sellerOrder.sellerId,
              status: { in: ['RESERVED', 'EXTENDED', 'DISPUTED'] },
              OR: [
                { originatingSellerOrderId: sellerOrder.id },
                { reason: { contains: sellerOrder.order.orderNumber } },
              ],
            },
          });
          let cancelledReserveTotal = TaxMath.toDecimal(0);
          for (const alloc of activeAllocations) {
            await tx.sellerReserveAllocation.update({
              where: { id: alloc.id },
              data: {
                status: 'RELEASED',
                releasedAt: new Date(),
                reason: `إلغاء حجز الاحتياطي واسترجاعه لاسترجاع الطلب #${sellerOrder.order.orderNumber}`,
              },
            });
            cancelledReserveTotal = TaxMath.addExact(cancelledReserveTotal, alloc.amount);
            await tx.sellerRiskProfile.updateMany({
              where: { sellerId: sellerOrder.sellerId },
              data: {
                totalReservedBalance: { decrement: alloc.amount },
              },
            });
          }

          const rawPayout = sellerOrder.sellerPayout ?? 0;
          const deduction = TaxMath.nonNegative(TaxMath.subtract(rawPayout, cancelledReserveTotal));
          if (deduction > 0) {
            const currentAvailable = TaxMath.toNumber(sellerBalance.availableBalance ?? 0);
            if (currentAvailable >= deduction) {
              await tx.sellerBalance.update({
                where: { sellerId: sellerOrder.sellerId },
                data: { availableBalance: TaxMath.subtract(currentAvailable, deduction) },
              });
              await tx.sellerTransaction.create({
                data: {
                  sellerBalanceId: sellerBalance.id,
                  amount: -deduction,
                  type: TransactionType.REFUND,
                  referenceId: sellerOrder.id,
                  description: `خصم استرجاع الطلب #${sellerOrder.order.orderNumber}`,
                },
              });
            } else {
              const availableDeduction = Math.max(0, currentAvailable);
              const outstandingDebt = TaxMath.subtract(deduction, availableDeduction);
              await tx.sellerBalance.update({
                where: { sellerId: sellerOrder.sellerId },
                data: {
                  availableBalance: 0,
                  outstandingCommission: { increment: outstandingDebt },
                },
              });
              if (availableDeduction > 0) {
                await tx.sellerTransaction.create({
                  data: {
                    sellerBalanceId: sellerBalance.id,
                    amount: -availableDeduction,
                    type: TransactionType.REFUND,
                    referenceId: sellerOrder.id,
                    description: `خصم استرجاع جزئي للطلب #${sellerOrder.order.orderNumber}`,
                  },
                });
              }
              await tx.sellerOutstanding.create({
                data: {
                  sellerId: sellerOrder.sellerId,
                  sourceType: 'REFUND_LIABILITY',
                  sourceReference: sellerOrder.order.orderNumber,
                  amount: outstandingDebt,
                  paidAmount: 0,
                  remainingAmount: outstandingDebt,
                  currency: 'YER',
                  status: 'OPEN',
                  warningLevel: 'NORMAL',
                  metadata: JSON.stringify({
                    sellerOrderId: sellerOrder.id,
                    orderNumber: sellerOrder.order.orderNumber,
                    totalPayout: deduction,
                    coveredFromBalance: availableDeduction,
                    outstandingDebt,
                    createdAt: new Date().toISOString(),
                  }),
                },
              });
              await tx.sellerTransaction.create({
                data: {
                  sellerBalanceId: sellerBalance.id,
                  amount: -outstandingDebt,
                  type: TransactionType.OUTSTANDING_PAYMENT,
                  referenceId: sellerOrder.id,
                  description: `مديونية معلقة لاسترجاع الطلب #${sellerOrder.order.orderNumber}`,
                },
              });
            }
          }
        }

        // Refund full payment to customer wallet upon return approval if order was paid
        const isPaid = Boolean(
          sellerOrder.order.payment &&
          (sellerOrder.order.payment.status === PaymentStatus.PAID ||
            sellerOrder.order.payment.status === PaymentStatus.PARTIALLY_REFUNDED ||
            sellerOrder.order.payment.method === 'WALLET' ||
            sellerOrder.order.payment.paidAt !== null)
        );

        if (isPaid) {
          const account = await tx.walletAccount.findUnique({
            where: { userId: sellerOrder.order.userId },
          });

          const existingReturnRefund = account ? await tx.walletLedgerEntry.findFirst({
            where: {
              walletAccountId: account.id,
              referenceId: sellerOrder.orderId,
              referenceType: { in: [`SELLER_ORDER_${sellerOrderId}`, `RETURN_${sellerOrderId}`, 'ORDER_CANCEL_REFUND'] },
              type: WalletTxType.ORDER_REFUND,
            },
          }) : null;

          if (!existingReturnRefund) {
            const allSubOrders = await tx.sellerOrder.findMany({
              where: { orderId: sellerOrder.orderId },
              select: {
                id: true,
                status: true,
                subtotal: true,
                deliveryFee: true,
                customerDeliveryCharge: true,
                taxAmount: true,
                voucherDiscountAmount: true,
              },
            });

            const isSingleSubOrder = allSubOrders.length <= 1;
            const otherSubOrders = allSubOrders.filter((s) => s.id !== sellerOrder.id);
            const allOthersTerminated = otherSubOrders.every((s) => {
              const st = String(s.status);
              return (
                st.startsWith('CANCELLED_') ||
                st === 'REJECTED_BY_SELLER' ||
                st === 'CANCELLED' ||
                st === 'RETURN_APPROVED' ||
                st === 'RETURNED' ||
                st === 'REFUNDED'
              );
            });

            const priorRefundLedgers = await tx.walletLedgerEntry.findMany({
              where: {
                referenceId: sellerOrder.orderId,
                type: WalletTxType.ORDER_REFUND,
                direction: 'CREDIT',
              },
              select: { amount: true },
            });
            const priorRefundTotal = TaxMath.sumExact(priorRefundLedgers.map((l: any) => l.amount ?? 0));
            const fullOrderPayment = TaxMath.toDecimal(sellerOrder.order.total ?? 0);
            const maxRemainingToRefund = TaxMath.nonNegativeExact(TaxMath.subtractExact(fullOrderPayment, priorRefundTotal));

            let retRefundAmt = 0;
            if (isSingleSubOrder || allOthersTerminated) {
              retRefundAmt = TaxMath.toNumber(maxRemainingToRefund);
            } else {
              const custDelivery = sellerOrder.customerDeliveryCharge ?? sellerOrder.deliveryFee ?? 0;
              const custTax = sellerOrder.taxAmount ?? 0;
              const custDiscount = sellerOrder.voucherDiscountAmount ?? 0;
              const subOrderFullAmount = TaxMath.nonNegative(
                TaxMath.subtract(TaxMath.add(TaxMath.add(sellerOrder.subtotal, custDelivery), custTax), custDiscount)
              );
              retRefundAmt = Math.min(subOrderFullAmount, TaxMath.toNumber(maxRemainingToRefund));
            }

            if (retRefundAmt > 0) {
              const refundCredit = await CustomerWalletService.creditForOrderRefund(
                {
                  customerId: sellerOrder.order.userId,
                  orderId: sellerOrder.orderId,
                  orderNumber: sellerOrder.order.orderNumber,
                  amount: retRefundAmt,
                  reason: reason || 'موافقة المتجر على طلب الإرجاع واسترداد كامل المبلغ للمحفظة',
                  referenceType: `SELLER_ORDER_${sellerOrderId}`,
                },
                tx
              );

              const isOrderFullyRefunded = TaxMath.subtract(maxRemainingToRefund, retRefundAmt) <= 0.01;
              await FinancialAdjustmentService.record(tx, {
                kind: isOrderFullyRefunded ? 'FULL_REFUND_COMPLETED' : 'PARTIAL_REFUND_COMPLETED',
                idempotencyKey: `return-completion:seller-order:${sellerOrder.id}`,
                orderId: sellerOrder.orderId,
                sellerId: sellerOrder.sellerId,
                amount: retRefundAmt,
                currency: sellerOrder.order.currency || 'YER',
                referenceId: (refundCredit as any).ledgerEntry?.id || null,
                description: `Return refund adjustment ${sellerOrder.sellerOrderNumber || sellerOrder.id}`,
                metadata: {
                  sellerOrderId: sellerOrder.id,
                  customerRefundExact: TaxMath.toDecimal(retRefundAmt).toFixed(2),
                  cumulativeOrderRefundExact: TaxMath.addExact(priorRefundTotal, retRefundAmt).toFixed(2),
                  returnedValueExact: TaxMath.nonNegativeExact(
                    TaxMath.subtractExact(
                      TaxMath.addExact(
                        TaxMath.addExact(sellerOrder.subtotal, sellerOrder.customerDeliveryCharge ?? sellerOrder.deliveryFee ?? 0),
                        sellerOrder.taxAmount ?? 0
                      ),
                      sellerOrder.voucherDiscountAmount ?? 0
                    )
                  ).toFixed(2),
                  status: 'COMPLETED',
                  changedBy,
                  changedByRole,
                },
              });
              await tx.payment.update({
                where: { orderId: sellerOrder.orderId },
                data: {
                  status: isOrderFullyRefunded ? PaymentStatus.REFUNDED : PaymentStatus.PARTIALLY_REFUNDED,
                },
              });

              if (isOrderFullyRefunded) {
                await tx.sellerOrder.update({
                  where: { id: sellerOrder.id },
                  data: { status: SellerOrderStatus.REFUNDED },
                });
                updatedSellerOrder.status = SellerOrderStatus.REFUNDED;

                await tx.returnRequest.updateMany({
                  where: { orderId: sellerOrder.orderId, status: ReturnRequestStatus.PENDING },
                  data: {
                    status: ReturnRequestStatus.APPROVED,
                    refundAmount: retRefundAmt,
                    resolvedBy: changedBy,
                    resolvedAt: new Date(),
                  },
                });

                await tx.refundRequest.updateMany({
                  where: {
                    orderId: sellerOrder.orderId,
                    status: { in: [RefundStatus.SUBMITTED, RefundStatus.UNDER_SELLER_REVIEW, RefundStatus.SELLER_ACCEPTED, RefundStatus.REQUESTED] },
                  },
                  data: {
                    status: RefundStatus.REFUND_COMPLETED,
                    resolvedAt: new Date(),
                  },
                });
              }
            }
          }
        }
      }

      // 3. Record Order Status History
      await tx.orderStatusHistory.create({
        data: {
          orderId: sellerOrder.orderId,
          sellerOrderId: sellerOrder.id,
          fromStatus: latestStatus,
          toStatus: targetStatusStr,
          status: targetStatus as any,
          changedBy,
          changedByRole,
          reason,
          metadata: metadata ? JSON.stringify(metadata) : null,
          note: note || `تغيير الحالة إلى ${targetStatusStr}`,
        },
      });

      // 4. Record Audit Log (validate userId FK for non-user actors such as CARRIER/SYSTEM)
      let auditUserId: string | null = null;
      if (changedBy && typeof tx.user?.findUnique === 'function') {
        const actorExists = await tx.user.findUnique({
          where: { id: changedBy },
          select: { id: true },
        });
        if (actorExists) auditUserId = actorExists.id;
      } else if (changedBy) {
        auditUserId = changedBy;
      }
      await tx.auditLog.create({
        data: {
          userId: auditUserId,
          action: `SELLER_ORDER_${targetStatusStr}`,
          resource: 'seller_orders',
          details: JSON.stringify({
            sellerOrderId: sellerOrder.id,
            orderId: sellerOrder.orderId,
            fromStatus: latestStatus,
            toStatus: targetStatusStr,
            actor: changedBy,
            role: changedByRole,
            reason,
          }),
        },
      });

      // 5. Sync parent Order status
      const parentStatus = await this.syncParentOrderStatus(sellerOrder.orderId, tx);

      // If all seller orders are cancelled, release slot & release active promotion reservations (§45)
      if (parentStatus && String(parentStatus).startsWith('CANCELLED_')) {
        await tx.deliverySlotBooking.deleteMany({
          where: { orderId: sellerOrder.orderId },
        });

        await ShippingPromotionBudgetService.revertUsageAndBudget(tx, {
          orderId: sellerOrder.orderId,
          reason: reason || `Cancelled by ${changedByRole}`,
        });
      }

      return {
        sellerOrder: updatedSellerOrder,
        parentStatus,
        soldCountUpdates,
      };
    }, {
      maxWait: 10000,
      timeout: 30000,
    });

    if (isCancellationOrRejection || targetStatusStr === 'RETURN_APPROVED') {
      AnalyticsCacheService.invalidateFinancialReports();
    }

    // 6. Realtime WebSocket Broadcast
    try {
      const socket = SocketService.get();
      if (socket) {
        socket.emitOrderStatusUpdate({
          orderId: sellerOrder.orderId,
          orderNumber: sellerOrder.order?.orderNumber || '',
          displayOrderNumber: sellerOrder.order?.displayOrderNumber || undefined,
          sellerOrderId: sellerOrder.id,
          sellerOrderNumber: sellerOrder.sellerOrderNumber || undefined,
          status: targetStatusStr,
          parentStatus: result.parentStatus || undefined,
          version: (result.sellerOrder as any)?.updatedAt ? new Date((result.sellerOrder as any).updatedAt).getTime() : Date.now(),
          timestamp: new Date().toISOString(),
          changedByRole,
          customerUserId: sellerOrder.order?.userId,
          sellerUserIds: sellerOrder.seller?.userId ? [sellerOrder.seller.userId] : [],
          extra: {
            customerConfirmed: targetStatusStr === 'DELIVERED' && changedByRole === 'CUSTOMER',
          },
        });

        // Broadcast product sold count updates to all connected clients
        if (result.soldCountUpdates && result.soldCountUpdates.length > 0) {
          for (const upd of result.soldCountUpdates) {
            socket.emitGlobal('product:sold_count_updated', {
              productId: upd.productId,
              soldCount: upd.soldCount,
              delta: upd.delta,
              timestamp: new Date().toISOString(),
            });
          }
        }
        // Invalidate Redis caches for updated products and store
        if (result.soldCountUpdates && result.soldCountUpdates.length > 0) {
          try {
            if (sellerOrder.sellerId) {
              const store = await prisma.store.findFirst({
                where: { sellerId: sellerOrder.sellerId },
                select: { id: true, slug: true },
              });
              if (store) {
                await redis.del(`storefront:${store.slug}`);
                await redis.del(`storefront:${store.id}`);
              }
            }
            for (const upd of result.soldCountUpdates) {
              await redis.del(`product:${upd.productId}`);
            }
          } catch (_) {}
        }
      }
    } catch (_) {}

    // 7. Centralized SOUQNAA Notification Platform Dispatch
    try {
      const orderEvtMap: Record<string, any> = {
        CONFIRMED: 'ORDER_CONFIRMED',
        PROCESSING: 'ORDER_PROCESSING',
        READY_TO_SHIP: 'ORDER_READY_TO_SHIP',
        SHIPPED: 'ORDER_SHIPPED',
        DELIVERED: 'ORDER_DELIVERED',
        CANCELLED_BY_CUSTOMER: 'ORDER_CANCELLED',
        CANCELLED_BY_SELLER: 'ORDER_CANCELLED',
        REJECTED_BY_SELLER: 'ORDER_CANCELLED',
        CANCELLED_BY_ADMIN: 'ORDER_CANCELLED',
        CANCELLED: 'ORDER_CANCELLED',
      };
      const eventType = orderEvtMap[targetStatusStr];
      if (eventType && sellerOrder.order?.userId) {
        const storeName = sellerOrder.seller?.stores?.[0]?.name || null;
        const subOrderNum = sellerOrder.sellerOrderNumber || null;
        const effectiveOrderDisplay = subOrderNum
          ? (storeName ? `${subOrderNum} (${storeName})` : subOrderNum)
          : (storeName ? `${sellerOrder.order.orderNumber} - ${storeName}` : sellerOrder.order.orderNumber);
        const subOrderTotal = TaxMath.subtract(
          TaxMath.add(
            TaxMath.add(sellerOrder.subtotal, sellerOrder.customerDeliveryCharge ?? sellerOrder.deliveryFee ?? 0),
            sellerOrder.taxAmount ?? 0
          ),
          sellerOrder.voucherDiscountAmount ?? 0
        );

        notificationDispatcher.dispatch(
          NotificationEventFactory.orderEvent({
            eventType,
            recipientId: sellerOrder.order.userId,
            orderId: sellerOrder.orderId,
            orderNumber: effectiveOrderDisplay,
            sellerName: storeName || undefined,
            totalAmount: subOrderTotal,
            cancelReason: reason,
          })
        ).catch(() => {});
      }

      // If customer confirmed receipt of this seller order -> Dispatch Push + In-App Notification to the Seller
      if (
        (targetStatusStr === 'DELIVERED' || isCancellationOrRejection || targetStatusStr === 'RETURN_APPROVED' || targetStatusStr === 'REFUNDED') &&
        sellerOrder.seller?.userId
      ) {
        SocketService.get()?.emitToUser(sellerOrder.seller.userId, 'seller:finance_updated', {
          source: 'ORDER_STATUS',
          sellerOrderId: sellerOrder.id,
          status: targetStatusStr,
        });
      }
      if (targetStatusStr === 'DELIVERED' && changedByRole === 'CUSTOMER') {
        const sellerUserId = sellerOrder.seller?.userId;
        if (sellerUserId) {
          notificationDispatcher.dispatch(
            NotificationEventFactory.sellerOrderReceivedEvent({
              recipientId: sellerUserId,
              orderId: sellerOrder.orderId,
              orderNumber: sellerOrder.sellerOrderNumber || sellerOrder.order?.orderNumber || '',
              sellerOrderId: sellerOrder.id,
              totalAmount: TaxMath.toNumber(sellerOrder.sellerPayout ?? 0),
            })
          ).catch((err) => {
            console.error('[Orders] Failed to dispatch seller order received notification:', err);
          });
        }
      }
    } catch (_) {}

    // 8. SOUQNAA Coins Purchase Rewards trigger (§19, §20)
    if (result.parentStatus === OrderStatus.DELIVERED && sellerOrder.order?.userId) {
      try {
        await RewardsEarningService.onOrderDelivered({
          orderId: sellerOrder.orderId,
          userId: sellerOrder.order.userId,
          orderNumber: sellerOrder.order.orderNumber,
          subtotal: TaxMath.toNumber(sellerOrder.order.subtotal),
          sellerId: sellerOrder.sellerId,
        });
      } catch (err) {
        console.error('[Rewards] Failed to award purchase coins on delivery:', err);
      }

      // SOUQNAA Customer Membership & VIP Tiers evaluation on order delivery
      try {
        await MembershipEligibilityService.onOrderDelivered({
          userId: sellerOrder.order.userId,
          orderId: sellerOrder.orderId,
          subtotal: sellerOrder.order.subtotal,
        });
      } catch (err) {
        console.error('[Membership] Failed to evaluate membership on delivery:', err);
      }

      // Customer COD Eligibility Evaluation on Seller Order Delivery
      try {
        await CustomerCodEligibilityService.evaluateQualifyingOrder(sellerOrder.orderId);
      } catch (err) {
        console.error('[Customer COD] Failed to evaluate COD qualifying order on seller order delivery:', err);
      }
    }

    // 9. SOUQNAA Coins Cancellation Reversal & Coin Refund trigger (§21)
    if (result.parentStatus && String(result.parentStatus).startsWith('CANCELLED_')) {
      try {
        await RewardsReversalService.onOrderCancelled({
          orderId: sellerOrder.orderId,
          cancelledBy: changedBy,
          reason,
        });
      } catch (err) {
        console.error('[Rewards] Failed to reverse/refund coins on cancellation:', err);
      }

      // Customer COD Eligibility Invalidation on Order Cancellation
      try {
        await CustomerCodEligibilityService.handleOrderCancelled(sellerOrder.orderId, reason);
      } catch (err) {
        console.error('[Customer COD] Failed to handle order cancellation for COD on seller order cancellation:', err);
      }

      // SOUQNAA Customer Membership & VIP Tiers update on cancellation
      if (sellerOrder.order?.userId) {
        try {
          await MembershipEligibilityService.onOrderCancelled({
            userId: sellerOrder.order.userId,
            orderId: sellerOrder.orderId,
            subtotal: sellerOrder.order.subtotal,
          });
        } catch (err) {
          console.error('[Membership] Failed to update membership on cancellation:', err);
        }
      }
    }

    // 10. SOUQNAA Seller Performance Score Engine event ingestion
    try {
      const { SellerPerformanceEventService } = await import('../seller-performance/seller-performance-event.service');
      if (targetStatusStr === 'DELIVERED') {
        SellerPerformanceEventService.recordEvent({
          sellerId: sellerOrder.sellerId,
          eventType: 'ORDER_COMPLETED',
          entityId: sellerOrder.id,
        }).catch(() => {});

        // Record idempotent customer ORDER_COMPLETED recommendation events for
        // seller/admin/courier deliveries (non-blocking, zero financial impact).
        const buyerUserId = sellerOrder.order?.userId;
        const deliveredProductIds = Array.from(
          new Set((sellerOrder.items || []).map((it: any) => it.productId).filter(Boolean))
        ) as string[];
        if (buyerUserId && deliveredProductIds.length > 0) {
          import('../recommendations/services/event-collector.service')
            .then(async (m) => {
              const { RecommendationEventType } = await import('../recommendations/types/recommendation.types');
              return m.eventCollectorService.ingestBatch(
                deliveredProductIds.map((pid) => ({
                  userId: buyerUserId,
                  sessionId: `user_${buyerUserId}`,
                  eventType: RecommendationEventType.ORDER_COMPLETED,
                  productId: pid,
                  orderId: sellerOrder.orderId,
                  metadata: {
                    eventId: `order_completed:${sellerOrder.id}:${pid}`,
                    source: 'state_machine_delivery',
                    sellerOrderId: sellerOrder.id,
                  },
                }))
              );
            })
            .catch((err) => {
              console.warn('[Recommendation] State-machine ORDER_COMPLETED ingestion skipped:', err?.message || err);
            });
        }
      } else if (targetStatusStr === 'CANCELLED_BY_SELLER' || targetStatusStr === 'REJECTED_BY_SELLER') {
        SellerPerformanceEventService.recordEvent({
          sellerId: sellerOrder.sellerId,
          eventType: 'ORDER_CANCELLED',
          entityId: sellerOrder.id,
          payload: { reason, changedByRole },
        }).catch(() => {});
      } else if (['READY_TO_SHIP', 'SHIPPED'].includes(targetStatusStr)) {
        SellerPerformanceEventService.recordEvent({
          sellerId: sellerOrder.sellerId,
          eventType: 'ORDER_FULFILLMENT_UPDATED',
          entityId: sellerOrder.id,
        }).catch(() => {});
      }
    } catch (_) {}

    return result;
  }

  /**
   * Execute direct cancellation / status transition on the whole Order (e.g. customer cancels PENDING or admin cancels order).
   */
  static async transitionOrder(params: {
    orderId: string;
    targetStatus: OrderStatus;
    changedBy: string;
    changedByRole: 'CUSTOMER' | 'SELLER' | 'ADMIN' | 'SYSTEM';
    reason?: string;
    note?: string;
    metadata?: Record<string, any>;
  }) {
    const {
      orderId,
      targetStatus,
      changedBy,
      changedByRole,
      reason,
      note,
      metadata,
    } = params;

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        sellerOrders: {
          include: {
            items: true,
            seller: { select: { id: true, userId: true } },
          },
        },
        payment: true,
      },
    });

    if (!order) throw new AppError('الطلب غير موجود', 404);

    const currentStatus = order.status as string;
    const targetStatusStr = targetStatus as string;

    if (currentStatus === targetStatusStr) {
      // Idempotent: Already in target status, return current order state gracefully
      return {
        updatedOrder: order,
        soldCountUpdates: [],
      };
    }

    if (!this.isValidTransition(currentStatus, targetStatusStr)) {
      throw new AppError(
        `لا يمكن تحويل حالة الطلب من [${currentStatus}] إلى [${targetStatusStr}]`,
        422
      );
    }

    if (
      changedByRole === 'SELLER' &&
      currentStatus === 'PENDING' &&
      ['CONFIRMED', 'PROCESSING', 'READY_TO_SHIP', 'DELIVERED'].includes(targetStatusStr)
    ) {
      await assertEmergencyModuleOperational('SELLER_ORDER_ACCEPTANCE');
    }
    if (['PROCESSING', 'READY_TO_SHIP'].includes(targetStatusStr)) {
      await assertEmergencyModuleOperational('ORDER_PROCESSING');
    }
    if (
      targetStatusStr === 'SHIPPED' ||
      (targetStatusStr === 'DELIVERED' && changedByRole !== 'CUSTOMER')
    ) {
      await assertEmergencyModuleOperational('ORDER_FULFILLMENT');
    }

    const isCancellationOrRejection =
      targetStatusStr.startsWith('CANCELLED_') || targetStatusStr === 'REJECTED_BY_SELLER';

    const result = await prisma.$transaction(async (tx) => {
      const soldCountUpdates: Array<{ productId: string; soldCount: number; delta: number }> = [];

      // 0. Concurrency & TOCTOU Protection: Re-read authoritative order status inside transaction
      const currentParentOrder = await tx.order.findUnique({
        where: { id: orderId },
        select: { status: true },
      });

      if (!currentParentOrder) throw new AppError('الطلب غير موجود', 404);

      const latestParentStatus = currentParentOrder.status as string;

      // Idempotent: Already transitioned by another concurrent request
      if (latestParentStatus === targetStatusStr) {
        return {
          updatedOrder: order,
          soldCountUpdates: [],
        };
      }

      // Re-verify transition validity against the latest database state
      if (!this.isValidTransition(latestParentStatus, targetStatusStr)) {
        throw new AppError(
          `تعارض في التحديث المتزامن: لا يمكن تحويل حالة الطلب الحالية [${latestParentStatus}] إلى [${targetStatusStr}]`,
          409,
          'CONCURRENT_TRANSITION_CONFLICT'
        );
      }

      // 1. Update Order Status using atomic CAS guard
      const casUpdate = await tx.order.updateMany({
        where: {
          id: orderId,
          status: currentParentOrder.status,
        },
        data: {
          status: targetStatus,
          ...(targetStatusStr === 'DELIVERED' ? { deliveredAt: new Date() } : {}),
        },
      });

      if (casUpdate.count === 0) {
        throw new AppError(
          'تعارض في التحديث المتزامن للطلب. يرجى إعادة المحاولة.',
          409,
          'CONCURRENT_TRANSITION_CONFLICT'
        );
      }

      const updatedOrder = await tx.order.findUnique({
        where: { id: orderId },
      });
      if (!updatedOrder) throw new AppError('الطلب غير موجود', 404);

      // 2. Cascade status to child SellerOrders
      for (const so of order.sellerOrders) {
        const soWasDelivered = so.status === 'DELIVERED';
        const isSoTerminal = String(so.status).startsWith('CANCELLED_') || so.status === 'REJECTED_BY_SELLER' || so.status === 'REFUNDED' || so.status === 'RETURNED';

        if (targetStatusStr === 'DELIVERED') {
          // Defense in depth: Never cascade DELIVERED to child sub-orders that are not SHIPPED (or already DELIVERED).
          // This prevents prematurely marking pending/processing sub-orders as delivered in multi-seller orders!
          if (so.status !== 'SHIPPED' && !soWasDelivered) {
            continue;
          }
        } else if (isCancellationOrRejection && isSoTerminal) {
          continue;
        }

        await tx.sellerOrder.update({
          where: { id: so.id },
          data: {
            status: targetStatus as any,
            ...(targetStatusStr === 'DELIVERED' ? { deliveredAt: new Date() } : {}),
          },
        });

        if (isCancellationOrRejection) {
          if (currentStatus === 'DELIVERED' || soWasDelivered) {
            for (const item of so.items) {
              if (item.productId) {
                const currentProd = await tx.product.findUnique({
                  where: { id: item.productId },
                  select: { soldCount: true },
                });
                if (currentProd && currentProd.soldCount > 0) {
                  const newSoldCount = Math.max(0, currentProd.soldCount - item.quantity);
                  const updatedProduct = await tx.product.update({
                    where: { id: item.productId },
                    data: { soldCount: newSoldCount },
                    select: { id: true, soldCount: true },
                  });
                  soldCountUpdates.push({
                    productId: updatedProduct.id,
                    soldCount: updatedProduct.soldCount,
                    delta: -item.quantity,
                  });
                }
              }
            }
          }

          // Release reserved inventory safely
          for (const item of so.items) {
            if (item.variantId) {
              await tx.productVariant.update({
                where: { id: item.variantId },
                data: { stockQuantity: { increment: item.quantity } },
              });
            } else if (item.fulfillmentType !== 'DIGITAL') {
              const inv = await tx.inventory.findUnique({ where: { productId: item.productId } });
              if (inv) {
                if (soWasDelivered) {
                  await tx.inventory.update({
                    where: { productId: item.productId },
                    data: {
                      quantity: { increment: item.quantity },
                      reserved: Math.max(0, inv.reserved),
                    },
                  });
                } else {
                  await tx.inventory.update({
                    where: { productId: item.productId },
                    data: { reserved: Math.max(0, inv.reserved - item.quantity) },
                  });
                }
              }
            }
          }

          // Revert pending balance atomically under FOR UPDATE lock with non-negative floor
          const payout = TaxMath.toDecimal(so.sellerPayout ?? 0);
          if (payout.greaterThan(0) && !soWasDelivered) {
            const currentBal = await this.lockAndReadSellerBalance(tx, so.sellerId);
            const currentPending = TaxMath.nonNegativeExact(currentBal?.pendingBalance ?? 0);
            const newPending = TaxMath.nonNegativeExact(TaxMath.subtractExact(currentPending, payout));
            await tx.sellerBalance.update({
              where: { id: currentBal.id },
              data: {
                pendingBalance: newPending,
              },
            });
          }
        }

        if (isCancellationOrRejection) {
          // §SCHED-3: Release delivery slot booking
          await tx.deliverySlotBooking.deleteMany({
            where: { orderId: order.id },
          });

          // Revert shipping promotion usage and budget on cancellation
          await ShippingPromotionBudgetService.revertUsageAndBudget(tx, {
            orderId: order.id,
            reason: reason || (targetStatusStr === 'CANCELLED_BY_CUSTOMER' ? 'إلغاء الطلب من قبل العميل' : 'إلغاء الطلب'),
          });
        } else if (targetStatusStr === 'DELIVERED') {
          // Permanently deduct inventory & credit seller & increment sold count
          // IDEMPOTENCY GUARD: Only increment if this child seller order was NOT already DELIVERED
          if (!soWasDelivered) {
            for (const item of so.items) {
              if (!item.variantId && item.fulfillmentType !== 'DIGITAL') {
                const inv = await tx.inventory.findUnique({ where: { productId: item.productId } });
                if (inv) {
                  await tx.inventory.update({
                    where: { productId: item.productId },
                    data: {
                      quantity: Math.max(0, inv.quantity - item.quantity),
                      reserved: Math.max(0, inv.reserved - item.quantity),
                    },
                  });
                }
              }
              if (item.productId) {
                const updatedProduct = await tx.product.update({
                  where: { id: item.productId },
                  data: {
                    soldCount: { increment: item.quantity },
                  },
                  select: { id: true, soldCount: true },
                });
                soldCountUpdates.push({
                  productId: updatedProduct.id,
                  soldCount: updatedProduct.soldCount,
                  delta: item.quantity,
                });
              }
            }
          }

          const isCodOrder = order.payment?.method === 'CASH_ON_DELIVERY';
          const payout = TaxMath.toDecimal(so.sellerPayout ?? 0);

          if (!soWasDelivered) {
            // Lock SellerBalance row first to eliminate lost-update races across concurrent deliveries
            const currentBal = await this.lockAndReadSellerBalance(tx, so.sellerId);
            const currentPending = TaxMath.nonNegativeExact(currentBal?.pendingBalance ?? 0);
            const newPending = TaxMath.nonNegativeExact(TaxMath.subtractExact(currentPending, payout));

            if (isCodOrder) {
              // COD: Cash is collected directly in-person by seller/courier.
              // Platform does not credit availableBalance to avoid double payout.
              await tx.sellerBalance.update({
                where: { id: currentBal.id },
                data: {
                  pendingBalance: newPending,
                },
              });
            } else {
              // Prepaid: Use unified authoritative reserve policy (feature-flag consistent with SettlementEngine).
              const reservePolicy = await SellerReserveService.resolveEffectiveReservePolicy(tx, so.sellerId);
              const reservePercentage = reservePolicy.reservePercentage;
              const holdingDays = reservePolicy.holdingDays;
              const reserveAmount =
                reservePolicy.enabled && payout.greaterThan(0) && reservePercentage > 0
                  ? TaxMath.multiply(payout, reservePercentage)
                  : 0;
              const liquidPayout = TaxMath.subtract(payout, reserveAmount);

              const bal = await tx.sellerBalance.update({
                where: { id: currentBal.id },
                data: {
                  pendingBalance: newPending,
                  availableBalance: { increment: liquidPayout },
                },
              });

              if (reserveAmount > 0) {
                await SellerReserveService.allocateReserveFromDeliveredOrder(tx, {
                  sellerId: so.sellerId,
                  sellerOrderId: so.id,
                  orderNumber: order.orderNumber,
                  payoutAmount: TaxMath.toNumber(payout),
                  reserveAmount,
                  reservePercentage,
                  holdingDays,
                });
              }

              if (liquidPayout > 0) {
                const reservePctLabel = Math.round(reservePercentage * 100);
                await tx.sellerTransaction.create({
                  data: {
                    sellerBalanceId: bal.id,
                    amount: liquidPayout,
                    type: TransactionType.CREDIT,
                    referenceId: so.id,
                    idempotencyKey: `seller-order:payout:${so.id}`,
                    description: `أرباح الطلب #${order.orderNumber}${reserveAmount > 0 ? ` (صافي بعد حجز ${reservePctLabel}% احتياطي ${holdingDays} يوماً)` : ''}`,
                  },
                });
              }
            }
          }

          // Authoritative Platform Commission collection & Outstanding liability handling
          await SellerFinancialRiskService.processDeliveredOrderCommission(tx, {
            sellerOrderId: so.id,
            orderNumber: order.orderNumber,
            sellerId: so.sellerId,
            commissionAmount: TaxMath.toNumber(so.commissionAmount),
            isCod: isCodOrder,
          });
        }
      }

      if (targetStatusStr === 'DELIVERED' && order.payment && order.payment.status === PaymentStatus.PENDING) {
        await tx.payment.update({
          where: { orderId: order.id },
          data: { status: PaymentStatus.PAID, paidAt: new Date() },
        });
      }

      // 3. Handle Payment & Direct Wallet Refund
      if (isCancellationOrRejection) {
        let actualRefundAmount = TaxMath.toDecimal(0);
        let refundLedgerEntryId: string | null = null;
        const isPaid = Boolean(
          order.payment &&
          (order.payment.status === PaymentStatus.PAID ||
            order.payment.status === PaymentStatus.PARTIALLY_REFUNDED ||
            order.payment.paidAt !== null)
        );
        if (isPaid) {
          const priorRefundLedgers = await tx.walletLedgerEntry.findMany({
            where: {
              referenceId: order.id,
              type: WalletTxType.ORDER_REFUND,
              direction: 'CREDIT',
            },
            select: { amount: true },
          });
          const priorRefundTotal = TaxMath.sumExact(priorRefundLedgers.map((l: any) => l.amount ?? 0));
          const fullOrderPayment = TaxMath.toDecimal(order.total ?? 0);
          const remainingToRefund = TaxMath.nonNegative(TaxMath.subtract(fullOrderPayment, priorRefundTotal));
          actualRefundAmount = TaxMath.toDecimal(remainingToRefund);

          if (remainingToRefund > 0) {
            const refundCredit = await CustomerWalletService.creditForOrderRefund(
              {
                customerId: order.userId,
                orderId: order.id,
                orderNumber: order.orderNumber,
                amount: remainingToRefund,
                reason: reason || (targetStatusStr === 'CANCELLED_BY_CUSTOMER' ? 'إلغاء الطلب من قبل العميل واسترداد كامل المبلغ للمحفظة' : 'إلغاء الطلب واسترداد كامل المبلغ للمحفظة'),
                referenceType: 'ORDER_CANCEL_REFUND',
              },
              tx
            );
            refundLedgerEntryId = (refundCredit as any).ledgerEntry?.id || null;
          }

          await tx.payment.update({
            where: { orderId: order.id },
            data: { status: PaymentStatus.REFUNDED },
          });
        }

        await FinancialAdjustmentService.record(tx, {
          kind: 'ORDER_CANCELLED',
          idempotencyKey: `order-cancel:parent-order:${order.id}`,
          orderId: order.id,
          amount: actualRefundAmount,
          currency: order.currency || 'YER',
          referenceId: refundLedgerEntryId,
          description: `Parent order cancellation adjustment ${order.orderNumber}`,
          metadata: {
            cancelledValueExact: TaxMath.toDecimal(order.total).toFixed(2),
            customerRefundExact: actualRefundAmount.toFixed(2),
            subtotalExact: TaxMath.toDecimal(order.subtotal).toFixed(2),
            deliveryExact: TaxMath.toDecimal(order.deliveryFee).toFixed(2),
            discountExact: TaxMath.toDecimal(order.discountAmount).toFixed(2),
            taxExact: TaxMath.toDecimal(order.taxAmount).toFixed(2),
            sellerOrderIds: order.sellerOrders.map((sellerOrder: any) => sellerOrder.id),
            status: targetStatusStr,
            changedBy,
            changedByRole,
          },
        });
      } else if (targetStatusStr === 'DELIVERED') {
        if (order.payment && order.payment.status === PaymentStatus.PENDING) {
          await tx.payment.update({
            where: { orderId: order.id },
            data: { status: PaymentStatus.PAID, paidAt: new Date() },
          });
        }
      }

      // 4. Log Status History
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          fromStatus: latestParentStatus,
          toStatus: targetStatusStr,
          status: targetStatus,
          changedBy,
          changedByRole,
          reason,
          metadata: metadata ? JSON.stringify(metadata) : null,
          note: note || `تغيير الحالة إلى ${targetStatusStr}`,
        },
      });

      // 5. Log Audit Trail
      await tx.auditLog.create({
        data: {
          userId: changedBy,
          action: `ORDER_${targetStatusStr}`,
          resource: 'orders',
          details: JSON.stringify({
            orderId: order.id,
            fromStatus: latestParentStatus,
            toStatus: targetStatusStr,
            role: changedByRole,
            reason,
          }),
        },
      });

      if (targetStatusStr === 'DELIVERED') {
        const syncedParentStatus = await this.syncParentOrderStatus(order.id, tx);
        (updatedOrder as any).status = syncedParentStatus;
      }

      return {
        updatedOrder,
        soldCountUpdates,
      };
    }, {
      maxWait: 10000,
      timeout: 30000,
    });

    if (isCancellationOrRejection) AnalyticsCacheService.invalidateFinancialReports();

    // 6. Broadcast via Socket
    try {
      const socket = SocketService.get();
      if (socket) {
        const sellerUserIds: string[] = order.sellerOrders
          .map((so: any) => so.seller?.userId)
          .filter((uid: any): uid is string => Boolean(uid));

        socket.emitOrderStatusUpdate({
          orderId: order.id,
          orderNumber: order.orderNumber,
          displayOrderNumber: order.displayOrderNumber || undefined,
          status: targetStatusStr,
          parentStatus: targetStatusStr,
          version: (result.updatedOrder as any)?.updatedAt ? new Date((result.updatedOrder as any).updatedAt).getTime() : Date.now(),
          timestamp: new Date().toISOString(),
          changedByRole,
          customerUserId: order.userId,
          sellerUserIds,
          extra: {
            customerConfirmed: targetStatusStr === 'DELIVERED' && changedByRole === 'CUSTOMER',
          },
        });

        // Broadcast product sold count updates to all connected clients
        if (result.soldCountUpdates && result.soldCountUpdates.length > 0) {
          for (const upd of result.soldCountUpdates) {
            socket.emitGlobal('product:sold_count_updated', {
              productId: upd.productId,
              soldCount: upd.soldCount,
              delta: upd.delta,
              timestamp: new Date().toISOString(),
            });
          }
        }
        // Real-time finance refresh for all affected sellers on delivery/cancellation
        if (targetStatusStr === 'DELIVERED' || isCancellationOrRejection) {
          for (const sUserId of sellerUserIds) {
            socket.emitToUser(sUserId, 'seller:finance_updated', {
              source: 'ORDER_STATUS',
              orderId: order.id,
              status: targetStatusStr,
            });
          }
        }
      }
    } catch (_) {}

    // 6.5. Dispatch Notifications for Whole Order Transitions
    try {
      if (targetStatusStr === 'DELIVERED' && changedByRole === 'CUSTOMER') {
        // Customer confirmed order received -> Notify each seller (Push + In-App)
        for (const so of order.sellerOrders) {
          const sUserId = so.seller?.userId;
          if (sUserId) {
            notificationDispatcher.dispatch(
              NotificationEventFactory.sellerOrderReceivedEvent({
                recipientId: sUserId,
                orderId: order.id,
                orderNumber: so.sellerOrderNumber || order.orderNumber,
                sellerOrderId: so.id,
                totalAmount: TaxMath.toNumber(so.sellerPayout ?? 0),
              })
            ).catch((err) => {
              console.error('[Orders] Failed to dispatch seller order received notification:', err);
            });
          }
        }
      } else if (targetStatusStr === 'DELIVERED' && changedByRole !== 'CUSTOMER') {
        // Order delivered by seller/courier/admin -> Notify customer
        if (order.userId) {
          if (order.isDigitalOnly) {
            notificationDispatcher.dispatch(
              NotificationEventFactory.digitalOrderFulfilledEvent({
                recipientId: order.userId,
                orderId: order.id,
                orderNumber: order.orderNumber,
                totalAmount: TaxMath.toNumber(order.total ?? 0),
              })
            ).catch(() => {});
          } else {
            notificationDispatcher.dispatch(
              NotificationEventFactory.orderEvent({
                eventType: 'ORDER_DELIVERED',
                recipientId: order.userId,
                orderId: order.id,
                orderNumber: order.orderNumber,
                sellerName: Array.from(
                  new Set(
                    (order.sellerOrders || [])
                      .map((so: any) => so.seller?.stores?.[0]?.name?.trim())
                      .filter((n: any): n is string => Boolean(n))
                  )
                ).join('، ') || undefined,
                totalAmount: TaxMath.toNumber(order.total ?? 0),
              })
            ).catch(() => {});
          }
        }
      } else if (targetStatusStr.startsWith('CANCELLED_')) {
        if (changedByRole === 'CUSTOMER') {
          // Cancelled by customer -> Notify each seller
          for (const so of order.sellerOrders) {
            const sUserId = so.seller?.userId;
            if (sUserId) {
              notificationDispatcher.dispatch(
                NotificationEventFactory.sellerOrderCancelledEvent({
                  recipientId: sUserId,
                  orderId: order.id,
                  orderNumber: so.sellerOrderNumber || order.orderNumber,
                  sellerOrderId: so.id,
                  reason,
                })
              ).catch(() => {});
            }
          }
        } else {
          // Cancelled by seller/admin -> Notify customer
          if (order.userId) {
            notificationDispatcher.dispatch(
              NotificationEventFactory.orderEvent({
                eventType: 'ORDER_CANCELLED',
                recipientId: order.userId,
                orderId: order.id,
                orderNumber: order.orderNumber,
                totalAmount: TaxMath.toNumber(order.total ?? 0),
                cancelReason: reason,
              })
            ).catch(() => {});
          }
        }
      }
    } catch (notifErr) {
      console.error('[Orders] Whole order transition notification error:', notifErr);
    }

    // 7. SOUQNAA Coins Purchase Rewards trigger (§19, §20)
    if (targetStatusStr === 'DELIVERED' && order.userId) {
      try {
        await RewardsEarningService.onOrderDelivered({
          orderId: order.id,
          userId: order.userId,
          orderNumber: order.orderNumber,
          subtotal: TaxMath.toNumber(order.subtotal),
        });
      } catch (err) {
        console.error('[Rewards] Failed to award purchase coins on order delivery:', err);
      }

      // SOUQNAA Customer Membership & VIP Tiers evaluation on direct order delivery
      try {
        await MembershipEligibilityService.onOrderDelivered({
          userId: order.userId,
          orderId: order.id,
          subtotal: order.subtotal,
        });
      } catch (err) {
        console.error('[Membership] Failed to evaluate membership on direct delivery:', err);
      }

      // Customer COD Eligibility Evaluation on Order Delivery
      try {
        await CustomerCodEligibilityService.evaluateQualifyingOrder(order.id);
      } catch (err) {
        console.error('[Customer COD] Failed to evaluate COD qualifying order on delivery:', err);
      }
    }

    // 8. SOUQNAA Coins Cancellation Reversal & Coin Refund trigger (§21)
    if (isCancellationOrRejection) {
      try {
        await RewardsReversalService.onOrderCancelled({
          orderId: order.id,
          cancelledBy: changedBy,
          reason,
        });
      } catch (err) {
        console.error('[Rewards] Failed to reverse/refund coins on order cancellation:', err);
      }

      // Customer COD Eligibility Invalidation on Order Cancellation
      try {
        await CustomerCodEligibilityService.handleOrderCancelled(order.id, reason);
      } catch (err) {
        console.error('[Customer COD] Failed to handle order cancellation for COD:', err);
      }

      // SOUQNAA Promotions & Vouchers Reversal on Order Cancellation
      try {
        await OrderStateMachine.releasePromotionsAndVouchersOnCancellation(prisma, order.id);
      } catch (err) {
        console.error('[Promotions] Failed to release promotions on direct cancellation:', err);
      }

      // SOUQNAA Customer Membership & VIP Tiers update on direct cancellation
      if (order.userId) {
        try {
          await MembershipEligibilityService.onOrderCancelled({
            userId: order.userId,
            orderId: order.id,
            subtotal: order.subtotal,
          });
        } catch (err) {
          console.error('[Membership] Failed to update membership on direct cancellation:', err);
        }
      }
    }

    return result.updatedOrder;
  }

  /**
   * Release promotion usages and customer vouchers when an unconfirmed order is cancelled/rejected.
   */
  static async releasePromotionsAndVouchersOnCancellation(tx: any, orderId: string) {
    try {
      // 1. Release PromotionUsage
      const usages = await tx.promotionUsage.findMany({
        where: { orderId, status: 'CONSUMED' },
      });

      for (const usage of usages) {
        await tx.promotionUsage.update({
          where: { id: usage.id },
          data: { status: 'CANCELLED' },
        });

        // If it was first order promotion with platform subsidy, restore consumedBudget
        if (usage.promotionType === 'FIRST_ORDER_FREE_SHIPPING' && TaxMath.toDecimal(usage.platformSubsidy).greaterThan(0)) {
          const activeConfig = await tx.firstOrderFreeShippingConfig.findFirst({
            orderBy: { createdAt: 'asc' },
          });
          if (activeConfig) {
            await tx.firstOrderFreeShippingConfig.update({
              where: { id: activeConfig.id },
              data: {
                consumedBudget: TaxMath.nonNegativeExact(TaxMath.subtractExact(activeConfig.consumedBudget, usage.platformSubsidy)),
              },
            });
          }
        }
      }

      // 2. Release CustomerVoucher and decrement Voucher usageCount
      const redemptions = await tx.voucherRedemption.findMany({
        where: { orderId },
      });

      for (const r of redemptions) {
        // Restore CustomerVoucher
        const custVoucher = await tx.customerVoucher.findFirst({
          where: { voucherId: r.voucherId, customerId: r.customerId, status: 'USED' },
        });
        if (custVoucher) {
          await tx.customerVoucher.update({
            where: { id: custVoucher.id },
            data: {
              status: 'CLAIMED',
              usageCount: Math.max(0, custVoucher.usageCount - 1),
            },
          });
        }

        // Decrement Voucher usageCount
        const vRec = await tx.voucher.findUnique({ where: { id: r.voucherId } });
        if (vRec && vRec.usageCount > 0) {
          await tx.voucher.update({
            where: { id: r.voucherId },
            data: {
              usageCount: { decrement: 1 },
              ...(vRec.status === 'DEPLETED' ? { status: 'ACTIVE' } : {}),
            },
          });
        }
      }
    } catch (err: any) {
      console.warn(`[OrderStateMachine] Warning releasing promotions/vouchers for order ${orderId}:`, err.message);
    }
  }
}

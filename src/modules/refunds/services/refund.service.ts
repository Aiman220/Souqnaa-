import { prisma } from '../../../database/prisma';
import { redis } from '../../../database/redis';
import * as crypto from 'crypto';
import { AppError } from '../../../middleware/error.middleware';
import {
  RefundStatus,
  RefundActorType,
  RefundMethod,
  RefundDestination,
  FinancialTransactionType,
  NotificationType,
  PaymentStatus,
  PaymentMethodType,
  TransactionType,
  DisputeStatus,
  OrderStatus,
  SellerOrderStatus,
  ReturnRequestStatus,
} from '@prisma/client';
import { RefundStateMachine } from '../refund.state-machine';
import { RefundEligibilityService } from './refund-eligibility.service';
import { CustomerWalletService } from '../../wallet/customer-wallet.service';
import { ManualWalletTransferService } from './manual-wallet-transfer.service';
import { SocketService } from '../../../services/websocket/socket.service';
import { RewardsReversalService } from '../../rewards/services/rewards-reversal.service';
import { NotificationEventFactory } from '../../notifications/events/domain-events';
import { notificationDispatcher } from '../../notifications/services/notification-dispatcher';
import { MembershipEligibilityService } from '../../membership/membership-eligibility.service';
import { SellerFinancialRiskService } from '../../commission/seller-financial-risk.service';
import { RefundAmountCalculator } from './refund-amount-calculator.service';
import { CustomerCodEligibilityService } from '../../payments/customer-cod-eligibility.service';
import { RefundFundingWaterfallService } from './refund-funding-waterfall.service';
import { RefundFraudDetectionService } from './refund-fraud-detector.service';
import { RemoteConfigService } from '../../remote-config/remote-config.service';
import { TaxMath } from '../../tax/tax.math';
import { FinancialAdjustmentService } from '../../financial-adjustments/financial-adjustment.service';
import { AnalyticsCacheService } from '../../analytics/services/analytics-cache.service';

export interface CreateRefundInput {
  orderId: string;
  customerId: string;
  idempotencyKey?: string;
  reasonId?: string;
  reasonText?: string;
  description?: string;
  customerNote?: string;
  destination?: RefundDestination;
  walletProvider?: string;
  walletNumber?: string;
  walletHolderName?: string;
  items: Array<{
    orderItemId: string;
    quantity: number;
    requestedAmount?: number;
  }>;
  evidence?: Array<{
    fileUrl: string;
    fileType?: string;
    fileSize?: number;
    mimeType?: string;
    description?: string;
  }>;
}

export class RefundService {
  /**
   * Structured error logging for notification failures without exposing sensitive credentials or tokens (§4)
   */
  public static logNotificationError(
    refundId: string,
    recipientId: string,
    eventType: string,
    error: any
  ): void {
    const errorCategory = error?.name || error?.code || (error?.message ? 'DISPATCH_ERROR' : 'UNKNOWN_ERROR');
    const rawMsg = String(error?.message || error || '');
    const sanitizedMsg = rawMsg
      .replace(/(token|key|secret|password|bearer|authorization)[=:\s]+[^\s,;]+/gi, '$1=[REDACTED]')
      .substring(0, 300);

    console.error(
      `[RefundService] [refund_notification_failed] refundId=${refundId} recipientId=${recipientId} eventType=${eventType} errorCategory=${errorCategory} details="${sanitizedMsg}"`
    );
  }

  /**
   * Dispatches staged notifications post-commit to ensure transaction isolation.
   * Guarantees that notification failures never roll back financial transactions,
   * never leave PostgreSQL in an aborted transaction state, and never cause duplicate credits.
   */
  public static async dispatchPendingNotifications(refund: any): Promise<void> {
    const pending = (refund as any)?.__pendingNotifications;
    if (!Array.isArray(pending) || pending.length === 0) return;
    for (const item of pending) {
      try {
        if (typeof item === 'string') {
          await notificationDispatcher.processQueuedNotification(item);
        } else if (item && typeof item === 'object') {
          await prisma.notification.create({ data: item });
        }
      } catch (err) {
        RefundService.logNotificationError(
          refund?.id || 'unknown',
          typeof item === 'object' ? item.userId : (refund?.customerId || 'unknown'),
          'REFUND_COMPLETED_NOTIFICATION',
          err
        );
      }
    }
    (refund as any).__pendingNotifications = [];
  }

  /**
   * 1. Customer creates a refund request with authoritative calculation.
   */
  static async createRefundRequest(input: CreateRefundInput) {
    const {
      orderId,
      customerId,
      reasonId,
      description,
      customerNote,
      destination = RefundDestination.CUSTOMER_WALLET,
      walletProvider,
      walletNumber,
      walletHolderName,
      items,
      evidence,
    } = input;

    // 0. Authoritative platform-wide feature flag check
    const isRefundsActive = await RemoteConfigService.getInstance().isFeatureActive('refunds', {
      userId: customerId,
    });
    if (!isRefundsActive) {
      throw new AppError(
        'تقديم طلبات الإرجاع واسترداد الأموال معطل حالياً لأسباب الصيانة التشغيلية والرقابة الإدارية.',
        403,
        'FEATURE_DISABLED'
      );
    }

    // Resolve reason text
    let resolvedReasonText = input.reasonText || '';
    if (reasonId) {
      const dbReason = await prisma.refundReason.findUnique({ where: { id: reasonId } });
      if (dbReason) {
        resolvedReasonText = dbReason.nameAr;
        if (dbReason.requiresDescription && (!description || description.trim().length < 5)) {
          throw new AppError('يرجى تقديم شرح تفصيلي لسبب الاسترجاع المحدد', 400);
        }
      }
    }

    if (!resolvedReasonText && !description) {
      throw new AppError('سبب وتفاصيل طلب الاسترجاع مطلوبة', 400);
    }

    let resolvedReasonCode: string | null = null;
    if (reasonId) {
      try {
        const rObj = await prisma.refundReason.findUnique({ where: { id: reasonId } });
        if (rObj) resolvedReasonCode = rObj.code;
      } catch (_) {}
    }

    // 1. Authoritative Backend Calculation via RefundAmountCalculator & RefundPolicyEvaluatorService (§2)
    const calculatedRefund = await RefundAmountCalculator.calculateRefund({
      orderId,
      customerId,
      items,
      refundReasonCode: resolvedReasonCode,
      refundReasonText: resolvedReasonText || null,
    });

    // 2. Behavioral Abuse & Fraud Risk Assessment
    const fraudAssessment = await RefundFraudDetectionService.assessRefundRisk({
      orderId: calculatedRefund.orderId,
      customerId,
      sellerId: calculatedRefund.sellerId,
      items,
      evidence,
    });

    // Validate requested items and compute authoritative refundable amounts
    const {
      order,
      sellerId,
      sellerOrderId,
      validatedItems,
      totalAuthoritativeAmount: itemRefundAmount,
      remainingRefundableTotal,
    } =
      await RefundEligibilityService.validateRequestedItems(orderId, customerId, items);

    // The wallet refund includes the refunded items' tax and, for a complete seller-order
    // return, the delivery charge. Keep it within both the seller-order and parent-order caps.
    const totalAuthoritativeAmount = Math.min(
      calculatedRefund.finalAuthoritativeRefundAmount,
      calculatedRefund.remainingOrderRefundableCap,
      remainingRefundableTotal
    );
    if (totalAuthoritativeAmount <= 0 || TaxMath.add(totalAuthoritativeAmount, 0.01) < itemRefundAmount) {
      throw new AppError('لا يوجد رصيد مؤهل كافٍ لإتمام مبلغ الاسترجاع لهذا الطلب', 400);
    }

    // Validate evidence
    const maxFiles = 10;
    if (evidence && evidence.length > maxFiles) {
      throw new AppError(`لا يمكن إرفاق أكثر من ${maxFiles} ملفات كأدلة`, 400);
    }

    // Check policy auto-escalate threshold & fraud escalation
    let initialStatus: RefundStatus = RefundStatus.UNDER_SELLER_REVIEW;
    if (fraudAssessment.requiresAdminReview) {
      initialStatus = RefundStatus.ADMIN_REVIEW;
    } else {
      try {
        const policy = await prisma.refundPolicyConfig.findFirst();
        if (policy && policy.adminEscalationEnabled && policy.dualApprovalThresholdYER) {
          if (TaxMath.toDecimal(totalAuthoritativeAmount).greaterThanOrEqualTo(policy.dualApprovalThresholdYER)) {
            initialStatus = RefundStatus.ADMIN_REVIEW;
          }
        }
      } catch (_) {}
    }

    // 0. Database-Level Idempotency and Payload Signature Verification (§4)
    // - Scoped strictly to (customerId, orderId, idempotencyKey).
    // - Enforced at database level via @unique constraint on refundNumber.
    // - Prevents reusing the same idempotencyKey for a different refund payload.
    let refundNumber: string;
    let expectedPayloadHash: string | null = null;

    if (input.idempotencyKey) {
      const sanitizedKey = input.idempotencyKey.trim();
      const idempotencyScopeHash = crypto
        .createHash('sha256')
        .update(`${customerId}:${orderId}:${sanitizedKey}`)
        .digest('hex')
        .slice(0, 16);

      // Deterministic payload signature: item IDs, quantities, and destination
      const sortedItemSignatures = validatedItems
        .map((i) => `${i.orderItemId}:${i.quantity}`)
        .sort()
        .join(',');
      expectedPayloadHash = crypto
        .createHash('sha256')
        .update(`${sortedItemSignatures}:${destination}`)
        .digest('hex')
        .slice(0, 8);

      // Check if a request already exists for this customer + order + idempotencyKey
      const existingReq = await prisma.refundRequest.findFirst({
        where: {
          customerId,
          orderId,
          refundNumber: { startsWith: `RF-IDM-${idempotencyScopeHash}` },
        },
        include: {
          items: true,
          evidence: true,
          statusHistory: true,
          snapshot: true,
        },
      });

      if (existingReq) {
        // Prevent key reuse for a different refund payload
        if (!existingReq.refundNumber.endsWith(`-${expectedPayloadHash}`)) {
          throw new AppError(
            'تم استخدام مفتاح عدم التكرار (Idempotency Key) مسبقاً مع بيانات طلب استرجاع مختلفة ولا يمكن تعديل المحتوى.',
            409,
            'IDEMPOTENCY_PAYLOAD_MISMATCH'
          );
        }
        return existingReq; // Legitimate retry: return original result
      }

      refundNumber = `RF-IDM-${idempotencyScopeHash}-${expectedPayloadHash}`;
    } else {
      refundNumber = `RF-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
    }

    const refund = await prisma.$transaction(async (tx) => {
      // Concurrency protection: verify no active concurrent refund request already exists for these order items
      const requestedItemIds = validatedItems.map((v) => v.orderItemId);
      const concurrentActiveRefund = await tx.refundRequest.findFirst({
        where: {
          orderId: order.id,
          status: {
            notIn: [
              RefundStatus.CLOSED,
              RefundStatus.CANCELLED,
              RefundStatus.REJECTED,
              RefundStatus.REFUND_COMPLETED,
              RefundStatus.REFUNDED,
            ],
          },
          items: {
            some: {
              orderItemId: { in: requestedItemIds },
            },
          },
        },
        select: { id: true, refundNumber: true },
      });

      if (concurrentActiveRefund) {
        throw new AppError(
          `يوجد طلب استرجاع نشط قيد المتابعة مسبقاً (${concurrentActiveRefund.refundNumber}) لنفس المنتجات في هذا الطلب`,
          409,
          'CONCURRENT_REFUND_REQUEST'
        );
      }

      let req: any;
      try {
        req = await tx.refundRequest.create({
        data: {
          refundNumber,
          orderId: order.id,
          sellerOrderId,
          customerId,
          sellerId,
          status: initialStatus,
          reasonId: reasonId || null,
          reasonText: resolvedReasonText || 'طلب استرجاع',
          description: description || null,
          requestedAmount: totalAuthoritativeAmount,
          currency: order.currency || 'YER',
          destination,
          customerNote: customerNote || null,
          items: {
            create: validatedItems.map((v) => ({
              orderItemId: v.orderItemId,
              productId: v.productId,
              variantId: v.variantId || null,
              quantity: v.quantity,
              requestedAmount: v.authoritativeRefundAmount,
            })),
          },
          evidence:
            evidence && evidence.length > 0
              ? {
                  create: evidence.map((e) => ({
                    uploadedBy: customerId,
                    uploadedByRole: RefundActorType.CUSTOMER,
                    fileUrl: e.fileUrl,
                    fileType: e.fileType || 'image/jpeg',
                    fileSize: e.fileSize || 0,
                    mimeType: e.mimeType || 'image/jpeg',
                    description: e.description || null,
                  })),
                }
              : undefined,
          statusHistory: {
            create: [
              {
                fromStatus: null,
                toStatus: initialStatus,
                changedBy: customerId,
                actorType: RefundActorType.CUSTOMER,
                reason: 'تقديم طلب الاسترجاع من قبل العميل',
                metadata: calculatedRefund.auditSnapshot ? JSON.stringify(calculatedRefund.auditSnapshot) : null,
              },
            ],
          },
        },
        include: {
          items: true,
          evidence: true,
          statusHistory: true,
        },
      });
    } catch (createErr: any) {
      if (createErr.code === 'P2002' && input.idempotencyKey) {
        const raceExisting = await tx.refundRequest.findUnique({
          where: { refundNumber },
          include: {
            items: true,
            evidence: true,
            statusHistory: true,
            snapshot: true,
          },
        });
        if (raceExisting) {
          return raceExisting;
        }
      }
      throw createErr;
    }

      // Preserve the approved component allocation inputs with the policy snapshot.
      const refundCalculationMetadata = {
        ...(calculatedRefund.auditSnapshot || {}),
        refundCalculation: {
          version: '2.1.0',
          requestedAmountExact: TaxMath.toDecimal(totalAuthoritativeAmount).toFixed(2),
          taxAmountExact: TaxMath.toDecimal(calculatedRefund.totalTaxAmount).toFixed(2),
          deliveryRefundExact: TaxMath.toDecimal(calculatedRefund.shippingRefundAmount).toFixed(2),
          lineItems: calculatedRefund.lineItems.map((line) => ({
            orderItemId: line.orderItemId,
            quantity: line.requestedQuantity,
            merchandiseRefundExact: TaxMath.toDecimal(line.authoritativeRefundAmount).toFixed(2),
            discountShareExact: TaxMath.toDecimal(line.itemVoucherDiscount + line.orderDiscountShare).toFixed(2),
          })),
          deliveryRecalculationReason: calculatedRefund.deliveryRecalculationReason || null,
          faultCategory: calculatedRefund.faultCategory || null,
          committedCancellationFeeExact: TaxMath.toDecimal(calculatedRefund.committedCancellationFee || 0).toFixed(2),
          nonRefundableTransportExpenseExact: TaxMath.toDecimal(calculatedRefund.nonRefundableTransportExpense || 0).toFixed(2),
        },
      };
      const existingSnapshot = await tx.refundSnapshot.findUnique({
        where: { refundRequestId: req.id },
      });
      if (!existingSnapshot) {
        try {
          await tx.refundSnapshot.create({
            data: {
              refundRequestId: req.id,
              originalOrderAmount: calculatedRefund.originalOrderTotal,
              originalPaidAmount: calculatedRefund.actualCollectedAmount,
              requestedAmount: totalAuthoritativeAmount,
              approvedAmount: 0,
              commissionAmount: 0,
              commissionReversal: 0,
              sellerAdjustment: 0,
              refundMethod: 'AUTHORITATIVE_POLICY',
              currency: order.currency || 'YER',
              pricingVersion: calculatedRefund.auditSnapshot?.policyVersion || 'SOUQNA_REFUND_POLICY_2026_V1',
              metadata: JSON.stringify(refundCalculationMetadata),
            },
          });
        } catch (snapErr: any) {
          // Prisma P2002: unique constraint on refundRequestId ensures snapshot immutability under concurrency
          if (snapErr.code !== 'P2002') {
            throw snapErr;
          }
        }
      }

      // If manual transfer selected, create initial manual transfer request
      if (destination === RefundDestination.MANUAL_WALLET_TRANSFER && walletProvider && walletNumber) {
        await ManualWalletTransferService.createTransferRequest(
          {
            refundId: req.id,
            customerId,
            walletProvider,
            walletNumber,
            holderName: walletHolderName,
            amount: totalAuthoritativeAmount,
            currency: order.currency || 'YER',
          },
          tx
        );
      }

      // Synchronize target SellerOrder status to RETURN_REQUESTED
      if (sellerOrderId) {
        await tx.sellerOrder.update({
          where: { id: sellerOrderId },
          data: { status: SellerOrderStatus.RETURN_REQUESTED },
        });
      } else {
        await tx.sellerOrder.updateMany({
          where: { orderId: order.id },
          data: { status: SellerOrderStatus.RETURN_REQUESTED },
        });
      }

      // Check whether ALL active seller orders are now in return/refund/terminal state
      const allSuborders = await tx.sellerOrder.findMany({
        where: { orderId: order.id },
        select: { id: true, status: true },
      });
      const allReturnOrTerminal = allSuborders.every((so: any) =>
        [
          SellerOrderStatus.RETURN_REQUESTED,
          SellerOrderStatus.RETURN_APPROVED,
          SellerOrderStatus.RETURNED,
          SellerOrderStatus.REFUND_PENDING,
          SellerOrderStatus.REFUNDED,
          SellerOrderStatus.CANCELLED_BY_CUSTOMER,
          SellerOrderStatus.CANCELLED_BY_SELLER,
          SellerOrderStatus.REJECTED_BY_SELLER,
          SellerOrderStatus.CANCELLED_BY_ADMIN,
        ].includes(so.status)
      );

      if (allReturnOrTerminal) {
        await tx.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.RETURN_REQUESTED },
        });
      }

      // Record ReturnRequest with PENDING status for seller review
      await tx.returnRequest.create({
        data: {
          orderId: order.id,
          sellerOrderId: sellerOrderId || null,
          customerId,
          reason: resolvedReasonText || 'طلب استرجاع',
          description: description || null,
          status: ReturnRequestStatus.PENDING,
          refundAmount: totalAuthoritativeAmount,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          sellerOrderId: sellerOrderId || null,
          fromStatus: order.status,
          toStatus: 'RETURN_REQUESTED',
          status: OrderStatus.RETURN_REQUESTED,
          changedBy: customerId,
          changedByRole: 'CUSTOMER',
          reason: resolvedReasonText || 'طلب استرجاع',
          note: `تم تقديم طلب الاسترجاع وهو قيد مراجعة المتجر: ${resolvedReasonText || 'طلب استرجاع'}${description ? ` - ${description}` : ''}`,
        },
      });

      return req;
    }, { maxWait: 10000, timeout: 25000 });

    // Notify seller and customer via centralized SOUQNAA Notification Platform
    try {
      let targetSellerUserId: string | undefined;
      const sellerUser = await prisma.seller.findUnique({
        where: { id: sellerId },
        select: { userId: true },
      });
      targetSellerUserId = sellerUser?.userId;

      if (targetSellerUserId) {
        notificationDispatcher.dispatch(
          NotificationEventFactory.refundEvent({
            eventType: 'SELLER_REFUND_REQUEST',
            recipientId: targetSellerUserId,
            refundId: refund.id,
            refundNumber: refund.refundNumber,
            orderId: order.id,
            orderNumber: order.orderNumber,
            amount: Number(totalAuthoritativeAmount),
            isSeller: true,
          })
        ).catch((err) => {
          RefundService.logNotificationError(refund.id, targetSellerUserId!, 'SELLER_REFUND_REQUEST', err);
        });

        const socketSvc = SocketService.get();
        if (socketSvc) {
          socketSvc.emitToUser(targetSellerUserId, 'refund:requested', {
            refundId: refund.id,
            refundNumber: refund.refundNumber,
            orderId: order.id,
            orderNumber: order.orderNumber,
            amount: Number(totalAuthoritativeAmount),
            status: refund.status,
          });
          socketSvc.emitToUser(targetSellerUserId, 'refund:created', {
            refundId: refund.id,
            refundNumber: refund.refundNumber,
            orderId: order.id,
            orderNumber: order.orderNumber,
            amount: Number(totalAuthoritativeAmount),
            status: refund.status,
          });
        }
      }

      notificationDispatcher.dispatch(
        NotificationEventFactory.refundEvent({
          eventType: 'REFUND_REQUESTED',
          recipientId: customerId,
          refundId: refund.id,
          refundNumber: refund.refundNumber,
          orderId: order.id,
          orderNumber: order.orderNumber,
          amount: Number(totalAuthoritativeAmount),
          isSeller: false,
        })
      ).catch((err) => {
        RefundService.logNotificationError(refund.id, customerId, 'REFUND_REQUESTED', err);
      });

      void SocketService.get()?.emitToOrderParticipants(order.id, [
        { event: 'REFUND_CREATED', data: { refundId: refund.id, orderId: order.id, orderNumber: order.orderNumber, status: refund.status }, adminPermission: 'disputes:resolve' },
        { event: 'refund:created', data: { refundId: refund.id, orderId: order.id, orderNumber: order.orderNumber, status: refund.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:return_requested', data: { orderId: order.id, orderNumber: order.orderNumber, refundId: refund.id }, adminPermission: 'disputes:resolve' },
        { event: 'order:status', data: { orderId: order.id, status: order.status }, adminPermission: 'orders:view' },
      ]);
    } catch (err) {
      RefundService.logNotificationError(refund.id, sellerId, 'REFUND_NOTIFICATION_PIPELINE', err);
    }

    return refund;
  }

  /**
   * 2. Seller accepts refund request (Atomic transition to SELLER_ACCEPTED).
   */
  static async sellerAccept(refundId: string, sellerUserId: string, reason?: string) {
    const updated = await prisma.$transaction(async (tx) => {
      // Concurrency control: acquire database row lock on the refund record to prevent racing decisions
      try {
        await tx.$executeRawUnsafe(`SELECT id FROM "RefundRequest" WHERE id = $1 FOR UPDATE`, refundId);
      } catch (_) {}

      const refund = await tx.refundRequest.findUnique({
        where: { id: refundId },
        include: { seller: true, order: true },
      });

      if (!refund) throw new AppError('طلب الاسترجاع غير موجود', 404);
      if (refund.seller.userId !== sellerUserId) {
        throw new AppError('غير مصرح لك بإدارة هذا الطلب', 403);
      }

      // Check state machine validity
      if (
        refund.status !== RefundStatus.SUBMITTED &&
        refund.status !== RefundStatus.UNDER_SELLER_REVIEW &&
        refund.status !== RefundStatus.REQUESTED &&
        refund.status !== RefundStatus.SELLER_REVIEW
      ) {
        throw new AppError(
          'لا يمكن اتخاذ هذا القرار: تم تسجيل قرار على هذا الطلب مسبقاً (REFUND_ACTION_ALREADY_COMPLETED)',
          409
        );
      }

      // Record Seller Decision
      await tx.sellerRefundDecision.create({
        data: {
          refundId: refund.id,
          sellerId: refund.sellerId,
          decision: 'ACCEPT',
          reason: reason || 'موافقة المتجر على طلب الاسترجاع',
          amount: refund.requestedAmount,
          createdBy: sellerUserId,
        },
      });

      // Record Status History
      await tx.refundStatusHistory.create({
        data: {
          refundRequestId: refund.id,
          fromStatus: refund.status,
          toStatus: RefundStatus.SELLER_ACCEPTED,
          changedBy: sellerUserId,
          actorType: RefundActorType.SELLER,
          reason: reason || 'موافقة المتجر على طلب الاسترجاع',
        },
      });

      const updated = await tx.refundRequest.update({
        where: { id: refundId },
        data: {
          status: RefundStatus.SELLER_ACCEPTED,
          approvedAmount: refund.requestedAmount,
          sellerResponse: reason || 'موافقة المتجر',
        },
        include: { items: true, sellerDecisions: true, statusHistory: true, order: true },
      });

      // Synchronize target sellerOrder status to RETURN_APPROVED
      if (refund.sellerOrderId) {
        await tx.sellerOrder.update({
          where: { id: refund.sellerOrderId },
          data: { status: SellerOrderStatus.RETURN_APPROVED },
        });
      }

      // Only update parent order if ALL active suborders are approved/terminal
      const allSubordersOnAccept = await tx.sellerOrder.findMany({
        where: { orderId: refund.orderId },
        select: { id: true, status: true },
      });
      const allSubordersApproved = allSubordersOnAccept.every((so: any) =>
        [
          SellerOrderStatus.RETURN_APPROVED,
          SellerOrderStatus.RETURNED,
          SellerOrderStatus.REFUND_PENDING,
          SellerOrderStatus.REFUNDED,
          SellerOrderStatus.CANCELLED_BY_CUSTOMER,
          SellerOrderStatus.CANCELLED_BY_SELLER,
          SellerOrderStatus.REJECTED_BY_SELLER,
          SellerOrderStatus.CANCELLED_BY_ADMIN,
        ].includes(so.status)
      );

      if (allSubordersApproved) {
        await tx.order.update({
          where: { id: refund.orderId },
          data: { status: OrderStatus.RETURN_APPROVED },
        });
      }

      // Mark ReturnRequest as APPROVED
      await tx.returnRequest.updateMany({
        where: {
          orderId: refund.orderId,
          status: ReturnRequestStatus.PENDING,
        },
        data: {
          status: ReturnRequestStatus.APPROVED,
          refundAmount: refund.requestedAmount,
          resolvedBy: sellerUserId,
          resolvedAt: new Date(),
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: refund.orderId,
          sellerOrderId: refund.sellerOrderId || null,
          fromStatus: refund.order?.status || 'RETURN_REQUESTED',
          toStatus: 'RETURN_APPROVED',
          status: OrderStatus.RETURN_APPROVED,
          changedBy: sellerUserId,
          changedByRole: 'SELLER',
          reason: reason || 'موافقة المتجر على طلب الاسترجاع',
          note: `تمت موافقة المتجر على طلب الإرجاع وجارٍ خصم المبلغ من محفظة المتجر`,
        },
      });

      // Automatically execute financial refund upon seller acceptance
      await this.executeFinancialRefundInternal(updated, tx);

      // Notify customer
      await tx.notification.create({
        data: {
          userId: refund.customerId,
          titleAr: 'وافق المتجر على طلب الاسترجاع',
          titleEn: 'Seller Accepted Refund Request',
          bodyAr: `وافق المتجر على طلب الاسترجاع #${refund.refundNumber}، وجارٍ استرداد المبلغ إلى حسابك.`,
          bodyEn: `Seller accepted refund request #${refund.refundNumber}. The refund is being processed to your account.`,
          type: NotificationType.REFUND_SELLER_APPROVED,
          data: JSON.stringify({ refundId: refund.id, orderId: refund.orderId }),
        },
      });

      return updated;
    }, { maxWait: 10000, timeout: 25000 });

    AnalyticsCacheService.invalidateFinancialReports();
    await RefundService.dispatchPendingNotifications(updated);

    notificationDispatcher.dispatch(
      NotificationEventFactory.refundEvent({
        eventType: 'REFUND_ACCEPTED',
        recipientId: updated.customerId,
        refundId: updated.id,
        refundNumber: updated.refundNumber,
        orderId: updated.orderId,
        amount: TaxMath.toNumber(updated.requestedAmount ?? 0),
        isSeller: false,
      })
    ).catch((err) => {
      RefundService.logNotificationError(updated.id, updated.customerId, 'REFUND_ACCEPTED', err);
    });

    await RefundService.emitAdjustedProductSales((updated as any)?.__adjustedProducts);
    AnalyticsCacheService.invalidateFinancialReports();
    await RefundService.dispatchPendingNotifications(updated);

    try {
      void SocketService.get()?.emitToOrderParticipants(updated.orderId, [
        { event: 'refund:seller_accepted', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'REFUND_APPROVED', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'refund:status', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'refund:updated', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:return_approved', data: { orderId: updated.orderId, refundId: updated.id }, adminPermission: 'disputes:resolve' },
        { event: 'order:refund_updated', data: { orderId: updated.orderId, refundId: updated.id, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:status', data: { orderId: updated.orderId, status: updated.order?.status }, adminPermission: 'orders:view' },
      ]);
    } catch (_) {}

    return updated;
  }

  /**
   * 3. Seller rejects refund request (Atomic transition to SELLER_REJECTED).
   */
  static async sellerReject(
    refundId: string,
    sellerUserId: string,
    rejectionReason: string,
    evidence?: Array<{ fileUrl: string; fileType?: string; fileSize?: number; mimeType?: string; description?: string }>
  ) {
    if (!rejectionReason || rejectionReason.trim().length < 5) {
      throw new AppError('سبب رفض الاسترجاع إلزامي ويجب توضيحه بشكل كافٍ (5 أحرف على الأقل)', 400);
    }

    const updated = await prisma.$transaction(async (tx) => {
      // Concurrency control: acquire database row lock on the refund record to prevent racing decisions
      try {
        await tx.$executeRawUnsafe(`SELECT id FROM "RefundRequest" WHERE id = $1 FOR UPDATE`, refundId);
      } catch (_) {}

      const refund = await tx.refundRequest.findUnique({
        where: { id: refundId },
        include: { seller: true, order: true },
      });

      if (!refund) throw new AppError('طلب الاسترجاع غير موجود', 404);
      if (refund.seller.userId !== sellerUserId) {
        throw new AppError('غير مصرح لك بإدارة هذا الطلب', 403);
      }

      if (
        refund.status !== RefundStatus.SUBMITTED &&
        refund.status !== RefundStatus.UNDER_SELLER_REVIEW &&
        refund.status !== RefundStatus.REQUESTED &&
        refund.status !== RefundStatus.SELLER_REVIEW
      ) {
        throw new AppError(
          'لا يمكن اتخاذ هذا القرار: تم تسجيل قرار على هذا الطلب مسبقاً (REFUND_ACTION_ALREADY_COMPLETED)',
          409
        );
      }

      // Record seller evidence if provided
      if (evidence && evidence.length > 0) {
        await tx.refundEvidence.createMany({
          data: evidence.map((e) => ({
            refundRequestId: refund.id,
            uploadedBy: sellerUserId,
            uploadedByRole: RefundActorType.SELLER,
            fileUrl: e.fileUrl,
            fileType: e.fileType || 'image/jpeg',
            fileSize: e.fileSize || 0,
            mimeType: e.mimeType || 'image/jpeg',
            description: e.description || null,
          })),
        });
      }

      // Record Seller Decision
      await tx.sellerRefundDecision.create({
        data: {
          refundId: refund.id,
          sellerId: refund.sellerId,
          decision: 'REJECT',
          reason: rejectionReason,
          amount: 0,
          createdBy: sellerUserId,
        },
      });

      // Record Status History
      await tx.refundStatusHistory.create({
        data: {
          refundRequestId: refund.id,
          fromStatus: refund.status,
          toStatus: RefundStatus.SELLER_REJECTED,
          changedBy: sellerUserId,
          actorType: RefundActorType.SELLER,
          reason: rejectionReason,
        },
      });

      const res = await tx.refundRequest.update({
        where: { id: refundId },
        data: {
          status: RefundStatus.SELLER_REJECTED,
          sellerResponse: rejectionReason,
          sellerRejectionReason: rejectionReason,
        },
        include: { items: true, sellerDecisions: true, statusHistory: true, order: true },
      });

      // Notify customer
      await tx.notification.create({
        data: {
          userId: refund.customerId,
          titleAr: 'رفض المتجر طلب الاسترجاع',
          titleEn: 'Seller Rejected Refund Request',
          bodyAr: `تم رفض طلب الاسترجاع #${refund.refundNumber}. السبب: ${rejectionReason}. يمكنك قبول القرار أو تصعيد النزاع للإدارة.`,
          bodyEn: `Seller rejected refund request #${refund.refundNumber}. Reason: ${rejectionReason}`,
          type: NotificationType.REFUND_SELLER_REJECTED,
          data: JSON.stringify({ refundId: refund.id, orderId: refund.orderId }),
        },
      });

      return res;
    });

    notificationDispatcher.dispatch(
      NotificationEventFactory.refundEvent({
        eventType: 'REFUND_REJECTED',
        recipientId: updated.customerId,
        refundId: updated.id,
        refundNumber: updated.refundNumber,
        orderId: updated.orderId,
        reason: rejectionReason,
        isSeller: false,
      })
    ).catch((err) => {
      RefundService.logNotificationError(updated.id, updated.customerId, 'REFUND_REJECTED', err);
    });

    try {
      void SocketService.get()?.emitToOrderParticipants(updated.orderId, [
        { event: 'refund:seller_rejected', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status, rejectionReason }, adminPermission: 'disputes:resolve' },
        { event: 'REFUND_SELLER_REJECTED', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status, rejectionReason }, adminPermission: 'disputes:resolve' },
        { event: 'refund:status', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'refund:updated', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:return_rejected', data: { orderId: updated.orderId, refundId: updated.id, reason: rejectionReason }, adminPermission: 'disputes:resolve' },
        { event: 'order:refund_updated', data: { orderId: updated.orderId, refundId: updated.id, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:status', data: { orderId: updated.orderId, status: updated.order?.status }, adminPermission: 'orders:view' },
      ]);
    } catch (_) {}

    return updated;
  }

  /**
   * 4. Customer accepts seller decision.
   * If seller accepted -> transitions to CUSTOMER_ACCEPTED -> REFUND_PENDING.
   * If seller rejected -> transitions to CLOSED.
   */
  static async customerAcceptDecision(refundId: string, customerId: string) {
    const updated = await prisma.$transaction(async (tx) => {
      // A lock failure must abort the decision; it must never degrade to an
      // unlocked financial execution path.
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "RefundRequest" WHERE "id" = ${refundId} FOR UPDATE
      `;

      const refund = await tx.refundRequest.findUnique({
        where: { id: refundId },
        include: { order: true },
      });

      if (!refund) throw new AppError('طلب الاسترجاع غير موجود', 404);
      if (refund.customerId !== customerId) {
        throw new AppError('غير مصرح لك بإدارة هذا الطلب', 403);
      }

      if (
        refund.status !== RefundStatus.SELLER_ACCEPTED &&
        refund.status !== RefundStatus.SELLER_REJECTED &&
        refund.status !== RefundStatus.REJECTED
      ) {
        throw new AppError(
          'لا يمكن اتخاذ هذا القرار في الحالة الحالية أو تم اتخاذ القرار مسبقاً (REFUND_ACTION_ALREADY_COMPLETED)',
          400
        );
      }

      const isSellerAccepted = refund.status === RefundStatus.SELLER_ACCEPTED;
      const nextStatus = isSellerAccepted ? RefundStatus.REFUND_PENDING : RefundStatus.CLOSED;

      // 1. Record Customer Decision
      await tx.customerRefundDecision.create({
        data: {
          refundId: refund.id,
          customerId,
          decision: 'ACCEPT_SELLER',
          reason: isSellerAccepted
            ? 'قبول العميل لموافقة المتجر وجارٍ تنفيذ الاسترجاع المالي'
            : 'قبول العميل لقرار المتجر بالرفض وإغلاق القضية نهائياً',
        },
      });

      // 2. Record Status History
      await tx.refundStatusHistory.create({
        data: {
          refundRequestId: refund.id,
          fromStatus: refund.status,
          toStatus: nextStatus,
          changedBy: customerId,
          actorType: RefundActorType.CUSTOMER,
          reason: isSellerAccepted ? 'قبول العميل لقرار المتجر' : 'قبول العميل لرفض المتجر وإغلاق القضية',
        },
      });

      const res = await tx.refundRequest.update({
        where: { id: refundId },
        data: {
          status: nextStatus,
          approvedAmount: isSellerAccepted ? refund.requestedAmount : 0,
          resolvedAt: !isSellerAccepted ? new Date() : undefined,
        },
        include: { items: true, customerDecisions: true, statusHistory: true, order: true },
      });

      // If seller accepted, automatically trigger financial execution (Wallet credit or Manual Transfer queue)
      if (isSellerAccepted) {
        // Execute financial refund
        await this.executeFinancialRefundInternal(res, tx);
      }

      return res;
    });

    await RefundService.emitAdjustedProductSales((updated as any)?.__adjustedProducts);
    AnalyticsCacheService.invalidateFinancialReports();
    await RefundService.dispatchPendingNotifications(updated);

    try {
      void SocketService.get()?.emitToOrderParticipants(updated.orderId, [
        { event: 'refund:customer_accepted', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'refund:closed', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'refund:status', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'refund:updated', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:refund_updated', data: { orderId: updated.orderId, refundId: updated.id, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:status', data: { orderId: updated.orderId, status: updated.order?.status }, adminPermission: 'orders:view' },
      ]);
    } catch (_) {}

    if (updated.status === RefundStatus.REFUND_PENDING || updated.status === RefundStatus.REFUND_COMPLETED) {
      MembershipEligibilityService.onRefundCompleted({
        userId: updated.customerId,
        refundId: updated.id,
        approvedAmount: TaxMath.toNumber(updated.approvedAmount ?? updated.requestedAmount),
      }).catch((err) => console.error('[Membership] Re-eval on refund error:', err));
    }

    return updated;
  }

  /**
   * 5. Customer disputes seller decision -> transitions to CUSTOMER_DISPUTED -> ADMIN_REVIEW.
   */
  static async customerDispute(
    refundId: string,
    customerId: string,
    disputeReason: string,
    evidence?: Array<{ fileUrl: string; fileType?: string; fileSize?: number; mimeType?: string; description?: string }>
  ) {
    if (!disputeReason || disputeReason.trim().length < 5) {
      throw new AppError('سبب وتوضيح النزاع إلزامي ويجب ألا يقل عن 5 أحرف', 400);
    }

    const updated = await prisma.$transaction(async (tx) => {
      // Concurrency control: acquire database row lock on the refund record to prevent racing decisions
      try {
        await tx.$executeRawUnsafe(`SELECT id FROM "RefundRequest" WHERE id = $1 FOR UPDATE`, refundId);
      } catch (_) {}

      const refund = await tx.refundRequest.findUnique({
        where: { id: refundId },
        include: { seller: true, order: true },
      });

      if (!refund) throw new AppError('طلب الاسترجاع غير موجود', 404);
      if (refund.customerId !== customerId) {
        throw new AppError('غير مصرح لك بفتح نزاع على هذا الطلب', 403);
      }

      const nonDisputableStatuses: RefundStatus[] = [
        RefundStatus.ADMIN_APPROVED,
        RefundStatus.REFUND_COMPLETED,
        RefundStatus.REFUNDED,
        RefundStatus.CANCELLED,
        RefundStatus.CLOSED,
        RefundStatus.CUSTOMER_DISPUTED,
      ];
      if (nonDisputableStatuses.includes(refund.status)) {
        throw new AppError(
          'لا يمكن تصعيد النزاع في حالة الطلب الحالية أو تم إغلاق الطلب مسبقاً',
          400
        );
      }

      // Add evidence if provided
      if (evidence && evidence.length > 0) {
        await tx.refundEvidence.createMany({
          data: evidence.map((e) => ({
            refundRequestId: refund.id,
            uploadedBy: customerId,
            uploadedByRole: RefundActorType.CUSTOMER,
            fileUrl: e.fileUrl,
            fileType: e.fileType || 'image/jpeg',
            fileSize: e.fileSize || 0,
            mimeType: e.mimeType || 'image/jpeg',
            description: e.description || 'دليل النزاع',
          })),
        });
      }

      // Record Customer Decision
      await tx.customerRefundDecision.create({
        data: {
          refundId: refund.id,
          customerId,
          decision: 'DISPUTE',
          reason: disputeReason,
        },
      });

      // Record History
      await tx.refundStatusHistory.create({
        data: {
          refundRequestId: refund.id,
          fromStatus: refund.status,
          toStatus: RefundStatus.ADMIN_REVIEW,
          changedBy: customerId,
          actorType: RefundActorType.CUSTOMER,
          reason: disputeReason,
        },
      });

      // Synchronize in prisma.dispute
      await tx.dispute.upsert({
        where: { id: refund.id },
        create: {
          id: refund.id,
          customerId,
          sellerId: refund.sellerId,
          orderId: refund.orderId,
          reason: refund.reasonText,
          description: disputeReason,
          status: DisputeStatus.OPEN,
          refundAmount: refund.requestedAmount,
        },
        update: {
          status: DisputeStatus.OPEN,
          description: disputeReason,
          refundAmount: refund.requestedAmount,
        },
      });

      const res = await tx.refundRequest.update({
        where: { id: refundId },
        data: {
          status: RefundStatus.ADMIN_REVIEW,
          customerNote: refund.customerNote
            ? `${refund.customerNote}\n[ملاحظة النزاع]: ${disputeReason}`
            : disputeReason,
        },
        include: { items: true, evidence: true, customerDecisions: true, statusHistory: true, order: true, seller: true },
      });

      return res;
    });

    let targetSellerUserId: string | undefined = updated.seller?.userId;
    if (!targetSellerUserId && updated.sellerId) {
      const sellerRecord = await prisma.seller.findUnique({
        where: { id: updated.sellerId },
        select: { userId: true },
      });
      targetSellerUserId = sellerRecord?.userId;
    }

    if (targetSellerUserId) {
      const safeSellerUserId: string = targetSellerUserId;
      await notificationDispatcher.dispatch(
        NotificationEventFactory.disputeEvent({
          eventType: 'DISPUTE_SELLER_NOTIFIED',
          recipientId: safeSellerUserId,
          disputeId: updated.id,
          orderId: updated.orderId,
          orderNumber: updated.order?.orderNumber || updated.refundNumber,
          refundId: updated.id,
          reason: disputeReason,
          deadline: '48h',
          recipientRole: 'SELLER',
        })
      ).catch((err) => {
        RefundService.logNotificationError(updated.id, safeSellerUserId, 'DISPUTE_SELLER_NOTIFIED', err);
      });

      // Targeted socket alerts for seller
      const socketSvc = SocketService.get();
      if (socketSvc) {
        socketSvc.emitToUser(safeSellerUserId, 'dispute:created', {
          disputeId: updated.id,
          refundId: updated.id,
          orderId: updated.orderId,
          orderNumber: updated.order?.orderNumber || updated.refundNumber,
          disputeReason,
          status: updated.status,
        });
        socketSvc.emitToUser(safeSellerUserId, 'refund:disputed', {
          disputeId: updated.id,
          refundId: updated.id,
          orderId: updated.orderId,
          status: updated.status,
        });
      }
    }

    // Notify Customer of successful dispute registration
    notificationDispatcher.dispatch(
      NotificationEventFactory.disputeEvent({
        eventType: 'DISPUTE_CREATED',
        recipientId: customerId,
        disputeId: updated.id,
        orderId: updated.orderId,
        orderNumber: updated.order?.orderNumber || updated.refundNumber,
        refundId: updated.id,
        reason: disputeReason,
        recipientRole: 'CUSTOMER',
      })
    ).catch((err) => {
      RefundService.logNotificationError(updated.id, customerId, 'DISPUTE_CREATED', err);
    });

    try {
      void SocketService.get()?.emitToOrderParticipants(updated.orderId, [
        { event: 'dispute:created', data: { refundId: updated.id, orderId: updated.orderId, disputeReason }, adminPermission: 'disputes:resolve' },
        { event: 'admin:new_dispute', data: { refundId: updated.id, orderId: updated.orderId }, adminPermission: 'disputes:resolve' },
        { event: 'refund:disputed', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'refund:status', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'refund:updated', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:refund_updated', data: { orderId: updated.orderId, refundId: updated.id, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:status', data: { orderId: updated.orderId, status: updated.order?.status }, adminPermission: 'orders:view' },
      ]);
    } catch (_) {}

    return updated;
  }

  /**
   * 6. Admin resolves dispute (Approve Full, Approve Partial, or Reject).
   */
  static async adminResolve(params: {
    refundId: string;
    adminUserId: string;
    decision: 'APPROVE_FULL' | 'APPROVE_PARTIAL' | 'REJECT';
    approvedAmount?: number;
    destination?: RefundDestination;
    decisionReason: string;
    internalNote?: string;
  }) {
    const { refundId, adminUserId, decision, approvedAmount, destination, decisionReason, internalNote } =
      params;

    if (!decisionReason || decisionReason.trim().length < 5) {
      throw new AppError('سبب قرار الإدارة إلزامي ومطلوب للتوثيق (5 أحرف على الأقل)', 400);
    }

    const updated = await prisma.$transaction(async (tx) => {
      // A lock failure must abort the decision; it must never degrade to an
      // unlocked financial execution path.
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "RefundRequest" WHERE "id" = ${refundId} FOR UPDATE
      `;

      const refund = await tx.refundRequest.findUnique({
        where: { id: refundId },
        include: { order: true, seller: true },
      });

      if (!refund) throw new AppError('طلب الاسترجاع غير موجود', 404);

      const nonResolvableStatuses: RefundStatus[] = [
        RefundStatus.ADMIN_APPROVED,
        RefundStatus.REFUND_COMPLETED,
        RefundStatus.REFUNDED,
        RefundStatus.CLOSED,
        RefundStatus.CANCELLED,
      ];
      if (nonResolvableStatuses.includes(refund.status)) {
        throw new AppError(
          `لا يمكن اتخاذ قرار إداري في حالة الطلب الحالية [${refund.status}] لأن المعاملة منتهية أو مغلقة`,
          400
        );
      }

      // If Reject
      if (decision === 'REJECT') {
        await tx.refundStatusHistory.create({
          data: {
            refundRequestId: refund.id,
            fromStatus: refund.status,
            toStatus: RefundStatus.CLOSED,
            changedBy: adminUserId,
            actorType: RefundActorType.ADMIN,
            reason: `رفض الإدارة: ${decisionReason}`,
          },
        });

        // Close dispute
        await tx.dispute.updateMany({
          where: { orderId: refund.orderId, status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] } },
          data: { status: DisputeStatus.REJECTED, decision: 'REJECTED', resolution: decisionReason },
        });

        const res = await tx.refundRequest.update({
          where: { id: refundId },
          data: {
            status: RefundStatus.CLOSED,
            adminDecision: 'REJECT',
            adminDecisionReason: decisionReason,
            resolvedAt: new Date(),
          },
          include: { order: true, seller: true },
        });

        const orderNumber = refund.order?.orderNumber || refund.refundNumber;
        await tx.notification.create({
          data: {
            userId: refund.customerId,
            recipientType: 'CUSTOMER',
            category: 'REFUND',
            priority: 'HIGH',
            titleAr: `قرار الإدارة برفض طلب الاسترجاع للطلب #${orderNumber} ⚖️`,
            titleEn: `Dispute Decision: Rejected for order #${orderNumber} ⚖️`,
            bodyAr: `أصدرت إدارة المنصة قراراً برفض طلب الاسترجاع للطلب #${orderNumber}. السبب: ${decisionReason}`,
            bodyEn: `Dispute for order #${orderNumber} was rejected by admin.`,
            type: NotificationType.REFUND_ADMIN_REJECTED,
            data: JSON.stringify({ refundId: refund.id, orderId: refund.orderId, orderNumber }),
            deepLink: `souqnaa://refunds/${refund.id}`,
            status: 'SENT',
            isRead: false,
          },
        });

        return res;
      }

      // Approve (Full or Partial)
      let finalApprovedAmount = refund.requestedAmount;
      if (decision === 'APPROVE_PARTIAL') {
        if (!approvedAmount || approvedAmount <= 0) {
          throw new AppError('يرجى تحديد مبلغ الاسترجاع الجزئي المعتمد', 400);
        }
        const approvedAmountDec = TaxMath.toDecimal(approvedAmount);
        if (approvedAmountDec.greaterThan(refund.requestedAmount)) {
          throw new AppError(
            `المبلغ المعتمد (${approvedAmount}) لا يمكن أن يتجاوز المبلغ المطلوب أصلاً (${TaxMath.toNumber(refund.requestedAmount)})`,
            400
          );
        }
        finalApprovedAmount = approvedAmountDec;

        // Record immutable adjustment
        await tx.refundAdjustment.create({
          data: {
            refundId: refund.id,
            adminId: adminUserId,
            originalRequestedAmount: refund.requestedAmount,
            approvedAmount: finalApprovedAmount,
            difference: TaxMath.subtractExact(refund.requestedAmount, finalApprovedAmount),
            reason: decisionReason,
          },
        });
      }

      const targetDestination = destination || refund.destination || RefundDestination.CUSTOMER_WALLET;

      // Status History
      await tx.refundStatusHistory.create({
        data: {
          refundRequestId: refund.id,
          fromStatus: refund.status,
          toStatus: RefundStatus.REFUND_PENDING,
          changedBy: adminUserId,
          actorType: RefundActorType.ADMIN,
          reason: `موافقة الإدارة (${decision}): ${decisionReason}`,
        },
      });

      const res = await tx.refundRequest.update({
        where: { id: refundId },
        data: {
          status: RefundStatus.REFUND_PENDING,
          approvedAmount: finalApprovedAmount,
          destination: targetDestination,
          adminDecision: decision,
          adminDecisionReason: decisionReason,
        },
        include: { order: true, seller: true },
      });

      // Synchronize in prisma.dispute
      await tx.dispute.updateMany({
        where: { orderId: refund.orderId, status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] } },
        data: {
          status: DisputeStatus.RESOLVED,
          decision: decision === 'APPROVE_PARTIAL' ? 'PARTIAL_REFUND' : 'FULL_REFUND',
          resolution: decisionReason,
          refundAmount: finalApprovedAmount,
        },
      });

      const orderNumber = refund.order?.orderNumber || refund.refundNumber;

      // Customer In-App Notification on Approval
      await tx.notification.create({
        data: {
          userId: refund.customerId,
          recipientType: 'CUSTOMER',
          category: 'REFUND',
          priority: 'HIGH',
          titleAr: decision === 'APPROVE_PARTIAL'
            ? `قرار الإدارة: استرداد جزئي للطلب #${orderNumber} 💰`
            : `قرار الإدارة: استرداد كامل للطلب #${orderNumber} 💰`,
          titleEn: `Refund Approved by Admin for order #${orderNumber} 💰`,
          bodyAr: decision === 'APPROVE_PARTIAL'
            ? `وافق فريق التحكيم على استرداد جزئي بمبلغ ${TaxMath.toNumber(finalApprovedAmount)} ${refund.currency || 'YER'} للطلب #${orderNumber}. القرار: ${decisionReason}`
            : `وافق فريق التحكيم على استرداد ${TaxMath.toNumber(finalApprovedAmount)} ${refund.currency || 'YER'} للطلب #${orderNumber}. القرار: ${decisionReason}`,
          bodyEn: `Admin approved refund of ${TaxMath.toNumber(finalApprovedAmount)} ${refund.currency || 'YER'} for order #${orderNumber}. Resolution: ${decisionReason}`,
          type: NotificationType.REFUND_ADMIN_APPROVED,
          data: JSON.stringify({ refundId: refund.id, orderId: refund.orderId, orderNumber, amount: TaxMath.toNumber(finalApprovedAmount) }),
          deepLink: 'souqnaa://wallet',
          status: 'SENT',
          isRead: false,
        },
      });

      // Execute financial refund according to destination
      await this.executeFinancialRefundInternal(res, tx, adminUserId);

      return res;
    });

    await RefundService.emitAdjustedProductSales((updated as any)?.__adjustedProducts);
    AnalyticsCacheService.invalidateFinancialReports();
    await RefundService.dispatchPendingNotifications(updated);

    try {
      void SocketService.get()?.emitToOrderParticipants(updated.orderId, [
        { event: 'dispute:resolved', data: { refundId: updated.id, orderId: updated.orderId, decision }, adminPermission: 'disputes:resolve' },
        { event: 'DISPUTE_RESOLVED', data: { refundId: updated.id, orderId: updated.orderId, decision }, adminPermission: 'disputes:resolve' },
        { event: 'REFUND_ADMIN_DECISION', data: { refundId: updated.id, orderId: updated.orderId, decision }, adminPermission: 'disputes:resolve' },
        { event: 'refund:admin_decision', data: { refundId: updated.id, orderId: updated.orderId, decision }, adminPermission: 'disputes:resolve' },
        { event: 'refund:status', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'refund:updated', data: { refundId: updated.id, orderId: updated.orderId, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:refund_updated', data: { orderId: updated.orderId, refundId: updated.id, status: updated.status }, adminPermission: 'disputes:resolve' },
        { event: 'order:status', data: { orderId: updated.orderId, status: updated.order?.status }, adminPermission: 'orders:view' },
      ]);
    } catch (_) {}

    // Dispatch Push & In-App Notifications to Customer and Seller
    try {
      const orderNumber = updated.order?.orderNumber || updated.refundNumber;

      // 1. Customer Push Notification
      notificationDispatcher.dispatch(
        NotificationEventFactory.disputeEvent({
          eventType: 'DISPUTE_RESOLVED',
          recipientId: updated.customerId,
          disputeId: updated.id,
          orderId: updated.orderId,
          orderNumber,
          decision,
          resolution: decisionReason,
          refundAmount: TaxMath.toNumber(updated.approvedAmount ?? updated.requestedAmount),
          currency: updated.currency || 'YER',
          recipientRole: 'CUSTOMER',
        })
      ).catch((err) => {
        RefundService.logNotificationError(updated.id, updated.customerId, 'DISPUTE_RESOLVED_CUSTOMER', err);
      });

      // 2. Seller In-App Notification and Push Notification
      if (updated.seller?.userId) {
        await prisma.notification.create({
          data: {
            userId: updated.seller.userId,
            recipientType: 'SELLER',
            category: 'REFUND',
            priority: 'HIGH',
            titleAr: `قرار الإدارة بشأن النزاع للطلب #${orderNumber} ⚖️`,
            titleEn: `Admin Decision on Dispute for order #${orderNumber} ⚖️`,
            bodyAr: `أصدرت إدارة المنصة قرارها بشأن الطلب #${orderNumber} (${decision === 'REJECT' ? 'رفض الاسترجاع' : (decision === 'APPROVE_PARTIAL' ? 'استرداد جزئي' : 'استرداد كامل')}). القرار: ${decisionReason}`,
            bodyEn: `Admin finalized decision on refund for order #${orderNumber}. Resolution: ${decisionReason}`,
            type: decision === 'REJECT' ? NotificationType.REFUND_ADMIN_REJECTED : NotificationType.REFUND_ADMIN_APPROVED,
            data: JSON.stringify({ refundId: updated.id, orderId: updated.orderId, orderNumber, decision, resolution: decisionReason }),
            deepLink: `souqnaa://seller/refunds/${updated.id}`,
            status: 'SENT',
            isRead: false,
          },
        }).catch((err) => {
          RefundService.logNotificationError(updated.id, updated.seller!.userId, 'ADMIN_NOTIFICATION_RECORD_FAILED', err);
        });

        notificationDispatcher.dispatch(
          NotificationEventFactory.disputeEvent({
            eventType: 'DISPUTE_RESOLVED',
            recipientId: updated.seller.userId,
            disputeId: updated.id,
            orderId: updated.orderId,
            orderNumber,
            decision,
            resolution: decisionReason,
            refundAmount: TaxMath.toNumber(updated.approvedAmount ?? updated.requestedAmount),
            currency: updated.currency || 'YER',
            recipientRole: 'SELLER',
          })
        ).catch((err) => {
          RefundService.logNotificationError(updated.id, updated.seller!.userId, 'DISPUTE_RESOLVED_SELLER', err);
        });
      }
    } catch (notifErr) {
      RefundService.logNotificationError(updated.id, updated.seller?.userId || 'unknown', 'DISPUTE_NOTIFICATION_PIPELINE', notifErr);
    }

    if (decision === 'APPROVE_FULL' || decision === 'APPROVE_PARTIAL') {
      MembershipEligibilityService.onRefundCompleted({
        userId: updated.customerId,
        refundId: updated.id,
        approvedAmount: TaxMath.toNumber(updated.approvedAmount ?? updated.requestedAmount),
      }).catch((err) => console.error('[Membership] Re-eval on admin refund error:', err));
    }

    return updated;
  }

  /**
   * Synchronizes Payment, SellerOrder, Order, and COD eligibility statuses after refund completion.
   */
  public static async syncPostRefundCompletionStatuses(params: {
    tx: any;
    refund: any;
    payment: any;
    approvedAmount: number;
    adminUserId?: string;
    logOrderRefundHistory?: boolean;
  }): Promise<void> {
    const { tx, refund, payment, approvedAmount, adminUserId, logOrderRefundHistory } = params;

    const completedRefunds = await tx.refundRequest.findMany({
      where: {
        orderId: refund.orderId,
        status: RefundStatus.REFUND_COMPLETED,
      },
      select: { approvedAmount: true },
    });
    const totalRefunded = TaxMath.sumExact(
      completedRefunds.map((r: { approvedAmount: any }) => r.approvedAmount ?? 0)
    );
    const newPaymentStatus =
      totalRefunded.greaterThanOrEqualTo(TaxMath.subtractExact(payment.amount, '0.01'))
        ? PaymentStatus.REFUNDED
        : PaymentStatus.PARTIALLY_REFUNDED;

    await tx.payment.update({
      where: { id: payment.id },
      data: { status: newPaymentStatus },
    });

    await CustomerCodEligibilityService.handleRefundCompleted({
      orderId: refund.orderId,
      refundApprovedAmount: TaxMath.toNumber(approvedAmount),
      totalOrderAmount: TaxMath.toNumber(payment.amount),
      isFraudOrDisputed: false,
      tx,
    });

    const openStatuses = [
      RefundStatus.SUBMITTED,
      RefundStatus.UNDER_SELLER_REVIEW,
      RefundStatus.REQUESTED,
      RefundStatus.SELLER_REVIEW,
      RefundStatus.SELLER_ACCEPTED,
      RefundStatus.ADMIN_REVIEW,
      RefundStatus.ADMIN_APPROVED,
      RefundStatus.REFUND_PENDING,
      RefundStatus.REFUND_PROCESSING,
    ];

    if (refund.sellerOrderId) {
      const suborderItems = await tx.orderItem.findMany({
        where: { sellerOrderId: refund.sellerOrderId },
        select: { id: true, quantity: true },
      });

      const completedItemRefunds = await tx.refundRequestItem.findMany({
        where: {
          orderItemId: { in: suborderItems.map((i: any) => i.id) },
          refundRequest: { status: RefundStatus.REFUND_COMPLETED },
        },
        select: { orderItemId: true, quantity: true },
      });

      const refundedQtyByItem = new Map<string, number>();
      for (const cir of completedItemRefunds) {
        refundedQtyByItem.set(cir.orderItemId, (refundedQtyByItem.get(cir.orderItemId) || 0) + cir.quantity);
      }

      const isFullyRefunded =
        suborderItems.length > 0 &&
        suborderItems.every((item: any) => (refundedQtyByItem.get(item.id) || 0) >= item.quantity);

      const targetSuborder = await tx.sellerOrder.findUnique({
        where: { id: refund.sellerOrderId },
        select: { id: true, status: true, sellerPayout: true },
      });
      const remainingAuthoritativePayout = TaxMath.toNumber(TaxMath.nonNegativeExact(targetSuborder?.sellerPayout ?? 0));

      if (isFullyRefunded && remainingAuthoritativePayout <= 0) {
        await tx.sellerOrder.update({
          where: { id: refund.sellerOrderId },
          data: {
            status: SellerOrderStatus.REFUNDED,
            sellerPayout: 0,
          },
        });
      } else if (
        targetSuborder &&
        [
          SellerOrderStatus.RETURN_REQUESTED,
          SellerOrderStatus.RETURN_APPROVED,
          SellerOrderStatus.RETURNED,
          SellerOrderStatus.REFUND_PENDING,
        ].includes(targetSuborder.status)
      ) {
        // Partial refund or unrefunded delivery compensation: restore DELIVERED status
        // if no other refund request on this suborder remains open, so SettlementEngine
        // and subsequent partial refunds continue to recognize it as delivered.
        const remainingOpenForSuborder = await tx.refundRequest.count({
          where: {
            sellerOrderId: refund.sellerOrderId,
            id: { not: refund.id },
            status: { in: openStatuses },
          },
        });
        if (remainingOpenForSuborder === 0) {
          await tx.sellerOrder.update({
            where: { id: refund.sellerOrderId },
            data: { status: SellerOrderStatus.DELIVERED },
          });
        }
      }
    }

    const remainingSuborders = await tx.sellerOrder.findMany({
      where: { orderId: refund.orderId },
      select: { id: true, status: true },
    });
    const allFullyRefunded = remainingSuborders.every((so: any) =>
      [
        SellerOrderStatus.REFUNDED,
        SellerOrderStatus.CANCELLED_BY_CUSTOMER,
        SellerOrderStatus.CANCELLED_BY_SELLER,
        SellerOrderStatus.REJECTED_BY_SELLER,
        SellerOrderStatus.CANCELLED_BY_ADMIN,
      ].includes(so.status)
    );

    if (allFullyRefunded || newPaymentStatus === PaymentStatus.REFUNDED) {
      await tx.order.update({
        where: { id: refund.orderId },
        data: { status: OrderStatus.REFUNDED },
      });

      if (logOrderRefundHistory) {
        await tx.orderStatusHistory.create({
          data: {
            orderId: refund.orderId,
            sellerOrderId: refund.sellerOrderId || null,
            fromStatus: 'RETURN_APPROVED',
            toStatus: 'REFUNDED',
            status: OrderStatus.REFUNDED,
            changedBy: adminUserId || refund.customerId,
            changedByRole: adminUserId ? 'ADMIN' : 'SYSTEM',
            reason: 'اكتمال الاسترداد المالي وإيداع كامل المبلغ في محفظة العميل',
            note: `تم استرداد كامل المبلغ إلى محفظة العميل الداخلية وإغلاق دورة الطلب والمرتجع بنجاح`,
          },
        });
      }
    } else {
      const parentOrder = await tx.order.findUnique({
        where: { id: refund.orderId },
        select: { status: true },
      });
      if (
        parentOrder &&
        [OrderStatus.RETURN_REQUESTED, OrderStatus.RETURN_APPROVED].includes(parentOrder.status as any)
      ) {
        const remainingOpenForOrder = await tx.refundRequest.count({
          where: {
            orderId: refund.orderId,
            id: { not: refund.id },
            status: { in: openStatuses },
          },
        });
        const anyDelivered = remainingSuborders.some((so: any) => so.status === SellerOrderStatus.DELIVERED);
        if (remainingOpenForOrder === 0 && anyDelivered) {
          await tx.order.update({
            where: { id: refund.orderId },
            data: { status: OrderStatus.DELIVERED },
          });
        }
      }
    }

    if (logOrderRefundHistory) {
      await tx.returnRequest.updateMany({
        where: {
          orderId: refund.orderId,
          status: ReturnRequestStatus.PENDING,
        },
        data: {
          status: ReturnRequestStatus.APPROVED,
          refundAmount: approvedAmount,
          resolvedAt: new Date(),
        },
      });
    }
  }

  /**
   * Internal Execution Coordinator with Concurrency & Double-Execution Lock
   */
  private static async executeFinancialRefundInternal(refund: any, tx: any, adminUserId?: string) {
    const destination = refund.destination || RefundDestination.CUSTOMER_WALLET;
    const approvedAmount = TaxMath.toNumber(refund.approvedAmount ?? refund.requestedAmount);
    let sourceTransactionId: string | null = null;

    // 0. Strict Database Transaction Row-Level Locking (§3)
    // Acquired on both RefundRequest and RefundExecutionLock to serialize concurrent executions.
    // In PostgreSQL, any concurrent transaction attempting execution is blocked at the database engine
    // level for the entire duration of the active transaction, preventing dual execution even if long-running.
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "RefundRequest" WHERE "id" = ${refund.id} FOR UPDATE
    `;
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "RefundExecutionLock" WHERE "refundId" = ${refund.id} FOR UPDATE
    `;

    // 1. Re-check current status under row lock
    const currentRefund = await tx.refundRequest.findUnique({
      where: { id: refund.id },
      select: { id: true, status: true },
    });

    if (
      currentRefund &&
      (currentRefund.status === RefundStatus.REFUND_COMPLETED ||
        currentRefund.status === RefundStatus.REFUNDED ||
        currentRefund.status === RefundStatus.CLOSED)
    ) {
      return; // Already executed and settled. Early exit idempotently without duplicate disbursements.
    }

    // Never record an external refund as complete unless a provider refund or a
    // verified manual transfer actually moved the money. This backend has no
    // payment-provider refund operation yet; wallet and COD refunds are handled
    // below through the customer's internal wallet.
    if (destination === RefundDestination.BANK_TRANSFER) {
      throw new AppError(
        'لم يتم تفعيل تنفيذ التحويل البنكي الخارجي بعد. استخدم التحويل اليدوي الموثق لإكمال الاسترداد.',
        409,
        'EXTERNAL_REFUND_EXECUTION_UNAVAILABLE'
      );
    }
    if (destination === RefundDestination.ORIGINAL_PAYMENT_METHOD) {
      const originalPayment = refund.orderId
        ? await tx.payment.findUnique({ where: { orderId: refund.orderId }, select: { method: true } })
        : null;
      if (!originalPayment || (
        originalPayment.method !== PaymentMethodType.WALLET &&
        originalPayment.method !== PaymentMethodType.CASH_ON_DELIVERY
      )) {
        throw new AppError(
          'لم يتم تفعيل استرداد بوابة الدفع الأصلية بعد. لا يمكن تسجيل الاسترداد كمكتمل قبل تأكيد مزود الدفع.',
          409,
          'PAYMENT_PROVIDER_REFUND_UNAVAILABLE'
        );
      }
    }

    // 2. Execution Lock with Ownership Fencing and Transaction Verification
    const existingLock = await tx.refundExecutionLock.findUnique({
      where: { refundId: refund.id },
    });

    if (existingLock) {
      if (existingLock.status === 'COMPLETED') {
        return; // Already completed idempotently; return without secondary execution
      }

      if (existingLock.status === 'LOCKED') {
        // Because the database row lock FOR UPDATE is held above, we are guaranteed that:
        // 1. No other active transaction is currently executing (the row lock would have blocked us).
        // 2. The previous transaction either committed (caught above), rolled back, or process crashed.
        // Verify current refund is in an authorized, executable state:
        const executableStatuses: RefundStatus[] = [
          RefundStatus.SUBMITTED,
          RefundStatus.SELLER_ACCEPTED,
          RefundStatus.ADMIN_APPROVED,
          RefundStatus.REFUND_PENDING,
          RefundStatus.REFUND_PROCESSING,
        ];

        if (!currentRefund || !executableStatuses.includes(currentRefund.status)) {
          throw new AppError(
            `لا يمكن متابعة تنفيذ الاسترداد المالي: حالة الطلب [${currentRefund?.status}] غير مؤهلة للتنفيذ.`,
            400,
            'INVALID_REFUND_STATUS'
          );
        }

        // Safely refresh lock timestamp for authorized retry recovery
        await tx.refundExecutionLock.update({
          where: { refundId: refund.id },
          data: {
            destination,
            lockedAt: new Date(),
            status: 'LOCKED',
          },
        });
      }
    } else {
      await tx.refundExecutionLock.create({
        data: {
          refundId: refund.id,
          destination,
          status: 'LOCKED',
          lockedAt: new Date(),
        },
      });
    }

    // 0.5 Authoritative Execution-Time Order Refundable Cap Guard (§2)
    // Ensures concurrent or direct approvals/executions can never refund more than customer paid.
    if (refund.orderId) {
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Order" WHERE "id" = ${refund.orderId} FOR UPDATE
      `;
      const orderForCap = await tx.order.findUnique({
        where: { id: refund.orderId },
        select: { id: true, total: true, payment: { select: { amount: true } } },
      });
      if (orderForCap) {
        const orderCollectedCap = TaxMath.toDecimal(orderForCap.payment?.amount ?? orderForCap.total ?? 0);
        const priorCompletedRefunds = await tx.refundRequest.findMany({
          where: {
            orderId: refund.orderId,
            id: { not: refund.id },
            status: { in: [RefundStatus.REFUND_COMPLETED, RefundStatus.REFUNDED] },
          },
          select: { approvedAmount: true, requestedAmount: true },
        });
        const totalPriorCompleted = TaxMath.sumExact(
          priorCompletedRefunds.map((r: any) => r.approvedAmount ?? r.requestedAmount ?? 0)
        );
        const cumulativeTotal = TaxMath.addExact(totalPriorCompleted, approvedAmount);
        if (approvedAmount <= 0 || cumulativeTotal.greaterThan(TaxMath.addExact(orderCollectedCap, '0.01'))) {
          const remainingCap = TaxMath.nonNegativeExact(TaxMath.subtractExact(orderCollectedCap, totalPriorCompleted));
          throw new AppError(
            `إجمالي مبلغ الاسترداد (${cumulativeTotal.toFixed(2)}) يتجاوز الحد المتبقي القابل للاسترجاع في هذا الطلب (${remainingCap.toFixed(2)})`,
            400,
            'REFUND_EXCEEDS_ORDER_CAP'
          );
        }
      }
    }

    // 1. Authoritative Refund Funding Waterfall Allocation (Priority 1-6)
    const waterfallResult = destination === RefundDestination.MANUAL_WALLET_TRANSFER
      ? null
      : await RefundFundingWaterfallService.allocateRefundFunding(tx, {
          refundId: refund.id,
          orderId: refund.orderId,
          sellerId: refund.sellerId,
          approvedAmount,
          currency: refund.currency || 'YER',
          orderNumber: refund.order?.orderNumber || refund.refundNumber,
          sellerOrderNumber: refund.sellerOrder?.sellerOrderNumber,
          bypassExposureLimit: !!adminUserId,
          adminUserId,
        });

    // If funding requires marketplace escalation (e.g. seller insolvent & exposure cap breached without admin override)
    if (waterfallResult?.requiresMarketplaceEscalation && !adminUserId) {
      await tx.refundRequest.update({
        where: { id: refund.id },
        data: { status: RefundStatus.REFUND_PENDING },
      });
      await tx.refundStatusHistory.create({
        data: {
          refundRequestId: refund.id,
          fromStatus: refund.status,
          toStatus: RefundStatus.REFUND_PENDING,
          changedBy: refund.customerId,
          actorType: RefundActorType.SYSTEM,
          reason: `بانتظار موافقة الإدارة المالية على التمويل الاستثنائي: ${waterfallResult.escalationReason}`,
        },
      });
      return;
    }

    // Destination 1: Internal Customer Wallet
    if (destination === RefundDestination.CUSTOMER_WALLET) {
      // 1. Credit Customer Wallet via Ledger
      const walletCredit = await CustomerWalletService.creditRefund(
        {
          refundId: refund.id,
          customerId: refund.customerId,
          amount: approvedAmount,
          currency: refund.currency || 'YER',
          orderNumber: refund.order?.orderNumber || refund.orderId,
          refundNumber: refund.refundNumber,
          adminUserId,
        },
        tx
      );
      sourceTransactionId = walletCredit.ledgerEntry?.id || walletCredit.transaction?.id || null;

      // 2.1 SOUQNAA Coins Proportionate Reversal (§22, §23, §83)
      if (refund.orderId) {
        try {
          await RewardsReversalService.onOrderRefunded({
            orderId: refund.orderId,
            refundAmount: approvedAmount,
            refundId: refund.id,
            externalTx: tx,
          });
        } catch (coinErr) {
          console.error('[Rewards] Failed to reverse coins on refund:', coinErr);
        }
      }


      // 3. Mark Refund as REFUND_COMPLETED and finalize execution lock
      await tx.refundRequest.update({
        where: { id: refund.id },
        data: {
          status: RefundStatus.REFUND_COMPLETED,
          resolvedAt: new Date(),
        },
      });

      await tx.refundExecutionLock.updateMany({
        where: { refundId: refund.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
        },
      });

      await tx.refundStatusHistory.create({
        data: {
          refundRequestId: refund.id,
          fromStatus: refund.status,
          toStatus: RefundStatus.REFUND_COMPLETED,
          changedBy: adminUserId || refund.customerId,
          actorType: adminUserId ? RefundActorType.ADMIN : RefundActorType.SYSTEM,
          reason: 'إيداع المبلغ في محفظة العميل الداخلية وتحديث القيود المالية',
        },
      });

      // 4. Update Payment, SellerOrder, Order & COD eligibility with partial vs full refund accuracy
      if (refund.orderId) {
        const payment = await tx.payment.findUnique({
          where: { orderId: refund.orderId },
        });
        if (payment) {
          await this.syncPostRefundCompletionStatuses({
            tx,
            refund,
            payment,
            approvedAmount,
            adminUserId,
            logOrderRefundHistory: true,
          });
        }
      }

      // 5. Durable outbox notification created inside transaction (§4)
      const notifKey1 = `REFUND_NOTIF_${refund.id}_${refund.customerId}`;
      try {
        await tx.notification.upsert({
          where: {
            userId_idempotencyKey: {
              userId: refund.customerId,
              idempotencyKey: notifKey1,
            },
          },
          create: {
            userId: refund.customerId,
            recipientType: 'CUSTOMER',
            category: 'REFUND',
            priority: 'HIGH',
            titleAr: 'تم إيداع مبلغ الاسترجاع في محفظتك',
            titleEn: 'Refund Credited to Your Wallet',
            bodyAr: `تم إيداع مبلغ ${approvedAmount} ${refund.currency || 'YER'} في محفظتك الداخلية بسوقناا للطلب #${refund.refundNumber}`,
            bodyEn: `Refund of ${approvedAmount} ${refund.currency || 'YER'} has been credited to your SOUQNAA wallet`,
            type: NotificationType.REFUND_COMPLETED,
            data: JSON.stringify({ refundId: refund.id, orderId: refund.orderId, amount: approvedAmount }),
            status: 'QUEUED',
            idempotencyKey: notifKey1,
          },
          update: {},
        });
      } catch (_) {}

      if (!(refund as any).__pendingNotifications) {
        (refund as any).__pendingNotifications = [];
      }
      (refund as any).__pendingNotifications.push(notifKey1);
    }

    // Destination 2: Manual External Wallet Transfer
    else if (destination === RefundDestination.MANUAL_WALLET_TRANSFER) {
      // Update refund status to REFUND_PROCESSING
      await tx.refundRequest.update({
        where: { id: refund.id },
        data: { status: RefundStatus.REFUND_PROCESSING },
      });

      // Update manual transfer request to APPROVED (awaiting proof & reference from admin)
      await tx.manualWalletTransferRequest.updateMany({
        where: { refundId: refund.id },
        data: {
          status: 'APPROVED',
          amount: approvedAmount,
        },
      });

      // Seller and marketplace funding is posted after transfer proof is verified.
    } else {
      // Destination 3: ORIGINAL_PAYMENT_METHOD, BANK_TRANSFER, etc.
      const orderPayment = refund.orderId ? await tx.payment.findUnique({ where: { orderId: refund.orderId } }) : null;
      
      const isOriginalWallet = orderPayment && orderPayment.method === PaymentMethodType.WALLET;
      const isCod = orderPayment && orderPayment.method === PaymentMethodType.CASH_ON_DELIVERY;

      // Credit internal customer wallet ONLY when destination is ORIGINAL_PAYMENT_METHOD
      // and the original order was paid with WALLET or CASH_ON_DELIVERY.
      // External destinations (e.g. BANK_TRANSFER) and external payment methods (e.g. CREDIT_CARD, MADA)
      // must NEVER credit the internal customer wallet.
      const shouldCreditCustomerWallet =
        destination === RefundDestination.ORIGINAL_PAYMENT_METHOD && (isOriginalWallet || isCod);

      if (shouldCreditCustomerWallet) {
        const walletCredit = await CustomerWalletService.creditRefund(
          {
            refundId: refund.id,
            customerId: refund.customerId,
            amount: approvedAmount,
            currency: refund.currency || 'YER',
            orderNumber: refund.order?.orderNumber || refund.orderId,
            refundNumber: refund.refundNumber,
            adminUserId,
          },
          tx
        );
        sourceTransactionId = walletCredit.ledgerEntry?.id || walletCredit.transaction?.id || null;

        // Durable outbox notification created inside transaction (§4)
        const notifKey2 = `REFUND_NOTIF_${refund.id}_${refund.customerId}`;
        try {
          await tx.notification.upsert({
            where: {
              userId_idempotencyKey: {
                userId: refund.customerId,
                idempotencyKey: notifKey2,
              },
            },
            create: {
              userId: refund.customerId,
              recipientType: 'CUSTOMER',
              category: 'REFUND',
              priority: 'HIGH',
              titleAr: 'تم إيداع مبلغ الاسترجاع في محفظتك',
              titleEn: 'Refund Credited to Your Wallet',
              bodyAr: `تم إيداع مبلغ ${approvedAmount} ${refund.currency || 'YER'} في محفظتك الداخلية بسوقناا للطلب #${refund.refundNumber}`,
              bodyEn: `Refund of ${approvedAmount} ${refund.currency || 'YER'} has been credited to your SOUQNAA wallet`,
              type: NotificationType.REFUND_COMPLETED,
              data: JSON.stringify({ refundId: refund.id, orderId: refund.orderId, amount: approvedAmount }),
              status: 'QUEUED',
              idempotencyKey: notifKey2,
            },
            update: {},
          });
        } catch (_) {}

        if (!(refund as any).__pendingNotifications) {
          (refund as any).__pendingNotifications = [];
        }
        (refund as any).__pendingNotifications.push(notifKey2);
      }

      // Funding was already allocated and reserved via RefundFundingWaterfallService above

      // 2. Mark Refund as REFUND_COMPLETED and finalize execution lock
      await tx.refundRequest.update({
        where: { id: refund.id },
        data: {
          status: RefundStatus.REFUND_COMPLETED,
          resolvedAt: new Date(),
        },
      });

      await tx.refundExecutionLock.updateMany({
        where: { refundId: refund.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
        },
      });

      await tx.refundStatusHistory.create({
        data: {
          refundRequestId: refund.id,
          fromStatus: refund.status,
          toStatus: RefundStatus.REFUND_COMPLETED,
          changedBy: adminUserId || refund.customerId,
          actorType: adminUserId ? RefundActorType.ADMIN : RefundActorType.SYSTEM,
          reason: isOriginalWallet
            ? 'اعتماد الاسترداد المالي للطلب المدفوع بالمحفظة وإعادة إيداع المبلغ في محفظة العميل (طريقة الدفع الأصلية)'
            : isCod
            ? 'اعتماد الاسترداد المالي للطلب نقداً عند الاستلام وإيداع المبلغ في محفظة العميل'
            : 'اعتماد الاسترداد المالي وإعادة قيد المبالغ على حساب المتجر',
        },
      });

      // 3. Update payment and order statuses accurately (partial vs full)
      if (refund.orderId && orderPayment) {
        await this.syncPostRefundCompletionStatuses({
          tx,
          refund,
          payment: orderPayment,
          approvedAmount,
          adminUserId,
          logOrderRefundHistory: false,
        });
      }
    }

    const completedRefund = await tx.refundRequest.findUnique({
      where: { id: refund.id },
    });
    if (
      completedRefund &&
      (completedRefund.status === RefundStatus.REFUND_COMPLETED ||
        completedRefund.status === RefundStatus.REFUNDED)
    ) {
      await FinancialAdjustmentService.recordCompletedRefund(tx, completedRefund, {
        amount: approvedAmount,
        sourceTransactionId,
        actorId: adminUserId || refund.customerId,
      });
    }

    // Revert Product Sold Count for Refunded Items across ALL destinations (§4)
    const adjustedProducts: Array<{ productId: string; newSoldCount: number; delta: number; storeId?: string }> = [];
    if (refund.id) {
      try {
        const refundItems = await tx.refundRequestItem.findMany({
          where: { refundRequestId: refund.id },
          select: { productId: true, quantity: true },
        });
        for (const item of refundItems) {
          if (item.productId && item.quantity > 0) {
            const currentProd = await tx.product.findUnique({
              where: { id: item.productId },
              select: { soldCount: true, storeId: true },
            });
            if (currentProd && currentProd.soldCount > 0) {
              const newSoldCount = Math.max(0, currentProd.soldCount - item.quantity);
              await tx.product.update({
                where: { id: item.productId },
                data: { soldCount: newSoldCount },
              });
              adjustedProducts.push({
                productId: item.productId,
                newSoldCount,
                delta: -item.quantity,
                storeId: currentProd.storeId,
              });
            }
          }
        }
      } catch (soldErr) {
        console.error('[Refund] Failed to adjust product soldCount on refund:', soldErr);
      }
    }
    (refund as any).__adjustedProducts = adjustedProducts;
  }

  /**
   * Broadcasts product sold-count changes and invalidates Redis caches post-commit.
   */
  public static async emitAdjustedProductSales(
    adjustedProducts?: Array<{ productId: string; newSoldCount: number; delta: number; storeId?: string }>
  ) {
    if (!adjustedProducts || adjustedProducts.length === 0) return;
    try {
      const socket = SocketService.get();
      for (const item of adjustedProducts) {
        if (socket) {
          socket.emitGlobal('product:sold_count_updated', {
            productId: item.productId,
            soldCount: item.newSoldCount,
            delta: item.delta,
            timestamp: new Date().toISOString(),
          });
        }
        try {
          await redis.del(`product:${item.productId}`);
          if (item.storeId) {
            const store = await prisma.store.findUnique({
              where: { id: item.storeId },
              select: { slug: true },
            });
            await redis.del(`storefront:${item.storeId}`);
            if (store?.slug) {
              await redis.del(`storefront:${store.slug}`);
            }
          }
        } catch (_) {}
      }
    } catch (err) {
      console.error('[Refund] Failed to emit adjusted product sales:', err);
    }
  }

  /**
   * Adjusts seller settlement, platform commission reversal, and liabilities.
   */
  public static async adjustSellerSettlement(refund: any, approvedAmount: number, tx: any) {
    let sellerBalance = await tx.sellerBalance.findUnique({
      where: { sellerId: refund.sellerId },
    });

    if (!sellerBalance) {
      sellerBalance = await tx.sellerBalance.create({
        data: {
          sellerId: refund.sellerId,
          availableBalance: 0,
          pendingBalance: 0,
          withdrawnBalance: 0,
          outstandingCommission: 0,
          currency: refund.currency || 'YER',
        },
      });
    }

    const seller = refund.sellerId
      ? await tx.seller.findUnique({
          where: { id: refund.sellerId },
          select: { commissionRate: true },
        })
      : null;
    const commissionRate = seller?.commissionRate ?? 0.10;
    const commissionReversal = TaxMath.multiply(approvedAmount, commissionRate);
    const sellerNetDebit = TaxMath.subtract(approvedAmount, commissionReversal);

    const orderRecord = await tx.order.findUnique({
      where: { id: refund.orderId },
      select: { orderNumber: true, displayOrderNumber: true },
    });
    const sellerOrderRecord = refund.sellerOrderId
      ? await tx.sellerOrder.findUnique({
          where: { id: refund.sellerOrderId },
          select: { sellerOrderNumber: true },
        })
      : null;

    const orderRef = orderRecord?.orderNumber || refund.orderId;
    const sellerOrderRef = sellerOrderRecord?.sellerOrderNumber || (refund.sellerOrderId || '');

    const currentAvailable = TaxMath.toNumber(sellerBalance.availableBalance ?? 0);

    if (currentAvailable >= sellerNetDebit) {
      // 1. Seller has sufficient balance -> Deduct in full
      const newAvailable = TaxMath.subtract(currentAvailable, sellerNetDebit);
      await tx.sellerBalance.update({
        where: { sellerId: refund.sellerId },
        data: {
          availableBalance: newAvailable,
        },
      });

      await tx.sellerTransaction.create({
        data: {
          sellerBalanceId: sellerBalance.id,
          amount: -sellerNetDebit,
          type: TransactionType.REFUND,
          referenceId: refund.id,
          description: `خصم استرجاع من رصيد المحفظة - الطلب: ${orderRef}${sellerOrderRef ? ` | طلب المتجر: ${sellerOrderRef}` : ''} (مرجع: ${refund.refundNumber})`,
        },
      });
    } else {
      // 2. Seller has insufficient or zero balance -> Deduct available portion down to 0 & Record Outstanding Payment
      const availableDeduction = Math.max(0, currentAvailable);
      const outstandingDebt = TaxMath.subtract(sellerNetDebit, availableDeduction);

      await tx.sellerBalance.update({
        where: { sellerId: refund.sellerId },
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
            referenceId: refund.id,
            description: `خصم استرجاع جزئي من الرصيد المتاح - الطلب: ${orderRef} (مرجع: ${refund.refundNumber})`,
          },
        });
      }

      // Record official Outstanding Payment (Liability) for the seller
      await tx.sellerOutstanding.create({
        data: {
          sellerId: refund.sellerId,
          sourceType: 'REFUND_LIABILITY',
          sourceReference: orderRef,
          amount: outstandingDebt,
          paidAmount: 0,
          remainingAmount: outstandingDebt,
          currency: refund.currency || 'YER',
          status: 'OPEN',
          warningLevel: 'NORMAL',
          metadata: JSON.stringify({
            refundId: refund.id,
            refundNumber: refund.refundNumber,
            orderNumber: orderRef,
            sellerOrderNumber: sellerOrderRef,
            approvedAmount,
            sellerNetDebit,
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
          referenceId: refund.id,
          description: `مديونية مستحقة معلقة (استرجاع طلب) - الطلب: ${orderRef}${sellerOrderRef ? ` | طلب المتجر: ${sellerOrderRef}` : ''} (مرجع: ${refund.refundNumber})`,
        },
      });
    }

    // Create Financial Ledger Entries (Platform Audit)
    const txNum = `FT-REV-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
    await tx.financialTransaction.create({
      data: {
        transactionNumber: txNum,
        type: FinancialTransactionType.REFUND_CUSTOMER,
        orderId: refund.orderId,
        refundRequestId: refund.id,
        sellerId: refund.sellerId,
        amount: approvedAmount,
        currency: refund.currency || 'YER',
        direction: 'CREDIT',
        referenceId: refund.id,
        description: `استرجاع مالي للعميل #${refund.customerId} - الطلب: ${orderRef}${sellerOrderRef ? ` | طلب المتجر: ${sellerOrderRef}` : ''} (مرجع: ${refund.refundNumber})`,
        metadata: JSON.stringify({
          orderNumber: orderRef,
          sellerOrderNumber: sellerOrderRef,
          refundNumber: refund.refundNumber,
        }),
      },
    });

  }
}

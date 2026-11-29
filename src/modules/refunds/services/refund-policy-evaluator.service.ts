/**
 * RefundPolicyEvaluatorService — Authoritative Policy-Controlled Delivery & Partial Refund Evaluator.
 *
 * Implements SOUQNA's policy-controlled refund evaluation rules (§2):
 *  - Authoritative RefundPolicyConfig resolution with safe production defaults
 *  - Fault attribution: Merchant fault / carrier defect / damage vs customer remorse
 *  - Fulfillment & dispatch status awareness (Pre-dispatch vs In-transit / Delivered)
 *  - Financial preservation: Distinguishes customer fee, actual incurred transport cost (carrierCost),
 *    committed cancellation charges, and refundable delivery amounts without erasing carrier costs
 *  - Multi-seller suborder isolation: Strictly affects the target SellerOrder
 *  - Immutable audit snapshot generation for RefundSnapshot and RefundStatusHistory
 */

import { prisma } from '../../../database/prisma';
import { SellerOrderStatus, RefundReason } from '@prisma/client';
import {
  heavyDeliveryService,
  type HeavyProductShippingInput,
} from '../../../services/delivery/heavy-delivery.service';

export type FaultAttributionCategory =
  | 'MERCHANT_OR_CARRIER_FAULT'
  | 'CUSTOMER_REMORSE_OR_CHANGE_OF_MIND'
  | 'UNKNOWN';

export interface DeliveryRefundEvaluationInput {
  targetSellerOrder: any;
  allSuborderItemsRefunded: boolean;
  refundReasonCode?: string | null;
  refundReasonText?: string | null;
  isPreDispatch: boolean;
  policyConfig?: any;
  committedCancellationFee?: number;
  remainingPhysicalItems: HeavyProductShippingInput[];
  remainingSubtotal: number;
  deliverySnapshot?: any;
}

export interface DeliveryRefundEvaluationResult {
  shippingRefundAmount: number;
  revisedDeliveryFee: number;
  recalculationReason: string;
  faultCategory: FaultAttributionCategory;
  customerDeliveryCharge: number;
  actualCarrierCostIncurred: number;
  committedCancellationFee: number;
  nonRefundableTransportExpense: number;
  sellerDeliveryReimbursement: number;
  platformShippingSubsidy: number;
  isPolicyApproved: boolean;
  policyVersion: string;
  auditSnapshot: Record<string, any>;
}

export const APPROVED_SOUQNA_REFUND_POLICY_EXAMPLE = {
  id: 'SOUQNA_POLICY_APPROVED_2026_V1',
  refundWindowDays: 14,
  refundWindowEnabled: true,
  allowPartialRefund: true,
  allowFullRefund: true,
  allowShippingRefund: false,
  allowSellerDecision: true,
  allowCustomerDispute: true,
  adminEscalationEnabled: true,
  manualWalletRefundEnabled: true,
  dualApprovalEnabled: false,
  dualApprovalThresholdYER: 50000.0,
};

export const DEFAULT_REFUND_POLICY_CONFIG = APPROVED_SOUQNA_REFUND_POLICY_EXAMPLE;

export class RefundPolicyEvaluatorService {
  /**
   * Resolves the authoritative SOUQNA RefundPolicyConfig from database.
   * If no authoritative policy configuration exists in the database, returns null
   * so that unsupported automatic delivery fee decisions are strictly prevented (§2).
   */
  public static async getAuthoritativePolicyConfig(tx?: any): Promise<any | null> {
    const client = tx || prisma;
    try {
      const config = await client.refundPolicyConfig.findFirst();
      if (config) {
        return config;
      }
    } catch (_) {
      // Table uninitialized or DB error
    }
    return null;
  }

  /**
   * Determines the fault attribution category based on reason code, description, and fault evidence.
   */
  public static determineFaultCategory(
    reasonCode?: string | null,
    reasonText?: string | null
  ): FaultAttributionCategory {
    const code = (reasonCode || '').toUpperCase().trim();
    const text = (reasonText || '').toLowerCase();

    // Merchant or Carrier Faults:
    // Damaged in transit, defective, wrong item sent, not as described, missing pieces
    const isDefectOrDamage =
      code === 'DAMAGED' ||
      code === 'DEFECTIVE' ||
      code === 'WRONG_ITEM' ||
      code === 'NOT_AS_DESCRIBED' ||
      code === 'MISSING_ITEM' ||
      code === 'WRONG_QUANTITY' ||
      text.includes('تالف') ||
      text.includes('مكسور') ||
      text.includes('معيب') ||
      text.includes('عطلان') ||
      text.includes('غير مطابق') ||
      text.includes('منتج خطأ') ||
      text.includes('ناقص');

    if (isDefectOrDamage) {
      return 'MERCHANT_OR_CARRIER_FAULT';
    }

    // Customer Remorse or Change of Mind
    const isCustomerRemorse =
      code === 'OTHER' ||
      code === 'CHANGE_OF_MIND' ||
      code === 'CUSTOMER_CANCEL' ||
      text.includes('تراجع') ||
      text.includes('إلغاء') ||
      text.includes('لم يعد بحاجة') ||
      text.includes('تغيير رأي');

    if (isCustomerRemorse) {
      return 'CUSTOMER_REMORSE_OR_CHANGE_OF_MIND';
    }

    return 'UNKNOWN';
  }

  /**
   * Authoritative Policy Evaluation for Delivery Fee Refunds and Transport Cost Preservation (§2).
   */
  public static async evaluateDeliveryRefund(
    input: DeliveryRefundEvaluationInput
  ): Promise<DeliveryRefundEvaluationResult> {
    const {
      targetSellerOrder,
      allSuborderItemsRefunded,
      refundReasonCode,
      refundReasonText,
      isPreDispatch,
      committedCancellationFee = 0,
      remainingPhysicalItems,
      remainingSubtotal,
      deliverySnapshot,
    } = input;

    const policy = input.policyConfig !== undefined
      ? input.policyConfig
      : (await this.getAuthoritativePolicyConfig());

    // 1. Identify financial transport amounts on target suborder
    const storedCustomerCharge = Number(targetSellerOrder.customerDeliveryCharge || 0);
    const legacyDeliveryFee = Number(targetSellerOrder.deliveryFee || 0);
    const customerDeliveryCharge =
      storedCustomerCharge > 0 || legacyDeliveryFee <= 0 ? storedCustomerCharge : legacyDeliveryFee;

    // Actual logistics transport cost incurred / committed to carrier (NEVER ERASED)
    const actualCarrierCostIncurred = Math.max(
      0,
      Number(targetSellerOrder.carrierCost || deliverySnapshot?.baseFee || 0)
    );
    const sellerDeliveryReimbursement = Number(targetSellerOrder.sellerDeliveryReimbursement || 0);
    const platformShippingSubsidy = Number(targetSellerOrder.platformShippingSubsidy || 0);

    // 2. Classify fault attribution
    const faultCategory = this.determineFaultCategory(refundReasonCode, refundReasonText);

    // If no authoritative policy configuration exists, strictly prevent unsupported automatic decisions (§2)
    if (!policy) {
      return {
        shippingRefundAmount: 0,
        revisedDeliveryFee: customerDeliveryCharge,
        recalculationReason: 'BLOCKER_MISSING_AUTHORITATIVE_POLICY',
        faultCategory,
        customerDeliveryCharge,
        actualCarrierCostIncurred,
        committedCancellationFee,
        nonRefundableTransportExpense: customerDeliveryCharge,
        sellerDeliveryReimbursement,
        platformShippingSubsidy,
        isPolicyApproved: false,
        policyVersion: 'UNCONFIGURED',
        auditSnapshot: {
          policyId: 'UNCONFIGURED',
          policyVersion: 'UNCONFIGURED',
          appliedRule: 'BLOCKER_MISSING_AUTHORITATIVE_POLICY',
          isPolicyApproved: false,
          requiresBusinessApproval: true,
          blockerCode: 'NO_AUTHORITATIVE_POLICY_CONFIG_IN_DB',
          blockerMessageAr: 'لا توجد سياسة استرجاع معتمدة ومفعلة في قاعدة البيانات. تم تعليق قرارات الاسترجاع التلقائي لرسوم الشحن بانتظار الاعتماد الإداري.',
          evaluatedAt: new Date().toISOString(),
          decisionTimestamp: new Date().toISOString(),
          evaluatingActor: 'SOUQNA_POLICY_EVALUATOR',
          orderId: targetSellerOrder.orderId,
          sellerOrderId: targetSellerOrder.id,
          sellerId: targetSellerOrder.sellerId,
          faultCategory,
          refundReasonCode: refundReasonCode || null,
          refundReasonText: refundReasonText || null,
          fulfillmentStatus: targetSellerOrder.status,
          isPreDispatch,
          allSuborderItemsRefunded,
          originalDeliveryCharge: customerDeliveryCharge,
          customerDeliveryCharge,
          actualCarrierCostIncurred,
          committedCancellationFee,
          approvedRefundableDeliveryAmount: 0,
          shippingRefundAmount: 0,
          revisedDeliveryFee: customerDeliveryCharge,
          nonRefundableTransportExpense: customerDeliveryCharge,
          recalculationReason: 'BLOCKER_MISSING_AUTHORITATIVE_POLICY',
          remainingLoad: {
            physicalItemsCount: remainingPhysicalItems.length,
            remainingSubtotal,
          },
          financialReconciliation: {
            customerRefundAmount: 0,
            carrierCostPreserved: actualCarrierCostIncurred,
            sellerDeliveryReimbursement,
            platformShippingSubsidy,
            settlementImpact: 'ISOLATED_TO_TARGET_SELLER_ORDER',
          },
        },
      };
    }

    const policyId = policy.id || 'SOUQNA_POLICY_APPROVED_2026_V1';
    const policyVersion = policy.version || 'SOUQNA_REFUND_POLICY_2026_V1';

    let shippingRefundAmount = 0;
    let revisedDeliveryFee = customerDeliveryCharge;
    let recalculationReason = 'DEFAULT';
    let nonRefundableTransportExpense = 0;

    // 3. Evaluation Rules (§2A, §2B, §2C)
    if (allSuborderItemsRefunded) {
      // Complete suborder refund / return
      if (isPreDispatch) {
        // Pre-dispatch complete cancellation:
        // Deduct any committed carrier cancellation charges, refund the rest to customer.
        const cancellationCost = Math.max(0, committedCancellationFee);
        shippingRefundAmount = Math.max(0, customerDeliveryCharge - cancellationCost);
        revisedDeliveryFee = cancellationCost;
        nonRefundableTransportExpense = cancellationCost;
        recalculationReason = cancellationCost > 0
          ? 'PRE_DISPATCH_FULL_REFUND_MINUS_CANCELLATION'
          : 'PRE_DISPATCH_FULL_REFUND';
      } else {
        // Post-dispatch complete return:
        if (faultCategory === 'MERCHANT_OR_CARRIER_FAULT') {
          // Merchant/Carrier defect or damage: Customer was delivered flawed goods.
          // Customer is entitled to full delivery fee refund.
          // CRITICAL (§2C): Actual logistics cost already incurred (carrierCost) is preserved in accounting.
          shippingRefundAmount = customerDeliveryCharge;
          revisedDeliveryFee = 0;
          nonRefundableTransportExpense = actualCarrierCostIncurred;
          recalculationReason = 'MERCHANT_FAULT_DELIVERY_REFUNDED';
        } else if (policy.allowShippingRefund === true) {
          // Explicit policy override allows delivery refund
          shippingRefundAmount = customerDeliveryCharge;
          revisedDeliveryFee = 0;
          nonRefundableTransportExpense = actualCarrierCostIncurred;
          recalculationReason = 'POST_DISPATCH_FULL_POLICY_ALLOWED';
        } else {
          // Customer remorse post-dispatch: Transport service was fully rendered by carrier.
          // Customer delivery fee is non-refundable.
          shippingRefundAmount = 0;
          revisedDeliveryFee = customerDeliveryCharge;
          nonRefundableTransportExpense = customerDeliveryCharge;
          recalculationReason = 'POST_DISPATCH_TRANSPORT_INCURRED';
        }
      }
    } else {
      // Partial suborder refund / return
      if (isPreDispatch) {
        if (remainingPhysicalItems.length === 0) {
          // No physical items remain (all remaining items are digital)
          const cancellationCost = Math.max(0, committedCancellationFee);
          shippingRefundAmount = Math.max(0, customerDeliveryCharge - cancellationCost);
          revisedDeliveryFee = cancellationCost;
          nonRefundableTransportExpense = cancellationCost;
          recalculationReason = 'PRE_DISPATCH_NO_REMAINING_PHYSICAL_ITEMS';
        } else {
          // Remaining physical goods exist: re-evaluate vehicle-fit, load capacity, and trips (§15, §20)
          const snap = deliverySnapshot || targetSellerOrder.deliveryQuoteSnapshot;
          const isInterGov = Boolean(targetSellerOrder.isInterGovernorate || snap?.isInterGovernorate);
          const distanceKm = snap?.distanceKm || 10.0;

          const remainingCargo = heavyDeliveryService.analyzeShipmentCargo(remainingPhysicalItems);
          const remainingMatch = await heavyDeliveryService.matchVehicle(remainingCargo);
          const revisedPricing = await heavyDeliveryService.calculateHeavyPricing(remainingCargo, remainingMatch, {
            distanceKm,
            isInterGovernorate: isInterGov,
            originGovernorate: snap?.routeKey?.split(':')[0],
            destinationGovernorate: snap?.routeKey?.split(':')[1],
          });

          const calculatedNewFee = revisedPricing.finalDeliveryFee;
          if (calculatedNewFee < customerDeliveryCharge) {
            // Vehicle size or required trip count decreased -> refund capacity difference minus any carrier fee
            const diff = customerDeliveryCharge - calculatedNewFee;
            const cancellationCost = Math.max(0, committedCancellationFee);
            const netRefund = Math.max(0, diff - cancellationCost);
            shippingRefundAmount = netRefund;
            revisedDeliveryFee = customerDeliveryCharge - netRefund;
            nonRefundableTransportExpense = cancellationCost;
            recalculationReason = 'VEHICLE_OR_TRIPS_REDUCED';
          } else {
            // Vehicle requirement and trips unchanged -> retain fixed vehicle hire cost
            shippingRefundAmount = 0;
            revisedDeliveryFee = customerDeliveryCharge;
            nonRefundableTransportExpense = 0;
            recalculationReason = 'VEHICLE_RETAINED_SAME_TRIPS';
          }

          // Check Free Shipping threshold eligibility
          const originalPromoDiscount = Number(targetSellerOrder.shippingPromotionDiscount || 0);
          if (originalPromoDiscount > 0) {
            const promoThreshold = 50000.0;
            if (remainingSubtotal < promoThreshold) {
              shippingRefundAmount = 0;
              revisedDeliveryFee = customerDeliveryCharge;
              recalculationReason = 'FREE_SHIPPING_THRESHOLD_LOST';
            }
          }
        }
      } else {
        // Post-dispatch partial return:
        // Transport vehicle trip was fully performed for the delivery journey.
        shippingRefundAmount = 0;
        revisedDeliveryFee = customerDeliveryCharge;
        nonRefundableTransportExpense = customerDeliveryCharge;
        recalculationReason = 'POST_DISPATCH_PARTIAL_TRANSPORT_RETAINED';
      }
    }

    // 4. Generate Immutable Audit Snapshot (§2D, Requirement 3)
    const auditSnapshot = {
      policyId,
      policyVersion,
      appliedRule: recalculationReason,
      isPolicyApproved: true,
      requiresBusinessApproval: false,
      evaluatedAt: new Date().toISOString(),
      decisionTimestamp: new Date().toISOString(),
      evaluatingActor: 'SOUQNA_POLICY_EVALUATOR',
      orderId: targetSellerOrder.orderId,
      sellerOrderId: targetSellerOrder.id,
      sellerId: targetSellerOrder.sellerId,
      faultCategory,
      refundReasonCode: refundReasonCode || null,
      refundReasonText: refundReasonText || null,
      fulfillmentStatus: targetSellerOrder.status,
      isPreDispatch,
      allSuborderItemsRefunded,
      originalDeliveryCharge: customerDeliveryCharge,
      customerDeliveryCharge,
      actualCarrierCostIncurred,
      committedCancellationFee,
      approvedRefundableDeliveryAmount: shippingRefundAmount,
      shippingRefundAmount,
      revisedDeliveryFee,
      nonRefundableTransportExpense,
      recalculationReason,
      remainingLoad: {
        physicalItemsCount: remainingPhysicalItems.length,
        remainingSubtotal,
      },
      financialReconciliation: {
        customerRefundAmount: shippingRefundAmount,
        carrierCostPreserved: actualCarrierCostIncurred,
        sellerDeliveryReimbursement,
        platformShippingSubsidy,
        settlementImpact: 'ISOLATED_TO_TARGET_SELLER_ORDER',
      },
    };

    return {
      shippingRefundAmount,
      revisedDeliveryFee,
      recalculationReason,
      faultCategory,
      customerDeliveryCharge,
      actualCarrierCostIncurred,
      committedCancellationFee,
      nonRefundableTransportExpense,
      sellerDeliveryReimbursement,
      platformShippingSubsidy,
      isPolicyApproved: true,
      policyVersion,
      auditSnapshot,
    };
  }
}

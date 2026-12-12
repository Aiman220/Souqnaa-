import { createHash } from 'crypto';
import { FinancialTransactionType, Prisma } from '@prisma/client';
import { TaxMath } from '../tax/tax.math';
import { TaxEngine } from '../tax/tax.service';

export type FinancialAdjustmentKind =
  | 'ORDER_CANCELLED'
  | 'FULL_REFUND_COMPLETED'
  | 'PARTIAL_REFUND_COMPLETED'
  | 'REFUND_REVERSED';

export interface FinancialAdjustmentInput {
  kind: FinancialAdjustmentKind;
  idempotencyKey: string;
  orderId: string;
  refundRequestId?: string | null;
  sellerId?: string | null;
  amount: Prisma.Decimal | string | number;
  currency?: string;
  direction?: 'DEBIT' | 'CREDIT';
  referenceId?: string | null;
  description: string;
  metadata?: Record<string, unknown>;
}

const transactionTypeByKind: Record<FinancialAdjustmentKind, FinancialTransactionType> = {
  ORDER_CANCELLED: FinancialTransactionType.ORDER_CANCELLED,
  FULL_REFUND_COMPLETED: FinancialTransactionType.FULL_REFUND_COMPLETED,
  PARTIAL_REFUND_COMPLETED: FinancialTransactionType.PARTIAL_REFUND_COMPLETED,
  REFUND_REVERSED: FinancialTransactionType.REFUND_REVERSED,
};

/**
 * Writes completed order/refund adjustments into the existing append-only
 * FinancialTransaction ledger. Operational refund and settlement engines stay
 * authoritative for their contractual calculations; this service gives their
 * committed result one idempotent, globally reportable record.
 */
export class FinancialAdjustmentService {
  static async recordCompletedRefund(
    tx: Prisma.TransactionClient | any,
    refund: any,
    params: { amount: Prisma.Decimal | string | number; sourceTransactionId?: string | null; actorId?: string | null }
  ) {
    const amount = TaxMath.toDecimal(params.amount);
    const refundItems = await tx.refundRequestItem.findMany({
      where: { refundRequestId: refund.id },
      select: { id: true, orderItemId: true, requestedAmount: true, approvedAmount: true, quantity: true },
      orderBy: { createdAt: 'asc' },
    });
    const snapshot = await tx.refundSnapshot.findUnique({
      where: { refundRequestId: refund.id },
    });
    let snapshotMetadata: Record<string, any> = {};
    if (snapshot?.metadata) {
      try { snapshotMetadata = JSON.parse(snapshot.metadata); } catch { snapshotMetadata = {}; }
    }
    const refundCalculation = snapshotMetadata.refundCalculation || {};
    const requestedRefundAmount = TaxMath.toDecimal(refund.requestedAmount);
    const ratio = requestedRefundAmount.gt(0)
      ? TaxMath.divideExact(amount, requestedRefundAmount, 12)
      : new Prisma.Decimal(0);

    const taxItems: Array<{ orderItemId: string; quantity: number; refundAmount: number }> = [];
    let merchandiseRefund = new Prisma.Decimal(0);
    for (const item of refundItems) {
      const originalLineAmount = TaxMath.toDecimal(item.requestedAmount);
      const approvedLineAmount = Prisma.Decimal.min(
        originalLineAmount,
        TaxMath.multiplyExact(originalLineAmount, ratio)
      );
      await tx.refundRequestItem.update({
        where: { id: item.id },
        data: { approvedAmount: approvedLineAmount },
      });
      merchandiseRefund = TaxMath.addExact(merchandiseRefund, approvedLineAmount);
      taxItems.push({
        orderItemId: item.orderItemId,
        quantity: item.quantity,
        refundAmount: TaxMath.toNumber(approvedLineAmount),
      });
    }

    const requestedDeliveryRefund = TaxMath.toDecimal(refundCalculation.deliveryRefundExact || 0);
    const deliveryRefund = Prisma.Decimal.min(
      requestedDeliveryRefund,
      TaxMath.multiplyExact(requestedDeliveryRefund, ratio)
    );
    const taxResult = await TaxEngine.calculateRefundTax({
      orderId: refund.orderId,
      sellerOrderId: refund.sellerOrderId || undefined,
      refundRequestId: refund.id,
      items: taxItems,
      refundShipping: deliveryRefund.gt(0),
      shippingRefundAmount: TaxMath.toNumber(deliveryRefund),
      tx,
    });
    await TaxEngine.recordRefundTax(tx, refund.id, taxResult);

    let waterfall: Record<string, any> = {};
    if (snapshotMetadata.waterfall && typeof snapshotMetadata.waterfall === 'object') {
      waterfall = snapshotMetadata.waterfall;
    }
    const commissionReversal = TaxMath.toDecimal(snapshot?.commissionReversal ?? waterfall.commissionReversalAmount ?? 0);
    const sellerPayableAdjustment = TaxMath.toDecimal(snapshot?.sellerAdjustment ?? waterfall.sellerFundedAmount ?? 0);
    const taxRefund = TaxMath.toDecimal(taxResult.totalRefundableTax);
    const allocatedAmount = TaxMath.addExact(TaxMath.addExact(merchandiseRefund, deliveryRefund), taxRefund);
    const unallocatedAmount = TaxMath.subtractExact(amount, allocatedAmount);

    return this.record(tx, {
      kind: amount.lt(TaxMath.toDecimal(refund.requestedAmount))
        ? 'PARTIAL_REFUND_COMPLETED'
        : 'FULL_REFUND_COMPLETED',
      idempotencyKey: `refund-completion:${refund.id}`,
      orderId: refund.orderId,
      refundRequestId: refund.id,
      sellerId: refund.sellerId,
      amount,
      currency: refund.currency || 'YER',
      referenceId: params.sourceTransactionId || null,
      description: `Completed refund adjustment ${refund.refundNumber || refund.id}`,
      metadata: {
        sellerOrderId: refund.sellerOrderId || null,
        sourceTransactionId: params.sourceTransactionId || null,
        actorId: params.actorId || null,
        components: {
          customerRefundExact: amount.toFixed(2),
          merchandiseRefundExact: merchandiseRefund.toFixed(2),
          deliveryRefundExact: deliveryRefund.toFixed(2),
          taxRefundExact: taxRefund.toFixed(2),
          commissionReversalExact: commissionReversal.toFixed(2),
          sellerPayableAdjustmentExact: sellerPayableAdjustment.toFixed(2),
          marketplaceFundingExact: TaxMath.toDecimal(waterfall.marketplaceFundedAmount || 0).toFixed(2),
          refundRemainderExact: unallocatedAmount.toFixed(2),
        },
        taxCalculationReference: taxResult.calculationReference,
        refundCalculation: refundCalculation,
        fundingSources: waterfall.fundingSources || [],
      },
    });
  }

  static async record(
    tx: Prisma.TransactionClient | any,
    input: FinancialAdjustmentInput
  ) {
    if (!input.idempotencyKey.trim()) throw new Error('Financial adjustment idempotency key is required');

    const amount = TaxMath.toDecimal(input.amount);
    if (!amount.isFinite() || amount.isNegative()) {
      throw new Error('Financial adjustment amount must be finite and non-negative');
    }

    const transactionNumber = `FA-${createHash('sha256')
      .update(input.idempotencyKey)
      .digest('hex')
      .slice(0, 40)}`;
    const metadata = {
      ...(input.metadata || {}),
      adjustmentKind: input.kind,
      adjustmentVersion: '1.0.0',
      amountExact: amount.toFixed(2),
    };

    const expectedDirection = input.direction || (input.kind === 'REFUND_REVERSED' ? 'DEBIT' : 'CREDIT');
    let created = await tx.financialTransaction.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (!created) {
      created = await tx.financialTransaction.create({
        data: {
        transactionNumber,
        idempotencyKey: input.idempotencyKey,
        type: transactionTypeByKind[input.kind],
        orderId: input.orderId,
        refundRequestId: input.refundRequestId || null,
        sellerId: input.sellerId || null,
        amount,
        currency: input.currency || 'YER',
        direction: expectedDirection,
        referenceId: input.referenceId || null,
        description: input.description,
        metadata: JSON.stringify(metadata),
        },
      });
    }

    // Idempotency must not silently accept reuse of a key for a different event.
    const storedMetadata = typeof created.metadata === 'string'
      ? JSON.parse(created.metadata)
      : {};
    if (
      created.orderId !== input.orderId ||
      created.refundRequestId !== (input.refundRequestId || null) ||
      created.sellerId !== (input.sellerId || null) ||
      created.type !== transactionTypeByKind[input.kind] ||
      TaxMath.toDecimal(created.amount).comparedTo(amount) !== 0 ||
      created.currency !== (input.currency || 'YER') ||
      created.direction !== expectedDirection ||
      created.referenceId !== (input.referenceId || null) ||
      created.description !== input.description ||
      storedMetadata.adjustmentKind !== input.kind
    ) {
      throw new Error(`Financial adjustment idempotency payload mismatch: ${input.idempotencyKey}`);
    }

    return created;
  }
}

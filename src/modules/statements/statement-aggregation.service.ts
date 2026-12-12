/**
 * SOUQNAA Marketplace — Statement Aggregation Service
 * Reporting & document layer that consumes authoritative data from:
 * - Orders & SellerOrders
 * - Tax Engine (OrderTaxSnapshot, RefundTaxRecord)
 * - Commission Engine (Commission, SellerOrder.commissionAmount)
 * - Settlement Engine (Settlement, SettlementItem)
 * - Ledger & Wallet (SellerTransaction, Withdrawal, WalletDeposit)
 * NEVER recalculates historical tax rates, commission percentages, or order prices.
 */

import { prisma } from '../../database/prisma';
import { Prisma } from '@prisma/client';
import { TaxMath } from '../tax/tax.math';
import {
  StatementLineItemDto,
  StatementLineType,
  SellerStatementSummary,
  SettlementStatementSummary,
  CommissionStatementSummary,
  TaxStatementSummary,
} from './statement.types';
import { SettlementEngine } from '../settlement/settlement.service';
import { config } from '../../config';
import { AppError } from '../../middleware/error.middleware';

export class StatementAggregationService {
  /**
   * Aggregates authoritative financial activity for a seller in a given period.
   * Produces SELLER_STATEMENT summary and lines.
   */
  public static async aggregateSellerStatement(params: {
    sellerId: string;
    periodStart: Date;
    periodEnd: Date;
  }): Promise<{
    summary: SellerStatementSummary;
    lineItems: StatementLineItemDto[];
    sourceReferences: any;
  }> {
    const currency = config.marketplace.currency || 'YER';

    // 1. Calculate Opening Balance prior to periodStart from SellerTransaction
    const priorTransactions = await prisma.sellerTransaction.findMany({
      where: {
        sellerBalance: { sellerId: params.sellerId },
        createdAt: { lt: params.periodStart },
      },
    });

    let openingBalanceDec = new Prisma.Decimal(0);
    for (const tx of priorTransactions) {
      const absAmount = TaxMath.toDecimal(tx.amount).abs();
      if (tx.type === 'CREDIT') {
        openingBalanceDec = TaxMath.addExact(openingBalanceDec, absAmount);
      } else if (tx.type === 'DEBIT' || tx.type === 'WITHDRAWAL' || tx.type === 'REFUND' || tx.type === 'COMMISSION') {
        openingBalanceDec = TaxMath.subtractExact(openingBalanceDec, absAmount);
      }
    }
    const openingBalance = TaxMath.toNumber(openingBalanceDec);

    // 2. Query Orders within the period
    const sellerOrders = await prisma.sellerOrder.findMany({
      where: {
        sellerId: params.sellerId,
        createdAt: { gte: params.periodStart, lte: params.periodEnd },
      },
      include: {
        order: { select: { id: true, orderNumber: true, createdAt: true, status: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    // 3. Query Refunds within the period
    const refunds = await prisma.refundRequest.findMany({
      where: {
        sellerId: params.sellerId,
        status: { in: ['REFUND_COMPLETED', 'REFUNDED'] },
        OR: [
          { resolvedAt: { gte: params.periodStart, lte: params.periodEnd } },
          { resolvedAt: null, createdAt: { gte: params.periodStart, lte: params.periodEnd } },
        ],
      },
      include: {
        order: { select: { id: true, orderNumber: true } },
        snapshot: true,
      },
      orderBy: { resolvedAt: 'asc' },
    });

    // 4. Query Withdrawals within the period
    const withdrawals = await prisma.withdrawal.findMany({
      where: {
        sellerId: params.sellerId,
        status: 'COMPLETED',
        completedAt: { gte: params.periodStart, lte: params.periodEnd },
      },
      orderBy: { completedAt: 'asc' },
    });

    // 5. Query Deposits within the period
    const deposits = await prisma.walletDeposit.findMany({
      where: {
        userId: (await prisma.seller.findUnique({ where: { id: params.sellerId }, select: { userId: true } }))?.userId,
        status: 'APPROVED',
        createdAt: { gte: params.periodStart, lte: params.periodEnd },
      },
      orderBy: { createdAt: 'asc' },
    });

    // Compute Metrics using decimal-safe math
    let grossSalesDec = new Prisma.Decimal(0);
    let productDiscountsDec = new Prisma.Decimal(0);
    let taxDec = new Prisma.Decimal(0);
    let platformCommissionDec = new Prisma.Decimal(0);
    let deliveryAdjustmentsDec = new Prisma.Decimal(0);
    const lineItems: StatementLineItemDto[] = [];
    let lineIndex = 1;

    const orderIds: string[] = [];
    const sellerOrderIds: string[] = [];

    // Convert Orders into statement lines
    for (const so of sellerOrders) {
      const subtotalDec = TaxMath.toDecimal(so.subtotal);
      const discountDec = TaxMath.toDecimal(so.sellerFundedDiscount || 0);
      const orderTaxDec = TaxMath.toDecimal(so.taxAmount);
      const orderCommissionDec = TaxMath.toDecimal(so.commissionAmount);

      grossSalesDec = TaxMath.addExact(grossSalesDec, subtotalDec);
      productDiscountsDec = TaxMath.addExact(productDiscountsDec, discountDec);
      taxDec = TaxMath.addExact(taxDec, orderTaxDec);
      platformCommissionDec = TaxMath.addExact(platformCommissionDec, orderCommissionDec);

      const customerDeliveryFeeDec = TaxMath.toDecimal(so.deliveryFee || 0);
      const platformDeliverySubsidyDec = TaxMath.toDecimal(so.sellerDeliveryReimbursement || 0);
      const totalDeliveryCompensationDec = TaxMath.addExact(customerDeliveryFeeDec, platformDeliverySubsidyDec);
      const sellerContributionDec = TaxMath.toDecimal(so.sellerShippingContribution || 0);
      deliveryAdjustmentsDec = TaxMath.addExact(deliveryAdjustmentsDec, platformDeliverySubsidyDec);

      const netDec = TaxMath.subtractExact(
        TaxMath.addExact(TaxMath.subtractExact(subtotalDec, discountDec), totalDeliveryCompensationDec),
        orderCommissionDec
      );

      orderIds.push(so.orderId);
      sellerOrderIds.push(so.id);

      const ref = so.sellerOrderNumber || so.order.orderNumber;
      lineItems.push({
        lineIndex: lineIndex++,
        transactionDate: so.createdAt,
        reference: ref,
        orderId: so.orderId,
        sellerOrderId: so.id,
        type: StatementLineType.SALE,
        description: `طلب مبيعات ${ref}`,
        grossAmount: TaxMath.toNumber(subtotalDec),
        discountAmount: TaxMath.toNumber(discountDec),
        taxAmount: TaxMath.toNumber(orderTaxDec),
        commissionAmount: TaxMath.toNumber(orderCommissionDec),
        adjustmentAmount: TaxMath.toNumber(platformDeliverySubsidyDec),
        feeAmount: 0,
        netAmount: TaxMath.toNumber(netDec),
        currency,
        status: so.status,
        sourceType: 'SELLER_ORDER',
        sourceId: so.id,
      });

      const shippingPromoDiscountDec = TaxMath.toDecimal(so.shippingPromotionDiscount || 0);

      // If promotion is platform-funded: record delivery reimbursement line item
      if (platformDeliverySubsidyDec.gt(0) && shippingPromoDiscountDec.gt(0)) {
        const subsidyNum = TaxMath.toNumber(platformDeliverySubsidyDec);
        lineItems.push({
          lineIndex: lineIndex++,
          transactionDate: so.createdAt,
          reference: `REIMB-${ref}`,
          orderId: so.orderId,
          sellerOrderId: so.id,
          type: StatementLineType.ADJUSTMENT,
          description: 'عرض الشحن المجاني للطلب الأول — تعويض التوصيل',
          grossAmount: subsidyNum,
          discountAmount: 0,
          taxAmount: 0,
          commissionAmount: 0,
          adjustmentAmount: subsidyNum,
          feeAmount: 0,
          netAmount: subsidyNum,
          currency,
          status: 'COMPLETED',
          sourceType: 'DELIVERY_REIMBURSEMENT',
          sourceId: so.id,
        });
      }

      // If promotion is seller-funded: record seller contribution line item
      if (sellerContributionDec.gt(0)) {
        const contributionNum = TaxMath.toNumber(sellerContributionDec);
        const negContributionNum = TaxMath.toNumber(sellerContributionDec.neg());
        lineItems.push({
          lineIndex: lineIndex++,
          transactionDate: so.createdAt,
          reference: `CONTRIB-${ref}`,
          orderId: so.orderId,
          sellerOrderId: so.id,
          type: StatementLineType.ADJUSTMENT,
          description: 'عرض الشحن المجاني للطلب الأول — مساهمة البائع',
          grossAmount: 0,
          discountAmount: contributionNum,
          taxAmount: 0,
          commissionAmount: 0,
          adjustmentAmount: negContributionNum,
          feeAmount: 0,
          netAmount: negContributionNum,
          currency,
          status: 'COMPLETED',
          sourceType: 'SELLER_CONTRIBUTION',
          sourceId: so.id,
        });
      }
    }

    // Convert Refunds into statement lines
    let totalRefundsDec = new Prisma.Decimal(0);
    let commissionReversalsDec = new Prisma.Decimal(0);
    const refundIds: string[] = [];
    for (const r of refunds) {
      const refundAmtDec = TaxMath.toDecimal(r.approvedAmount ?? r.requestedAmount ?? 0);
      totalRefundsDec = TaxMath.addExact(totalRefundsDec, refundAmtDec);
      refundIds.push(r.id);

      lineItems.push({
        lineIndex: lineIndex++,
        transactionDate: r.resolvedAt || r.updatedAt,
        reference: `REF-${r.id.slice(0, 8).toUpperCase()}`,
        orderId: r.orderId,
        sellerOrderId: r.sellerOrderId || undefined,
        type: StatementLineType.REFUND,
        description: `استرجاع مالي للطلب ${r.order?.orderNumber || ''}`,
        grossAmount: 0,
        discountAmount: 0,
        taxAmount: 0,
        commissionAmount: 0,
        adjustmentAmount: 0,
        feeAmount: 0,
        netAmount: TaxMath.toNumber(refundAmtDec.neg()),
        currency,
        status: 'COMPLETED',
        sourceType: 'REFUND_REQUEST',
        sourceId: r.id,
      });

      let commissionReversal = TaxMath.toDecimal(r.snapshot?.commissionReversal ?? 0);
      if (commissionReversal.isZero() && r.snapshot?.metadata) {
        try {
          const metadata = JSON.parse(r.snapshot.metadata);
          commissionReversal = TaxMath.toDecimal(
            metadata.waterfall?.commissionReversalAmount ?? metadata.commissionReversalAmount ?? 0
          );
        } catch (_) {}
      }
      if (commissionReversal.isNegative()) commissionReversal = commissionReversal.negated();
      if (commissionReversal.gt(0)) {
        commissionReversalsDec = TaxMath.addExact(commissionReversalsDec, commissionReversal);
        const adjustment = TaxMath.toNumber(commissionReversal);
        lineItems.push({
          lineIndex: lineIndex++,
          transactionDate: r.resolvedAt || r.updatedAt,
          reference: `COMM-REV-${r.refundNumber}`,
          orderId: r.orderId,
          sellerOrderId: r.sellerOrderId || undefined,
          type: StatementLineType.ADJUSTMENT,
          description: `عكس عمولة بسبب استرداد ${r.refundNumber}`,
          grossAmount: 0,
          discountAmount: 0,
          taxAmount: 0,
          commissionAmount: 0,
          adjustmentAmount: adjustment,
          feeAmount: 0,
          netAmount: adjustment,
          currency,
          status: 'COMPLETED',
          sourceType: 'REFUND_COMMISSION_REVERSAL',
          sourceId: r.id,
          metadata: { commissionReversalExact: commissionReversal.toFixed(2) },
        });
      }
    }

    platformCommissionDec = TaxMath.subtractExact(platformCommissionDec, commissionReversalsDec);

    // Convert Withdrawals into statement lines
    let totalWithdrawalsDec = new Prisma.Decimal(0);
    for (const w of withdrawals) {
      const wAmountDec = TaxMath.toDecimal(w.amount);
      totalWithdrawalsDec = TaxMath.addExact(totalWithdrawalsDec, wAmountDec);

      lineItems.push({
        lineIndex: lineIndex++,
        transactionDate: w.completedAt || w.createdAt,
        reference: w.externalRef || `WTH-${w.id.slice(0, 8).toUpperCase()}`,
        type: StatementLineType.WITHDRAWAL,
        description: `سحب أرباح إلى محفظة ${w.walletProvider || 'بنكية'}`,
        grossAmount: 0,
        discountAmount: 0,
        taxAmount: 0,
        commissionAmount: 0,
        adjustmentAmount: 0,
        feeAmount: 0,
        netAmount: TaxMath.toNumber(wAmountDec.neg()),
        currency,
        status: 'COMPLETED',
        sourceType: 'WITHDRAWAL',
        sourceId: w.id,
      });
    }

    // Convert Deposits into statement lines
    let totalDepositsDec = new Prisma.Decimal(0);
    for (const d of deposits) {
      const dAmountDec = TaxMath.toDecimal(d.amount);
      totalDepositsDec = TaxMath.addExact(totalDepositsDec, dAmountDec);
      const dAmountNum = TaxMath.toNumber(dAmountDec);

      lineItems.push({
        lineIndex: lineIndex++,
        transactionDate: d.createdAt,
        reference: d.transferReference || `DEP-${d.id.slice(0, 8).toUpperCase()}`,
        type: StatementLineType.ADJUSTMENT,
        description: `إيداع رصيد بالمحفظة (${d.walletProvider})`,
        grossAmount: dAmountNum,
        discountAmount: 0,
        taxAmount: 0,
        commissionAmount: 0,
        adjustmentAmount: 0,
        feeAmount: 0,
        netAmount: dAmountNum,
        currency,
        status: 'COMPLETED',
        sourceType: 'WALLET_DEPOSIT',
        sourceId: d.id,
      });
    }

    const netActivityDec = TaxMath.addExact(
      TaxMath.subtractExact(
        TaxMath.subtractExact(
          TaxMath.subtractExact(
            TaxMath.addExact(
              TaxMath.subtractExact(grossSalesDec, productDiscountsDec),
              deliveryAdjustmentsDec
            ),
            totalRefundsDec
          ),
          platformCommissionDec
        ),
        totalWithdrawalsDec
      ),
      totalDepositsDec
    );

    const closingBalanceDec = TaxMath.addExact(openingBalanceDec, netActivityDec);

    const summary: SellerStatementSummary = {
      openingBalance,
      grossSales: TaxMath.toNumber(grossSalesDec),
      productDiscounts: TaxMath.toNumber(productDiscountsDec),
      refunds: TaxMath.toNumber(totalRefundsDec),
      tax: TaxMath.toNumber(taxDec),
      platformCommission: TaxMath.toNumber(platformCommissionDec),
      paymentFees: 0,
      deliveryAdjustments: TaxMath.toNumber(deliveryAdjustmentsDec),
      otherAuthorizedAdjustments: 0,
      withdrawals: TaxMath.toNumber(totalWithdrawalsDec),
      deposits: TaxMath.toNumber(totalDepositsDec),
      netActivity: TaxMath.toNumber(netActivityDec),
      closingBalance: TaxMath.toNumber(closingBalanceDec),
      totalOrdersCount: sellerOrders.length,
      totalRefundsCount: refunds.length,
    };

    return {
      summary,
      lineItems,
      sourceReferences: {
        orderIds,
        sellerOrderIds,
        transactionIds: [],
        taxSnapshotIds: [],
        refundIds,
        settlementId: null,
      },
    };
  }

  /**
   * Aggregates authoritative SETTLEMENT_STATEMENT data from SettlementEngine.
   */
  public static async aggregateSettlementStatement(settlementId: string): Promise<{
    summary: SettlementStatementSummary;
    lineItems: StatementLineItemDto[];
    sourceReferences: any;
    sellerId: string;
    periodStart: Date;
    periodEnd: Date;
    currency: string;
  }> {
    const settlement = await SettlementEngine.getSettlementById(settlementId);
    const currency = settlement.currency || config.marketplace.currency || 'YER';

    const lineItems: StatementLineItemDto[] = settlement.items.map((it, idx) => ({
      lineIndex: idx + 1,
      transactionDate: it.orderDate,
      reference: it.orderNumber || `ORD-${(it.orderId || '').slice(0, 8)}`,
      orderId: it.orderId || undefined,
      sellerOrderId: it.sellerOrderId || undefined,
      type: StatementLineType.SALE,
      description: `تسوية طلب ${it.orderNumber || ''}`,
      grossAmount: TaxMath.toNumber(it.grossSales),
      discountAmount: TaxMath.toNumber(it.discount),
      taxAmount: TaxMath.toNumber(it.tax),
      commissionAmount: TaxMath.toNumber(it.commission),
      adjustmentAmount: 0,
      feeAmount: TaxMath.toNumber(it.otherFees),
      netAmount: TaxMath.toNumber(it.netSellerAmount),
      currency,
      status: settlement.status,
      sourceType: 'SETTLEMENT_ITEM',
      sourceId: it.id,
    }));

    const summary: SettlementStatementSummary = {
      settlementNumber: settlement.settlementNumber,
      settlementId: settlement.id,
      settlementDate: settlement.settlementDate,
      grossSales: TaxMath.toNumber(settlement.grossSales),
      productDiscounts: TaxMath.toNumber(settlement.discounts),
      refunds: TaxMath.toNumber(settlement.refunds),
      platformCommission: TaxMath.toNumber(settlement.commissionAmount),
      paymentFees: TaxMath.toNumber(settlement.feeAmount),
      authorizedAdjustments: TaxMath.toNumber(settlement.authorizedAdjustments),
      taxAdjustments: TaxMath.toNumber(settlement.taxAdjustments),
      netSettlement: TaxMath.toNumber(settlement.netSettlementAmount),
      settlementStatus: settlement.status,
      paymentReference: settlement.paymentReference,
      totalOrdersCount: settlement.items.length,
    };

    return {
      summary,
      lineItems,
      sourceReferences: {
        orderIds: settlement.items.map((i) => i.orderId).filter(Boolean) as string[],
        sellerOrderIds: settlement.items.map((i) => i.sellerOrderId).filter(Boolean) as string[],
        transactionIds: [],
        taxSnapshotIds: [],
        refundIds: [],
        settlementId: settlement.id,
      },
      sellerId: settlement.sellerId,
      periodStart: settlement.periodStart,
      periodEnd: settlement.periodEnd,
      currency,
    };
  }

  /**
   * Aggregates authoritative COMMISSION_STATEMENT data from CommissionEngine and SellerOrders.
   */
  public static async aggregateCommissionStatement(params: {
    sellerId: string;
    periodStart: Date;
    periodEnd: Date;
  }): Promise<{
    summary: CommissionStatementSummary;
    lineItems: StatementLineItemDto[];
    sourceReferences: any;
  }> {
    const currency = config.marketplace.currency || 'YER';

    const sellerOrders = await prisma.sellerOrder.findMany({
      where: {
        sellerId: params.sellerId,
        createdAt: { gte: params.periodStart, lte: params.periodEnd },
      },
      include: {
        order: { select: { id: true, orderNumber: true, createdAt: true } },
        items: {
          include: {
            product: { select: { nameAr: true, commissionRate: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const completedRefunds = await prisma.refundRequest.findMany({
      where: {
        sellerId: params.sellerId,
        status: { in: ['REFUND_COMPLETED', 'REFUNDED'] },
        OR: [
          { resolvedAt: { gte: params.periodStart, lte: params.periodEnd } },
          { resolvedAt: null, createdAt: { gte: params.periodStart, lte: params.periodEnd } },
        ],
      },
      include: {
        order: { select: { id: true, orderNumber: true } },
        snapshot: true,
      },
      orderBy: { resolvedAt: 'asc' },
    });

    let grossSalesDec = new Prisma.Decimal(0);
    let eligibleSalesDec = new Prisma.Decimal(0);
    let totalCommissionBaseDec = new Prisma.Decimal(0);
    let totalCommissionAmountDec = new Prisma.Decimal(0);
    let commissionAdjustmentsDec = new Prisma.Decimal(0);
    const lineItems: StatementLineItemDto[] = [];
    let lineIndex = 1;

    for (const so of sellerOrders) {
      const subtotalDec = TaxMath.toDecimal(so.subtotal);
      const discountDec = TaxMath.toDecimal(so.sellerFundedDiscount || 0);
      const baseDec = TaxMath.nonNegativeExact(TaxMath.subtractExact(subtotalDec, discountDec));
      const commissionDec = TaxMath.toDecimal(so.commissionAmount);

      grossSalesDec = TaxMath.addExact(grossSalesDec, subtotalDec);
      eligibleSalesDec = TaxMath.addExact(eligibleSalesDec, baseDec);
      totalCommissionBaseDec = TaxMath.addExact(totalCommissionBaseDec, baseDec);
      totalCommissionAmountDec = TaxMath.addExact(totalCommissionAmountDec, commissionDec);

      const effectiveRate = baseDec.gt(0) ? TaxMath.divide(commissionDec, baseDec) : 0;
      const baseNum = TaxMath.toNumber(baseDec);
      const commissionNum = TaxMath.toNumber(commissionDec);

      lineItems.push({
        lineIndex: lineIndex++,
        transactionDate: so.createdAt,
        reference: so.sellerOrderNumber || so.order.orderNumber,
        orderId: so.orderId,
        sellerOrderId: so.id,
        type: StatementLineType.COMMISSION,
        description: `عمولة منصة سوقناا عن الطلب ${so.sellerOrderNumber || so.order.orderNumber}`,
        grossAmount: TaxMath.toNumber(subtotalDec),
        discountAmount: TaxMath.toNumber(discountDec),
        taxAmount: 0,
        commissionAmount: commissionNum,
        adjustmentAmount: 0,
        feeAmount: 0,
        netAmount: commissionNum,
        currency,
        status: so.status,
        sourceType: 'SELLER_ORDER',
        sourceId: so.id,
        metadata: {
          commissionBase: baseNum,
          commissionRate: effectiveRate,
        },
      });
    }

    const refundIds: string[] = [];
    for (const refund of completedRefunds) {
      refundIds.push(refund.id);
      let reversal = TaxMath.toDecimal(refund.snapshot?.commissionReversal ?? 0);
      if (reversal.isZero() && refund.snapshot?.metadata) {
        try {
          const metadata = JSON.parse(refund.snapshot.metadata);
          reversal = TaxMath.toDecimal(
            metadata.waterfall?.commissionReversalAmount ?? metadata.commissionReversalAmount ?? 0
          );
        } catch (_) {}
      }
      if (reversal.isNegative()) reversal = reversal.negated();
      if (reversal.isZero()) continue;
      commissionAdjustmentsDec = TaxMath.addExact(commissionAdjustmentsDec, reversal);
      const signedAdjustment = TaxMath.toNumber(reversal.negated());
      lineItems.push({
        lineIndex: lineIndex++,
        transactionDate: refund.resolvedAt || refund.updatedAt,
        reference: refund.order?.orderNumber || refund.refundNumber,
        orderId: refund.orderId,
        sellerOrderId: refund.sellerOrderId || undefined,
        type: StatementLineType.ADJUSTMENT,
        description: `عكس عمولة عن استرداد ${refund.refundNumber}`,
        grossAmount: 0,
        discountAmount: 0,
        taxAmount: 0,
        commissionAmount: 0,
        adjustmentAmount: signedAdjustment,
        feeAmount: 0,
        netAmount: signedAdjustment,
        currency,
        status: 'COMPLETED',
        sourceType: 'REFUND_COMMISSION_REVERSAL',
        sourceId: refund.id,
        metadata: { commissionReversalExact: reversal.toFixed(2) },
      });
    }

    const effectiveCommissionRate = totalCommissionBaseDec.gt(0)
      ? TaxMath.divide(totalCommissionAmountDec, totalCommissionBaseDec)
      : (config.marketplace.defaultCommissionRate || 0.10);

    const totalCommissionNum = TaxMath.toNumber(totalCommissionAmountDec);
    const summary: CommissionStatementSummary = {
      grossSales: TaxMath.toNumber(grossSalesDec),
      eligibleSales: TaxMath.toNumber(eligibleSalesDec),
      commissionBase: TaxMath.toNumber(totalCommissionBaseDec),
      effectiveCommissionRate,
      commissionAmount: totalCommissionNum,
      commissionAdjustments: TaxMath.toNumber(commissionAdjustmentsDec),
      taxOnCommission: 0,
      totalCommission: TaxMath.toNumber(TaxMath.subtractExact(totalCommissionAmountDec, commissionAdjustmentsDec)),
      totalOrdersCount: sellerOrders.length,
    };

    return {
      summary,
      lineItems,
      sourceReferences: {
        orderIds: sellerOrders.map((so) => so.orderId),
        sellerOrderIds: sellerOrders.map((so) => so.id),
        transactionIds: [],
        taxSnapshotIds: [],
        refundIds,
        settlementId: null,
      },
    };
  }

  /**
   * Aggregates authoritative TAX_STATEMENT data from Tax Engine snapshots.
   */
  public static async aggregateTaxStatement(params: {
    sellerId: string;
    periodStart: Date;
    periodEnd: Date;
  }): Promise<{
    summary: TaxStatementSummary;
    lineItems: StatementLineItemDto[];
    sourceReferences: any;
  }> {
    const currency = config.marketplace.currency || 'YER';

    // 1. Query OrderTaxSnapshots for this seller in the period
    const taxSnapshots = await prisma.orderTaxSnapshot.findMany({
      where: {
        sellerId: params.sellerId,
        calculatedAt: { gte: params.periodStart, lte: params.periodEnd },
      },
      include: {
        order: { select: { id: true, orderNumber: true } },
        taxRule: { select: { name: true, code: true } },
      },
      orderBy: { calculatedAt: 'asc' },
    });

    // 2. Query RefundTaxRecords for this seller in the period
    const refundTaxRecords = await prisma.refundTaxRecord.findMany({
      where: {
        refundRequest: { sellerId: params.sellerId },
        createdAt: { gte: params.periodStart, lte: params.periodEnd },
      },
      include: {
        order: { select: { id: true, orderNumber: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    let grossTaxableSalesDec = new Prisma.Decimal(0);
    const taxExemptSales = 0;
    let zeroRatedSalesDec = new Prisma.Decimal(0);
    let taxableAmountDec = new Prisma.Decimal(0);
    let taxCollectedDec = new Prisma.Decimal(0);

    const lineItems: StatementLineItemDto[] = [];
    let lineIndex = 1;
    const taxSnapshotIds: string[] = [];

    for (const snap of taxSnapshots) {
      taxSnapshotIds.push(snap.id);
      const snapTaxRateDec = TaxMath.toDecimal(snap.taxRate);
      const snapTaxableDec = TaxMath.toDecimal(snap.taxableAmount);
      const snapTaxAmountDec = TaxMath.toDecimal(snap.taxAmount);

      if (snapTaxRateDec.eq(0)) {
        zeroRatedSalesDec = TaxMath.addExact(zeroRatedSalesDec, snapTaxableDec);
      } else {
        grossTaxableSalesDec = TaxMath.addExact(grossTaxableSalesDec, snapTaxableDec);
        taxableAmountDec = TaxMath.addExact(taxableAmountDec, snapTaxableDec);
        taxCollectedDec = TaxMath.addExact(taxCollectedDec, snapTaxAmountDec);
      }

      const snapTaxAmountNum = TaxMath.toNumber(snapTaxAmountDec);
      lineItems.push({
        lineIndex: lineIndex++,
        transactionDate: snap.calculatedAt,
        reference: snap.order?.orderNumber || `TAX-${snap.id.slice(0, 8)}`,
        orderId: snap.orderId,
        sellerOrderId: snap.sellerOrderId || undefined,
        type: StatementLineType.TAX,
        description: `بند ضريبي (${snap.taxName})`,
        grossAmount: TaxMath.toNumber(snapTaxableDec),
        discountAmount: TaxMath.toNumber(snap.discountAmount),
        taxAmount: snapTaxAmountNum,
        commissionAmount: 0,
        adjustmentAmount: 0,
        feeAmount: 0,
        netAmount: snapTaxAmountNum,
        currency: snap.currency || currency,
        status: 'COMPLETED',
        sourceType: 'ORDER_TAX_SNAPSHOT',
        sourceId: snap.id,
        metadata: {
          taxRuleId: snap.taxRuleId,
          taxRuleVersion: snap.taxRuleVersion,
          taxRate: TaxMath.toNumber(snapTaxRateDec, 8),
          taxJurisdiction: config.marketplace.taxJurisdiction || 'YEMEN_GENERAL',
        },
      });
    }

    let taxRefundedDec = new Prisma.Decimal(0);
    for (const ref of refundTaxRecords) {
      const refundedTaxDec = TaxMath.toDecimal(ref.refundedTax);
      taxRefundedDec = TaxMath.addExact(taxRefundedDec, refundedTaxDec);
      const negRefundedTaxNum = TaxMath.toNumber(refundedTaxDec.neg());

      lineItems.push({
        lineIndex: lineIndex++,
        transactionDate: ref.createdAt,
        reference: `REF-TAX-${ref.id.slice(0, 8)}`,
        orderId: ref.orderId,
        sellerOrderId: ref.sellerOrderId || undefined,
        type: StatementLineType.REFUND,
        description: `استرجاع ضريبة للطلب ${ref.order?.orderNumber || ''}`,
        grossAmount: 0,
        discountAmount: 0,
        taxAmount: negRefundedTaxNum,
        commissionAmount: 0,
        adjustmentAmount: 0,
        feeAmount: 0,
        netAmount: negRefundedTaxNum,
        currency,
        status: 'COMPLETED',
        sourceType: 'REFUND_TAX_RECORD',
        sourceId: ref.id,
      });
    }

    const netTaxDec = TaxMath.subtractExact(taxCollectedDec, taxRefundedDec);

    const summary: TaxStatementSummary = {
      grossTaxableSales: TaxMath.toNumber(grossTaxableSalesDec),
      taxExemptSales,
      zeroRatedSales: TaxMath.toNumber(zeroRatedSalesDec),
      taxableAmount: TaxMath.toNumber(taxableAmountDec),
      taxCollected: TaxMath.toNumber(taxCollectedDec),
      taxRefunded: TaxMath.toNumber(taxRefundedDec),
      netTax: TaxMath.toNumber(netTaxDec),
      totalTransactionsCount: taxSnapshots.length + refundTaxRecords.length,
    };

    return {
      summary,
      lineItems,
      sourceReferences: {
        orderIds: taxSnapshots.map((t) => t.orderId),
        sellerOrderIds: taxSnapshots.map((t) => t.sellerOrderId).filter(Boolean) as string[],
        transactionIds: [],
        taxSnapshotIds,
        refundIds: refundTaxRecords.map((r) => r.refundId),
        settlementId: null,
      },
    };
  }
}

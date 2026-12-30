/**
 * SOUQNAA Marketplace — Authoritative Seller Financial Risk, Reserve & Debt Recovery Engine
 * Production-grade engine for Seller COD eligibility, Platform Commission Collection,
 * Risk-Based Reserve Holding, Outstanding Debt Recovery, Configurable Exposure Limits,
 * Automatic Restrictions (New Orders & Withdrawals), and Multi-Vendor Reconciliation.
 * Version: 2.1.0
 */

import { prisma } from '../../database/prisma';
import { Prisma } from '@prisma/client';
import { AppError } from '../../middleware/error.middleware';
import { SocketService } from '../../services/websocket/socket.service';
import { notificationEventBus } from '../notifications/services/event-bus';
import { NotificationEventFactory } from '../notifications/events/domain-events';
import { remoteConfigService } from '../remote-config/remote-config.service';
import { SellerCodSettlementService } from './seller-cod-settlement.service';
import { CustomerCodEligibilityService, CodEligibilityResult } from '../payments/customer-cod-eligibility.service';
import { TaxMath } from '../tax/tax.math';
import {
  RESERVE_POLICY_VERSION,
  RESERVE_HOLDING_HOURS,
  RESERVE_HOLDING_DAYS,
} from './seller-reserve-policy';

export interface FinancialRiskThresholds {
  warningThreshold: number;        // e.g. 5,000 YER
  criticalThreshold: number;       // e.g. 8,000 YER
  blockThreshold: number;          // e.g. 10,000 YER
  unblockThreshold: number;        // e.g. 4,000 YER
  blockingEnabled: boolean;
  warningEnabled: boolean;
  autoUnblockEnabled: boolean;
  partialDepositEnabled: boolean;
  baseReservePercentage: number;   // e.g. 0.10 (10% baseline, preserved from config)
  reserveHoldingDays: number;      // Always 3 days (72 hours) under policy v2.0.0
  reserveHoldingHours: number;     // Always 72 hours under policy v2.0.0
  maxReservePercentage: number;    // e.g. 0.30 (30% cap)
  maxExposureLimit: number;        // e.g. 50,000 YER
  autoPauseNewOrders: boolean;     // e.g. true
  withdrawalRestrictionEnabled: boolean; // e.g. true
  automaticDebtRecoveryEnabled: boolean; // e.g. true
}

export interface FinancialRiskWarning {
  category: 'COMMISSION' | 'COD' | 'REFUND' | 'WALLET' | 'ACCOUNT_RESTRICTION';
  titleAr: string;
  titleEn: string;
  messageAr: string;
  messageEn: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL' | 'RESTRICTED';
  amount: number;
  currency: string;
  threshold: number;
  utilizationPercentage: number;
  triggeringRecords: Array<{
    type: string;
    reference: string;
    amount: number;
    status: string;
    date: Date;
  }>;
  reasonCode: string;
  requiredActionAr: string;
  requiredActionEn: string;
  isActive: boolean;
}

export interface CommissionSummary {
  totalEarned: number;
  alreadyPaid: number;
  outstanding: number;
  overdue: number;
}

export interface CodSummary {
  collectedBySeller: number;
  payableToPlatform: number;
  walletDeducted: number;
  verifiedPaid: number;
  outstanding: number;
}

export interface RefundLiabilitySummary {
  pendingRequestsCount: number;
  pendingRequestsAmount: number;
  approvedCount: number;
  approvedAmount: number;
  paidAmount: number;
  outstandingLiability: number;
  reservedAmount: number;
  unsecuredExposure: number;
}

export interface SellerFinancialStanding {
  sellerId: string;
  storeName?: string;
  storeLogo?: string | null;
  ownerName?: string;
  phone?: string;
  email?: string | null;
  commissionRate?: number;
  totalSales?: number;
  totalCommission?: number;
  totalPayout?: number;
  ordersCount?: number;
  availableBalance: number;
  withdrawableBalance: number;
  withdrawableBalanceExact: string;
  pendingBalance: number;
  withdrawnBalance: number;
  outstandingCommission: number;
  outstandingCod: number;
  outstandingRefundLiabilities: number;
  totalOutstandingLiabilities: number;
  netFinancialPosition: number;
  commissionSummary: CommissionSummary;
  codSummary: CodSummary;
  refundSummary: RefundLiabilitySummary;
  financialWarnings: FinancialRiskWarning[];
  primaryRestrictionCategory: 'COMMISSION' | 'COD' | 'REFUND' | 'WALLET' | 'COMPLIANCE' | 'NONE';
  primaryRestrictionReason: string | null;
  totalReservedBalance: number;
  unsecuredExposure: number;
  currency: string;
  isFinanciallyRestricted: boolean;
  financialRestrictionLevel: 'NORMAL' | 'WARNING' | 'CRITICAL' | 'RESTRICTED';
  financialRestrictionReason: string | null;
  financialRestrictedAt: Date | null;
  cashOnDeliveryEnabled: boolean;
  newOrdersPaused: boolean;
  withdrawalsRestricted: boolean;
  riskTier: 'LOW' | 'NORMAL' | 'ELEVATED' | 'HIGH' | 'CRITICAL' | 'UNDER_REVIEW';
  riskScore: number;
  reservePercentage: number;
  reserveHoldingDays: number;
  reserveHoldingHours: number;
  reservePolicyVersion: string;
  thresholds: FinancialRiskThresholds;
  amountNeededToUnblock: number;
  openOutstandingsCount: number;
  activeRestrictions?: Array<{
    id: string;
    restrictionType: string;
    reasonCode: string;
    status: string;
    triggeredAt: Date;
    metadata?: any;
  }>;
  reserveAllocations?: Array<{
    id: string;
    amount: number;
    currency: string;
    reservePercentage: number;
    riskTier: string;
    holdingDays: number;
    holdingHours: number;
    releaseEligibleAt: Date;
    releasedAt?: Date | null;
    appliedToDebtAt?: Date | null;
    originatingSellerOrderId?: string | null;
    status: string;
    reason?: string | null;
    createdAt?: Date;
  }>;
  debtRecoveryAllocations?: Array<{
    id: string;
    amount: number;
    currency: string;
    recoveredFrom: string;
    createdAt: Date;
    notes?: string | null;
  }>;
  openOutstandings: Array<{
    id: string;
    sourceType: string;
    sourceReference: string | null;
    amount: number;
    paidAmount: number;
    remainingAmount: number;
    currency: string;
    status: string;
    warningLevel: string;
    createdAt: Date;
  }>;
  allOutstandings?: Array<{
    id: string;
    sourceType: string;
    sourceReference: string | null;
    amount: number;
    paidAmount: number;
    remainingAmount: number;
    currency: string;
    status: string;
    warningLevel: string;
    createdAt: Date;
  }>;
  recentOrders?: Array<{
    id: string;
    orderNumber: string;
    subtotal: number;
    commissionAmount: number;
    sellerPayout: number;
    paymentMethod: string;
    status: string;
    createdAt: Date;
  }>;
  totalCodObligations?: number;
  totalCodWalletDeductions?: number;
  totalCodVerifiedPayments?: number;
  totalCodOutstanding?: number;
  codObligations?: Array<{
    id: string;
    obligationNumber: string;
    orderNumber: string;
    obligationAmount: number;
    walletDeduction: number;
    remainingObligation: number;
    verifiedPaymentAmount: number;
    outstandingAmount: number;
    currency: string;
    status: string;
    paymentMethod?: string | null;
    paymentReference?: string | null;
    proofImageUrl?: string | null;
    adminNote?: string | null;
    rejectionReason?: string | null;
    createdAt: Date;
    settledAt?: Date | null;
  }>;
}

export class SellerFinancialRiskService {
  private static readonly DEFAULT_THRESHOLDS: FinancialRiskThresholds = {
    warningThreshold: 5000,
    criticalThreshold: 8000,
    blockThreshold: 10000,
    unblockThreshold: 4000,
    blockingEnabled: true,
    warningEnabled: true,
    autoUnblockEnabled: true,
    partialDepositEnabled: true,
    baseReservePercentage: 0.10,     // 10% baseline (overridable via SystemSetting / seller risk profile)
    reserveHoldingDays: RESERVE_HOLDING_DAYS,   // 3 days (exactly 72 hours)
    reserveHoldingHours: RESERVE_HOLDING_HOURS, // 72 hours
    maxReservePercentage: 0.30,      // 30% cap
    maxExposureLimit: 50000,         // 50,000 YER cap
    autoPauseNewOrders: true,
    withdrawalRestrictionEnabled: true,
    automaticDebtRecoveryEnabled: true,
  };

  private static thresholdsCache: { data: FinancialRiskThresholds; expiresAt: number } | null = null;
  private static readonly THRESHOLDS_CACHE_TTL_MS = 30_000;

  private static parseFinitePositive(raw: string | undefined, fallback: number): number {
    if (raw === undefined || raw === null || raw.trim() === '') return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  }

  /**
   * Invalidates cached risk thresholds (call after admin updates risk settings).
   */
  public static invalidateThresholdsCache(): void {
    this.thresholdsCache = null;
  }

  /**
   * Retrieves authoritative marketplace risk thresholds from Remote Config / DB
   * with a 30-second cache and single batched query (eliminates 8 per-check queries).
   */
  public static async getRiskThresholds(): Promise<FinancialRiskThresholds> {
    if (this.thresholdsCache && Date.now() < this.thresholdsCache.expiresAt) {
      return this.thresholdsCache.data;
    }

    try {
      const settingKeys = [
        'seller_outstanding_warning_threshold',
        'seller_outstanding_critical_threshold',
        'seller_outstanding_block_threshold',
        'seller_outstanding_unblock_threshold',
        'seller_base_reserve_percentage',
        'seller_reserve_holding_days',
        'seller_max_reserve_percentage',
        'seller_max_exposure_limit',
      ];
      const rows = await prisma.systemSetting.findMany({
        where: { key: { in: settingKeys } },
        select: { key: true, value: true },
      });
      const settingMap = new Map(rows.map((r) => [r.key, r.value]));

      const isBlockingActive = await remoteConfigService.isFeatureActive('seller_outstanding_blocking_enabled');
      const isWarningActive = await remoteConfigService.isFeatureActive('seller_outstanding_warning_enabled');
      const isAutoUnblockActive = await remoteConfigService.isFeatureActive('seller_deposit_auto_unblock_enabled');
      const isPartialActive = await remoteConfigService.isFeatureActive('seller_partial_deposit_enabled');
      const isAutoPauseOrders = await remoteConfigService.isFeatureActive('seller_auto_pause_new_orders');
      const isWithdrawalRestriction = await remoteConfigService.isFeatureActive('seller_withdrawal_restriction_enabled');
      const isAutoDebtRecovery = await remoteConfigService.isFeatureActive('seller_automatic_debt_recovery_enabled');

      const resolved: FinancialRiskThresholds = {
        warningThreshold: this.parseFinitePositive(settingMap.get('seller_outstanding_warning_threshold'), this.DEFAULT_THRESHOLDS.warningThreshold),
        criticalThreshold: this.parseFinitePositive(settingMap.get('seller_outstanding_critical_threshold'), this.DEFAULT_THRESHOLDS.criticalThreshold),
        blockThreshold: this.parseFinitePositive(settingMap.get('seller_outstanding_block_threshold'), this.DEFAULT_THRESHOLDS.blockThreshold),
        unblockThreshold: this.parseFinitePositive(settingMap.get('seller_outstanding_unblock_threshold'), this.DEFAULT_THRESHOLDS.unblockThreshold),
        blockingEnabled: isBlockingActive,
        warningEnabled: isWarningActive,
        autoUnblockEnabled: isAutoUnblockActive,
        partialDepositEnabled: isPartialActive,
        baseReservePercentage: this.parseFinitePositive(settingMap.get('seller_base_reserve_percentage'), this.DEFAULT_THRESHOLDS.baseReservePercentage),
        // Unified reserve policy v2.0.0: holding period is strictly 72 hours (3 days) from delivery
        reserveHoldingDays: RESERVE_HOLDING_DAYS,
        reserveHoldingHours: RESERVE_HOLDING_HOURS,
        maxReservePercentage: this.parseFinitePositive(settingMap.get('seller_max_reserve_percentage'), this.DEFAULT_THRESHOLDS.maxReservePercentage),
        maxExposureLimit: this.parseFinitePositive(settingMap.get('seller_max_exposure_limit'), this.DEFAULT_THRESHOLDS.maxExposureLimit),
        autoPauseNewOrders: isAutoPauseOrders,
        withdrawalRestrictionEnabled: isWithdrawalRestriction,
        automaticDebtRecoveryEnabled: isAutoDebtRecovery,
      };
      this.thresholdsCache = { data: resolved, expiresAt: Date.now() + this.THRESHOLDS_CACHE_TTL_MS };
      return resolved;
    } catch (_) {
      return this.DEFAULT_THRESHOLDS;
    }
  }

  /**
   * Deterministic, explainable risk tier calculation based on verified marketplace signals.
   */
  public static scoreRiskFactors(params: {
    accountAgeDays: number;
    completedOrdersCount: number;
    totalSales: number;
    totalRefunded: number;
    openDisputesCount: number;
    confirmedDebt: number;
    thresholds?: FinancialRiskThresholds;
  }): {
    compositeScore: number;
    riskTier: 'LOW' | 'NORMAL' | 'ELEVATED' | 'HIGH' | 'CRITICAL' | 'UNDER_REVIEW';
    reservePercentage: number;
    holdingDays: number;
  } {
    const thresholds = params.thresholds || this.DEFAULT_THRESHOLDS;

    // 1. Account Age Signal
    let ageScore = 0;
    if (params.accountAgeDays < 30) {
      ageScore = 20;
    } else if (params.accountAgeDays < 90) {
      ageScore = 10;
    }

    // 2. Completed Orders & Volume Signal
    let volumeScore = 0;
    if (params.completedOrdersCount < 5) {
      volumeScore = 20;
    } else if (params.completedOrdersCount < 20) {
      volumeScore = 10;
    }

    // 3. Historical Refund Ratio Signal
    const refundRatio = params.totalSales > 0 ? TaxMath.divide(params.totalRefunded, params.totalSales, 6) : 0;
    let refundScore = 0;
    if (refundRatio > 0.15) {
      refundScore = 30;
    } else if (refundRatio > 0.08) {
      refundScore = 15;
    } else if (refundRatio > 0.03) {
      refundScore = 5;
    }

    // 4. Dispute Signal
    const disputeScore = Math.min(25, params.openDisputesCount * 15);

    // 5. Outstanding Debt Signal
    let debtScore = 0;
    if (params.confirmedDebt >= thresholds.blockThreshold) {
      debtScore = 40;
    } else if (params.confirmedDebt >= thresholds.criticalThreshold) {
      debtScore = 25;
    } else if (params.confirmedDebt >= thresholds.warningThreshold) {
      debtScore = 10;
    }

    const compositeScore = Math.min(100, ageScore + volumeScore + refundScore + disputeScore + debtScore);

    let riskTier: 'LOW' | 'NORMAL' | 'ELEVATED' | 'HIGH' | 'CRITICAL' | 'UNDER_REVIEW' = 'NORMAL';
    let reservePercentage = thresholds.baseReservePercentage;

    if (compositeScore >= 85 || params.confirmedDebt >= thresholds.blockThreshold) {
      riskTier = 'CRITICAL';
      reservePercentage = Math.min(thresholds.maxReservePercentage, 0.25);
    } else if (compositeScore >= 65 || params.confirmedDebt >= thresholds.criticalThreshold) {
      riskTier = 'HIGH';
      reservePercentage = Math.min(thresholds.maxReservePercentage, 0.20);
    } else if (compositeScore >= 45 || params.confirmedDebt >= thresholds.warningThreshold) {
      riskTier = 'ELEVATED';
      reservePercentage = Math.min(thresholds.maxReservePercentage, 0.15);
    } else if (compositeScore <= 20 && params.completedOrdersCount >= 25 && params.accountAgeDays >= 60) {
      riskTier = 'LOW';
      reservePercentage = Math.max(0.05, TaxMath.multiply(thresholds.baseReservePercentage, 0.5, 4));
    } else {
      riskTier = 'NORMAL';
      reservePercentage = thresholds.baseReservePercentage;
    }

    return {
      compositeScore,
      riskTier,
      reservePercentage,
      holdingDays: RESERVE_HOLDING_DAYS,
    };
  }

  /**
   * Evaluates debt threshold according to configured risk boundaries.
   */
  public static evaluateDebtThreshold(
    debt: number,
    thresholds: FinancialRiskThresholds = this.DEFAULT_THRESHOLDS
  ): 'NORMAL' | 'WARNING' | 'RESTRICTED' | 'CRITICAL' {
    if (debt >= thresholds.blockThreshold) return 'CRITICAL';
    if (debt >= thresholds.criticalThreshold) return 'RESTRICTED';
    if (debt >= thresholds.warningThreshold) return 'WARNING';
    return 'NORMAL';
  }

  /**
   * Applies hysteresis to prevent status oscillation around threshold boundaries.
   */
  public static evaluateHysteresis(
    currentStatus: 'RESTRICTED' | 'NORMAL' | 'WARNING' | 'CRITICAL',
    debt: number,
    thresholds: FinancialRiskThresholds = this.DEFAULT_THRESHOLDS
  ): 'RESTRICTED' | 'NORMAL' | 'WARNING' | 'CRITICAL' {
    if (currentStatus === 'RESTRICTED') {
      // Must fall strictly below unblockThreshold to leave RESTRICTED state
      if (debt < thresholds.unblockThreshold) {
        return this.evaluateDebtThreshold(debt, thresholds);
      }
      return 'RESTRICTED';
    }
    return this.evaluateDebtThreshold(debt, thresholds);
  }

  /**
   * Synchronous check on account closure invariants (zero debt, zero active disputes, zero in-flight orders).
   */
  public static canCloseAccount(params: {
    confirmedDebt: number;
    activeDisputesCount: number;
    pendingOrdersCount: number;
  }): { allowed: boolean; reasons: string[] } {
    const reasons: string[] = [];
    if (params.confirmedDebt > 0) {
      reasons.push(`لا يمكن إغلاق الحساب لوجود مديونيات أو مستحقات مالية قائمة بمبلغ ${params.confirmedDebt} ر.ي`);
    }
    if (params.activeDisputesCount > 0) {
      reasons.push(`يوجد ${params.activeDisputesCount} نزاع أو استرجاع قيد التحقيق والمراجعة`);
    }
    if (params.pendingOrdersCount > 0) {
      reasons.push(`يوجد ${params.pendingOrdersCount} طلب نشط قيد التنفيذ`);
    }
    return {
      allowed: reasons.length === 0,
      reasons,
    };
  }

  /**
   * Deterministic, explainable risk tier calculation based on verified marketplace signals.
   */
  public static async calculateSellerRiskProfile(sellerId: string, tx?: any): Promise<any> {
    const db = tx || prisma;
    const thresholds = await this.getRiskThresholds();

    const seller = await db.seller.findUnique({
      where: { id: sellerId },
      include: {
        balance: true,
        riskProfile: true,
        outstandings: {
          where: { status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
        },
        reserveAllocations: {
          where: { status: { in: ['RESERVED', 'EXTENDED', 'DISPUTED'] } },
        },
        sellerOrders: {
          select: { id: true, subtotal: true, status: true },
        },
        refundRequests: {
          select: { id: true, requestedAmount: true, status: true },
        },
        disputes: {
          where: { status: { in: ['OPEN', 'UNDER_REVIEW'] } },
        },
      },
    });

    if (!seller) {
      throw new AppError('حساب البائع غير موجود', 404);
    }

    // 1. Account Age Signal
    const daysSinceCreation = Math.max(
      0,
      Math.floor((Date.now() - new Date(seller.createdAt).getTime()) / (1000 * 60 * 60 * 24))
    );
    let ageScore = 0;
    if (daysSinceCreation < 30) {
      ageScore = 20; // New seller
    } else if (daysSinceCreation < 90) {
      ageScore = 10;
    }

    // 2. Completed Orders & Volume Signal
    const completedOrders = seller.sellerOrders.filter((so: any) => so.status === 'DELIVERED');
    let volumeScore = 0;
    if (completedOrders.length < 5) {
      volumeScore = 20;
    } else if (completedOrders.length < 20) {
      volumeScore = 10;
    }

    // 3. Historical Refund Ratio Signal
    const totalSalesDec = completedOrders.reduce(
      (sum: Prisma.Decimal, so: any) => TaxMath.addExact(sum, so.subtotal || 0),
      new Prisma.Decimal(0)
    );
    const completedRefunds = seller.refundRequests.filter(
      (r: any) => r.status === 'REFUND_COMPLETED' || r.status === 'ADMIN_APPROVED'
    );
    const totalRefundedDec = completedRefunds.reduce(
      (sum: Prisma.Decimal, r: any) => TaxMath.addExact(sum, r.requestedAmount || 0),
      new Prisma.Decimal(0)
    );
    const refundRatio = totalSalesDec.gt(0)
      ? TaxMath.toNumber(TaxMath.divideExact(totalRefundedDec, totalSalesDec, 6), 6)
      : 0;
    let refundScore = 0;
    if (refundRatio > 0.15) {
      refundScore = 30;
    } else if (refundRatio > 0.08) {
      refundScore = 15;
    } else if (refundRatio > 0.03) {
      refundScore = 5;
    }

    // 4. Dispute Signal
    const openDisputes = seller.disputes.length;
    const disputeScore = Math.min(25, openDisputes * 15);

    // 5. Outstanding Debt Signal
    const confirmedDebtDec = seller.outstandings.reduce(
      (sum: Prisma.Decimal, o: any) => TaxMath.addExact(sum, o.remainingAmount || 0),
      new Prisma.Decimal(0)
    );
    const confirmedDebt = TaxMath.toNumber(confirmedDebtDec);
    let debtScore = 0;
    if (confirmedDebt >= thresholds.blockThreshold) {
      debtScore = 40;
    } else if (confirmedDebt >= thresholds.criticalThreshold) {
      debtScore = 25;
    } else if (confirmedDebt >= thresholds.warningThreshold) {
      debtScore = 10;
    }

    // Composite Risk Score (0 - 100)
    const compositeScore = Math.min(100, ageScore + volumeScore + refundScore + disputeScore + debtScore);

    // Map to Risk Tier & Effective Reserve Percentage
    let riskTier: 'LOW' | 'NORMAL' | 'ELEVATED' | 'HIGH' | 'CRITICAL' | 'UNDER_REVIEW' = 'NORMAL';
    let reservePercentage = thresholds.baseReservePercentage; // baseline 10%

    if (compositeScore >= 85 || confirmedDebt >= thresholds.blockThreshold) {
      riskTier = 'CRITICAL';
      reservePercentage = Math.min(thresholds.maxReservePercentage, 0.25);
    } else if (compositeScore >= 65 || confirmedDebt >= thresholds.criticalThreshold) {
      riskTier = 'HIGH';
      reservePercentage = Math.min(thresholds.maxReservePercentage, 0.20);
    } else if (compositeScore >= 45 || confirmedDebt >= thresholds.warningThreshold) {
      riskTier = 'ELEVATED';
      reservePercentage = Math.min(thresholds.maxReservePercentage, 0.15);
    } else if (compositeScore <= 20 && completedOrders.length >= 25 && daysSinceCreation >= 60) {
      riskTier = 'LOW';
      reservePercentage = Math.max(0.05, TaxMath.multiply(thresholds.baseReservePercentage, 0.5, 4)); // 5% for low risk
    } else {
      riskTier = 'NORMAL';
      reservePercentage = thresholds.baseReservePercentage; // 10%
    }

    // Sum active reserves
    const totalReservedBalanceDec = seller.reserveAllocations.reduce(
      (sum: Prisma.Decimal, r: any) => TaxMath.addExact(sum, r.amount || 0),
      new Prisma.Decimal(0)
    );
    const totalReservedBalance = TaxMath.toNumber(totalReservedBalanceDec);

    // Sum pending refund exposure
    const pendingRefunds = seller.refundRequests.filter(
      (r: any) => r.status === 'SUBMITTED' || r.status === 'UNDER_SELLER_REVIEW' || r.status === 'ADMIN_REVIEW'
    );
    const pendingExposureDec = pendingRefunds.reduce(
      (sum: Prisma.Decimal, r: any) => TaxMath.addExact(sum, r.requestedAmount || 0),
      new Prisma.Decimal(0)
    );
    const totalUnsecuredExposure = TaxMath.toNumber(
      TaxMath.nonNegativeExact(
        TaxMath.subtractExact(TaxMath.addExact(confirmedDebtDec, pendingExposureDec), totalReservedBalanceDec)
      )
    );

    const shouldPauseOrders =
      (confirmedDebt >= thresholds.blockThreshold || totalUnsecuredExposure >= thresholds.maxExposureLimit) &&
      thresholds.autoPauseNewOrders;

    const shouldRestrictWithdrawals =
      (confirmedDebt >= thresholds.warningThreshold || totalUnsecuredExposure >= thresholds.maxExposureLimit) &&
      thresholds.withdrawalRestrictionEnabled;

    const profile = await db.sellerRiskProfile.upsert({
      where: { sellerId },
      create: {
        sellerId,
        riskTier,
        riskScore: compositeScore,
        reservePercentage,
        reserveHoldingDays: RESERVE_HOLDING_DAYS,
        policyVersion: RESERVE_POLICY_VERSION,
        maxReservePercentage: thresholds.maxReservePercentage,
        maxExposureLimit: thresholds.maxExposureLimit,
        totalReservedBalance,
        totalUnsecuredExposure,
        newOrdersPaused: shouldPauseOrders,
        withdrawalsRestricted: shouldRestrictWithdrawals,
        lastEvaluatedAt: new Date(),
        evaluationNotes: `تقييم تلقائي: نقاط المخاطر ${compositeScore}/100، المديونية القائمة: ${confirmedDebt} ر.ي، الاحتياطي المحجوز: ${totalReservedBalance} ر.ي`,
      },
      update: {
        riskTier,
        riskScore: compositeScore,
        reservePercentage,
        reserveHoldingDays: RESERVE_HOLDING_DAYS,
        policyVersion: RESERVE_POLICY_VERSION,
        maxReservePercentage: thresholds.maxReservePercentage,
        maxExposureLimit: thresholds.maxExposureLimit,
        totalReservedBalance,
        totalUnsecuredExposure,
        newOrdersPaused: shouldPauseOrders,
        withdrawalsRestricted: shouldRestrictWithdrawals,
        lastEvaluatedAt: new Date(),
        evaluationNotes: `تقييم تلقائي: نقاط المخاطر ${compositeScore}/100، المديونية القائمة: ${confirmedDebt} ر.ي، الاحتياطي المحجوز: ${totalReservedBalance} ر.ي`,
      },
    });

    return {
      profile,
      riskTier,
      riskScore: compositeScore,
      reservePercentage,
      totalReservedBalance,
      totalUnsecuredExposure,
      shouldPauseOrders,
      shouldRestrictWithdrawals,
    };
  }

  /**
   * Rechecks every seller in a multi-seller checkout inside the order-write
   * transaction. The wallet row lock serializes this decision with financial
   * workflows that also lock the seller balance before changing liabilities.
   */
  public static async assertCheckoutEligibleForSellers(tx: any, sellerIds: string[]): Promise<void> {
    const thresholds = await this.getRiskThresholds();
    const orderedSellerIds = [...new Set(sellerIds)].sort();

    for (const sellerId of orderedSellerIds) {
      const lockedBalance = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "SellerBalance" WHERE "sellerId" = ${sellerId} FOR UPDATE
      `;
      if (!lockedBalance?.length) {
        throw new AppError(
          'تعذر إتمام الطلب لعدم وجود سجل مالي مكتمل لأحد المتاجر المشاركة.',
          409,
          'SELLER_FINANCIAL_RECORD_MISSING'
        );
      }

      const [seller, risk] = await Promise.all([
        tx.seller.findUnique({
          where: { id: sellerId },
          select: {
            id: true,
            isFinanciallyRestricted: true,
            riskProfile: { select: { newOrdersPaused: true } },
            financialRestrictions: {
              where: { status: 'ACTIVE' },
              select: { restrictionType: true },
            },
          },
        }),
        this.calculateSellerRiskProfile(sellerId, tx),
      ]);

      if (!seller) {
        throw new AppError('أحد المتاجر المشاركة غير متاح حالياً.', 409, 'SELLER_FINANCIAL_RECORD_MISSING');
      }

      const hasActiveOrderRestriction = seller.financialRestrictions.some(
        (restriction: { restrictionType: string }) => restriction.restrictionType === 'NEW_ORDERS_PAUSED'
      );
      const freshlyRestricted = thresholds.blockingEnabled && risk.shouldPauseOrders;
      if (
        seller.isFinanciallyRestricted ||
        seller.riskProfile?.newOrdersPaused ||
        hasActiveOrderRestriction ||
        freshlyRestricted
      ) {
        throw new AppError(
          'أحد المتاجر المشاركة متوقف مالياً عن استقبال طلبات جديدة.',
          400,
          'SELLER_NEW_ORDERS_PAUSED'
        );
      }
    }
  }

  /**
   * Atomic evaluation and application of financial restrictions on a seller.
   */
  public static async evaluateAndApplyRestrictions(
    tx: any,
    sellerId: string
  ): Promise<{
    isRestricted: boolean;
    newOrdersPaused: boolean;
    withdrawalsRestricted: boolean;
    restrictionLevel: string;
    totalRemainingDebt: number;
  }> {
    const thresholds = await this.getRiskThresholds();

    // Check current seller state to track unblocking transitions
    const currentSeller = await tx.seller.findUnique({
      where: { id: sellerId },
      select: { id: true, userId: true, isFinanciallyRestricted: true, financialRestrictionLevel: true },
    });
    const wasRestricted = currentSeller?.isFinanciallyRestricted || false;

    // Fetch active outstandings
    const activeOutstandings = await tx.sellerOutstanding.findMany({
      where: { sellerId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
      select: { remainingAmount: true },
    });
    const totalRemaining = TaxMath.toNumber(
      activeOutstandings.reduce(
        (sum: Prisma.Decimal, o: { remainingAmount: Prisma.Decimal | number }) =>
          TaxMath.addExact(sum, o.remainingAmount || 0),
        new Prisma.Decimal(0)
      )
    );

    // Recalculate risk profile
    const riskData = await this.calculateSellerRiskProfile(sellerId, tx);

    let isRestricted = false;
    let newOrdersPaused = riskData.shouldPauseOrders;
    let withdrawalsRestricted = riskData.shouldRestrictWithdrawals;
    let restrictionLevel: 'NORMAL' | 'WARNING' | 'CRITICAL' | 'RESTRICTED' = 'NORMAL';

    if (
      (totalRemaining >= thresholds.blockThreshold || riskData.totalUnsecuredExposure >= thresholds.maxExposureLimit) &&
      thresholds.blockingEnabled
    ) {
      isRestricted = true;
      newOrdersPaused = true;
      withdrawalsRestricted = true;
      restrictionLevel = 'RESTRICTED';

      await tx.seller.update({
        where: { id: sellerId },
        data: {
          isFinanciallyRestricted: true,
          financialRestrictionLevel: 'RESTRICTED',
          financialRestrictionReason: `تجاوز الحد الأقصى للمديونية (${totalRemaining} / ${thresholds.blockThreshold} ر.ي)`,
          financialRestrictedAt: new Date(),
        },
      });

      // Record structured FinancialRestrictions
      await tx.financialRestriction.upsert({
        where: { id: `RES-ORD-${sellerId}` },
        create: {
          id: `RES-ORD-${sellerId}`,
          sellerId,
          restrictionType: 'NEW_ORDERS_PAUSED',
          reasonCode: 'OUTSTANDING_REFUND_DEBT',
          status: 'ACTIVE',
          metadata: JSON.stringify({ totalRemaining, blockThreshold: thresholds.blockThreshold }),
        },
        update: {
          status: 'ACTIVE',
          releasedAt: null,
          metadata: JSON.stringify({ totalRemaining, blockThreshold: thresholds.blockThreshold }),
        },
      });

      await tx.financialRestriction.upsert({
        where: { id: `RES-WTH-${sellerId}` },
        create: {
          id: `RES-WTH-${sellerId}`,
          sellerId,
          restrictionType: 'WITHDRAWAL_PAUSED',
          reasonCode: 'OUTSTANDING_REFUND_DEBT',
          status: 'ACTIVE',
          metadata: JSON.stringify({ totalRemaining, blockThreshold: thresholds.blockThreshold }),
        },
        update: {
          status: 'ACTIVE',
          releasedAt: null,
          metadata: JSON.stringify({ totalRemaining, blockThreshold: thresholds.blockThreshold }),
        },
      });
    } else if (
      totalRemaining < thresholds.unblockThreshold &&
      thresholds.autoUnblockEnabled &&
      !riskData.shouldPauseOrders &&
      !riskData.shouldRestrictWithdrawals
    ) {
      // Clear only the automatic debt restrictions. Manual/compliance holds must survive repayment.
      await tx.financialRestriction.updateMany({
        where: {
          sellerId,
          status: 'ACTIVE',
          reasonCode: 'OUTSTANDING_REFUND_DEBT',
          id: { in: [`RES-ORD-${sellerId}`, `RES-WTH-${sellerId}`] },
        },
        data: {
          status: 'RELEASED',
          releasedAt: new Date(),
          releaseReason: `سداد المديونية إلى ما دون حد فك التقييد (${totalRemaining} < ${thresholds.unblockThreshold} ر.ي)`,
        },
      });

      const remainingRestrictions = await tx.financialRestriction.findMany({
        where: { sellerId, status: 'ACTIVE' },
        select: { restrictionType: true },
      });
      isRestricted = remainingRestrictions.length > 0;
      newOrdersPaused = riskData.shouldPauseOrders || remainingRestrictions.some((r: any) => r.restrictionType === 'NEW_ORDERS_PAUSED');
      withdrawalsRestricted = riskData.shouldRestrictWithdrawals || remainingRestrictions.some((r: any) => r.restrictionType === 'WITHDRAWAL_PAUSED');
      restrictionLevel = isRestricted ? 'RESTRICTED' : (totalRemaining >= thresholds.warningThreshold ? 'WARNING' : 'NORMAL');

      await tx.seller.update({
        where: { id: sellerId },
        data: {
          isFinanciallyRestricted: isRestricted,
          financialRestrictionLevel: restrictionLevel,
          financialRestrictionReason: isRestricted ? (currentSeller?.financialRestrictionReason || 'تقييد مالي إداري ما زال سارياً') : null,
          financialRestrictedAt: isRestricted ? new Date() : null,
        },
      });

      await tx.sellerRiskProfile.updateMany({
        where: { sellerId },
        data: {
          newOrdersPaused,
          withdrawalsRestricted,
        },
      });

      // Synchronize SellerBalance.outstandingCommission with active remaining debt
      await tx.sellerBalance.updateMany({
        where: { sellerId },
        data: { outstandingCommission: totalRemaining },
      });

      // If seller was restricted, trigger automatic unblock events and notifications
      if (wasRestricted && !isRestricted && currentSeller?.userId) {
        try {
          SocketService.get()?.emitToUser(currentSeller.userId, 'seller:account_unblocked', {
            sellerId,
            reason: `سداد المديونية تلقائياً إلى ما دون حد فك التقييد (${totalRemaining} ر.ي)`,
            unblockedBy: 'SYSTEM_AUTO',
          });
          SocketService.get()?.emitToUser(currentSeller.userId, 'seller:finance_updated', {
            isFinanciallyRestricted: false,
            outstandingCommission: totalRemaining,
          });
          SocketService.get()?.emitGlobal('admin:risk_updated', {
            sellerId,
            isRestricted: false,
            totalRemaining,
          });

          notificationEventBus.publish(
            NotificationEventFactory.walletEvent({
              eventType: 'WALLET_TOPUP_APPROVED',
              recipientId: currentSeller.userId,
              amount: totalRemaining,
              currency: 'YER',
              referenceId: `AUTO-UNBLOCK-${sellerId}`,
            })
          );
        } catch (_) {}
      }
    } else if (totalRemaining >= thresholds.criticalThreshold) {
      restrictionLevel = 'CRITICAL';
      await tx.seller.update({
        where: { id: sellerId },
        data: { financialRestrictionLevel: 'CRITICAL' },
      });
    } else if (totalRemaining >= thresholds.warningThreshold && thresholds.warningEnabled) {
      restrictionLevel = 'WARNING';
      await tx.seller.update({
        where: { id: sellerId },
        data: { financialRestrictionLevel: 'WARNING' },
      });
    }

    return {
      isRestricted,
      newOrdersPaused: newOrdersPaused || isRestricted,
      withdrawalsRestricted: withdrawalsRestricted || isRestricted,
      restrictionLevel,
      totalRemainingDebt: totalRemaining,
    };
  }

  /**
   * Computes authoritative financial standing, reserve breakdown, and restrictions for a seller.
   */
  public static async getSellerFinancialStanding(
    sellerId: string,
    tx?: any
  ): Promise<SellerFinancialStanding> {
    const db = tx || prisma;
    const seller: any = await db.seller.findUnique({
      where: { id: sellerId },
      include: {
        stores: { select: { id: true, name: true, logo: true } },
        user: { select: { firstName: true, lastName: true, phone: true, email: true } },
        balance: true,
        riskProfile: true,
        financialRestrictions: {
          where: { status: 'ACTIVE' },
          orderBy: { triggeredAt: 'desc' },
        },
        reserveAllocations: {
          orderBy: { createdAt: 'desc' },
        },
        debtRecoveryAllocations: {
          orderBy: { createdAt: 'desc' },
          take: 15,
        },
        outstandings: {
          orderBy: { createdAt: 'desc' },
        },
        codObligations: {
          orderBy: { createdAt: 'desc' },
        },
        sellerOrders: {
          select: {
            id: true,
            subtotal: true,
            commissionAmount: true,
            sellerPayout: true,
            status: true,
            order: {
              select: {
                orderNumber: true,
                createdAt: true,
                payment: {
                  select: {
                    method: true,
                  },
                },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
        refundRequests: {
          select: { id: true, requestedAmount: true, status: true },
        },
      },
    });

    if (!seller) {
      throw new AppError('حساب البائع غير موجود', 404);
    }

    const thresholds = await this.getRiskThresholds();

    // ── 1. AUTHORITATIVE SEPARATION OF OUTSTANDING LIABILITIES ──
    const openOutstandings = seller.outstandings.filter(
      (o: any) => o.status === 'OPEN' || o.status === 'PARTIALLY_PAID'
    );

    const commissionOutstandings = openOutstandings.filter(
      (o: any) => o.sourceType === 'ORDER_COMMISSION' || o.sourceType === 'COMMISSION'
    );
    const codOutstandings = openOutstandings.filter(
      (o: any) => o.sourceType === 'COD_OBLIGATION'
    );
    const refundOutstandings = openOutstandings.filter(
      (o: any) => o.sourceType === 'REFUND_LIABILITY'
    );
    const otherOutstandings = openOutstandings.filter(
      (o: any) => !['ORDER_COMMISSION', 'COMMISSION', 'COD_OBLIGATION', 'REFUND_LIABILITY'].includes(o.sourceType)
    );

    const outstandingCommission = commissionOutstandings.reduce(
      (sum: number, item: any) => TaxMath.add(sum, item.remainingAmount || 0),
      0
    );
    const outstandingCod = codOutstandings.reduce(
      (sum: number, item: any) => TaxMath.add(sum, item.remainingAmount || 0),
      0
    );
    const outstandingRefundLiabilities = refundOutstandings.reduce(
      (sum: number, item: any) => TaxMath.add(sum, item.remainingAmount || 0),
      0
    );
    const otherOutstanding = otherOutstandings.reduce(
      (sum: number, item: any) => TaxMath.add(sum, item.remainingAmount || 0),
      0
    );

    const totalOutstandingLiabilities = TaxMath.add(
      TaxMath.add(outstandingCommission, outstandingCod),
      TaxMath.add(outstandingRefundLiabilities, otherOutstanding)
    );
    const authoritativeOutstanding = totalOutstandingLiabilities;

    // Sync SellerBalance if any drift exists
    if (
      seller.balance &&
      TaxMath.subtractExact(seller.balance.outstandingCommission, authoritativeOutstanding).abs().gt(0.01)
    ) {
      await prisma.sellerBalance.update({
        where: { id: seller.balance.id },
        data: { outstandingCommission: authoritativeOutstanding },
      });
      seller.balance.outstandingCommission = authoritativeOutstanding;
    }

    const availableBalanceExact = TaxMath.nonNegativeExact(seller.balance?.availableBalance ?? 0);
    const availableBal = TaxMath.toNumber(availableBalanceExact);
    const pendingBal = TaxMath.toNumber(TaxMath.nonNegativeExact(seller.balance?.pendingBalance ?? 0));
    const withdrawnBal = TaxMath.toNumber(TaxMath.nonNegativeExact(seller.balance?.withdrawnBalance ?? 0));
    const currency = seller.balance?.currency || 'YER';

    // Calculate total reserved balance from active allocations
    const activeReserves = (seller.reserveAllocations || []).filter(
      (r: any) => ['RESERVED', 'EXTENDED', 'DISPUTED'].includes(r.status)
    );
    const totalReservedBalance = activeReserves.reduce((sum: number, r: any) => TaxMath.add(sum, r.amount || 0), 0);

    // Withdrawable balance is available balance (which is already net of withheld reserve allocations)
    const withdrawableBalance = Math.max(0, availableBal);

    // Unsecured exposure calculation
    const pendingRefunds = (seller.refundRequests || []).filter(
      (r: any) => r.status === 'SUBMITTED' || r.status === 'UNDER_SELLER_REVIEW' || r.status === 'ADMIN_REVIEW'
    );
    const pendingExposure = pendingRefunds.reduce((sum: number, r: any) => TaxMath.add(sum, r.requestedAmount || 0), 0);
    const unsecuredExposure = Math.max(0, TaxMath.subtract(TaxMath.add(authoritativeOutstanding, pendingExposure), totalReservedBalance));

    // Net Financial Position = (Liquid Assets + Pending) - All Outstanding Liabilities
    const netFinancialPosition = TaxMath.subtract(
      TaxMath.add(availableBal, pendingBal),
      totalOutstandingLiabilities
    );

    // Authoritative calculate amount needed to unblock
    const amountNeededToUnblock = Math.max(0, TaxMath.subtract(totalOutstandingLiabilities, thresholds.unblockThreshold));

    let isRestricted = seller.isFinanciallyRestricted;

    // Self-healing: if marked financially restricted due to debt, but actual authoritative debt is below unblockThreshold (e.g. 0), auto-unblock!
    if (isRestricted && totalOutstandingLiabilities <= thresholds.unblockThreshold) {
      const activeNonDebtRestrictions = (seller.financialRestrictions || []).filter(
        (r: any) => r.status === 'ACTIVE' && !['OUTSTANDING_REFUND_DEBT', 'OUTSTANDING_COMMISSION', 'COD_REMITTANCE_OVERDUE', 'DEBT_THRESHOLD_EXCEEDED', 'COMMISSION_LIMIT_EXCEEDED'].includes(r.reasonCode)
      );
      if (activeNonDebtRestrictions.length === 0) {
        isRestricted = false;
        // Fire-and-forget database normalization only when running outside an explicit transaction
        if (!tx) {
          prisma.seller.update({
            where: { id: sellerId },
            data: {
              isFinanciallyRestricted: false,
              financialRestrictionLevel: totalOutstandingLiabilities >= thresholds.warningThreshold ? 'WARNING' : 'NORMAL',
              financialRestrictionReason: null,
              financialRestrictedAt: null,
            },
          }).catch(() => {});
          prisma.financialRestriction.updateMany({
            where: { sellerId, status: 'ACTIVE' },
            data: { status: 'RELEASED', releasedAt: new Date(), releaseReason: 'مديونية مسددة بالكامل أو دون حد رفع التقييد' },
          }).catch(() => {});
        }
      }
    }

    let calculatedLevel: 'NORMAL' | 'WARNING' | 'CRITICAL' | 'RESTRICTED' = 'NORMAL';
    if (isRestricted || totalOutstandingLiabilities >= thresholds.blockThreshold) {
      calculatedLevel = 'RESTRICTED';
    } else if (totalOutstandingLiabilities >= thresholds.criticalThreshold) {
      calculatedLevel = 'CRITICAL';
    } else if (totalOutstandingLiabilities >= thresholds.warningThreshold) {
      calculatedLevel = 'WARNING';
    }

    const totalSales = seller.sellerOrders.reduce((sum: number, so: any) => TaxMath.add(sum, so.subtotal || 0), 0);
    const totalCommission = seller.sellerOrders.reduce((sum: number, so: any) => TaxMath.add(sum, so.commissionAmount || 0), 0);
    const totalPayout = seller.sellerOrders.reduce((sum: number, so: any) => TaxMath.add(sum, so.sellerPayout || 0), 0);
    const storeName = seller.stores[0]?.name || (seller.user ? `${seller.user.firstName || ''} ${seller.user.lastName || ''}`.trim() : '') || 'متجر سوقنا';
    const ownerName = `${seller.user?.firstName || ''} ${seller.user?.lastName || ''}`.trim();

    const riskTier = (seller.riskProfile?.riskTier as any) || (calculatedLevel === 'RESTRICTED' ? 'CRITICAL' : calculatedLevel);
    const riskScore = seller.riskProfile?.riskScore ?? 0;
    const reservePercentage =
      seller.riskProfile?.reservePercentage !== null && seller.riskProfile?.reservePercentage !== undefined
        ? TaxMath.toNumber(seller.riskProfile.reservePercentage, 8)
        : thresholds.baseReservePercentage;
    // Unified reserve policy v2.0.0: holding period is strictly 72 hours (3 days) from delivery
    const reserveHoldingDays = RESERVE_HOLDING_DAYS;
    const reserveHoldingHours = RESERVE_HOLDING_HOURS;
    const newOrdersPaused = seller.riskProfile?.newOrdersPaused ?? isRestricted;
    const withdrawalsRestricted = seller.riskProfile?.withdrawalsRestricted ?? isRestricted;

    // ── 2. CATEGORY SUMMARIES ──
    const totalCommissionEarned = seller.sellerOrders
      .filter((so: any) => so.status === 'DELIVERED')
      .reduce((sum: number, so: any) => TaxMath.add(sum, so.commissionAmount || 0), 0);
    const commissionAlreadyPaid = seller.outstandings
      .filter((o: any) => o.sourceType === 'ORDER_COMMISSION' || o.sourceType === 'COMMISSION')
      .reduce((sum: number, o: any) => TaxMath.add(sum, o.paidAmount || 0), 0);
    const overdueCommission = commissionOutstandings
      .filter((o: any) => o.dueAt && new Date(o.dueAt) < new Date())
      .reduce((sum: number, o: any) => TaxMath.add(sum, o.remainingAmount || 0), 0);

    const commissionSummary: CommissionSummary = {
      totalEarned: totalCommissionEarned,
      alreadyPaid: commissionAlreadyPaid,
      outstanding: outstandingCommission,
      overdue: overdueCommission,
    };

    const codDeliveredOrders = seller.sellerOrders.filter((so: any) => so.status === 'DELIVERED' && (so.order?.payment?.method === 'CASH_ON_DELIVERY' || so.isCod));
    const collectedBySeller = codDeliveredOrders.reduce((sum: number, so: any) => TaxMath.add(sum, so.subtotal || 0), 0);

    const codSummary: CodSummary = {
      collectedBySeller,
      payableToPlatform: (seller.codObligations || []).reduce((sum: number, c: any) => TaxMath.add(sum, c.obligationAmount || 0), 0),
      walletDeducted: (seller.codObligations || []).reduce((sum: number, c: any) => TaxMath.add(sum, c.walletDeduction || 0), 0),
      verifiedPaid: (seller.codObligations || []).reduce((sum: number, c: any) => TaxMath.add(sum, c.verifiedPaymentAmount || 0), 0),
      outstanding: outstandingCod,
    };

    const approvedRefunds = (seller.refundRequests || []).filter(
      (r: any) => ['APPROVED', 'FUNDING_PENDING', 'REFUND_PROCESSING', 'REFUND_COMPLETED'].includes(r.status)
    );
    const completedRefunds = (seller.refundRequests || []).filter(
      (r: any) => r.status === 'REFUND_COMPLETED'
    );

    const refundSummary: RefundLiabilitySummary = {
      pendingRequestsCount: pendingRefunds.length,
      pendingRequestsAmount: pendingExposure,
      approvedCount: approvedRefunds.length,
      approvedAmount: approvedRefunds.reduce((sum: number, r: any) => TaxMath.add(sum, r.approvedAmount || r.requestedAmount || 0), 0),
      paidAmount: completedRefunds.reduce((sum: number, r: any) => TaxMath.add(sum, r.approvedAmount || r.requestedAmount || 0), 0),
      outstandingLiability: outstandingRefundLiabilities,
      reservedAmount: totalReservedBalance,
      unsecuredExposure,
    };

    // ── 3. STRUCTURED FINANCIAL RISK WARNINGS ──
    const financialWarnings: FinancialRiskWarning[] = [];

    if (outstandingCommission > 0) {
      const util = Math.min(100, Math.round((outstandingCommission / thresholds.blockThreshold) * 100));
      const sev = outstandingCommission >= thresholds.blockThreshold ? 'RESTRICTED' : (outstandingCommission >= thresholds.criticalThreshold ? 'CRITICAL' : (outstandingCommission >= thresholds.warningThreshold ? 'WARNING' : 'INFO'));
      financialWarnings.push({
        category: 'COMMISSION',
        titleAr: 'عمولات المنصة المستحقة',
        titleEn: 'Outstanding Platform Commission',
        messageAr: `توجد عمولات منصة مستحقة السداد بقيمة ${outstandingCommission} ${currency}. يرجى المبادرة بالسداد.`,
        messageEn: `Outstanding platform commission of ${outstandingCommission} ${currency} requires settlement.`,
        severity: sev,
        amount: outstandingCommission,
        currency,
        threshold: thresholds.blockThreshold,
        utilizationPercentage: util,
        triggeringRecords: commissionOutstandings.map((o: any) => ({
          type: 'COMMISSION_INVOICE',
          reference: o.sourceReference || o.id,
          amount: TaxMath.toNumber(o.remainingAmount),
          status: o.status,
          date: o.createdAt,
        })),
        reasonCode: 'OUTSTANDING_COMMISSION',
        requiredActionAr: 'سداد عمولات المنصة عبر المحفظة أو الحوالة البنكية المباشرة',
        requiredActionEn: 'Pay platform commission via wallet balance or direct bank transfer',
        isActive: sev !== 'INFO',
      });
    }

    if (outstandingCod > 0) {
      const util = Math.min(100, Math.round((outstandingCod / thresholds.blockThreshold) * 100));
      const sev = outstandingCod >= thresholds.blockThreshold ? 'RESTRICTED' : (outstandingCod >= thresholds.criticalThreshold ? 'CRITICAL' : (outstandingCod >= thresholds.warningThreshold ? 'WARNING' : 'INFO'));
      financialWarnings.push({
        category: 'COD',
        titleAr: 'مستحقات الدفع عند الاستلام المعلقة',
        titleEn: 'Outstanding COD Obligations',
        messageAr: `توجد التزامات دفع عند الاستلام معلقة بقيمة ${outstandingCod} ${currency}.`,
        messageEn: `Outstanding COD obligations of ${outstandingCod} ${currency} pending remittance.`,
        severity: sev,
        amount: outstandingCod,
        currency,
        threshold: thresholds.blockThreshold,
        utilizationPercentage: util,
        triggeringRecords: codOutstandings.map((o: any) => ({
          type: 'COD_OBLIGATION',
          reference: o.sourceReference || o.id,
          amount: TaxMath.toNumber(o.remainingAmount),
          status: o.status,
          date: o.createdAt,
        })),
        reasonCode: 'COD_REMITTANCE_OVERDUE',
        requiredActionAr: 'توريد مستحقات COD عبر خيارات السداد المعتمدة لضمان استمرار الخدمة',
        requiredActionEn: 'Remit COD obligations via approved payment channels',
        isActive: sev !== 'INFO',
      });
    }

    if (outstandingRefundLiabilities > 0 || unsecuredExposure > thresholds.maxExposureLimit) {
      const refAmt = outstandingRefundLiabilities > 0 ? outstandingRefundLiabilities : unsecuredExposure;
      const util = Math.min(100, Math.round((refAmt / thresholds.blockThreshold) * 100));
      const sev = refAmt >= thresholds.blockThreshold ? 'RESTRICTED' : (refAmt >= thresholds.criticalThreshold ? 'CRITICAL' : (refAmt >= thresholds.warningThreshold ? 'WARNING' : 'INFO'));
      financialWarnings.push({
        category: 'REFUND',
        titleAr: 'التزامات استرجاع المنتجات',
        titleEn: 'Customer Refund Liabilities',
        messageAr: `توجد التزامات استرجاع مستحقة على المتجر بقيمة ${outstandingRefundLiabilities} ${currency}.`,
        messageEn: `Customer refund liability of ${outstandingRefundLiabilities} ${currency} recorded for returned orders.`,
        severity: sev,
        amount: outstandingRefundLiabilities,
        currency,
        threshold: thresholds.blockThreshold,
        utilizationPercentage: util,
        triggeringRecords: refundOutstandings.map((o: any) => ({
          type: 'REFUND_LIABILITY',
          reference: o.sourceReference || o.id,
          amount: TaxMath.toNumber(o.remainingAmount),
          status: o.status,
          date: o.createdAt,
        })),
        reasonCode: 'OUTSTANDING_REFUND_DEBT',
        requiredActionAr: 'سداد التزامات الاسترجاع لفك تقييد الحساب واستعادة العمليات التشغيلية',
        requiredActionEn: 'Settle refund liabilities to lift restrictions',
        isActive: sev !== 'INFO',
      });
    }

    if (availableBal <= 0 && totalOutstandingLiabilities > 0) {
      financialWarnings.push({
        category: 'WALLET',
        titleAr: 'رصيد المحفظة المتاح غير كافٍ',
        titleEn: 'Insufficient Available Wallet Balance',
        messageAr: `الرصيد المتاح بالمحفظة (0 ${currency}) لا يغطي الالتزامات المالية القائمة (${totalOutstandingLiabilities} ${currency}).`,
        messageEn: `Available balance (0 ${currency}) insufficient to cover liabilities (${totalOutstandingLiabilities} ${currency}).`,
        severity: isRestricted ? 'CRITICAL' : 'WARNING',
        amount: availableBal,
        currency,
        threshold: totalOutstandingLiabilities,
        utilizationPercentage: 0,
        triggeringRecords: [],
        reasonCode: 'INSUFFICIENT_FUNDS',
        requiredActionAr: 'شحن المحفظة بسند إيداع لتغطية الالتزامات وسحب الأرباح',
        requiredActionEn: 'Deposit funds to cover liabilities',
        isActive: true,
      });
    }

    // Determine PRIMARY RESTRICTION CATEGORY
    let primaryRestrictionCategory: 'COMMISSION' | 'COD' | 'REFUND' | 'WALLET' | 'COMPLIANCE' | 'NONE' = 'NONE';
    let primaryRestrictionReason: string | null = null;

    if (isRestricted) {
      if (outstandingRefundLiabilities >= thresholds.blockThreshold || (outstandingRefundLiabilities > 0 && outstandingRefundLiabilities >= outstandingCommission && outstandingRefundLiabilities >= outstandingCod)) {
        primaryRestrictionCategory = 'REFUND';
        primaryRestrictionReason = `تقييد المتجر لتجاوز التزامات المبالغ المستردة (${outstandingRefundLiabilities} ${currency})`;
      } else if (outstandingCod >= thresholds.blockThreshold || (outstandingCod > 0 && outstandingCod >= outstandingCommission)) {
        primaryRestrictionCategory = 'COD';
        primaryRestrictionReason = `تقييد المتجر لتجاوز سقف مستحقات الدفع عند الاستلام (${outstandingCod} ${currency})`;
      } else if (outstandingCommission >= thresholds.blockThreshold) {
        primaryRestrictionCategory = 'COMMISSION';
        primaryRestrictionReason = `تقييد المتجر لتجاوز سقف عمولات المنصة (${outstandingCommission} ${currency})`;
      } else {
        primaryRestrictionCategory = 'COMPLIANCE';
        primaryRestrictionReason = seller.financialRestrictionReason || 'تقييد إداري للحساب لمراجعة الالتزامات المالية';
      }

      financialWarnings.unshift({
        category: 'ACCOUNT_RESTRICTION',
        titleAr: 'تقييد مالي على الحساب',
        titleEn: 'Financial Account Restriction',
        messageAr: primaryRestrictionReason || 'تقييد مالي على الحساب',
        messageEn: `Account restricted due to ${primaryRestrictionCategory.toLowerCase()} obligations exceeding threshold.`,
        severity: 'RESTRICTED',
        amount: totalOutstandingLiabilities,
        currency,
        threshold: thresholds.blockThreshold,
        utilizationPercentage: Math.min(100, Math.round((totalOutstandingLiabilities / thresholds.blockThreshold) * 100)),
        triggeringRecords: openOutstandings.map((o: any) => ({
          type: o.sourceType,
          reference: o.sourceReference || o.id,
          amount: TaxMath.toNumber(o.remainingAmount),
          status: o.status,
          date: o.createdAt,
        })),
        reasonCode: primaryRestrictionCategory === 'REFUND' ? 'OUTSTANDING_REFUND_DEBT' : (primaryRestrictionCategory === 'COD' ? 'COD_REMITTANCE_OVERDUE' : 'OUTSTANDING_COMMISSION'),
        requiredActionAr: `سداد مبلغ ${amountNeededToUnblock} ${currency} لفك التقييد واستئناف العمليات`,
        requiredActionEn: `Pay ${amountNeededToUnblock} ${currency} to lift restriction`,
        isActive: true,
      });
    }

    return {
      sellerId: seller.id,
      storeName,
      storeLogo: seller.stores[0]?.logo || null,
      ownerName,
      phone: seller.user?.phone || 'غير مسجل',
      email: seller.user?.email || null,
      commissionRate:
        seller.commissionRate !== null && seller.commissionRate !== undefined
          ? TaxMath.toNumber(seller.commissionRate, 8)
          : 0.10,
      totalSales,
      totalCommission,
      totalPayout,
      ordersCount: seller.sellerOrders.length,
      availableBalance: availableBal,
      withdrawableBalance,
      withdrawableBalanceExact: availableBalanceExact.toFixed(2),
      pendingBalance: pendingBal,
      withdrawnBalance: withdrawnBal,
      outstandingCommission,
      outstandingCod,
      outstandingRefundLiabilities,
      totalOutstandingLiabilities,
      netFinancialPosition,
      commissionSummary,
      codSummary,
      refundSummary,
      financialWarnings,
      primaryRestrictionCategory,
      primaryRestrictionReason,
      totalReservedBalance,
      unsecuredExposure,
      currency,
      isFinanciallyRestricted: isRestricted,
      financialRestrictionLevel: calculatedLevel,
      financialRestrictionReason: isRestricted ? (primaryRestrictionReason || seller.financialRestrictionReason) : null,
      financialRestrictedAt: isRestricted ? seller.financialRestrictedAt : null,
      cashOnDeliveryEnabled: seller.cashOnDeliveryEnabled,
      newOrdersPaused,
      withdrawalsRestricted,
      riskTier,
      riskScore,
      reservePercentage,
      reserveHoldingDays,
      reserveHoldingHours,
      reservePolicyVersion: RESERVE_POLICY_VERSION,
      thresholds,
      amountNeededToUnblock,
      openOutstandingsCount: openOutstandings.length,
      activeRestrictions: (seller.financialRestrictions || []).map((r: any) => ({
        id: r.id,
        restrictionType: r.restrictionType,
        reasonCode: r.reasonCode,
        status: r.status,
        triggeredAt: r.triggeredAt,
        metadata: r.metadata ? JSON.parse(r.metadata) : null,
      })),
      reserveAllocations: (seller.reserveAllocations || []).map((ra: any) => {
        let metaHoldingHours: number | null = null;
        if (ra.metadata) {
          try {
            const parsed = JSON.parse(ra.metadata);
            if (typeof parsed?.holdingHours === 'number' && Number.isFinite(parsed.holdingHours)) {
              metaHoldingHours = parsed.holdingHours;
            }
          } catch (_) {}
        }
        return {
          id: ra.id,
          amount: TaxMath.toNumber(ra.amount),
          currency: ra.currency,
          reservePercentage: TaxMath.toNumber(ra.reservePercentage, 8),
          riskTier: ra.riskTier,
          holdingDays: ra.holdingDays,
          holdingHours: metaHoldingHours ?? ra.holdingDays * 24,
          releaseEligibleAt: ra.releaseEligibleAt,
          releasedAt: ra.releasedAt ?? null,
          appliedToDebtAt: ra.appliedToDebtAt ?? null,
          originatingSellerOrderId: ra.originatingSellerOrderId ?? null,
          status: ra.status,
          reason: ra.reason,
          createdAt: ra.createdAt,
        };
      }),
      debtRecoveryAllocations: (seller.debtRecoveryAllocations || []).map((dra: any) => ({
        id: dra.id,
        amount: TaxMath.toNumber(dra.amount),
        currency: dra.currency,
        recoveredFrom: dra.recoveredFrom,
        createdAt: dra.createdAt,
        notes: dra.notes,
      })),
      openOutstandings: openOutstandings.map((o: any) => ({
        id: o.id,
        sourceType: o.sourceType,
        sourceReference: o.sourceReference,
        amount: TaxMath.toNumber(o.amount),
        paidAmount: TaxMath.toNumber(o.paidAmount),
        remainingAmount: TaxMath.toNumber(o.remainingAmount),
        currency: o.currency,
        status: o.status,
        warningLevel: o.warningLevel,
        createdAt: o.createdAt,
      })),
      allOutstandings: seller.outstandings.map((o: any) => ({
        id: o.id,
        sourceType: o.sourceType,
        sourceReference: o.sourceReference,
        amount: TaxMath.toNumber(o.amount),
        paidAmount: TaxMath.toNumber(o.paidAmount),
        remainingAmount: TaxMath.toNumber(o.remainingAmount),
        currency: o.currency,
        status: o.status,
        warningLevel: o.warningLevel,
        createdAt: o.createdAt,
      })),
      recentOrders: seller.sellerOrders.slice(0, 15).map((so: any) => ({
        id: so.id,
        orderNumber: so.order?.orderNumber || '—',
        subtotal: TaxMath.toNumber(so.subtotal || 0),
        commissionAmount: TaxMath.toNumber(so.commissionAmount || 0),
        sellerPayout: TaxMath.toNumber(so.sellerPayout || 0),
        paymentMethod: so.order?.payment?.method || '—',
        status: so.status,
        createdAt: so.order?.createdAt,
      })),
      totalCodObligations: TaxMath.toNumber(
        (seller.codObligations || []).reduce(
          (sum: Prisma.Decimal, o: any) =>
            o.status !== 'REVERSED' ? TaxMath.addExact(sum, o.obligationAmount) : sum,
          new Prisma.Decimal(0)
        )
      ),
      totalCodWalletDeductions: TaxMath.toNumber(
        (seller.codObligations || []).reduce(
          (sum: Prisma.Decimal, o: any) =>
            o.status !== 'REVERSED' ? TaxMath.addExact(sum, o.walletDeduction) : sum,
          new Prisma.Decimal(0)
        )
      ),
      totalCodVerifiedPayments: TaxMath.toNumber(
        (seller.codObligations || []).reduce(
          (sum: Prisma.Decimal, o: any) =>
            o.status !== 'REVERSED' ? TaxMath.addExact(sum, o.verifiedPaymentAmount) : sum,
          new Prisma.Decimal(0)
        )
      ),
      totalCodOutstanding: TaxMath.toNumber(
        (seller.codObligations || []).reduce(
          (sum: Prisma.Decimal, o: any) =>
            o.status !== 'REVERSED' ? TaxMath.addExact(sum, o.outstandingAmount) : sum,
          new Prisma.Decimal(0)
        )
      ),
      codObligations: (seller.codObligations || []).map((o: any) => ({
        id: o.id,
        obligationNumber: o.obligationNumber,
        orderNumber: o.orderNumber,
        obligationAmount: TaxMath.toNumber(o.obligationAmount),
        walletDeduction: TaxMath.toNumber(o.walletDeduction),
        remainingObligation: TaxMath.toNumber(o.remainingObligation),
        verifiedPaymentAmount: TaxMath.toNumber(o.verifiedPaymentAmount),
        outstandingAmount: TaxMath.toNumber(o.outstandingAmount),
        currency: o.currency,
        status: o.status,
        paymentMethod: o.paymentMethod,
        paymentReference: o.paymentReference,
        proofImageUrl: o.proofImageUrl,
        adminNote: o.adminNote,
        rejectionReason: o.rejectionReason,
        createdAt: o.createdAt,
        settledAt: o.settledAt,
      })),
    };
  }

  /**
   * Evaluates COD eligibility across a list of seller IDs for checkout.
   */
  public static async evaluateCodEligibility(params: {
    sellerIds: string[];
    customerId?: string;
    governorate?: string;
  }): Promise<{
    isCodAvailable: boolean;
    reason?: string;
    sellerStatus: Record<string, { enabled: boolean; restricted: boolean }>;
    customerCodEligibility?: CodEligibilityResult;
  }> {
    const isPlatformCodActive = await remoteConfigService.isFeatureActive('cash_on_delivery');
    if (!isPlatformCodActive) {
      return {
        isCodAvailable: false,
        reason: 'خدمة الدفع عند الاستلام معطلة مؤقتاً على مستوى المنصة',
        sellerStatus: {},
      };
    }

    let customerCodResult: CodEligibilityResult | undefined;
    // Customer COD Policy: Authoritative Backend COD Eligibility Evaluation
    if (params.customerId) {
      customerCodResult = await CustomerCodEligibilityService.getCustomerCodEligibility(params.customerId);
      if (!customerCodResult.isCodAvailable) {
        return {
          isCodAvailable: false,
          reason: customerCodResult.reason,
          sellerStatus: {},
          customerCodEligibility: customerCodResult,
        };
      }
    }

    if (!params.sellerIds || params.sellerIds.length === 0) {
      return {
        isCodAvailable: false,
        reason: 'لا توجد متاجر في سلة الشراء',
        sellerStatus: {},
        customerCodEligibility: customerCodResult,
      };
    }

    const sellers = await prisma.seller.findMany({
      where: { id: { in: params.sellerIds } },
      select: {
        id: true,
        status: true,
        cashOnDeliveryEnabled: true,
        isFinanciallyRestricted: true,
        financialRestrictionReason: true,
      },
    });

    const sellerStatus: Record<string, { enabled: boolean; restricted: boolean }> = {};
    let allEligible = true;
    let failureReason: string | undefined;

    for (const s of sellers) {
      sellerStatus[s.id] = {
        enabled: s.cashOnDeliveryEnabled,
        restricted: s.isFinanciallyRestricted,
      };

      if (s.status !== 'ACTIVE') {
        allEligible = false;
        failureReason = 'أحد المتاجر غير مفعّل حالياً في المنصة';
        break;
      }

      if (!s.cashOnDeliveryEnabled) {
        allEligible = false;
        failureReason = 'أحد المتاجر لا يوفر خيار الدفع عند الاستلام (COD)';
        break;
      }

      if (s.isFinanciallyRestricted) {
        allEligible = false;
        failureReason = 'خدمة الدفع عند الاستلام غير متاحة حالياً لأحد المتاجر. يرجى اختيار وسيلة دفع بديلة.';
        break;
      }
    }

    if (sellers.length < params.sellerIds.length) {
      allEligible = false;
      failureReason = 'أحد المتاجر المطلوبة غير موجود';
    }

    return {
      isCodAvailable: allEligible,
      reason: failureReason,
      sellerStatus,
      customerCodEligibility: customerCodResult,
    };
  }

  /**
   * Transactional commission collection on Order Delivery.
   */
  public static async processDeliveredOrderCommission(
    tx: any,
    params: {
      sellerOrderId: string;
      orderNumber: string;
      sellerId: string;
      commissionAmount: number;
      isCod: boolean;
    }
  ): Promise<{
    collectedAmount: number;
    outstandingAmount: number;
    sellerBalance: any;
    isRestricted: boolean;
  }> {
    const { sellerOrderId, orderNumber, sellerId, commissionAmount, isCod } = params;

    // Idempotency guard: Verify commission record doesn't already exist
    const existingCommission = await tx.commission.findUnique({
      where: { sellerOrderId },
    });

    if (existingCommission) {
      const bal = await tx.sellerBalance.findUnique({ where: { sellerId } });
      const seller = await tx.seller.findUnique({ where: { id: sellerId } });
      return {
        collectedAmount: TaxMath.toNumber(existingCommission.amount),
        outstandingAmount: 0,
        sellerBalance: bal,
        isRestricted: seller?.isFinanciallyRestricted || false,
      };
    }

    await tx.commission.create({
      data: {
        sellerOrderId,
        rate: 0.10,
        amount: commissionAmount,
      },
    });

    if (commissionAmount <= 0) {
      const bal = await tx.sellerBalance.findUnique({ where: { sellerId } });
      return {
        collectedAmount: 0,
        outstandingAmount: 0,
        sellerBalance: bal,
        isRestricted: false,
      };
    }

    let balance = await tx.sellerBalance.findUnique({
      where: { sellerId },
    });

    if (!balance) {
      balance = await tx.sellerBalance.create({
        data: {
          sellerId,
          availableBalance: 0,
          pendingBalance: 0,
          withdrawnBalance: 0,
          outstandingCommission: 0,
          currency: 'YER',
        },
      });
    }

    let collectedAmount = 0;
    let outstandingAmount = 0;

    if (!isCod) {
      // For prepaid orders, `sellerOrder.sellerPayout` is ALREADY net of platform commission,
      // so `availableBalance` was NOT decremented separately. Posting a negative `COMMISSION`
      // entry into `SellerTransaction` breaks the double-entry balance invariant
      // (sum(CREDIT, REFUND, WITHDRAWAL, DEBIT, COMMISSION) === availableBalance).
      // The authoritative platform commission is immutably recorded in the `Commission` table above.
      return {
        collectedAmount: commissionAmount,
        outstandingAmount: 0,
        sellerBalance: balance,
        isRestricted: false,
      };
    }

    // CASH ON DELIVERY (COD) — Authoritative COD Wallet Deduction Engine
    const codResult = await SellerCodSettlementService.processCodOrderObligation(tx, {
      sellerOrderId,
      orderNumber,
      sellerId,
      obligationAmount: commissionAmount,
      isCod: true,
      currency: balance.currency,
    });

    return {
      collectedAmount: codResult.walletDeduction,
      outstandingAmount: codResult.remainingObligation,
      sellerBalance: codResult.sellerBalance,
      isRestricted: codResult.isRestricted,
    };
  }

  /**
   * Atomic, Idempotent Admin Deposit Approval Flow.
   * Applies approved funds to FIFO outstanding liabilities, records DebtRecoveryAllocation,
   * updates ledger, credits surplus, and automatically evaluates unblocking condition.
   */
  public static async approveSellerDeposit(
    tx: any,
    params: {
      depositId: string;
      adminUserId: string;
      approvedAmount?: number;
      adminNote?: string;
    }
  ): Promise<{
    deposit: any;
    outstandingBefore: number;
    outstandingAfter: number;
    isAutoUnblocked: boolean;
    surplusCredited: number;
  }> {
    const { depositId, adminUserId, approvedAmount, adminNote } = params;

    const deposit = await tx.walletDeposit.findUnique({
      where: { id: depositId },
      include: { seller: true, user: true },
    });

    if (!deposit) {
      throw new AppError('طلب الإيداع غير موجود', 404);
    }

    if (deposit.status !== 'PENDING') {
      throw new AppError('تم البت في طلب الإيداع هذا مسبقاً ولا يمكن تكرار اعتماده', 400);
    }

    if (deposit.userType !== 'SELLER' || !deposit.sellerId) {
      throw new AppError('هذا الإيداع لا يتبع حساب بائع', 400);
    }

    const sellerId = deposit.sellerId;
    const depositAmountDec = TaxMath.toDecimal(deposit.amount);
    const effectiveApprovedAmountDec =
      approvedAmount !== undefined && approvedAmount > 0
        ? TaxMath.toDecimal(approvedAmount)
        : depositAmountDec;

    if (effectiveApprovedAmountDec.gt(depositAmountDec)) {
      throw new AppError('المبلغ المعتمد لا يمكن أن يتجاوز مبلغ الحوالة المقدم', 400);
    }

    let balance = await tx.sellerBalance.findUnique({
      where: { sellerId },
    });

    if (!balance) {
      balance = await tx.sellerBalance.create({
        data: {
          sellerId,
          availableBalance: 0,
          pendingBalance: 0,
          withdrawnBalance: 0,
          outstandingCommission: 0,
          currency: 'YER',
        },
      });
    }

    // Fetch all open outstandings sorted FIFO (oldest first)
    const openOutstandings = await tx.sellerOutstanding.findMany({
      where: { sellerId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
      orderBy: { createdAt: 'asc' },
    });

    const outstandingBeforeDec = openOutstandings.reduce(
      (sum: Prisma.Decimal, o: { remainingAmount: Prisma.Decimal | number }) =>
        TaxMath.addExact(sum, o.remainingAmount),
      new Prisma.Decimal(0)
    );

    let unallocatedAmountDec = effectiveApprovedAmountDec;
    let totalDebtPaidDec = new Prisma.Decimal(0);

    for (const out of openOutstandings) {
      if (unallocatedAmountDec.lte(0)) break;

      const outRemainingDec = TaxMath.toDecimal(out.remainingAmount);
      const toPayDec = Prisma.Decimal.min(unallocatedAmountDec, outRemainingDec);
      const newPaidDec = TaxMath.addExact(out.paidAmount, toPayDec);
      const newRemainingDec = TaxMath.subtractExact(outRemainingDec, toPayDec);
      const newStatus = newRemainingDec.lte(0.001) ? 'PAID' : 'PARTIALLY_PAID';

      await tx.sellerOutstanding.update({
        where: { id: out.id },
        data: {
          paidAmount: newPaidDec,
          remainingAmount: TaxMath.nonNegativeExact(newRemainingDec),
          status: newStatus,
          warningLevel: 'NORMAL',
        },
      });

      // Record authoritative DebtRecoveryAllocation
      await tx.debtRecoveryAllocation.create({
        data: {
          sellerId,
          depositId: deposit.id,
          outstandingId: out.id,
          amount: toPayDec,
          currency: deposit.currency,
          recoveredFrom: 'DEPOSIT',
          transactionRef: deposit.transferReference,
          notes: `سداد مديونية عبر إيداع محفظة (${deposit.walletProvider} - مرجع: ${deposit.transferReference})`,
        },
      });

      await tx.sellerTransaction.create({
        data: {
          sellerBalanceId: balance.id,
          amount: toPayDec,
          type: 'OUTSTANDING_PAYMENT',
          referenceId: deposit.id,
          description: `سداد مديونية عمولة منصة عبر إيداع محفظة (${deposit.walletProvider} - مرجع: ${deposit.transferReference})`,
        },
      });

      totalDebtPaidDec = TaxMath.addExact(totalDebtPaidDec, toPayDec);
      unallocatedAmountDec = TaxMath.subtractExact(unallocatedAmountDec, toPayDec);
    }

    let surplusCreditedDec = new Prisma.Decimal(0);
    if (unallocatedAmountDec.gt(0)) {
      surplusCreditedDec = unallocatedAmountDec;
      balance = await tx.sellerBalance.update({
        where: { id: balance.id },
        data: {
          availableBalance: { increment: surplusCreditedDec },
          outstandingCommission: { decrement: totalDebtPaidDec },
        },
      });

      await tx.sellerTransaction.create({
        data: {
          sellerBalanceId: balance.id,
          amount: surplusCreditedDec,
          type: 'CREDIT',
          referenceId: deposit.id,
          description: `شحن رصيد إضافي بعد سداد المديونية عبر ${deposit.walletProvider} - مرجع: ${deposit.transferReference}`,
        },
      });
    } else {
      balance = await tx.sellerBalance.update({
        where: { id: balance.id },
        data: {
          outstandingCommission: { decrement: totalDebtPaidDec },
        },
      });
    }

    const outstandingAfterDec = TaxMath.nonNegativeExact(TaxMath.subtractExact(outstandingBeforeDec, totalDebtPaidDec));
    const isPartial = effectiveApprovedAmountDec.lt(depositAmountDec);
    const effectiveApprovedAmount = TaxMath.toNumber(effectiveApprovedAmountDec);

    const updatedDeposit = await tx.walletDeposit.update({
      where: { id: deposit.id },
      data: {
        status: isPartial ? 'PARTIALLY_APPROVED' : 'APPROVED',
        approvedAmount: effectiveApprovedAmountDec,
        outstandingBefore: outstandingBeforeDec,
        outstandingAfter: outstandingAfterDec,
        reviewedByAdminId: adminUserId,
        reviewedAt: new Date(),
        completedAt: new Date(),
        adminNote: adminNote || `تم اعتماد وتأكيد الإيداع بمبلغ ${effectiveApprovedAmount} ر.ي`,
      },
    });

    // Re-evaluate restrictions
    const restrictionResult = await this.evaluateAndApplyRestrictions(tx, sellerId);
    const isAutoUnblocked = !restrictionResult.isRestricted && deposit.seller?.isFinanciallyRestricted;

    // Publish notification
    try {
      notificationEventBus.publish(
        NotificationEventFactory.walletEvent({
          eventType: 'WALLET_TOPUP_APPROVED',
          recipientId: deposit.userId,
          amount: effectiveApprovedAmount,
          currency: 'YER',
          referenceId: deposit.id,
        })
      );
    } catch (_) { }

    return {
      deposit: updatedDeposit,
      outstandingBefore: TaxMath.toNumber(outstandingBeforeDec),
      outstandingAfter: TaxMath.toNumber(outstandingAfterDec),
      isAutoUnblocked,
      surplusCredited: TaxMath.toNumber(surplusCreditedDec),
    };
  }

  /**
   * Manual Admin Unblock Action (Privileged RBAC operation).
   */
  public static async manualAdminUnblock(
    adminUserId: string,
    sellerId: string,
    reason: string
  ): Promise<any> {
    if (!reason || !reason.trim()) {
      throw new AppError('سبب رفع التقييد المالي مطلوب إجبارياً', 400);
    }

    const seller = await prisma.seller.findUnique({
      where: { id: sellerId },
      include: { balance: true },
    });

    if (!seller) {
      throw new AppError('حساب البائع غير موجود', 404);
    }

    const updated = await prisma.$transaction(async (tx) => {
      const s = await tx.seller.update({
        where: { id: sellerId },
        data: {
          isFinanciallyRestricted: false,
          financialRestrictionLevel: 'NORMAL',
          financialRestrictionReason: `رفع استثنائي من الإدارة: ${reason.trim()}`,
          financialRestrictedAt: null,
        },
      });

      await tx.financialRestriction.updateMany({
        where: { sellerId, status: 'ACTIVE' },
        data: {
          status: 'RELEASED',
          releasedAt: new Date(),
          releasedByAdminId: adminUserId,
          releaseReason: `رفع استثنائي من الإدارة: ${reason.trim()}`,
        },
      });

      await tx.sellerRiskProfile.updateMany({
        where: { sellerId },
        data: {
          newOrdersPaused: false,
          withdrawalsRestricted: false,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: adminUserId,
          action: 'SELLER_FINANCIAL_UNBLOCK_MANUAL',
          resource: 'sellers',
          details: JSON.stringify({
            sellerId,
            adminUserId,
            reason: reason.trim(),
            outstandingCommission: TaxMath.toNumber(seller.balance?.outstandingCommission || 0),
            timestamp: new Date().toISOString(),
          }),
        },
      });

      return s;
    });

    SocketService.get()?.emitToUser(seller.userId, 'seller:account_unblocked', {
      reason,
      unblockedBy: 'ADMIN',
    });

    return updated;
  }

  /**
   * Allows a seller to immediately settle their outstanding debt directly from their available wallet balance.
   * If debt falls below unblockThreshold, the account is unrestricted automatically.
   */
  public static async payOutstandingFromWalletBalance(params: {
    sellerId: string;
    amount?: number;
    notes?: string;
  }): Promise<{
    amountPaid: number;
    remainingDebt: number;
    isAutoUnblocked: boolean;
    availableBalanceAfter: number;
  }> {
    const { sellerId, amount: requestedAmount, notes } = params;

    return await prisma.$transaction(async (tx) => {
      // 1. Fetch and lock SellerBalance
      const balance = await tx.sellerBalance.findUnique({
        where: { sellerId },
      });

      if (!balance) {
        throw new AppError('محفظة البائع غير موجودة', 404);
      }

      // Lock row
      try {
        await tx.$executeRaw`
          SELECT "id", "availableBalance"
          FROM "SellerBalance"
          WHERE "id" = ${balance.id}
          FOR UPDATE
        `;
      } catch (_) {}

      const freshBalance = await tx.sellerBalance.findUnique({
        where: { id: balance.id },
      });
      const currentAvailableDec = TaxMath.nonNegativeExact(freshBalance?.availableBalance || 0);

      if (currentAvailableDec.lte(0)) {
        throw new AppError('رصيد المحفظة المتاح صفر. يرجى شحن المحفظة بسند إيداع لسداد المديونية.', 400);
      }

      // 2. Fetch open outstandings FIFO
      const openOutstandings = await tx.sellerOutstanding.findMany({
        where: { sellerId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
        orderBy: { createdAt: 'asc' },
      });

      const totalOpenDebtDec = openOutstandings.reduce(
        (sum: Prisma.Decimal, o: any) => TaxMath.addExact(sum, o.remainingAmount || 0),
        new Prisma.Decimal(0)
      );

      if (totalOpenDebtDec.lte(0)) {
        throw new AppError('لا توجد مديونيات قائمة مستحقة السداد على هذا الحساب.', 400);
      }

      // 3. Determine amount to pay
      const rawAmountToDeductDec =
        requestedAmount !== undefined && requestedAmount > 0
          ? Prisma.Decimal.min(TaxMath.toDecimal(requestedAmount), totalOpenDebtDec, currentAvailableDec)
          : Prisma.Decimal.min(totalOpenDebtDec, currentAvailableDec);

      const amountToDeductDec = rawAmountToDeductDec.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
      const amountToDeduct = TaxMath.toNumber(amountToDeductDec);

      if (amountToDeductDec.lte(0)) {
        throw new AppError('مبلغ السداد المطلوب غير صالح أو يتجاوز الرصيد المتاح بالمحفظة.', 400);
      }

      // 4. Deduct from available balance & decrement outstandingCommission
      const newAvailableDec = TaxMath.subtractExact(currentAvailableDec, amountToDeductDec);
      await tx.sellerBalance.update({
        where: { id: balance.id },
        data: {
          availableBalance: newAvailableDec,
          outstandingCommission: { decrement: amountToDeductDec },
        },
      });

      // 5. Offset open liabilities FIFO
      let unallocatedDec = amountToDeductDec;
      for (const out of openOutstandings) {
        if (unallocatedDec.lte(0)) break;
        const currentRemainingDec = TaxMath.toDecimal(out.remainingAmount || 0);
        const toPayDec = Prisma.Decimal.min(unallocatedDec, currentRemainingDec);
        const newPaidDec = TaxMath.addExact(out.paidAmount || 0, toPayDec);
        const newRemainingDec = TaxMath.subtractExact(currentRemainingDec, toPayDec);
        const newStatus = newRemainingDec.lte(0.001) ? 'PAID' : 'PARTIALLY_PAID';

        await tx.sellerOutstanding.update({
          where: { id: out.id },
          data: {
            paidAmount: newPaidDec,
            remainingAmount: TaxMath.nonNegativeExact(newRemainingDec),
            status: newStatus,
          },
        });

        // Record DebtRecoveryAllocation
        await tx.debtRecoveryAllocation.create({
          data: {
            sellerId,
            outstandingId: out.id,
            amount: toPayDec,
            currency: out.currency || 'YER',
            recoveredFrom: 'WALLET',
            transactionRef: `PAY-WLT-${Date.now().toString(36).toUpperCase()}`,
            notes: notes || 'سداد فوري من رصيد المحفظة المتاح للتاجر',
          },
        });

        unallocatedDec = TaxMath.subtractExact(unallocatedDec, toPayDec);
      }

      // 6. Record transaction in SellerTransaction
      await tx.sellerTransaction.create({
        data: {
          sellerBalanceId: balance.id,
          amount: amountToDeductDec.neg(),
          type: 'OUTSTANDING_PAYMENT',
          referenceId: `OUT-PAY-${Date.now()}`,
          description: `سداد مديونية ومستحقات المنصة من الرصيد المتاح (${amountToDeduct} YER)`,
        },
      });

      // 7. Re-evaluate restrictions & auto-unblock
      const restrictionResult = await this.evaluateAndApplyRestrictions(tx, sellerId);

      return {
        amountPaid: amountToDeduct,
        remainingDebt: restrictionResult.totalRemainingDebt,
        isAutoUnblocked: !restrictionResult.isRestricted,
        availableBalanceAfter: TaxMath.toNumber(newAvailableDec),
      };
    });
  }

  /**
   * Validates whether a seller can safely close or delete an account.
   * Prevents financial liability evasion and preserves records.
   */
  public static async checkAccountClosureEligibility(sellerId: string): Promise<{
    eligible: boolean;
    reasons: string[];
    outstandingDebt: number;
    reservedBalance: number;
    availableBalance: number;
    openRefundsCount: number;
    openDisputesCount: number;
    inFlightOrdersCount: number;
    pendingWithdrawalsCount: number;
    pendingSettlementsCount: number;
    pendingBalance: number;
  }> {
    const standing = await this.getSellerFinancialStanding(sellerId);

    const [openRefunds, openDisputes, inFlightOrders, pendingWithdrawals, pendingSettlements, openCodObligations] = await Promise.all([
      prisma.refundRequest.count({
        where: {
          sellerId,
          status: {
            notIn: [
              'REFUND_COMPLETED', 'REFUNDED', 'SELLER_REJECTED', 'ADMIN_REJECTED',
              'REJECTED', 'EXPIRED', 'CANCELLED', 'CLOSED',
            ],
          },
        },
      }),
      prisma.dispute.count({
        where: {
          sellerId,
          status: { in: ['OPEN', 'UNDER_REVIEW'] },
        },
      }),
      prisma.sellerOrder.count({
        where: {
          sellerId,
          status: {
            in: [
              'PENDING', 'CONFIRMED', 'PROCESSING', 'READY_TO_SHIP', 'SHIPPED',
              'CANCELLATION_REQUESTED', 'RETURN_REQUESTED', 'RETURN_APPROVED',
              'REFUND_PENDING',
            ],
          },
        },
      }),
      prisma.withdrawal.count({
        where: {
          sellerId,
          status: { in: ['PENDING', 'PROCESSING'] },
        },
      }),
      prisma.settlement.count({
        where: {
          sellerId,
          status: { in: ['PENDING', 'PROCESSING'] },
        },
      }),
      prisma.codFinancialObligation.count({
        where: {
          sellerId,
          status: { in: ['PENDING_PAYMENT', 'PAYMENT_SUBMITTED', 'UNDER_REVIEW', 'PARTIALLY_SETTLED', 'PAYMENT_REJECTED'] },
        },
      }),
    ]);

    const reasons: string[] = [];

    if (openCodObligations > 0) {
      reasons.push(`يوجد ${openCodObligations} التزامات دفع عند الاستلام (COD) معلقة يجب تسويتها بالكامل قبل إغلاق الحساب`);
    }

    if (standing.totalOutstandingLiabilities > 0.01) {
      reasons.push(`يوجد مديونية مستحقة معلقة بقيمة ${standing.totalOutstandingLiabilities} ${standing.currency} يجب سدادها أولاً`);
    }

    if (standing.totalReservedBalance > 0.01) {
      reasons.push(`يوجد رصيد احتياطي مالي محجوز بقيمة ${standing.totalReservedBalance} ${standing.currency} قيد فترة الضمان القانونية`);
    }

    if (openRefunds > 0) {
      reasons.push(`يوجد ${openRefunds} طلبات استرجاع معلقة لم يتم الفصل فيها`);
    }

    if (openDisputes > 0) {
      reasons.push(`يوجد ${openDisputes} نزاعات مالية مفتوحة تتطلب حلاً`);
    }

    if (inFlightOrders > 0) {
      reasons.push(`يوجد ${inFlightOrders} طلبات جارية قيد التجهيز أو الشحن يجب تسليمها أولاً`);
    }

    if (pendingWithdrawals > 0) {
      reasons.push(`يوجد ${pendingWithdrawals} طلبات سحب أرباح جارية قيد المعالجة`);
    }

    if (pendingSettlements > 0) {
      reasons.push(`يوجد ${pendingSettlements} تسويات دورية معلقة قيد الإجراء`);
    }

    if (standing.availableBalance > 0.01) {
      reasons.push(`يوجد رصيد متاح في المحفظة بقيمة ${standing.availableBalance} ${standing.currency} يتطلب التصفية والسحب النهائي قبل إغلاق الحساب`);
    }

    if (standing.pendingBalance > 0.01) {
      reasons.push(`يوجد رصيد قيد التسوية بقيمة ${standing.pendingBalance} ${standing.currency} يجب تصفيته قبل إغلاق الحساب`);
    }

    return {
      eligible: reasons.length === 0,
      reasons,
      outstandingDebt: standing.totalOutstandingLiabilities,
      reservedBalance: standing.totalReservedBalance,
      availableBalance: standing.availableBalance,
      openRefundsCount: openRefunds,
      openDisputesCount: openDisputes,
      inFlightOrdersCount: inFlightOrders,
      pendingWithdrawalsCount: pendingWithdrawals,
      pendingSettlementsCount: pendingSettlements,
      pendingBalance: standing.pendingBalance,
    };
  }

  /**
   * Aggregate KPI dashboard for finance administrators.
   */
  public static async getRiskDashboardKpis(): Promise<{
    totalDebt: number;
    totalReserves: number;
    totalUnsecuredExposure: number;
    restrictedSellersCount: number;
    pausedOrdersCount: number;
    restrictedWithdrawalsCount: number;
    openExceptionsCount: number;
  }> {
    const [
      balancesSum,
      reservesSum,
      restrictedCount,
      riskProfiles,
      openExceptions,
    ] = await Promise.all([
      prisma.sellerBalance.aggregate({
        _sum: { outstandingCommission: true },
      }),
      prisma.sellerReserveAllocation.aggregate({
        where: { status: { in: ['RESERVED', 'EXTENDED', 'DISPUTED'] } },
        _sum: { amount: true },
      }),
      prisma.seller.count({
        where: { isFinanciallyRestricted: true },
      }),
      prisma.sellerRiskProfile.findMany({
        select: {
          newOrdersPaused: true,
          withdrawalsRestricted: true,
          totalUnsecuredExposure: true,
        },
      }),
      prisma.reconciliationException.count({
        where: { status: 'OPEN' },
      }),
    ]);

    const totalDebt = TaxMath.toNumber(balancesSum._sum.outstandingCommission || 0);
    const totalReserves = TaxMath.toNumber(reservesSum._sum.amount || 0);
    const totalUnsecuredExposure = TaxMath.toNumber(
      riskProfiles.reduce(
        (sum, p) => TaxMath.addExact(sum, p.totalUnsecuredExposure || 0),
        new Prisma.Decimal(0)
      )
    );
    const pausedOrdersCount = riskProfiles.filter((p) => p.newOrdersPaused).length;
    const restrictedWithdrawalsCount = riskProfiles.filter((p) => p.withdrawalsRestricted).length;

    return {
      totalDebt,
      totalReserves,
      totalUnsecuredExposure,
      restrictedSellersCount: restrictedCount,
      pausedOrdersCount,
      restrictedWithdrawalsCount,
      openExceptionsCount: openExceptions,
    };
  }

  /**
   * Authoritative Marketplace-Wide Financial Risk Exposure Monitoring (§Phase 9)
   * Tracks aggregate seller liabilities, unrecovered debt, marketplace-funded refunds,
   * active reservations, reserve coverage, daily/monthly limits, and concentration risk.
   */
  public static async getMarketplaceRiskExposure(): Promise<{
    totalSellerRefundLiabilities: number;
    totalUnrecoveredSellerDebt: number;
    totalMarketplaceFundedRefunds: number;
    totalRecoverableMarketplaceExposure: number;
    totalActiveRefundReservations: number;
    totalSellerReserveCoverage: number;
    totalRefundObligationsDue: number;
    dailyMarketplaceFundedAmount: number;
    monthlyMarketplaceFundedAmount: number;
    availableProtectionFundBalance: number;
    controls: {
      maxExposurePerSeller: number;
      maxAggregateOutstandingDebt: number;
      dailyMarketplaceFundedLimit: number;
      monthlyMarketplaceFundedLimit: number;
      isDailyLimitBreached: boolean;
      isMonthlyLimitBreached: boolean;
      isAggregateDebtBreached: boolean;
    };
    exposureAlerts: Array<{
      type: string;
      severity: string;
      message: string;
      details?: any;
    }>;
    topExposedSellers: Array<{
      sellerId: string;
      storeName: string;
      outstandingDebt: number;
      reservedBalance: number;
      riskTier: string;
      isRestricted: boolean;
    }>;
  }> {
    const thresholds = await this.getRiskThresholds();
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [
      refundLiabilitiesAgg,
      allDebtAgg,
      reservesAgg,
      activeLocksCount,
      marketplaceTransactions,
      topSellers,
    ] = await Promise.all([
      // 1. Total outstanding seller refund liabilities
      prisma.sellerOutstanding.aggregate({
        where: {
          sourceType: 'REFUND_LIABILITY',
          status: { in: ['OPEN', 'PARTIALLY_PAID'] },
        },
        _sum: { remainingAmount: true },
        _count: { id: true },
      }),
      // 2. Total unrecovered seller debt (all sources)
      prisma.sellerOutstanding.aggregate({
        where: {
          status: { in: ['OPEN', 'PARTIALLY_PAID'] },
        },
        _sum: { remainingAmount: true },
      }),
      // 3. Total active seller reserves
      prisma.sellerReserveAllocation.aggregate({
        where: { status: { in: ['RESERVED', 'EXTENDED', 'DISPUTED'] } },
        _sum: { amount: true },
      }),
      // 4. Active refund execution locks
      prisma.refundExecutionLock.count({
        where: { status: 'LOCKED' },
      }),
      // 5. Marketplace-funded transactions
      prisma.financialTransaction.findMany({
        where: {
          type: 'REFUND_CUSTOMER',
          direction: 'CREDIT',
          description: { contains: 'تمويل حماية المنصة' },
        },
        select: {
          amount: true,
          createdAt: true,
        },
      }),
      // 6. Top exposed sellers
      prisma.seller.findMany({
        where: {
          outstandings: {
            some: { status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
          },
        },
        include: {
          stores: { select: { name: true }, take: 1 },
          user: { select: { firstName: true, lastName: true } },
          balance: true,
          riskProfile: true,
          outstandings: {
            where: { status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
            select: { remainingAmount: true },
          },
          reserveAllocations: {
            where: { status: { in: ['RESERVED', 'EXTENDED', 'DISPUTED'] } },
            select: { amount: true },
          },
        },
        take: 10,
      }),
    ]);

    const totalSellerRefundLiabilitiesDec = TaxMath.toDecimal(refundLiabilitiesAgg._sum.remainingAmount || 0);
    const totalUnrecoveredSellerDebtDec = TaxMath.toDecimal(allDebtAgg._sum.remainingAmount || 0);
    const totalSellerReserveCoverageDec = TaxMath.toDecimal(reservesAgg._sum.amount || 0);
    const totalActiveRefundReservations = activeLocksCount;

    let totalMarketplaceFundedRefundsDec = new Prisma.Decimal(0);
    let dailyMarketplaceFundedAmountDec = new Prisma.Decimal(0);
    let monthlyMarketplaceFundedAmountDec = new Prisma.Decimal(0);

    for (const tx of marketplaceTransactions) {
      const amtDec = TaxMath.toDecimal(tx.amount || 0);
      totalMarketplaceFundedRefundsDec = TaxMath.addExact(totalMarketplaceFundedRefundsDec, amtDec);
      if (tx.createdAt >= startOfToday) {
        dailyMarketplaceFundedAmountDec = TaxMath.addExact(dailyMarketplaceFundedAmountDec, amtDec);
      }
      if (tx.createdAt >= startOfMonth) {
        monthlyMarketplaceFundedAmountDec = TaxMath.addExact(monthlyMarketplaceFundedAmountDec, amtDec);
      }
    }

    const totalRecoverableMarketplaceExposureDec = TaxMath.nonNegativeExact(
      TaxMath.subtractExact(totalMarketplaceFundedRefundsDec, totalSellerReserveCoverageDec)
    );

    // Configurable Limits
    const maxExposurePerSeller = thresholds.maxExposureLimit || 50000;
    const maxAggregateOutstandingDebt = 1000000; // 1,000,000 YER default configurable cap
    const dailyMarketplaceFundedLimit = 200000;  // 200,000 YER default daily cap
    const monthlyMarketplaceFundedLimit = 1000000; // 1,000,000 YER default monthly cap
    const availableProtectionFundBalanceDec = TaxMath.nonNegativeExact(
      TaxMath.subtractExact(monthlyMarketplaceFundedLimit, monthlyMarketplaceFundedAmountDec)
    );

    const isDailyLimitBreached = dailyMarketplaceFundedAmountDec.gte(dailyMarketplaceFundedLimit);
    const isMonthlyLimitBreached = monthlyMarketplaceFundedAmountDec.gte(monthlyMarketplaceFundedLimit);
    const isAggregateDebtBreached = totalUnrecoveredSellerDebtDec.gte(maxAggregateOutstandingDebt);

    const totalSellerRefundLiabilities = TaxMath.toNumber(totalSellerRefundLiabilitiesDec);
    const totalUnrecoveredSellerDebt = TaxMath.toNumber(totalUnrecoveredSellerDebtDec);
    const totalSellerReserveCoverage = TaxMath.toNumber(totalSellerReserveCoverageDec);
    const totalMarketplaceFundedRefunds = TaxMath.toNumber(totalMarketplaceFundedRefundsDec);
    const totalRecoverableMarketplaceExposure = TaxMath.toNumber(totalRecoverableMarketplaceExposureDec);
    const dailyMarketplaceFundedAmount = TaxMath.toNumber(dailyMarketplaceFundedAmountDec);
    const monthlyMarketplaceFundedAmount = TaxMath.toNumber(monthlyMarketplaceFundedAmountDec);
    const availableProtectionFundBalance = TaxMath.toNumber(availableProtectionFundBalanceDec);

    // Build exposure alerts
    const exposureAlerts: Array<{ type: string; severity: string; message: string; details?: any }> = [];

    if (isDailyLimitBreached) {
      exposureAlerts.push({
        type: 'DAILY_MARKETPLACE_FUNDING_LIMIT_BREACHED',
        severity: 'CRITICAL',
        message: `تم الوصول إلى الحد الأقصى اليومي لتمويل استرجاعات المنصة (${dailyMarketplaceFundedAmount} / ${dailyMarketplaceFundedLimit} ر.ي)`,
        details: { dailyMarketplaceFundedAmount, dailyMarketplaceFundedLimit },
      });
    }

    if (isMonthlyLimitBreached) {
      exposureAlerts.push({
        type: 'MONTHLY_MARKETPLACE_FUNDING_LIMIT_BREACHED',
        severity: 'CRITICAL',
        message: `تم الوصول إلى الحد الأقصى الشهري لتمويل استرجاعات المنصة (${monthlyMarketplaceFundedAmount} / ${monthlyMarketplaceFundedLimit} ر.ي)`,
        details: { monthlyMarketplaceFundedAmount, monthlyMarketplaceFundedLimit },
      });
    }

    if (isAggregateDebtBreached) {
      exposureAlerts.push({
        type: 'AGGREGATE_SELLER_DEBT_LIMIT_BREACHED',
        severity: 'HIGH',
        message: `إجمالي مديونيات التجار غير المحصلة تجاوز السقف الإجمالي المحدد (${totalUnrecoveredSellerDebt} / ${maxAggregateOutstandingDebt} ر.ي)`,
        details: { totalUnrecoveredSellerDebt, maxAggregateOutstandingDebt },
      });
    }

    // Top exposed sellers sorted descending by debt
    const topExposedSellers = topSellers
      .map((s) => {
        const debt = TaxMath.toNumber(
          s.outstandings.reduce((sum, o) => TaxMath.addExact(sum, o.remainingAmount || 0), new Prisma.Decimal(0))
        );
        const res = TaxMath.toNumber(
          s.reserveAllocations.reduce((sum, r) => TaxMath.addExact(sum, r.amount || 0), new Prisma.Decimal(0))
        );
        const name = s.stores[0]?.name || `${s.user?.firstName || ''} ${s.user?.lastName || ''}`.trim() || s.id;
        return {
          sellerId: s.id,
          storeName: name,
          outstandingDebt: debt,
          reservedBalance: res,
          riskTier: s.riskProfile?.riskTier || 'NORMAL',
          isRestricted: s.isFinanciallyRestricted,
        };
      })
      .sort((a, b) => b.outstandingDebt - a.outstandingDebt);

    // Check individual seller concentration alerts
    for (const s of topExposedSellers) {
      if (s.outstandingDebt >= maxExposurePerSeller) {
        exposureAlerts.push({
          type: 'SELLER_EXPOSURE_CAP_BREACHED',
          severity: 'HIGH',
          message: `المتجر [${s.storeName}] تجاوز الحد الأقصى للمديونية الفردية (${s.outstandingDebt} / ${maxExposurePerSeller} ر.ي)`,
          details: { sellerId: s.sellerId, storeName: s.storeName, debt: s.outstandingDebt },
        });
      }
    }

    return {
      totalSellerRefundLiabilities,
      totalUnrecoveredSellerDebt,
      totalMarketplaceFundedRefunds,
      totalRecoverableMarketplaceExposure,
      totalActiveRefundReservations,
      totalSellerReserveCoverage,
      totalRefundObligationsDue: totalSellerRefundLiabilities,
      dailyMarketplaceFundedAmount,
      monthlyMarketplaceFundedAmount,
      availableProtectionFundBalance,
      controls: {
        maxExposurePerSeller,
        maxAggregateOutstandingDebt,
        dailyMarketplaceFundedLimit,
        monthlyMarketplaceFundedLimit,
        isDailyLimitBreached,
        isMonthlyLimitBreached,
        isAggregateDebtBreached,
      },
      exposureAlerts,
      topExposedSellers,
    };
  }
}

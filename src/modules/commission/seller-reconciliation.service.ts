/**
 * SOUQNAA Marketplace — Authoritative Seller Financial Reconciliation Engine
 * Verifies invariants across wallet ledgers, reserves, outstanding liabilities,
 * customer refund credits, and settlement debt recoveries.
 * Version: 2.1.0
 */

import { prisma } from '../../database/prisma';
import { Prisma } from '@prisma/client';
import { AppError } from '../../middleware/error.middleware';
import { TaxMath } from '../tax/tax.math';

export interface ReconciliationSummary {
  runId: string;
  runNumber: string;
  totalSellersChecked: number;
  totalDiscrepancies: number;
  totalExposure: number;
  totalReserves: number;
  totalDebt: number;
  status: string;
  exceptions: Array<{
    sellerId?: string;
    entityType: string;
    entityId?: string;
    severity: string;
    expectedAmount?: number;
    actualAmount?: number;
    discrepancy?: number;
    description: string;
  }>;
  completedAt: Date;
}

export class SellerReconciliationService {
  /**
   * Generates unique run number: REC-YYYYMMDD-XXXX
   */
  private static async generateRunNumber(): Promise<string> {
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const count = await prisma.reconciliationRun.count({
      where: {
        runNumber: { startsWith: `REC-${today}` },
      },
    });
    return `REC-${today}-${String(count + 1).padStart(4, '0')}`;
  }

  /**
   * Executes authoritative, non-destructive reconciliation across all active sellers.
   * Never mutates posted transactions; records exceptions for finance review.
   */
  public static async runReconciliation(adminUserId?: string): Promise<ReconciliationSummary> {
    const runNumber = await this.generateRunNumber();

    const run = await prisma.reconciliationRun.create({
      data: {
        runNumber,
        status: 'RUNNING',
        startedAt: new Date(),
      },
    });

    const exceptions: Array<{
      sellerId?: string;
      entityType: string;
      entityId?: string;
      severity: string;
      expectedAmount?: number;
      actualAmount?: number;
      discrepancy?: number;
      description: string;
    }> = [];

    let totalExposureDec = new Prisma.Decimal(0);
    let totalReservesDec = new Prisma.Decimal(0);
    let totalDebtDec = new Prisma.Decimal(0);

    // Fetch all sellers with balance, outstandings, reserves, and risk profile
    const sellers = await prisma.seller.findMany({
      include: {
        balance: {
          include: {
            transactions: true,
          },
        },
        outstandings: {
          where: { status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
        },
        reserveAllocations: {
          orderBy: { createdAt: 'asc' },
        },
        riskProfile: true,
        codObligations: true,
        sellerOrders: {
          select: {
            id: true,
            status: true,
            sellerPayout: true,
            order: { select: { payment: { select: { method: true } } } },
          },
        },
        settlements: {
          include: {
            items: {
              include: {
                sellerOrder: {
                  select: {
                    id: true,
                    sellerPayout: true,
                    order: { select: { payment: { select: { method: true } } } },
                  },
                },
              },
            },
            debtRecoveryAllocations: true,
          },
        },
        withdrawals: true,
      },
    });

    for (const seller of sellers) {
      // 1. Invariant: Sum of open outstandings remainingAmount == SellerBalance.outstandingCommission
      const sumOutstandingsDec = seller.outstandings.reduce(
        (sum, o) => TaxMath.addExact(sum, o.remainingAmount || 0),
        new Prisma.Decimal(0)
      );
      totalDebtDec = TaxMath.addExact(totalDebtDec, sumOutstandingsDec);

      const balanceOutstandingDec = TaxMath.toDecimal(seller.balance?.outstandingCommission ?? 0);
      const driftOutstandingDec = TaxMath.subtractExact(sumOutstandingsDec, balanceOutstandingDec).abs();

      if (driftOutstandingDec.gt(0.05)) {
        const sumOutstandings = TaxMath.toNumber(sumOutstandingsDec);
        const balanceOutstanding = TaxMath.toNumber(balanceOutstandingDec);
        exceptions.push({
          sellerId: seller.id,
          entityType: 'SELLER_OUTSTANDING',
          entityId: seller.balance?.id,
          severity: driftOutstandingDec.gt(1000) ? 'HIGH' : 'MEDIUM',
          expectedAmount: sumOutstandings,
          actualAmount: balanceOutstanding,
          discrepancy: TaxMath.toNumber(TaxMath.subtractExact(balanceOutstandingDec, sumOutstandingsDec)),
          description: `عدم تطابق بين مجموع مطالبات المديونية المفتوحة (${sumOutstandings} ر.ي) ورصيد المديونية المسجل بالمحفظة (${balanceOutstanding} ر.ي)`,
        });
      }

      // 2. Invariant: Sum of active SellerReserveAllocation == SellerRiskProfile.totalReservedBalance
      const sumReservesDec = seller.reserveAllocations
        .filter((r) => ['RESERVED', 'EXTENDED', 'DISPUTED'].includes(r.status))
        .reduce(
        (sum, r) => TaxMath.addExact(sum, r.amount || 0),
        new Prisma.Decimal(0)
      );
      totalReservesDec = TaxMath.addExact(totalReservesDec, sumReservesDec);

      const profileReservedDec = TaxMath.toDecimal(seller.riskProfile?.totalReservedBalance ?? 0);
      const driftReservesDec = TaxMath.subtractExact(sumReservesDec, profileReservedDec).abs();

      if (driftReservesDec.gt(0.05)) {
        const sumReserves = TaxMath.toNumber(sumReservesDec);
        const profileReserved = TaxMath.toNumber(profileReservedDec);
        exceptions.push({
          sellerId: seller.id,
          entityType: 'RESERVE_ALLOCATION',
          entityId: seller.riskProfile?.id,
          severity: driftReservesDec.gt(1000) ? 'HIGH' : 'LOW',
          expectedAmount: sumReserves,
          actualAmount: profileReserved,
          discrepancy: TaxMath.toNumber(TaxMath.subtractExact(profileReservedDec, sumReservesDec)),
          description: `عدم تطابق بين مجموع الاحتياطيات المحجوزة (${sumReserves} ر.ي) ومسجل ملف المخاطر (${profileReserved} ر.ي)`,
        });
      }

      // 3. Invariant: Available balance must NEVER be negative
      const availableDec = TaxMath.toDecimal(seller.balance?.availableBalance ?? 0);
      if (availableDec.lt(-0.01)) {
        const available = TaxMath.toNumber(availableDec);
        exceptions.push({
          sellerId: seller.id,
          entityType: 'WALLET_LEDGER',
          entityId: seller.balance?.id,
          severity: 'CRITICAL',
          expectedAmount: 0,
          actualAmount: available,
          discrepancy: available,
          description: `رصيد المحفظة المتاح سالب (${available} ر.ي)، وهو ما يخالف قواعد النزاهة المحاسبية`,
        });
      }

      // 4. Invariant: Independent double-entry ledger verification
      if (seller.balance?.transactions && seller.balance.transactions.length > 0) {
        // Legacy informational prepaid COMMISSION rows were recorded even though prepaid
        // sellerOrder.sellerPayout was already net of commission (availableBalance was NOT
        // decremented for them). Identify them strictly without mutating history.
        const prepaidOrderIds = new Set(
          (seller.sellerOrders || [])
            .filter((so: any) => so.order?.payment?.method && so.order.payment.method !== 'CASH_ON_DELIVERY')
            .map((so: any) => so.id)
        );
        const codOrderIdsForSeller = new Set(
          (seller.codObligations || [])
            .map((c: any) => c.sellerOrderId)
            .filter(Boolean)
        );
        const orderCreditRefIds = new Set(
          seller.balance.transactions
            .filter((tx: any) => tx.type === 'CREDIT' && tx.referenceId)
            .map((tx: any) => tx.referenceId)
        );

        const ledgerNetDec = seller.balance.transactions.reduce((sum: Prisma.Decimal, tx: any) => {
          // SellerTransaction.amount is signed. OUTSTANDING_PAYMENT records
          // liability movements and do not change availableBalance.
          if (tx.type === 'COMMISSION') {
            const isLegacyPrepaidInformational =
              Boolean(tx.referenceId) &&
              prepaidOrderIds.has(tx.referenceId) &&
              !codOrderIdsForSeller.has(tx.referenceId) &&
              orderCreditRefIds.has(tx.referenceId);
            if (isLegacyPrepaidInformational) {
              return sum;
            }
          }
          if (['CREDIT', 'REFUND', 'WITHDRAWAL', 'DEBIT', 'COMMISSION'].includes(tx.type)) {
            return TaxMath.addExact(sum, tx.amount);
          }
          return sum;
        }, new Prisma.Decimal(0));

        const driftLedgerDec = TaxMath.subtractExact(availableDec, ledgerNetDec).abs();
        if (driftLedgerDec.gt(0.05)) {
          const available = TaxMath.toNumber(availableDec);
          const ledgerNet = TaxMath.toNumber(ledgerNetDec);
          exceptions.push({
            sellerId: seller.id,
            entityType: 'WALLET_LEDGER',
            entityId: seller.balance.id,
            severity: driftLedgerDec.gt(1000) ? 'HIGH' : 'MEDIUM',
            expectedAmount: ledgerNet,
            actualAmount: available,
            discrepancy: TaxMath.toNumber(TaxMath.subtractExact(availableDec, ledgerNetDec)),
            description: `انحراف بين رصيد المحفظة المسجل (${available} ر.ي) وصافي حركة قيود الأستاذ العام (${ledgerNetDec.toFixed(2)} ر.ي)`,
          });
        }
      }

      // 4b. Invariant: Pending balance vs sum of active undelivered seller orders
      const activeUndeliveredOrdersDec = (seller.sellerOrders || [])
        .filter((so: any) =>
          ['PENDING', 'CONFIRMED', 'PROCESSING', 'READY_TO_SHIP', 'SHIPPED', 'CANCELLATION_REQUESTED'].includes(so.status)
        )
        .reduce((sum: Prisma.Decimal, so: any) => TaxMath.addExact(sum, so.sellerPayout || 0), new Prisma.Decimal(0));
      const pendingBalanceDec = TaxMath.toDecimal(seller.balance?.pendingBalance ?? 0);
      const pendingDriftDec = TaxMath.subtractExact(pendingBalanceDec, activeUndeliveredOrdersDec);
      if (pendingDriftDec.abs().gt(0.05)) {
        exceptions.push({
          sellerId: seller.id,
          entityType: 'PENDING_BALANCE',
          entityId: seller.balance?.id,
          severity: pendingDriftDec.abs().gt(1000) ? 'HIGH' : 'MEDIUM',
          expectedAmount: TaxMath.toNumber(activeUndeliveredOrdersDec),
          actualAmount: TaxMath.toNumber(pendingBalanceDec),
          discrepancy: TaxMath.toNumber(pendingDriftDec),
          description: `عدم تطابق الرصيد قيد التسوية (${TaxMath.toNumber(pendingBalanceDec)} ر.ي) مع مجموع الطلبات النشطة غير المسلمة (${TaxMath.toNumber(activeUndeliveredOrdersDec)} ر.ي)`,
        });
      }

      // 4c. Overdue mature reserves detection (informational for finance ops)
      const nowForReserves = new Date();
      const overdueReserves = seller.reserveAllocations.filter(
        (r) => ['RESERVED', 'EXTENDED', 'DISPUTED'].includes(r.status) && r.releaseEligibleAt <= nowForReserves
      );
      if (overdueReserves.length > 0) {
        const overdueTotalDec = overdueReserves.reduce(
          (sum: Prisma.Decimal, r: any) => TaxMath.addExact(sum, r.amount || 0),
          new Prisma.Decimal(0)
        );
        exceptions.push({
          sellerId: seller.id,
          entityType: 'OVERDUE_RESERVE',
          entityId: seller.id,
          severity: 'MEDIUM',
          expectedAmount: 0,
          actualAmount: TaxMath.toNumber(overdueTotalDec),
          discrepancy: TaxMath.toNumber(overdueTotalDec),
          description: `توجد ${overdueReserves.length} مخصصات احتياطي منتهية فترة الحجز ولم يُفرج عنها بعد بإجمالي ${TaxMath.toNumber(overdueTotalDec)} ر.ي`,
        });
      }

      // 5. Settlement line, debt-recovery, and actual payout reconciliation.
      for (const settlement of seller.settlements) {
        if (settlement.status !== 'COMPLETED') continue;

        const itemNetDec = settlement.items.reduce(
          (sum: Prisma.Decimal, item: any) => TaxMath.addExact(sum, item.netSellerAmount || 0),
          new Prisma.Decimal(0)
        );
        const componentPayableDec = TaxMath.nonNegativeExact(
          TaxMath.subtractExact(
            TaxMath.subtractExact(settlement.netSettlementAmount, settlement.reserveAmount),
            settlement.debtRecoveredAmount
          )
        );
        const allocatedDebtDec = settlement.debtRecoveryAllocations.reduce(
          (sum: Prisma.Decimal, allocation: any) => TaxMath.addExact(sum, allocation.amount || 0),
          new Prisma.Decimal(0)
        );
        for (const [category, expectedDec, actualDec] of [
          ['SETTLEMENT_ITEMS', TaxMath.toDecimal(settlement.netSettlementAmount), itemNetDec],
          ['SETTLEMENT_PAYABLE', componentPayableDec, TaxMath.toDecimal(settlement.payableSettlementAmount)],
          ['SETTLEMENT_DEBT_RECOVERY', TaxMath.toDecimal(settlement.debtRecoveredAmount), allocatedDebtDec],
        ] as Array<[string, Prisma.Decimal, Prisma.Decimal]>) {
          const differenceDec = TaxMath.subtractExact(actualDec, expectedDec);
          if (differenceDec.abs().gt(0.05)) {
            exceptions.push({
              sellerId: seller.id,
              entityType: category,
              entityId: settlement.id,
              severity: 'CRITICAL',
              expectedAmount: TaxMath.toNumber(expectedDec),
              actualAmount: TaxMath.toNumber(actualDec),
              discrepancy: TaxMath.toNumber(differenceDec),
              description: `توجد فجوة بين قيمة التسوية المسجلة والقيود أو البنود المرتبطة بها (${settlement.settlementNumber}).`,
            });
          }
        }

        const incompleteItems = settlement.items.filter((item: any) => !item.sellerOrder);
        if (incompleteItems.length > 0) {
          exceptions.push({
            sellerId: seller.id,
            entityType: 'SETTLEMENT_PAYOUT',
            entityId: settlement.id,
            severity: 'UNVERIFIABLE',
            expectedAmount: TaxMath.toNumber(settlement.payableSettlementAmount),
            description: `تعذر تحديد الطلبات الأصلية لبعض بنود التسوية القديمة (${settlement.settlementNumber}).`,
          });
          continue;
        }

        const itemOrderIds = settlement.items.map((item: any) => item.sellerOrder.id);
        const priorOrderCreditsDec = seller.balance?.transactions
          .filter((tx: any) => tx.type === 'CREDIT' && itemOrderIds.includes(tx.referenceId))
          .reduce((sum: Prisma.Decimal, tx: any) => TaxMath.addExact(sum, tx.amount), new Prisma.Decimal(0))
          ?? new Prisma.Decimal(0);
        const codCoveredDec = settlement.items
          .filter((item: any) => item.sellerOrder.order?.payment?.method === 'CASH_ON_DELIVERY')
          .reduce((sum: Prisma.Decimal, item: any) => TaxMath.addExact(sum, item.sellerOrder.sellerPayout || 0), new Prisma.Decimal(0));
        const expectedPayoutDec = TaxMath.nonNegativeExact(
          TaxMath.subtractExact(TaxMath.subtractExact(settlement.payableSettlementAmount, priorOrderCreditsDec), codCoveredDec)
        );
        const actualPayoutDec = seller.balance?.transactions
          .filter((tx: any) => tx.type === 'CREDIT' && tx.referenceId === settlement.id)
          .reduce((sum: Prisma.Decimal, tx: any) => TaxMath.addExact(sum, tx.amount), new Prisma.Decimal(0))
          ?? new Prisma.Decimal(0);
        const payoutDifferenceDec = TaxMath.subtractExact(actualPayoutDec, expectedPayoutDec);
        if (payoutDifferenceDec.abs().gt(0.05)) {
          exceptions.push({
            sellerId: seller.id,
            entityType: 'SETTLEMENT_PAYOUT',
            entityId: settlement.id,
            severity: 'CRITICAL',
            expectedAmount: TaxMath.toNumber(expectedPayoutDec),
            actualAmount: TaxMath.toNumber(actualPayoutDec),
            discrepancy: TaxMath.toNumber(payoutDifferenceDec),
            description: `لا يطابق قيد الإيداع الفعلي المبلغ المستحق بعد خصم ما سبق صرفه وطلبات الدفع النقدي (${settlement.settlementNumber}).`,
          });
        }
      }

      // Every withdrawal request debits the wallet once; rejected requests
      // retain that immutable debit plus a separate refund credit.
      for (const withdrawal of seller.withdrawals) {
        const withdrawalDebitDec = seller.balance?.transactions
          .filter((tx: any) => tx.type === 'WITHDRAWAL' && tx.referenceId === withdrawal.id)
          .reduce((sum: Prisma.Decimal, tx: any) => TaxMath.addExact(sum, TaxMath.toDecimal(tx.amount).abs()), new Prisma.Decimal(0))
          ?? new Prisma.Decimal(0);
        const withdrawalAmountDec = TaxMath.toDecimal(withdrawal.amount);
        const differenceDec = TaxMath.subtractExact(withdrawalDebitDec, withdrawalAmountDec);
        if (differenceDec.abs().gt(0.05)) {
          exceptions.push({
            sellerId: seller.id,
            entityType: 'WITHDRAWAL_LEDGER',
            entityId: withdrawal.id,
            severity: 'HIGH',
            expectedAmount: TaxMath.toNumber(withdrawalAmountDec),
            actualAmount: TaxMath.toNumber(withdrawalDebitDec),
            discrepancy: TaxMath.toNumber(differenceDec),
            description: `طلب السحب لا يطابق خصم المحفظة المرتبط به (${withdrawal.id}).`,
          });
        }
      }

      // 5. Invariant: COD Financial Obligation Mathematical Conservation:
      // Outstanding = Original Obligation - Wallet Deductions - Verified Payments + Reversals
      if (seller.codObligations && seller.codObligations.length > 0) {
        const orderIdsSeen = new Set<string>();

        for (const cod of seller.codObligations) {
          // A. Duplicate deduction detection
          if (cod.sellerOrderId) {
            if (orderIdsSeen.has(cod.sellerOrderId) && cod.status !== 'REVERSED') {
              exceptions.push({
                sellerId: seller.id,
                entityType: 'COD_OBLIGATION',
                entityId: cod.id,
                severity: 'CRITICAL',
                expectedAmount: 1,
                actualAmount: 2,
                discrepancy: 1,
                description: `تكرار غير مصرح به في خصم أو قيد التزام COD لنفس الطلب [${cod.sellerOrderId}]`,
              });
            }
            orderIdsSeen.add(cod.sellerOrderId);
          }

          // B. Mathematical conservation per obligation
          if (cod.status !== 'REVERSED') {
            const expectedOutstandingDec = TaxMath.nonNegativeExact(
              TaxMath.subtractExact(TaxMath.subtractExact(cod.obligationAmount, cod.walletDeduction), cod.verifiedPaymentAmount)
            );
            const actualOutstandingDec = TaxMath.toDecimal(cod.outstandingAmount || 0).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
            const driftCodDec = TaxMath.subtractExact(expectedOutstandingDec, actualOutstandingDec).abs();

            if (driftCodDec.gt(0.05)) {
              const expectedOutstanding = TaxMath.toNumber(expectedOutstandingDec);
              const actualOutstanding = TaxMath.toNumber(actualOutstandingDec);
              exceptions.push({
                sellerId: seller.id,
                entityType: 'COD_OBLIGATION',
                entityId: cod.id,
                severity: driftCodDec.gt(1000) ? 'HIGH' : 'MEDIUM',
                expectedAmount: expectedOutstanding,
                actualAmount: actualOutstanding,
                discrepancy: TaxMath.toNumber(TaxMath.subtractExact(actualOutstandingDec, expectedOutstandingDec)),
                description: `عدم تطابق في معادلة رصيد التزام COD [${cod.obligationNumber}]: المتوقع (${expectedOutstanding} ر.ي) والمسجل (${actualOutstanding} ر.ي)`,
              });
            }

            // C. Invariant: Settled obligation must have outstandingAmount == 0
            if (cod.status === 'SETTLED' && actualOutstandingDec.gt(0.01)) {
              const actualOutstanding = TaxMath.toNumber(actualOutstandingDec);
              exceptions.push({
                sellerId: seller.id,
                entityType: 'COD_OBLIGATION',
                entityId: cod.id,
                severity: 'HIGH',
                expectedAmount: 0,
                actualAmount: actualOutstanding,
                discrepancy: actualOutstanding,
                description: `التزام COD [${cod.obligationNumber}] مؤشر كـ SETTLED ولكن رصيده المتبقي غير مصفّر (${actualOutstanding} ر.ي)`,
              });
            }

            // D. Invariant: Wallet deduction must be backed by a SellerTransaction
            const walletDeductionDec = TaxMath.toDecimal(cod.walletDeduction);
            if (walletDeductionDec.gt(0) && seller.balance?.transactions) {
              const hasMatchingTx = seller.balance.transactions.some(
                (t: any) =>
                  (t.type === 'COMMISSION' || t.type === 'DEBIT') &&
                  TaxMath.toDecimal(t.amount).abs().minus(walletDeductionDec).abs().lt(0.05)
              );
              if (!hasMatchingTx) {
                const walletDeduction = TaxMath.toNumber(walletDeductionDec);
                exceptions.push({
                  sellerId: seller.id,
                  entityType: 'WALLET_LEDGER',
                  entityId: cod.id,
                  severity: 'HIGH',
                  expectedAmount: walletDeduction,
                  actualAmount: 0,
                  discrepancy: walletDeduction,
                  description: `استقطاع محفظة بقيمة (${walletDeduction} ر.ي) لالتزام COD [${cod.obligationNumber}] غير مقيد بدفتر الأستاذ العام`,
                });
              }
            }
          }
        }
      }

      // 6. Calculate Net Exposure
      const unsecuredExposureDec = TaxMath.nonNegativeExact(TaxMath.subtractExact(sumOutstandingsDec, sumReservesDec));
      totalExposureDec = TaxMath.addExact(totalExposureDec, unsecuredExposureDec);
    }

    const totalExposure = TaxMath.toNumber(totalExposureDec);
    const totalReserves = TaxMath.toNumber(totalReservesDec);
    const totalDebt = TaxMath.toNumber(totalDebtDec);

    // Persist all exceptions linked to this run
    if (exceptions.length > 0) {
      await prisma.reconciliationException.createMany({
        data: exceptions.map((e) => ({
          runId: run.id,
          sellerId: e.sellerId || null,
          entityType: e.entityType,
          entityId: e.entityId || null,
          severity: e.severity,
          status: 'OPEN',
          expectedAmount: e.expectedAmount || null,
          actualAmount: e.actualAmount || null,
          discrepancy: e.discrepancy || null,
          description: e.description,
        })),
      });
    }

    const finalStatus = exceptions.length === 0 ? 'COMPLETED' : 'COMPLETED_WITH_EXCEPTIONS';

    await prisma.reconciliationRun.update({
      where: { id: run.id },
      data: {
        status: finalStatus,
        totalSellersChecked: sellers.length,
        totalDiscrepancies: exceptions.length,
        totalExposure,
        totalReserves,
        totalDebt,
        completedAt: new Date(),
        summary: JSON.stringify({
          adminUserId: adminUserId || 'SYSTEM',
          criticalCount: exceptions.filter((e) => e.severity === 'CRITICAL').length,
          highCount: exceptions.filter((e) => e.severity === 'HIGH').length,
          mediumCount: exceptions.filter((e) => e.severity === 'MEDIUM').length,
          lowCount: exceptions.filter((e) => e.severity === 'LOW').length,
        }),
      },
    });

    // Record audit log
    let validUserId: string | null = null;
    if (adminUserId && adminUserId !== 'SYSTEM' && adminUserId !== 'AUTOMATED_TEST_SUITE') {
      const userExists = await prisma.user.findUnique({
        where: { id: adminUserId },
        select: { id: true },
      });
      if (userExists) validUserId = userExists.id;
    }

    await prisma.auditLog.create({
      data: {
        userId: validUserId,
        action: 'FINANCIAL_RECONCILIATION_RUN',
        resource: 'finance',
        details: JSON.stringify({
          runNumber,
          actor: adminUserId || 'SYSTEM',
          totalSellersChecked: sellers.length,
          exceptionsCount: exceptions.length,
          totalExposure,
          totalReserves,
          totalDebt,
          timestamp: new Date().toISOString(),
        }),
      },
    });

    return {
      runId: run.id,
      runNumber,
      totalSellersChecked: sellers.length,
      totalDiscrepancies: exceptions.length,
      totalExposure,
      totalReserves,
      totalDebt,
      status: finalStatus,
      exceptions,
      completedAt: new Date(),
    };
  }

  /**
   * Resolves a reconciliation exception with documented administrative corrective action.
   */
  public static async resolveException(
    adminUserId: string,
    exceptionId: string,
    resolutionNotes: string
  ): Promise<any> {
    if (!resolutionNotes || !resolutionNotes.trim()) {
      throw new AppError('ملاحظات معالجة وتسوية الفارق المالي مطلوبة إجبارياً', 400);
    }

    const exception = await prisma.reconciliationException.findUnique({
      where: { id: exceptionId },
    });
    if (!exception) {
      throw new AppError('سجل الفارق المالي غير موجود', 404);
    }

    const updated = await prisma.reconciliationException.update({
      where: { id: exceptionId },
      data: {
        status: 'RESOLVED',
        resolvedByAdminId: adminUserId,
        resolvedAt: new Date(),
        resolutionNotes: resolutionNotes.trim(),
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: adminUserId,
        action: 'RECONCILIATION_EXCEPTION_RESOLVED',
        resource: 'finance',
        details: JSON.stringify({
          exceptionId,
          sellerId: exception.sellerId,
          resolutionNotes: resolutionNotes.trim(),
          timestamp: new Date().toISOString(),
        }),
      },
    });

    return updated;
  }
}

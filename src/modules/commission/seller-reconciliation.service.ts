/**
 * SOUQNAA Marketplace — Authoritative Seller Financial Reconciliation Engine
 * Verifies invariants across wallet ledgers, reserves, outstanding liabilities,
 * customer refund credits, and settlement debt recoveries.
 * Version: 2.1.0
 */

import { prisma } from '../../database/prisma';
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

    let totalExposure = 0;
    let totalReserves = 0;
    let totalDebt = 0;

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
      const sumOutstandings = seller.outstandings.reduce(
        (sum, o) => TaxMath.add(sum, o.remainingAmount || 0),
        0
      );
      totalDebt += sumOutstandings;

      const balanceOutstanding = seller.balance?.outstandingCommission ?? 0;
      const driftOutstanding = Math.abs(sumOutstandings - balanceOutstanding);

      if (driftOutstanding > 0.05) {
        exceptions.push({
          sellerId: seller.id,
          entityType: 'SELLER_OUTSTANDING',
          entityId: seller.balance?.id,
          severity: driftOutstanding > 1000 ? 'HIGH' : 'MEDIUM',
          expectedAmount: sumOutstandings,
          actualAmount: balanceOutstanding,
          discrepancy: parseFloat((balanceOutstanding - sumOutstandings).toFixed(2)),
          description: `عدم تطابق بين مجموع مطالبات المديونية المفتوحة (${sumOutstandings} ر.ي) ورصيد المديونية المسجل بالمحفظة (${balanceOutstanding} ر.ي)`,
        });
      }

      // 2. Invariant: Sum of active SellerReserveAllocation == SellerRiskProfile.totalReservedBalance
      const sumReserves = seller.reserveAllocations
        .filter((r) => ['RESERVED', 'EXTENDED', 'DISPUTED'].includes(r.status))
        .reduce(
        (sum, r) => TaxMath.add(sum, r.amount || 0),
        0
      );
      totalReserves += sumReserves;

      const profileReserved = seller.riskProfile?.totalReservedBalance ?? 0;
      const driftReserves = Math.abs(sumReserves - profileReserved);

      if (driftReserves > 0.05) {
        exceptions.push({
          sellerId: seller.id,
          entityType: 'RESERVE_ALLOCATION',
          entityId: seller.riskProfile?.id,
          severity: driftReserves > 1000 ? 'HIGH' : 'LOW',
          expectedAmount: sumReserves,
          actualAmount: profileReserved,
          discrepancy: parseFloat((profileReserved - sumReserves).toFixed(2)),
          description: `عدم تطابق بين مجموع الاحتياطيات المحجوزة (${sumReserves} ر.ي) ومسجل ملف المخاطر (${profileReserved} ر.ي)`,
        });
      }

      // 3. Invariant: Available balance must NEVER be negative
      const available = seller.balance?.availableBalance ?? 0;
      if (available < -0.01) {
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
        const ledgerNet = seller.balance.transactions.reduce((sum: number, tx: any) => {
          // SellerTransaction.amount is signed. OUTSTANDING_PAYMENT records
          // liability movements and do not change availableBalance.
          if (['CREDIT', 'REFUND', 'WITHDRAWAL', 'DEBIT', 'COMMISSION'].includes(tx.type)) {
            return TaxMath.add(sum, tx.amount);
          }
          return sum;
        }, 0);

        const driftLedger = Math.abs(available - ledgerNet);
        if (driftLedger > 0.05) {
          exceptions.push({
            sellerId: seller.id,
            entityType: 'WALLET_LEDGER',
            entityId: seller.balance.id,
            severity: driftLedger > 1000 ? 'HIGH' : 'MEDIUM',
            expectedAmount: parseFloat(ledgerNet.toFixed(2)),
            actualAmount: parseFloat(available.toFixed(2)),
            discrepancy: parseFloat((available - ledgerNet).toFixed(2)),
            description: `انحراف بين رصيد المحفظة المسجل (${available} ر.ي) وصافي حركة قيود الأستاذ العام (${ledgerNet.toFixed(2)} ر.ي)`,
          });
        }
      }

      // 5. Settlement line, debt-recovery, and actual payout reconciliation.
      for (const settlement of seller.settlements) {
        if (settlement.status !== 'COMPLETED') continue;

        const itemNet = settlement.items.reduce(
          (sum: number, item: any) => TaxMath.add(sum, item.netSellerAmount || 0),
          0
        );
        const componentPayable = Math.max(
          0,
          TaxMath.subtract(
            TaxMath.subtract(settlement.netSettlementAmount, settlement.reserveAmount),
            settlement.debtRecoveredAmount
          )
        );
        const allocatedDebt = settlement.debtRecoveryAllocations.reduce(
          (sum: number, allocation: any) => TaxMath.add(sum, allocation.amount || 0),
          0
        );
        for (const [category, expected, actual] of [
          ['SETTLEMENT_ITEMS', settlement.netSettlementAmount, itemNet],
          ['SETTLEMENT_PAYABLE', componentPayable, settlement.payableSettlementAmount],
          ['SETTLEMENT_DEBT_RECOVERY', settlement.debtRecoveredAmount, allocatedDebt],
        ] as Array<[string, number, number]>) {
          const difference = TaxMath.subtract(actual, expected);
          if (Math.abs(difference) > 0.05) {
            exceptions.push({
              sellerId: seller.id,
              entityType: category,
              entityId: settlement.id,
              severity: 'CRITICAL',
              expectedAmount: expected,
              actualAmount: actual,
              discrepancy: difference,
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
            expectedAmount: settlement.payableSettlementAmount,
            description: `تعذر تحديد الطلبات الأصلية لبعض بنود التسوية القديمة (${settlement.settlementNumber}).`,
          });
          continue;
        }

        const itemOrderIds = settlement.items.map((item: any) => item.sellerOrder.id);
        const priorOrderCredits = seller.balance?.transactions
          .filter((tx: any) => tx.type === 'CREDIT' && itemOrderIds.includes(tx.referenceId))
          .reduce((sum: number, tx: any) => TaxMath.add(sum, tx.amount), 0) ?? 0;
        const codCovered = settlement.items
          .filter((item: any) => item.sellerOrder.order?.payment?.method === 'CASH_ON_DELIVERY')
          .reduce((sum: number, item: any) => TaxMath.add(sum, item.sellerOrder.sellerPayout || 0), 0);
        const expectedPayout = Math.max(
          0,
          TaxMath.subtract(TaxMath.subtract(settlement.payableSettlementAmount, priorOrderCredits), codCovered)
        );
        const actualPayout = seller.balance?.transactions
          .filter((tx: any) => tx.type === 'CREDIT' && tx.referenceId === settlement.id)
          .reduce((sum: number, tx: any) => TaxMath.add(sum, tx.amount), 0) ?? 0;
        const payoutDifference = TaxMath.subtract(actualPayout, expectedPayout);
        if (Math.abs(payoutDifference) > 0.05) {
          exceptions.push({
            sellerId: seller.id,
            entityType: 'SETTLEMENT_PAYOUT',
            entityId: settlement.id,
            severity: 'CRITICAL',
            expectedAmount: expectedPayout,
            actualAmount: actualPayout,
            discrepancy: payoutDifference,
            description: `لا يطابق قيد الإيداع الفعلي المبلغ المستحق بعد خصم ما سبق صرفه وطلبات الدفع النقدي (${settlement.settlementNumber}).`,
          });
        }
      }

      // Every withdrawal request debits the wallet once; rejected requests
      // retain that immutable debit plus a separate refund credit.
      for (const withdrawal of seller.withdrawals) {
        const withdrawalDebit = seller.balance?.transactions
          .filter((tx: any) => tx.type === 'WITHDRAWAL' && tx.referenceId === withdrawal.id)
          .reduce((sum: number, tx: any) => TaxMath.add(sum, Math.abs(tx.amount)), 0) ?? 0;
        const difference = TaxMath.subtract(withdrawalDebit, withdrawal.amount);
        if (Math.abs(difference) > 0.05) {
          exceptions.push({
            sellerId: seller.id,
            entityType: 'WITHDRAWAL_LEDGER',
            entityId: withdrawal.id,
            severity: 'HIGH',
            expectedAmount: withdrawal.amount,
            actualAmount: withdrawalDebit,
            discrepancy: difference,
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
            const expectedOutstanding = Math.max(
              0,
              parseFloat((cod.obligationAmount - cod.walletDeduction - cod.verifiedPaymentAmount).toFixed(2))
            );
            const actualOutstanding = parseFloat((cod.outstandingAmount || 0).toFixed(2));
            const driftCod = Math.abs(expectedOutstanding - actualOutstanding);

            if (driftCod > 0.05) {
              exceptions.push({
                sellerId: seller.id,
                entityType: 'COD_OBLIGATION',
                entityId: cod.id,
                severity: driftCod > 1000 ? 'HIGH' : 'MEDIUM',
                expectedAmount: expectedOutstanding,
                actualAmount: actualOutstanding,
                discrepancy: parseFloat((actualOutstanding - expectedOutstanding).toFixed(2)),
                description: `عدم تطابق في معادلة رصيد التزام COD [${cod.obligationNumber}]: المتوقع (${expectedOutstanding} ر.ي) والمسجل (${actualOutstanding} ر.ي)`,
              });
            }

            // C. Invariant: Settled obligation must have outstandingAmount == 0
            if (cod.status === 'SETTLED' && actualOutstanding > 0.01) {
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
            if (cod.walletDeduction > 0 && seller.balance?.transactions) {
              const hasMatchingTx = seller.balance.transactions.some(
                (t: any) =>
                  (t.type === 'COMMISSION' || t.type === 'DEBIT') &&
                  Math.abs(Math.abs(t.amount) - cod.walletDeduction) < 0.05
              );
              if (!hasMatchingTx) {
                exceptions.push({
                  sellerId: seller.id,
                  entityType: 'WALLET_LEDGER',
                  entityId: cod.id,
                  severity: 'HIGH',
                  expectedAmount: cod.walletDeduction,
                  actualAmount: 0,
                  discrepancy: cod.walletDeduction,
                  description: `استقطاع محفظة بقيمة (${cod.walletDeduction} ر.ي) لالتزام COD [${cod.obligationNumber}] غير مقيد بدفتر الأستاذ العام`,
                });
              }
            }
          }
        }
      }

      // 6. Calculate Net Exposure
      const unsecuredExposure = Math.max(0, sumOutstandings - sumReserves);
      totalExposure += unsecuredExposure;
    }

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

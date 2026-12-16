import { prisma } from '../../database/prisma';
import { AppError } from '../../middleware/error.middleware';
import { WalletTxType, WalletTxStatus, NotificationType, Prisma } from '@prisma/client';
import { notificationEventBus } from '../notifications/services/event-bus';
import { NotificationEventFactory } from '../notifications/events/domain-events';
import { parseYERAmount } from '../../utils/non-negative-money.util';
import { TaxMath } from '../tax/tax.math';
import { enqueueAdminWorkflowEventInTransaction, deliverQueuedAdminWorkflowNotifications } from '../notifications/services/admin-workflow-notification.service';
import { NotificationCategory } from '../notifications/notification.types';

export class CustomerWalletService {
  /**
   * Retrieves or creates a customer internal wallet account.
   */
  static async getOrCreateAccount(userId: string, txClient?: any) {
    const db = txClient || prisma;
    let account = await db.walletAccount.findUnique({
      where: { userId },
    });

    if (!account) {
      account = await db.walletAccount.create({
        data: {
          userId,
          currency: 'YER',
          availableBalance: 0.0,
          pendingBalance: 0.0,
        },
      });
    }

    return account;
  }

  /**
   * Retrieves wallet summary and computes ledger-derived authoritative balance.
   */
  static async getAccountDetails(userId: string) {
    const account = await this.getOrCreateAccount(userId);

    // Compute balance from immutable ledger entries to ensure financial consistency
    const ledgerAggregates = await prisma.$queryRaw<Array<{ direction: string; totalAmount: string }>>`
      SELECT "direction",
             COALESCE(SUM("amount"::text::numeric), 0)::text AS "totalAmount"
      FROM "WalletLedgerEntry"
      WHERE "walletAccountId" = ${account.id}
        AND "status" = ${WalletTxStatus.COMPLETED}::"WalletTxStatus"
      GROUP BY "direction"
    `;

    let totalCredits = new Prisma.Decimal(0);
    let totalDebits = new Prisma.Decimal(0);
    for (const agg of ledgerAggregates) {
      if (agg.direction === 'CREDIT') totalCredits = new Prisma.Decimal(agg.totalAmount);
      else if (agg.direction === 'DEBIT') totalDebits = new Prisma.Decimal(agg.totalAmount);
    }

    const ledgerBalance = totalCredits.minus(totalDebits);
    const cachedBalance = new Prisma.Decimal(account.availableBalance.toString());
    const balanceDifference = cachedBalance.minus(ledgerBalance);

    const totalTransactions = await prisma.walletTransaction.count({
      where: { walletAccountId: account.id },
    });

    return {
      accountId: account.id,
      userId: account.userId,
      currency: account.currency,
      availableBalance: account.availableBalance,
      pendingBalance: account.pendingBalance,
      totalCredits: TaxMath.toNumber(totalCredits),
      totalDebits: TaxMath.toNumber(totalDebits),
      ledgerBalanceExact: ledgerBalance.toString(),
      balanceDifferenceExact: balanceDifference.toString(),
      totalTransactions,
      ledgerConsistent: cachedBalance.equals(ledgerBalance),
    };
  }

  /**
   * Retrieves paginated transaction history.
   */
  static async getTransactions(
    userId: string,
    params: { page?: number; limit?: number; type?: WalletTxType }
  ) {
    const account = await this.getOrCreateAccount(userId);
    const page = Math.max(1, params.page || 1);
    const limit = Math.max(1, Math.min(50, params.limit || 20));
    const skip = (page - 1) * limit;

    const where: any = { walletAccountId: account.id };
    if (params.type) where.type = params.type;

    const [total, transactions] = await Promise.all([
      prisma.walletTransaction.count({ where }),
      prisma.walletTransaction.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          refund: {
            select: {
              id: true,
              refundNumber: true,
              orderId: true,
              order: { select: { orderNumber: true } },
            },
          },
        },
      }),
    ]);

    return {
      transactions: transactions.map((t) => ({
        id: t.id,
        referenceNumber: t.referenceNumber,
        externalReference: t.externalReference,
        type: t.type,
        status: t.status,
        amount: t.amount,
        currency: t.currency,
        description: t.description,
        refundNumber: t.refund?.refundNumber,
        orderNumber: t.refund?.order?.orderNumber,
        createdAt: t.createdAt,
        completedAt: t.completedAt,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Authoritatively retrieves complete details of a single customer wallet transaction.
   * Strictly enforces user ownership against the authenticated userId to prevent IDOR.
   */
  static async getTransactionDetail(userId: string, txId: string) {
    const account = await prisma.walletAccount.findUnique({
      where: { userId },
    });
    if (!account) {
      throw new AppError('حساب المحفظة غير موجود', 404);
    }

    const tx = await prisma.walletTransaction.findFirst({
      where: {
        id: txId,
        walletAccountId: account.id, // Strictly scoped to user's wallet
      },
      include: {
        refund: {
          select: {
            id: true,
            refundNumber: true,
            status: true,
            reason: true,
            orderId: true,
            order: {
              select: {
                id: true,
                orderNumber: true,
                status: true,
                payment: {
                  select: {
                    method: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!tx) {
      throw new AppError('الحركة المالية غير موجودة أو ليس لديك صلاحية الوصول إليها', 404);
    }

    // Locate associated ledger entry for authoritative balanceBefore / balanceAfter
    const ledger = await prisma.walletLedgerEntry.findFirst({
      where: {
        walletAccountId: account.id,
        OR: [
          { referenceId: tx.id },
          ...(tx.refundId ? [{ referenceId: tx.refundId }] : []),
          ...(tx.referenceNumber ? [{ referenceId: tx.referenceNumber }] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    let metadataObj: any = null;
    if (tx.metadata) {
      try {
        metadataObj = JSON.parse(tx.metadata);
      } catch {
        metadataObj = null;
      }
    }

    const isCredit = ['DEPOSIT', 'REFUND_CREDIT', 'MANUAL_CREDIT', 'ADJUSTMENT_CREDIT', 'ORDER_REFUND'].includes(tx.type);

    return {
      id: tx.id,
      referenceNumber: tx.referenceNumber,
      externalReference: tx.externalReference,
      type: tx.type,
      status: tx.status,
      amount: tx.amount,
      currency: tx.currency,
      direction: ledger?.direction ?? (isCredit ? 'CREDIT' : 'DEBIT'),
      isCredit,
      description: tx.description,
      balanceBefore: ledger?.balanceBefore ?? null,
      balanceAfter: ledger?.balanceAfter ?? null,
      currentBalance: account.availableBalance,
      refundNumber: tx.refund?.refundNumber ?? null,
      refundReason: tx.refund?.reason ?? null,
      refundStatus: tx.refund?.status ?? null,
      orderId: tx.refund?.orderId ?? metadataObj?.orderId ?? null,
      orderNumber: tx.refund?.order?.orderNumber ?? metadataObj?.orderNumber ?? null,
      orderStatus: tx.refund?.order?.status ?? null,
      paymentMethod: tx.refund?.order?.payment?.method ?? metadataObj?.paymentMethod ?? null,
      walletProvider: metadataObj?.walletProvider ?? null,
      walletNumberMasked: metadataObj?.walletNumberMasked ?? null,
      createdAt: tx.createdAt,
      completedAt: tx.completedAt,
    };
  }

  /**
   * Idempotently credits customer wallet from an approved refund.
   * Uses unique constraint on (refundId, type) to strictly prevent double credits.
   */
  static async creditRefund(
    params: {
      refundId: string;
      customerId: string;
      amount: string | number;
      currency: string;
      orderNumber: string;
      refundNumber: string;
      adminUserId?: string;
    },
    txClient?: any
  ) {
    const { refundId, customerId, currency, orderNumber, refundNumber, adminUserId } = params;
    const amount = parseYERAmount(params.amount, 'Refund amount', { minMinorUnits: 1n });

    const runner = async (tx: any) => {
      // 1. Lock/Fetch account
      const account = await tx.walletAccount.findUnique({
        where: { userId: customerId },
      });
      const targetAccount = account || (await tx.walletAccount.create({
        data: {
          userId: customerId,
          currency: currency || 'YER',
          availableBalance: 0.0,
          pendingBalance: 0.0,
        },
      }));

      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "WalletAccount" WHERE "id" = ${targetAccount.id} FOR UPDATE
      `;
      const lockedAccount = await tx.walletAccount.findUnique({ where: { id: targetAccount.id } });
      let balanceBefore: Prisma.Decimal;
      try {
        if (!lockedAccount || lockedAccount.availableBalance === null || lockedAccount.availableBalance === undefined) {
          throw new Error('missing');
        }
        balanceBefore = TaxMath.toDecimal(lockedAccount.availableBalance);
      } catch {
        throw new AppError('رصيد محفظة العميل غير صالح؛ أوقف الاسترداد للمطابقة.', 409, 'WALLET_BALANCE_INVALID');
      }
      if (balanceBefore.isNegative()) {
        throw new AppError('رصيد محفظة العميل غير صالح؛ أوقف الاسترداد للمطابقة.', 409, 'WALLET_BALANCE_INVALID');
      }

      // 2. Idempotency Check: prevent duplicate refund credit
      const existingTx = await tx.walletTransaction.findFirst({
        where: {
          refundId,
          type: WalletTxType.REFUND_CREDIT,
          status: WalletTxStatus.COMPLETED,
        },
      });

      if (existingTx) {
        return {
          alreadyProcessed: true,
          transaction: existingTx,
          account: lockedAccount,
        };
      }

      const balanceAfter = TaxMath.addExact(balanceBefore, amount);
      const refNumber = `WTX-REF-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

      // 3. Create Immutable Ledger Entry
      const ledgerEntry = await tx.walletLedgerEntry.create({
        data: {
          walletAccountId: targetAccount.id,
          type: WalletTxType.REFUND_CREDIT,
          direction: 'CREDIT',
          amount,
          currency: currency || 'YER',
          balanceBefore,
          balanceAfter,
          referenceType: 'REFUND',
          referenceId: refundId,
          status: WalletTxStatus.COMPLETED,
          description: `استرداد مالي للطلب #${orderNumber} (طلب استرجاع #${refundNumber})`,
          createdBy: adminUserId || null,
        },
      });

      // 4. Create Wallet Transaction Record
      const walletTx = await tx.walletTransaction.create({
        data: {
          walletAccountId: targetAccount.id,
          refundId,
          type: WalletTxType.REFUND_CREDIT,
          status: WalletTxStatus.COMPLETED,
          amount,
          currency: currency || 'YER',
          referenceNumber: refNumber,
          description: `استرجاع مالي للطلب #${orderNumber}`,
          metadata: JSON.stringify({
            refundId,
            refundNumber,
            orderNumber,
            ledgerEntryId: ledgerEntry.id,
          }),
          completedAt: new Date(),
        },
      });

      // 5. Update the balance calculated while holding the account row lock.
      const updatedAccount = await tx.walletAccount.update({
        where: { id: targetAccount.id },
        data: { availableBalance: balanceAfter },
      });

      return {
        alreadyProcessed: false,
        transaction: walletTx,
        ledgerEntry,
        account: updatedAccount,
      };
    };

    if (txClient) {
      return await runner(txClient);
    } else {
      return await prisma.$transaction(runner);
    }
  }

  /**
   * Administrative manual adjustment (credit or debit) backed by immutable ledger entries.
   */
  static async manualAdjustment(params: {
    adminUserId: string;
    targetUserId: string;
    amount: string | number;
    direction: 'CREDIT' | 'DEBIT';
    reason: string;
    reference?: string;
  }) {
    const { adminUserId, targetUserId, direction, reason, reference } = params;
    const amount = parseYERAmount(params.amount, 'Adjustment amount', { minMinorUnits: 1n });

    if (!reason || reason.trim().length < 5) {
      throw new AppError('سبب التسوية الإدارية إلزامي ومطلوب للتوثيق المالي', 400);
    }
    if (direction !== 'CREDIT' && direction !== 'DEBIT') {
      throw new AppError('اتجاه التسوية الإدارية غير صالح', 400, 'INVALID_ADJUSTMENT_DIRECTION');
    }

    return await prisma.$transaction(async (tx) => {
      const existingAccount = await this.getOrCreateAccount(targetUserId, tx);
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "WalletAccount" WHERE "id" = ${existingAccount.id} FOR UPDATE
      `;
      const account = await tx.walletAccount.findUnique({ where: { id: existingAccount.id } });
      let currentAmount: Prisma.Decimal;
      try {
        if (!account || account.availableBalance === null || account.availableBalance === undefined) {
          throw new Error('missing');
        }
        currentAmount = TaxMath.toDecimal(account.availableBalance);
      } catch {
        throw new AppError('رصيد المحفظة غير صالح؛ أوقف التسوية للمطابقة.', 409, 'WALLET_BALANCE_INVALID');
      }
      if (currentAmount.isNegative()) {
        throw new AppError('رصيد المحفظة غير صالح؛ أوقف التسوية للمطابقة.', 409, 'WALLET_BALANCE_INVALID');
      }

      const adjustmentAmount = TaxMath.toDecimal(amount);
      if (direction === 'DEBIT' && currentAmount.lessThan(adjustmentAmount)) {
        throw new AppError(
          `رصيد المحفظة الحالي (${currentAmount.toFixed(2)} ${account.currency}) غير كافٍ لخصم مبلغ (${adjustmentAmount.toFixed(2)} ${account.currency})`,
          400
        );
      }

      const balanceBefore = currentAmount;
      const balanceAfter = direction === 'CREDIT'
        ? TaxMath.addExact(currentAmount, adjustmentAmount)
        : TaxMath.subtractExact(currentAmount, adjustmentAmount);
      const txType = direction === 'CREDIT' ? WalletTxType.ADJUSTMENT_CREDIT : WalletTxType.ADJUSTMENT_DEBIT;
      const refNumber = `WTX-ADJ-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

      // 1. Immutable Ledger Entry
      const ledger = await tx.walletLedgerEntry.create({
        data: {
          walletAccountId: account.id,
          type: txType,
          direction,
          amount,
          currency: account.currency,
          balanceBefore,
          balanceAfter,
          referenceType: 'ADJUSTMENT',
          referenceId: reference || null,
          status: WalletTxStatus.COMPLETED,
          description: `تسوية إدارية (${direction === 'CREDIT' ? 'إيداع' : 'خصم'}): ${reason}`,
          createdBy: adminUserId,
        },
      });

      // 2. Transaction record
      const walletTx = await tx.walletTransaction.create({
        data: {
          walletAccountId: account.id,
          type: txType,
          status: WalletTxStatus.COMPLETED,
          amount,
          currency: account.currency,
          referenceNumber: refNumber,
          externalReference: reference || null,
          description: reason,
          metadata: JSON.stringify({ adminUserId, ledgerEntryId: ledger.id }),
          completedAt: new Date(),
        },
      });

      // 3. Post the balance value derived under the account row lock.
      const updatedAccount = await tx.walletAccount.update({
        where: { id: account.id },
        data: { availableBalance: balanceAfter },
      });

      // 4. Audit Log
      await tx.auditLog.create({
        data: {
          userId: adminUserId,
          action: `WALLET_ADJUSTMENT_${direction}`,
          resource: 'wallet_accounts',
          details: JSON.stringify({
            targetUserId,
            amount,
            direction,
            balanceBefore,
            balanceAfter,
            reason,
            reference,
            transactionId: walletTx.id,
          }),
        },
      });

      return {
        account: updatedAccount,
        transaction: walletTx,
        ledger,
      };
    });
  }

  // ── CUSTOMER WITHDRAWAL FLOW ─────────────────────────────────────────────────

  static async requestWithdrawal(params: { userId: string; savedWalletId: string; amount: number }) {
    const { userId, savedWalletId, amount } = params;
    if (!Number.isFinite(amount) || amount <= 0) throw new AppError('مبلغ السحب يجب أن يكون أكبر من الصفر', 400);
    if (amount < 100) throw new AppError('الحد الأدنى للسحب هو 100 ريال يمني', 400);
    const transactionResult = await prisma.$transaction(async (tx) => {
      const account = await tx.walletAccount.findUnique({ where: { userId } });
      if (!account) throw new AppError('لم يتم العثور على حساب المحفظة', 404);
      const effectiveAvailable = TaxMath.subtractExact(account.availableBalance, account.pendingBalance);
      if (TaxMath.toDecimal(amount).greaterThan(effectiveAvailable)) throw new AppError(`الرصيد المتاح للسحب (${effectiveAvailable.toFixed(0)} ر.ي) غير كافٍ`, 400);
      const savedWallet = await tx.customerSavedWallet.findFirst({ where: { id: savedWalletId, userId } });
      if (!savedWallet) throw new AppError('المحفظة الرقمية المحددة غير موجودة أو لا تخصك', 404);
      if (!savedWallet.walletNumberFull) throw new AppError('يرجى حذف هذه المحفظة وإعادة إضافتها لتفعيل السحب', 400);
      const reservations: any[] = await tx.$queryRaw`
        UPDATE "WalletAccount"
        SET "pendingBalance" = "pendingBalance" + ${amount},
            "updatedAt" = NOW()
        WHERE "id" = ${account.id}
          AND ("availableBalance" - "pendingBalance") >= ${amount}
        RETURNING "id";
      `;
      if (!reservations || reservations.length !== 1) {
        throw new AppError('الرصيد المتاح تغير أثناء معالجة الطلب. يرجى المحاولة مجدداً.', 409, 'INSUFFICIENT_WALLET_BALANCE');
      }
      const withdrawal = await tx.customerWalletWithdrawal.create({
        data: {
          userId, savedWalletId: savedWallet.id, amount, currency: account.currency || 'YER',
          status: 'PENDING', walletProvider: savedWallet.provider,
          walletNumberMasked: savedWallet.walletNumberMasked, walletNumberFull: savedWallet.walletNumberFull,
          holderName: savedWallet.holderName || null,
        },
      });
      const ref = `WTX-WDR-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
      await tx.walletTransaction.create({
        data: {
          walletAccountId: account.id, type: WalletTxType.WITHDRAWAL_REQUEST, status: WalletTxStatus.PENDING,
          amount, currency: account.currency || 'YER', referenceNumber: ref,
          description: `طلب سحب لمحفظة ${savedWallet.provider} (${savedWallet.walletNumberMasked})`,
          metadata: JSON.stringify({ withdrawalId: withdrawal.id }),
        },
      });
      const workflowNotificationIds = await enqueueAdminWorkflowEventInTransaction(tx, {
        module: 'CUSTOMER_WITHDRAWALS',
        eventType: 'REQUESTED',
        entityId: withdrawal.id,
        idempotencyKey: `customer-withdrawal-requested:${withdrawal.id}`,
        requiredPermission: 'finance:withdrawals',
        category: NotificationCategory.WALLET,
        titleAr: 'طلب سحب جديد من عميل',
        titleEn: 'New customer withdrawal request',
        messageAr: 'يوجد طلب سحب جديد من عميل بانتظار المراجعة.',
        messageEn: 'A customer withdrawal request is waiting for review.',
        deepLink: `/admin/finance?tab=customer-withdrawals&recordId=${encodeURIComponent(withdrawal.id)}`,
        subjectId: userId,
        subjectType: 'CUSTOMER',
      });
      return { withdrawal, workflowNotificationIds };
    });
    await deliverQueuedAdminWorkflowNotifications(transactionResult.workflowNotificationIds);
    return transactionResult.withdrawal;
  }

  static async getMyWithdrawals(userId: string) {
    return await prisma.customerWalletWithdrawal.findMany({
      where: { userId }, orderBy: { createdAt: 'desc' }, take: 50,
      select: {
        id: true, amount: true, currency: true, status: true, walletProvider: true,
        walletNumberMasked: true, holderName: true, adminNote: true, rejectionReason: true,
        proofImageUrl: true, externalRef: true, completedAt: true, createdAt: true,
      },
    });
  }

  static async adminCompleteWithdrawal(params: {
    withdrawalId: string; adminUserId: string; proofImageUrl: string; externalRef?: string; adminNote?: string;
  }) {
    const { withdrawalId, adminUserId, proofImageUrl, externalRef, adminNote } = params;
    return await prisma.$transaction(async (tx) => {
      const wr = await tx.customerWalletWithdrawal.findUnique({ where: { id: withdrawalId } });
      if (!wr) throw new AppError('طلب السحب غير موجود', 404);
      if (wr.status !== 'PENDING' && wr.status !== 'APPROVED') throw new AppError(`لا يمكن إتمام طلب بحالة [${wr.status}]`, 400);
      const completedAt = new Date();
      const claim = await tx.customerWalletWithdrawal.updateMany({
        where: { id: withdrawalId, status: { in: ['PENDING', 'APPROVED'] } },
        data: {
          status: 'COMPLETED',
          proofImageUrl,
          externalRef: externalRef || null,
          adminNote: adminNote || null,
          assignedAdminId: adminUserId,
          completedAt,
        },
      });
      if (claim.count !== 1) {
        throw new AppError('تمت معالجة طلب السحب مسبقاً.', 409, 'WITHDRAWAL_ALREADY_PROCESSED');
      }

      const accountRows: any[] = await tx.$queryRaw`
        UPDATE "WalletAccount"
        SET "availableBalance" = "availableBalance" - ${wr.amount},
            "pendingBalance" = "pendingBalance" - ${wr.amount},
            "updatedAt" = NOW()
        WHERE "userId" = ${wr.userId}
          AND "availableBalance" >= ${wr.amount}
          AND "pendingBalance" >= ${wr.amount}
        RETURNING "id", "availableBalance";
      `;
      if (!accountRows || accountRows.length !== 1) {
        throw new AppError('الرصيد المحجوز غير كافٍ لإتمام طلب السحب.', 409, 'INSUFFICIENT_WALLET_BALANCE');
      }
      const accountId = accountRows[0].id as string;
      const balanceAfter = TaxMath.toDecimal(accountRows[0].availableBalance);
      const balanceBefore = TaxMath.addExact(balanceAfter, wr.amount);
      await tx.walletLedgerEntry.create({
        data: {
          walletAccountId: accountId, type: WalletTxType.WITHDRAWAL_COMPLETED, direction: 'DEBIT',
          amount: wr.amount, currency: wr.currency, balanceBefore, balanceAfter,
          referenceType: 'WITHDRAWAL', referenceId: wr.id, status: WalletTxStatus.COMPLETED,
          description: `سحب مكتمل لمحفظة ${wr.walletProvider} (${wr.walletNumberMasked})`, createdBy: adminUserId,
        },
      });
      const transactionUpdate = await tx.walletTransaction.updateMany({
        where: { metadata: { contains: wr.id }, type: WalletTxType.WITHDRAWAL_REQUEST, status: WalletTxStatus.PENDING },
        data: { status: WalletTxStatus.COMPLETED, completedAt, externalReference: externalRef || null,
          description: `سحب مكتمل — المرجع: ${externalRef || 'غير محدد'}` },
      });
      if (transactionUpdate.count !== 1) {
        throw new AppError('تعذر مطابقة معاملة طلب السحب.', 409, 'WITHDRAWAL_TRANSACTION_STATE_INVALID');
      }
      const updated = await tx.customerWalletWithdrawal.findUniqueOrThrow({ where: { id: withdrawalId } });
      try {
        notificationEventBus.publish(
          NotificationEventFactory.walletEvent({
            eventType: 'WITHDRAWAL_COMPLETED',
            recipientId: wr.userId,
            amount: TaxMath.toNumber(wr.amount),
            currency: wr.currency,
            referenceId: wr.id,
            description: `تم تحويل ${wr.amount} ${wr.currency} إلى محفظة ${wr.walletProvider}`,
          })
        );
      } catch (_) {}
      return updated;
    });
  }

  static async adminRejectWithdrawal(params: { withdrawalId: string; adminUserId: string; reason: string }) {
    const { withdrawalId, adminUserId, reason } = params;
    return await prisma.$transaction(async (tx) => {
      const wr = await tx.customerWalletWithdrawal.findUnique({ where: { id: withdrawalId } });
      if (!wr) throw new AppError('طلب السحب غير موجود', 404);
      if (wr.status !== 'PENDING' && wr.status !== 'APPROVED') throw new AppError(`لا يمكن رفض طلب بحالة [${wr.status}]`, 400);
      const claim = await tx.customerWalletWithdrawal.updateMany({
        where: { id: withdrawalId, status: { in: ['PENDING', 'APPROVED'] } },
        data: { status: 'REJECTED', rejectionReason: reason, adminNote: reason, assignedAdminId: adminUserId },
      });
      if (claim.count !== 1) {
        throw new AppError('تمت معالجة طلب السحب مسبقاً.', 409, 'WITHDRAWAL_ALREADY_PROCESSED');
      }
      const released = await tx.$executeRaw`
        UPDATE "WalletAccount"
        SET "pendingBalance" = "pendingBalance" - ${wr.amount},
            "updatedAt" = NOW()
        WHERE "userId" = ${wr.userId}
          AND "pendingBalance" >= ${wr.amount};
      `;
      if (released !== 1) {
        throw new AppError('تعذر تحرير الرصيد المحجوز لطلب السحب.', 409, 'WITHDRAWAL_RESERVATION_STATE_INVALID');
      }
      const transactionUpdate = await tx.walletTransaction.updateMany({
        where: { metadata: { contains: wr.id }, type: WalletTxType.WITHDRAWAL_REQUEST, status: WalletTxStatus.PENDING },
        data: { status: WalletTxStatus.FAILED },
      });
      if (transactionUpdate.count !== 1) {
        throw new AppError('تعذر مطابقة معاملة طلب السحب.', 409, 'WITHDRAWAL_TRANSACTION_STATE_INVALID');
      }
      const updated = await tx.customerWalletWithdrawal.findUniqueOrThrow({ where: { id: withdrawalId } });
      try {
        notificationEventBus.publish(
          NotificationEventFactory.walletEvent({
            eventType: 'WITHDRAWAL_REJECTED',
            recipientId: wr.userId,
            amount: TaxMath.toNumber(wr.amount),
            currency: wr.currency,
            referenceId: wr.id,
            description: reason,
          })
        );
      } catch (_) {}
      return updated;
    });
  }

  /**
   * Debits the customer's internal wallet for an order checkout.
   * Atomically verifies balance, creates immutable DEBIT ledger entry, transaction, and updates available balance.
   */
  static async debitForOrder(
    params: {
      customerId: string;
      orderId: string;
      orderNumber: string;
      amount: number;
      currency?: string;
    },
    txClient?: any
  ) {
    const { customerId, orderId, orderNumber, amount, currency = 'YER' } = params;

    if (amount <= 0) {
      throw new AppError('مبلغ الخصم يجب أن يكون أكبر من الصفر', 400);
    }

    const runner = async (tx: any) => {
      // Transaction-scoped PostgreSQL advisory lock serializes concurrent debits per customer
      // without requiring Redis. Automatically released on commit/rollback.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('wallet:debit:' || ${customerId}))`;

      const account = await this.getOrCreateAccount(customerId, tx);
      const availableForOrder = TaxMath.subtractExact(account.availableBalance, account.pendingBalance);
      const debitAmountDec = TaxMath.toDecimal(amount);

      if (availableForOrder.lessThan(debitAmountDec)) {
        throw new AppError(
          `رصيد محفظتك المتاح للسحب والشراء (${availableForOrder.toFixed(0)} ${account.currency}) غير كافٍ لإتمام الطلب بقيمة (${debitAmountDec.toFixed(0)} ${currency})`,
          400
        );
      }

      // Check idempotency
      const existingLedger = await tx.walletLedgerEntry.findFirst({
        where: {
          walletAccountId: account.id,
          referenceType: 'ORDER',
          referenceId: orderId,
          type: WalletTxType.ORDER_PAYMENT,
        },
      });

      if (existingLedger) {
        return {
          alreadyProcessed: true,
          account,
          ledgerEntry: existingLedger,
        };
      }

      const balanceBefore = TaxMath.toDecimal(account.availableBalance);
      const balanceAfter = TaxMath.subtractExact(balanceBefore, debitAmountDec);
      const refNumber = `WTX-ORD-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

      // 1. Create Ledger Entry
      const ledgerEntry = await tx.walletLedgerEntry.create({
        data: {
          walletAccountId: account.id,
          type: WalletTxType.ORDER_PAYMENT,
          direction: 'DEBIT',
          amount,
          currency: currency || 'YER',
          balanceBefore,
          balanceAfter,
          referenceType: 'ORDER',
          referenceId: orderId,
          status: WalletTxStatus.COMPLETED,
          description: `خصم قيمة الطلب #${orderNumber} من المحفظة الإلكترونية`,
        },
      });

      // 2. Create Wallet Transaction Record
      const walletTx = await tx.walletTransaction.create({
        data: {
          walletAccountId: account.id,
          type: WalletTxType.ORDER_PAYMENT,
          status: WalletTxStatus.COMPLETED,
          amount,
          currency: currency || 'YER',
          referenceNumber: refNumber,
          description: `دفع قيمة الطلب #${orderNumber}`,
          metadata: JSON.stringify({
            orderId,
            orderNumber,
            ledgerEntryId: ledgerEntry.id,
          }),
          completedAt: new Date(),
        },
      });

      // 3. Atomically decrement cached balance and verify non-negative invariant
      const updatedRows: any = await tx.$queryRaw`
        UPDATE "WalletAccount"
        SET "availableBalance" = "availableBalance" - ${amount},
            "updatedAt" = NOW()
        WHERE "id" = ${account.id}
          AND ("availableBalance" - "pendingBalance") >= ${amount}
        RETURNING "id", "userId", "availableBalance", "pendingBalance", "currency";
      `;

      if (!updatedRows || updatedRows.length === 0) {
        throw new AppError(
          'رصيد محفظتك الحالي غير كافٍ لإتمام العملية بعد معالجة العمليات المتزامنة',
          400,
          'INSUFFICIENT_WALLET_BALANCE'
        );
      }

      const updatedAccount = updatedRows[0];

      return {
        alreadyProcessed: false,
        account: updatedAccount,
        transaction: walletTx,
        ledgerEntry,
      };
    };

    if (txClient) {
      return await runner(txClient);
    } else {
      return await prisma.$transaction(runner);
    }
  }

  /**
   * Directly credits the customer's wallet when an order is cancelled or rejected (without opening a refund process).
   * Atomically creates immutable CREDIT ledger entry and updates available balance.
   */
  static async creditForOrderRefund(
    params: {
      customerId: string;
      orderId: string;
      orderNumber: string;
      amount: number;
      currency?: string;
      reason?: string;
      referenceType?: string;
      adminUserId?: string;
    },
    txClient?: any
  ) {
    const {
      customerId,
      orderId,
      orderNumber,
      amount,
      currency = 'YER',
      reason = 'استرجاع قيمة الطلب للمحفظة',
      referenceType = 'ORDER_CANCEL_REFUND',
      adminUserId,
    } = params;

    if (amount <= 0) {
      return { alreadyProcessed: true, amount: 0 };
    }

    const runner = async (tx: any) => {
      // Transaction-scoped PostgreSQL advisory lock serializes concurrent debits per customer
      // without requiring Redis. Automatically released on commit/rollback.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('wallet:debit:' || ${customerId}))`;

      const account = await this.getOrCreateAccount(customerId, tx);

      // Check idempotency for this exact order refund
      const existingLedger = await tx.walletLedgerEntry.findFirst({
        where: {
          walletAccountId: account.id,
          referenceType,
          referenceId: orderId,
          type: WalletTxType.ORDER_REFUND,
        },
      });

      if (existingLedger) {
        return {
          alreadyProcessed: true,
          account,
          ledgerEntry: existingLedger,
        };
      }

      const balanceBefore = TaxMath.toDecimal(account.availableBalance);
      const balanceAfter = TaxMath.addExact(balanceBefore, amount);
      const refNumber = `WTX-CRD-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

      // 1. Create Ledger Entry
      const ledgerEntry = await tx.walletLedgerEntry.create({
        data: {
          walletAccountId: account.id,
          type: WalletTxType.ORDER_REFUND,
          direction: 'CREDIT',
          amount,
          currency: currency || 'YER',
          balanceBefore,
          balanceAfter,
          referenceType,
          referenceId: orderId,
          status: WalletTxStatus.COMPLETED,
          description: `استرجاع مالي للطلب #${orderNumber}: ${reason}`,
          createdBy: adminUserId || null,
        },
      });

      // 2. Create Wallet Transaction Record
      const walletTx = await tx.walletTransaction.create({
        data: {
          walletAccountId: account.id,
          type: WalletTxType.ORDER_REFUND,
          status: WalletTxStatus.COMPLETED,
          amount,
          currency: currency || 'YER',
          referenceNumber: refNumber,
          description: `استرجاع رصيد الطلب #${orderNumber}`,
          metadata: JSON.stringify({
            orderId,
            orderNumber,
            reason,
            ledgerEntryId: ledgerEntry.id,
          }),
          completedAt: new Date(),
        },
      });

      // 3. Update cached balance (WALL-001: atomic increment)
      const updatedAccount = await tx.walletAccount.update({
        where: { id: account.id },
        data: { availableBalance: { increment: amount } },
      });

      // 4. Send centralized domain notification event
      try {
        notificationEventBus.publish(
          NotificationEventFactory.walletEvent({
            eventType: 'WALLET_CREDITED',
            recipientId: customerId,
            amount,
            currency,
            referenceId: orderId,
            description: `استرجاع مبلغ للطلب #${orderNumber} (${reason})`,
          })
        );
      } catch (_) {}

      return {
        alreadyProcessed: false,
        account: updatedAccount,
        transaction: walletTx,
        ledgerEntry,
      };
    };

    if (txClient) {
      return await runner(txClient);
    } else {
      return await prisma.$transaction(runner);
    }
  }
}

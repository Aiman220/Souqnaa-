import { prisma } from '../../database/prisma';
import { AppError } from '../../middleware/error.middleware';
import { WithdrawalStatus } from '@prisma/client';

/** Database-authoritative seller withdrawal completion. */
export class SellerWithdrawalService {
  static async complete(input: {
    withdrawalId: string;
    adminNote?: string | null;
    proofImageUrl?: string | null;
    externalRef?: string | null;
  }) {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.withdrawal.findUnique({ where: { id: input.withdrawalId } });
      if (!existing) throw new AppError('طلب السحب غير موجود', 404);
      if (existing.status === WithdrawalStatus.COMPLETED) {
        throw new AppError('طلب السحب مكتمل بالفعل', 400);
      }

      const claim = await tx.withdrawal.updateMany({
        where: {
          id: input.withdrawalId,
          status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.APPROVED] },
        },
        data: {
          status: WithdrawalStatus.COMPLETED,
          adminNote: input.adminNote || null,
          proofImageUrl: input.proofImageUrl || null,
          externalRef: input.externalRef || null,
          completedAt: new Date(),
        },
      });
      if (claim.count !== 1) {
        throw new AppError('تمت معالجة طلب السحب مسبقاً أو تم تحديث حالته بالتزامن.', 409, 'WITHDRAWAL_ALREADY_PROCESSED');
      }

      const withdrawal = await tx.withdrawal.findUnique({ where: { id: input.withdrawalId } });
      if (!withdrawal) throw new AppError('طلب السحب غير موجود', 404);
      const balance = await tx.sellerBalance.findUnique({ where: { sellerId: withdrawal.sellerId } });
      if (!balance) {
        throw new AppError('لا يمكن إكمال السحب لعدم وجود محفظة مالية للبائع.', 409, 'SELLER_BALANCE_MISSING');
      }

      // Available balance was debited when the request was created. Completion
      // records the externally executed transfer once; it must not debit again.
      await tx.sellerBalance.update({
        where: { sellerId: withdrawal.sellerId },
        data: { withdrawnBalance: { increment: withdrawal.amount } },
      });
      const seller = await tx.seller.findUnique({ where: { id: withdrawal.sellerId }, select: { userId: true } });
      return { withdrawal, sellerUserId: seller?.userId };
    });
  }
}

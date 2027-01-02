import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../database/prisma';
import { authenticate } from '../../middleware/auth.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { AppError } from '../../middleware/error.middleware';
import { CustomerWalletService } from './customer-wallet.service';
import { WalletProviderRegistry } from '../payments/adapters/wallet-provider.adapter';
import { SocketService } from '../../services/websocket/socket.service';
import { remoteConfigService } from '../remote-config/remote-config.service';
import { financialLimiter } from '../../middleware/rate-limiter.middleware';
import { requireIntegrity } from '../integrity/integrity.middleware'; // AR-2.5
import { parseYERAmount } from '../../utils/non-negative-money.util';
import {
  enqueueAdminWorkflowEventInTransaction,
  deliverQueuedAdminWorkflowNotifications,
} from '../notifications/services/admin-workflow-notification.service';
import { NotificationCategory } from '../notifications/notification.types';
import { requireEmergencyModule } from '../emergency-operations/emergency-operations.middleware';

const router = Router();
router.use(authenticate);

// ── GET /api/v1/wallet, /account, /summary, /balance ─────────────────────────
router.get(['/', '/account', '/summary', '/balance'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const account = await CustomerWalletService.getAccountDetails(userId);
    ResponseUtil.success(res, account);
  } catch (error) {
    next(error);
  }
});

// ── GET /api/v1/wallet/transactions ───────────────────────────────────────────
router.get('/transactions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const page = parseInt(req.query.page as string, 10) || 1;
    const limit = parseInt(req.query.limit as string, 10) || 20;
    const type = req.query.type as any;

    const result = await CustomerWalletService.getTransactions(userId, { page, limit, type });
    ResponseUtil.success(res, result);
  } catch (error) {
    next(error);
  }
});

// ── GET /api/v1/wallet/transactions/:id ───────────────────────────────────────
router.get('/transactions/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const id = String(req.params.id);
    const detail = await CustomerWalletService.getTransactionDetail(userId, id);
    ResponseUtil.success(res, detail);
  } catch (error) {
    next(error);
  }
});

// ── GET /api/v1/wallet/destinations (and /saved alias) ─────────────────────
router.get(['/destinations', '/saved'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const destinations = await prisma.customerSavedWallet.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    ResponseUtil.success(res, destinations);
  } catch (error) {
    next(error);
  }
});

// ── POST /api/v1/wallet/destinations (and /saved alias) ────────────────────
router.post(['/destinations', '/saved'], async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const { provider, walletNumber, holderName } = req.body;

    if (!provider || !walletNumber) {
      throw new AppError('مزود المحفظة ورقم المحفظة مطلوبان', 400);
    }

    const adapter = WalletProviderRegistry.getAdapter(provider);
    const validation = adapter.validateWalletNumber(walletNumber);
    if (!validation.isValid) {
      throw new AppError(validation.error || 'رقم المحفظة غير صالح', 400);
    }

    const normalized = validation.normalized || walletNumber.trim();
    const masked = adapter.maskWalletNumber(normalized);

    const saved = await prisma.customerSavedWallet.create({
      data: {
        userId,
        provider: adapter.code,
        walletNumberMasked: masked,
        walletNumberFull: normalized,   // Store unmasked for admin withdrawal processing
        holderName: holderName || null,
        isVerified: false,
      },
    });

    ResponseUtil.created(res, saved, 'تم حفظ بيانات المحفظة بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── PUT /api/v1/wallet/destinations/:id ──────────────────────────────────────────
router.put('/destinations/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const id = String(req.params.id);
    const { provider, walletNumber, holderName } = req.body;

    const existing = await prisma.customerSavedWallet.findFirst({
      where: { id, userId },
    });
    if (!existing) {
      throw new AppError('المحفظة غير موجودة أو ليس لديك صلاحية تعديلها', 404);
    }

    const targetProvider = provider || existing.provider;
    let walletNumberFull = existing.walletNumberFull;
    let walletNumberMasked = existing.walletNumberMasked;

    if (walletNumber && walletNumber.trim() !== '') {
      const adapter = WalletProviderRegistry.getAdapter(targetProvider);
      const validation = adapter.validateWalletNumber(walletNumber);
      if (!validation.isValid) {
        throw new AppError(validation.error || 'رقم المحفظة غير صالح', 400);
      }
      walletNumberFull = validation.normalized || walletNumber.trim();
      walletNumberMasked = adapter.maskWalletNumber(walletNumberFull || '');
    } else if (provider && provider !== existing.provider) {
      const adapter = WalletProviderRegistry.getAdapter(provider);
      if (walletNumberFull) {
        const validation = adapter.validateWalletNumber(walletNumberFull);
        if (!validation.isValid) {
          throw new AppError(`رقم المحفظة غير متوافق مع مزود الخدمة الجديد: ${validation.error}`, 400);
        }
        walletNumberMasked = adapter.maskWalletNumber(walletNumberFull);
      }
    }

    const updated = await prisma.customerSavedWallet.update({
      where: { id },
      data: {
        provider: targetProvider,
        walletNumberFull,
        walletNumberMasked,
        holderName: holderName !== undefined ? (holderName ? holderName.trim() : null) : existing.holderName,
      },
    });

    ResponseUtil.success(res, updated, 'تم تحديث بيانات المحفظة بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── PATCH /api/v1/wallet/destinations/:id ────────────────────────────────────────
router.patch('/destinations/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const id = String(req.params.id);
    const { provider, walletNumber, holderName } = req.body;

    const existing = await prisma.customerSavedWallet.findFirst({
      where: { id, userId },
    });
    if (!existing) {
      throw new AppError('المحفظة غير موجودة أو ليس لديك صلاحية تعديلها', 404);
    }

    const targetProvider = provider || existing.provider;
    let walletNumberFull = existing.walletNumberFull;
    let walletNumberMasked = existing.walletNumberMasked;

    if (walletNumber && walletNumber.trim() !== '') {
      const adapter = WalletProviderRegistry.getAdapter(targetProvider);
      const validation = adapter.validateWalletNumber(walletNumber);
      if (!validation.isValid) {
        throw new AppError(validation.error || 'رقم المحفظة غير صالح', 400);
      }
      walletNumberFull = validation.normalized || walletNumber.trim();
      walletNumberMasked = adapter.maskWalletNumber(walletNumberFull || '');
    }

    const updated = await prisma.customerSavedWallet.update({
      where: { id },
      data: {
        provider: targetProvider,
        walletNumberFull,
        walletNumberMasked,
        holderName: holderName !== undefined ? (holderName ? holderName.trim() : null) : existing.holderName,
      },
    });

    ResponseUtil.success(res, updated, 'تم تحديث بيانات المحفظة بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── DELETE /api/v1/wallet/destinations/:id ───────────────────────────────────────
router.delete('/destinations/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const id = String(req.params.id);

    const existing = await prisma.customerSavedWallet.findFirst({
      where: { id, userId },
    });
    if (!existing) {
      throw new AppError('المحفظة غير موجودة أو تم حذفها مسبقاً', 404);
    }

    await prisma.customerSavedWallet.delete({
      where: { id },
    });

    ResponseUtil.success(res, null, 'تم حذف المحفظة بنجاح');
  } catch (error) {
    next(error);
  }
});

// ── GET /api/v1/wallet/providers ──────────────────────────────────────────────
router.get('/providers', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const providers = WalletProviderRegistry.listSupportedProviders();
    ResponseUtil.success(res, providers);
  } catch (error) {
    next(error);
  }
});

// ── POST /api/v1/wallet/withdraw ─────────────────────────────────────────────
// AR-2.5: Integrity evidence required (policy=WALLET_WITHDRAWAL, mode=soft).
// VERIFIED → proceeds. UNAVAILABLE → proceeds with elevated risk score.
// REJECTED / INVALID → 403. EXPIRED → 401 retryable.
router.post('/withdraw', financialLimiter, requireEmergencyModule('WITHDRAWALS'), requireIntegrity('WALLET_WITHDRAWAL'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const { savedWalletId, amount } = req.body;
    if (!savedWalletId) throw new AppError('يرجى تحديد المحفظة الرقمية المراد السحب إليها', 400);
    const parsedAmount = parseYERAmount(amount, 'مبلغ السحب');
    const result = await CustomerWalletService.requestWithdrawal({
      userId, savedWalletId, amount: parsedAmount,
    });

    SocketService.get()?.emitToUser(userId, 'customer:withdrawal_created', result);
    SocketService.get()?.emitToUser(userId, 'customer:wallet_updated', { withdrawalId: result.id });
    void SocketService.get()?.emitToAdminsWithPermission(
      'finance:withdrawals',
      'admin:customer_withdrawal_created',
      { withdrawalId: result.id, status: result.status }
    );
    ResponseUtil.created(res, result, 'تم تقديم طلب السحب بنجاح وسيتم معالجته في أقرب وقت');
  } catch (error) {
    next(error);
  }
});

// ── GET /api/v1/wallet/withdrawals ───────────────────────────────────────────
router.get('/withdrawals', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const withdrawals = await CustomerWalletService.getMyWithdrawals(userId);
    ResponseUtil.success(res, withdrawals);
  } catch (error) {
    next(error);
  }
});

// ── GET /api/v1/wallet/deposit-instructions ──────────────────────────────────
router.get('/deposit-instructions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const providers = WalletProviderRegistry.listSupportedProviders();
    const allProviders = [
      ...providers,
      {
        code: 'BANK_TRANSFER',
        nameAr: 'تحويل بنكي مباشر (حساب بنكي / IBAN)',
        nameEn: 'Direct Bank Transfer',
        merchantWalletNumber: 'YE1200010000000123456789',
        merchantAccountName: 'منصة سوقناا للتجارة الإلكترونية',
        capabilities: {
          supportsPayment: false,
          supportsVerification: false,
          supportsRefund: false,
          supportsWebhook: false,
          supportsPayout: true,
          supportsWalletTransfer: true,
          supportsManualDeposit: true,
        },
      },
    ];
    ResponseUtil.success(res, allProviders);
  } catch (error) {
    next(error);
  }
});

// ── POST /api/v1/wallet/deposits ─────────────────────────────────────────────
router.post('/deposits', financialLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const { amount, walletProvider, transferReference, proofImageUrl, senderName, senderPhone } = req.body;

    const parsedAmount = parseYERAmount(amount, 'مبلغ الشحن');
    if (parsedAmount < 500) {
      throw new AppError('الحد الأدنى لطلب الشحن هو 500 ريال يمني', 400);
    }
    if (!walletProvider || typeof walletProvider !== 'string') {
      throw new AppError('يرجى تحديد مزود المحفظة أو البنك المحول منه', 400);
    }
    if (!transferReference || typeof transferReference !== 'string' || !transferReference.trim()) {
      throw new AppError('رقم الحوالة أو مرجع العملية مطلوب', 400);
    }
    if (!proofImageUrl || typeof proofImageUrl !== 'string' || !proofImageUrl.trim()) {
      throw new AppError('صورة سند التحويل أو إشعار الإيداع مطلوبة', 400);
    }

    const cleanProvider = walletProvider.trim().toUpperCase();
    const cleanRef = transferReference.trim();

    // DEP-001: Prevent submitting duplicate deposit references that are pending or already approved
    const existingDeposit = await prisma.walletDeposit.findFirst({
      where: {
        walletProvider: cleanProvider,
        transferReference: cleanRef,
        status: { in: ['PENDING', 'APPROVED'] },
      },
    });
    if (existingDeposit) {
      throw new AppError(
        'رقم الحوالة أو المرجع مستخدم مسبقاً في عملية إيداع أخرى قيد المعالجة أو مقبولة',
        409,
        'DUPLICATE_TRANSFER_REFERENCE'
      );
    }

    const { deposit, workflowNotificationIds } = await prisma.$transaction(async (tx) => {
      const createdDeposit = await tx.walletDeposit.create({
        data: {
          userType: 'CUSTOMER',
          userId,
          amount: parsedAmount,
          currency: 'YER',
          walletProvider: cleanProvider,
          transferReference: cleanRef,
          proofImageUrl: proofImageUrl.trim(),
          senderName: senderName ? String(senderName).trim() : null,
          senderPhone: senderPhone ? String(senderPhone).trim() : null,
          status: 'PENDING',
        },
      });
      const notificationIds = await enqueueAdminWorkflowEventInTransaction(tx, {
        module: 'CUSTOMER_DEPOSITS',
        eventType: 'REQUESTED',
        entityId: createdDeposit.id,
        idempotencyKey: `customer-deposit-requested:${createdDeposit.id}`,
        requiredPermission: 'finance:payments',
        category: NotificationCategory.PAYMENT,
        titleAr: 'طلب إيداع جديد من عميل',
        titleEn: 'New customer deposit request',
        messageAr: 'يوجد طلب إيداع جديد من عميل بانتظار المراجعة.',
        messageEn: 'A customer deposit request is waiting for review.',
        deepLink: `/admin/finance?tab=customer-deposits&recordId=${encodeURIComponent(createdDeposit.id)}`,
        subjectId: userId,
        subjectType: 'CUSTOMER',
      });
      return { deposit: createdDeposit, workflowNotificationIds: notificationIds };
    });
    await deliverQueuedAdminWorkflowNotifications(workflowNotificationIds);

    // Real-time broadcast
    SocketService.get()?.emitToUser(userId, 'customer:deposit_created', deposit);
    void SocketService.get()?.emitToAdminsWithPermission(
      'finance:payments',
      'admin:deposit_created',
      { depositId: deposit.id, amount: deposit.amount, userType: deposit.userType }
    );

    ResponseUtil.created(res, deposit, 'تم إرسال طلب شحن المحفظة بنجاح وهو الآن قيد مراجعة الإدارة');
  } catch (error) {
    next(error);
  }
});

// ── GET /api/v1/wallet/deposits ──────────────────────────────────────────────
router.get('/deposits', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const deposits = await prisma.walletDeposit.findMany({
      where: { userId, userType: 'CUSTOMER' },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    ResponseUtil.success(res, deposits);
  } catch (error) {
    next(error);
  }
});

// ── GET /api/v1/wallet/platform-accounts ──────────────────────────────────────
// Returns dynamic platform wallet accounts for customers to deposit funds into
router.get('/platform-accounts', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const accounts = await remoteConfigService.getPlatformWalletAccounts('CUSTOMER_DEPOSIT');
    ResponseUtil.success(res, accounts, 'تم استرجاع حسابات منصة سوقناا للإيداع بنجاح');
  } catch (error) {
    next(error);
  }
});

export const customerWalletRoutes = router;


import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../../database/prisma';
import { AppError } from '../../middleware/error.middleware';
import { requireAdmin, requirePermission } from '../../middleware/rbac.middleware';
import { AdminRbacService } from '../admin/admin-rbac.service';
import { QueueService } from '../../services/jobs/queue.service';
import { ResponseUtil } from '../../utils/response.util';
import { emailProvider } from './providers/email.provider';
import { adminEmailManagementService, DateRangePreset } from './services/admin-email-management.service';
import { emailTrackingService } from './services/email-tracking.service';
import { notificationDispatcher } from './services/notification-dispatcher';

const router = Router();

router.use(requireAdmin);

// GET /api/v1/notifications/admin/email/permissions — Current admin's effective Email Engine permissions
router.get('/permissions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const permissions = await adminEmailManagementService.getEffectiveEmailPermissions(req.user!.userId);
    ResponseUtil.success(res, { permissions });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/notifications/admin/email/overview — Real KPIs, queue stats, latency, availability & alerts
router.get(
  '/overview',
  requirePermission('email.dashboard.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const overview = await adminEmailManagementService.getOverview({
        preset: (req.query.preset as DateRangePreset) || '7d',
        from: req.query.from as string | undefined,
        to: req.query.to as string | undefined,
      });
      ResponseUtil.success(res, overview);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/email/providers — Resend + Amazon SES health, quotas, errors & rates
router.get(
  '/providers',
  requirePermission('email.providers.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const verifyLive = req.query.verify !== 'false';
      const panel = await adminEmailManagementService.getProvidersPanel(verifyLive);
      ResponseUtil.success(res, panel);
    } catch (error) {
      next(error);
    }
  }
);

// PUT /api/v1/notifications/admin/email/config — Configure primary, fallback, failover & provider rate limits
router.put('/config', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userPerms = await AdminRbacService.getUserPermissions(req.user!.userId);
    const hasAnyConfigPerm =
      userPerms.has('email.providers.manage') ||
      userPerms.has('email.failover.manage') ||
      userPerms.has('email.settings.manage');

    if (!hasAnyConfigPerm) {
      throw new AppError(
        'Missing required email configuration permission (email.providers.manage / email.failover.manage / email.settings.manage)',
        403,
        'FORBIDDEN_PERMISSION',
        undefined,
        {
          ar: 'ليست لديك صلاحية تعديل إعدادات مزودي البريد الإلكتروني.',
          en: 'Missing required email configuration permission.',
        }
      );
    }

    const updated = await adminEmailManagementService.updateProviderConfiguration({
      adminId: req.user!.userId,
      permissions: userPerms,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
      body: req.body || {},
    });
    ResponseUtil.success(res, updated, 'Email provider configuration updated and audited');
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/notifications/admin/email/health — Provider identity & sandbox verification
router.get(
  '/health',
  requirePermission('email.providers.view'),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      await adminEmailManagementService.ensureInitialized();
      const health = await emailProvider.verifyProvidersHealth();
      ResponseUtil.success(res, health);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/email/metrics — Per-provider metrics & queue metrics snapshot
router.get(
  '/metrics',
  requirePermission('email.dashboard.view'),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      await adminEmailManagementService.ensureInitialized();
      const [emailMetrics, queueMetrics] = await Promise.all([
        Promise.resolve(emailTrackingService.getMetricsSnapshot()),
        QueueService.getAllMetrics(),
      ]);
      ResponseUtil.success(res, { email: emailMetrics, queue: queueMetrics });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/email/logs — Paginated searchable email activity logs (PII masked)
router.get(
  '/logs',
  requirePermission('email.logs.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await adminEmailManagementService.getActivityLogs({
        page: Number(req.query.page || 1),
        limit: Number(req.query.limit || 25),
        search: req.query.search as string | undefined,
        status: req.query.status as string | undefined,
        provider: req.query.provider as string | undefined,
        audience: req.query.audience as string | undefined,
        eventType: req.query.eventType as string | undefined,
        preset: (req.query.preset as DateRangePreset) || '30d',
        from: req.query.from as string | undefined,
        to: req.query.to as string | undefined,
      });
      ResponseUtil.success(res, result);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/email/queue — Queue health, job counts, latency, oldest age & failed items
router.get(
  '/queue',
  requirePermission('email.queue.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await adminEmailManagementService.getQueueMonitoring({
        page: Number(req.query.page || 1),
        limit: Number(req.query.limit || 25),
      });
      ResponseUtil.success(res, result);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/email/queue/retry — Safely retry eligible failed messages (skips AMBIGUOUS_TIMEOUT)
router.post(
  '/queue/retry',
  requirePermission('email.queue.retry'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { notificationIds, includePermanentFailed = false, limit = 50, confirmAction = false } = req.body || {};
      const result = await adminEmailManagementService.retryEligibleMessages({
        adminId: req.user!.userId,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        notificationIds: Array.isArray(notificationIds) ? notificationIds.map(String) : undefined,
        includePermanentFailed: Boolean(includePermanentFailed),
        limit: Math.min(200, Math.max(1, Number(limit) || 50)),
        confirmAction: Boolean(confirmAction),
      });
      ResponseUtil.success(res, result, 'Safe failed email retry executed');
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/email/queue/pause-nonessential — Pause nonessential marketing/batch queue safely
router.post(
  '/queue/pause-nonessential',
  requirePermission('email.queue.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await adminEmailManagementService.setNonessentialPaused({
        adminId: req.user!.userId,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        paused: true,
        confirmAction: req.body?.confirmAction === true,
      });
      ResponseUtil.success(res, result, 'Nonessential marketing email processing paused');
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/email/queue/resume-nonessential — Resume nonessential marketing/batch queue
router.post(
  '/queue/resume-nonessential',
  requirePermission('email.queue.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await adminEmailManagementService.setNonessentialPaused({
        adminId: req.user!.userId,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        paused: false,
        confirmAction: req.body?.confirmAction === true,
      });
      ResponseUtil.success(res, result, 'Nonessential email processing resumed');
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/email/recover — Recover eligible failed notifications safely
router.post(
  '/recover',
  requirePermission('email.queue.retry'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { limit = 50, includePermanentFailed = false, notificationIds } = req.body || {};
      const recovery = await notificationDispatcher.recoverFailedNotifications({
        limit: Math.min(200, Math.max(1, Number(limit) || 50)),
        includePermanentFailed: Boolean(includePermanentFailed),
        notificationIds: Array.isArray(notificationIds) ? notificationIds.map(String) : undefined,
      });
      await prisma.notificationAuditLog
        .create({
          data: {
            adminId: req.user!.userId,
            action: 'EMAIL_FAILED_RECOVERY_TRIGGERED',
            targetType: 'SYSTEM',
            details: JSON.stringify(recovery),
            ipAddress: req.ip,
          },
        })
        .catch(() => {});
      ResponseUtil.success(res, recovery, 'Failed notification recovery executed');
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/email/analytics — Time series, rates, provider/audience/traffic comparisons
router.get(
  '/analytics',
  requirePermission('email.analytics.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await adminEmailManagementService.getAnalytics({
        granularity: req.query.granularity === 'monthly' ? 'monthly' : 'daily',
        preset: (req.query.preset as DateRangePreset) || undefined,
        from: req.query.from as string | undefined,
        to: req.query.to as string | undefined,
      });
      ResponseUtil.success(res, result);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/email/templates — Browse all centralized templates & versions
router.get(
  '/templates',
  requirePermission('email.templates.view'),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const templates = await adminEmailManagementService.getTemplatesCatalog();
      ResponseUtil.success(res, { templates });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/email/templates/:key/preview — Render AR/EN & Customer/Seller/Admin safely
router.post(
  '/templates/:key/preview',
  requirePermission('email.templates.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = adminEmailManagementService.previewTemplate({
        key: Array.isArray(req.params.key) ? req.params.key[0] : req.params.key,
        locale: req.body?.locale === 'en' ? 'en' : 'ar',
        audience: req.body?.audience || 'CUSTOMER',
        data: req.body?.data,
        useSampleDefaults: req.body?.useSampleDefaults !== false,
      });
      ResponseUtil.success(res, result);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/email/templates/:key/test-send — Send controlled test email safely
router.post(
  '/templates/:key/test-send',
  requirePermission('email.templates.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      let recipientEmail = String(req.body?.email || '').trim();
      if (!recipientEmail) {
        const user = await prisma.user.findUnique({
          where: { id: req.user!.userId },
          select: { email: true },
        });
        recipientEmail = user?.email || '';
      }

      const result = await adminEmailManagementService.sendControlledTestEmail({
        adminId: req.user!.userId,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        key: Array.isArray(req.params.key) ? req.params.key[0] : req.params.key,
        locale: req.body?.locale === 'en' ? 'en' : 'ar',
        audience: req.body?.audience || 'CUSTOMER',
        recipientEmail,
        data: req.body?.data,
        useSampleDefaults: req.body?.useSampleDefaults !== false,
      });
      ResponseUtil.success(res, result, 'Controlled test email processed');
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/email/suppressions — List suppressed (bounced/complained) email addresses
router.get(
  '/suppressions',
  requirePermission('email.logs.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
      const suppressions = await emailTrackingService.listSuppressed(limit);
      ResponseUtil.success(res, { count: suppressions.length, suppressions });
    } catch (error) {
      next(error);
    }
  }
);

// DELETE /api/v1/notifications/admin/email/suppressions — Remove verified false-positive suppression
router.delete(
  '/suppressions',
  requirePermission('email.settings.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const email = String(req.body?.email || req.query?.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        return ResponseUtil.badRequest(res, 'Valid email is required');
      }
      const removed = await emailTrackingService.unsuppressRecipient(email);
      await prisma.notificationAuditLog
        .create({
          data: {
            adminId: req.user!.userId,
            action: 'EMAIL_SUPPRESSION_REMOVED',
            targetType: 'EMAIL_SUPPRESSION',
            targetId: emailTrackingService.hashEmail(email),
            details: JSON.stringify({
              maskedEmail: emailTrackingService.maskEmail(email),
              removed,
            }),
            ipAddress: req.ip,
          },
        })
        .catch(() => {});
      ResponseUtil.success(res, { removed });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/email/alerts — Alert rules evaluation, thresholds & history
router.get(
  '/alerts',
  requirePermission('email.dashboard.view'),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await adminEmailManagementService.getAlertsOverview();
      ResponseUtil.success(res, result);
    } catch (error) {
      next(error);
    }
  }
);

// PUT /api/v1/notifications/admin/email/alerts/thresholds — Update alert thresholds
router.put(
  '/alerts/thresholds',
  requirePermission('email.settings.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await adminEmailManagementService.updateAlertThresholds({
        adminId: req.user!.userId,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        thresholds: req.body?.thresholds || req.body || {},
        confirmChange: req.body?.confirmChange === true,
      });
      ResponseUtil.success(res, result, 'Alert thresholds updated and audited');
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/email/alerts/evaluate — Evaluate & dispatch deduplicated alerts manually
router.post(
  '/alerts/evaluate',
  requirePermission('email.settings.manage'),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await adminEmailManagementService.evaluateAlertRules(true);
      ResponseUtil.success(res, result, 'Email alerts evaluated');
    } catch (error) {
      next(error);
    }
  }
);

export const adminEmailRoutes = router;

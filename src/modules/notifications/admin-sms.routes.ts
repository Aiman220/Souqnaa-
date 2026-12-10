import { Router, Request, Response, NextFunction } from 'express';
import { requireAdmin, requirePermission } from '../../middleware/rbac.middleware';
import { ResponseUtil } from '../../utils/response.util';
import { AdminRbacService } from '../admin/admin-rbac.service';
import { AppError } from '../../middleware/error.middleware';
import { smsTrackingService } from './services/sms-tracking.service';
import { smsFailoverService } from './services/sms-failover.service';
import { adminSmsManagementService } from './services/admin-sms-management.service';

const router = Router();

// All SMS Engine Admin routes require authenticated ADMIN platform role
router.use(requireAdmin);

function getClientMeta(req: Request) {
  return {
    adminId: req.user!.userId,
    ipAddress: req.ip || (req.headers['x-forwarded-for'] as string) || undefined,
    userAgent: req.headers['user-agent'] || undefined,
  };
}

// GET /api/v1/notifications/admin/sms/permissions
router.get('/permissions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const permissions = await adminSmsManagementService.getEffectiveSmsPermissions(req.user!.userId);
    ResponseUtil.success(res, { permissions });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/notifications/admin/sms/overview
router.get(
  '/overview',
  requirePermission('sms.dashboard.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const preset = req.query.preset ? (String(req.query.preset) as any) : '7d';
      const from = req.query.from ? String(req.query.from) : undefined;
      const to = req.query.to ? String(req.query.to) : undefined;
      const provider = req.query.provider ? String(req.query.provider) : 'ALL';
      const overview = await adminSmsManagementService.getOverview({ preset, from, to, provider });
      ResponseUtil.success(res, overview);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/providers
router.get(
  '/providers',
  requirePermission('sms.providers.view'),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await adminSmsManagementService.getProvidersPanel();
      ResponseUtil.success(res, data);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/sms/providers/:provider/test
router.post(
  '/providers/:provider/test',
  requirePermission('sms.providers.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const meta = getClientMeta(req);
      const data = await adminSmsManagementService.testProviderConnection({
        provider: String(req.params.provider),
        adminId: meta.adminId,
        confirmChange: req.body?.confirmChange,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      ResponseUtil.success(res, data, 'Provider connection test completed');
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/failover
router.get(
  '/failover',
  requirePermission('sms.failover.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = req.query.page ? Number(req.query.page) : 1;
      const limit = req.query.limit ? Number(req.query.limit) : 25;
      const data = await adminSmsManagementService.getFailoverPanel({ page, limit });
      ResponseUtil.success(res, data);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/config
router.get('/config', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const perms = await AdminRbacService.getUserPermissions(req.user!.userId);
    const hasAnyConfigView = [
      'sms.dashboard.view',
      'sms.providers.view',
      'sms.failover.manage',
      'sms.otp_config.manage',
      'sms.cost.view',
      'sms.config.publish',
      'sms.config.rollback',
    ].some((p) => perms.has(p));
    if (!hasAnyConfigView) {
      throw new AppError('Missing permission to view SMS engine configuration.', 403, 'FORBIDDEN_PERMISSION');
    }
    const state = await adminSmsManagementService.getConfigState();
    ResponseUtil.success(res, state);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/admin/sms/config/draft
router.post('/config/draft', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const meta = getClientMeta(req);
    const permissions = await AdminRbacService.getUserPermissions(meta.adminId);
    const hasAnyManage = [
      'sms.providers.manage',
      'sms.failover.manage',
      'sms.otp_config.manage',
      'sms.cost.manage',
      'sms.alerts.manage',
    ].some((p) => permissions.has(p));
    if (!hasAnyManage) {
      throw new AppError('Missing SMS configuration permission.', 403, 'FORBIDDEN_PERMISSION');
    }

    const result = await adminSmsManagementService.saveDraftConfig({
      adminId: meta.adminId,
      permissions,
      patch: req.body?.config || req.body || {},
      changeSummary: req.body?.changeSummary,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    ResponseUtil.success(res, result, 'Draft saved');
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/notifications/admin/sms/config/publish
router.post(
  '/config/publish',
  requirePermission('sms.config.publish'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const meta = getClientMeta(req);
      const permissions = await AdminRbacService.getUserPermissions(meta.adminId);
      const result = await adminSmsManagementService.publishConfig({
        adminId: meta.adminId,
        permissions,
        patch: req.body?.config,
        confirmChange: req.body?.confirmChange,
        changeSummary: req.body?.changeSummary,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      ResponseUtil.success(res, result, 'SMS engine configuration published');
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/sms/config/rollback
router.post(
  '/config/rollback',
  requirePermission('sms.config.rollback'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const meta = getClientMeta(req);
      const permissions = await AdminRbacService.getUserPermissions(meta.adminId);
      const result = await adminSmsManagementService.rollbackConfig({
        adminId: meta.adminId,
        permissions,
        targetVersion: Number(req.body?.targetVersion),
        reason: req.body?.reason,
        confirmChange: req.body?.confirmChange,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      ResponseUtil.success(res, result, 'SMS engine configuration rolled back');
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/logs
router.get(
  '/logs',
  requirePermission('sms.logs.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await adminSmsManagementService.getDeliveryLogs({
        page: req.query.page ? Number(req.query.page) : 1,
        limit: req.query.limit ? Number(req.query.limit) : 25,
        search: req.query.search ? String(req.query.search) : undefined,
        provider: req.query.provider ? String(req.query.provider) : undefined,
        deliveryState: req.query.status ? String(req.query.status) : undefined,
        appSource: req.query.appSource ? String(req.query.appSource) : undefined,
        purpose: req.query.purpose ? String(req.query.purpose) : undefined,
        carrier: req.query.carrier ? String(req.query.carrier) : undefined,
        errorCategory: req.query.errorCategory ? String(req.query.errorCategory) : undefined,
        fallbackOnly: req.query.fallbackOnly === 'true',
        preset: req.query.preset ? (String(req.query.preset) as any) : '30d',
        from: req.query.from ? String(req.query.from) : undefined,
        to: req.query.to ? String(req.query.to) : undefined,
      });
      ResponseUtil.success(res, result);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/logs/:id/status
router.get(
  '/logs/:id/status',
  requirePermission('sms.logs.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const item = await adminSmsManagementService.getDeliveryStatusById(String(req.params.id));
      ResponseUtil.success(res, item);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/failures
router.get(
  '/failures',
  requirePermission('sms.logs.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await adminSmsManagementService.getDeliveryLogs({
        page: 1,
        limit: 50,
        deliveryState: 'FAILED',
        preset: req.query.preset ? (String(req.query.preset) as any) : '30d',
      });
      ResponseUtil.success(res, {
        recentInMemoryFailures: smsTrackingService.getMetricsSnapshot().recentFailures,
        dbFailures: result.items,
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/cost
router.get(
  '/cost',
  requirePermission('sms.cost.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await adminSmsManagementService.getUsageAndCost({
        preset: req.query.preset ? (String(req.query.preset) as any) : '30d',
        from: req.query.from ? String(req.query.from) : undefined,
        to: req.query.to ? String(req.query.to) : undefined,
      });
      ResponseUtil.success(res, data);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/cost/export
router.get(
  '/cost/export',
  requirePermission('sms.cost.export'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const meta = getClientMeta(req);
      const format = String(req.query.format || 'csv').toLowerCase() === 'json' ? 'json' : 'csv';
      const exported = await adminSmsManagementService.exportUsageReport({
        adminId: meta.adminId,
        format,
        preset: req.query.preset ? (String(req.query.preset) as any) : '30d',
        from: req.query.from ? String(req.query.from) : undefined,
        to: req.query.to ? String(req.query.to) : undefined,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      if (exported.format === 'csv' && String(req.query.envelope || '').toLowerCase() !== 'json') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
        return res.status(200).send(exported.csv);
      }
      ResponseUtil.success(res, exported);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/carriers & /networks
router.get(
  ['/carriers', '/networks'],
  requirePermission('sms.analytics.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await adminSmsManagementService.getNetworkAnalytics({
        preset: req.query.preset ? (String(req.query.preset) as any) : '30d',
        from: req.query.from ? String(req.query.from) : undefined,
        to: req.query.to ? String(req.query.to) : undefined,
      });
      ResponseUtil.success(res, data);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/templates
router.get(
  '/templates',
  requirePermission('sms.templates.view'),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const templates = await adminSmsManagementService.getTemplates();
      ResponseUtil.success(res, { templates });
    } catch (error) {
      next(error);
    }
  }
);

// PUT /api/v1/notifications/admin/sms/templates/:key
router.put(
  '/templates/:key',
  requirePermission('sms.templates.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const meta = getClientMeta(req);
      const updated = await adminSmsManagementService.updateTemplate({
        adminId: meta.adminId,
        key: String(req.params.key),
        bodyAr: req.body?.bodyAr,
        bodyEn: req.body?.bodyEn,
        active: req.body?.active,
        confirmChange: req.body?.confirmChange,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      ResponseUtil.success(res, updated, 'SMS template updated');
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/sms/templates/:key/preview
router.post(
  '/templates/:key/preview',
  requirePermission('sms.templates.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const preview = await adminSmsManagementService.previewTemplate({
        key: String(req.params.key),
        locale: req.body?.locale === 'en' ? 'en' : 'ar',
        expiresMinutes: req.body?.expiresMinutes ? Number(req.body.expiresMinutes) : 5,
      });
      ResponseUtil.success(res, preview);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/alerts
router.get(
  '/alerts',
  requirePermission('sms.alerts.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const status = req.query.status ? String(req.query.status) : undefined;
      const evaluation = await adminSmsManagementService.evaluateAlerts();
      const alerts = await adminSmsManagementService.getAlertsList({ status });
      ResponseUtil.success(res, {
        thresholds: evaluation.thresholds,
        triggeredRules: evaluation.triggeredRules,
        alerts,
      });
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/sms/alerts/evaluate
router.post(
  '/alerts/evaluate',
  requirePermission('sms.alerts.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const meta = getClientMeta(req);
      const data = await adminSmsManagementService.evaluateAlerts({
        adminId: meta.adminId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      ResponseUtil.success(res, data, 'SMS alerts evaluated');
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/sms/alerts/:id/acknowledge
router.post(
  '/alerts/:id/acknowledge',
  requirePermission('sms.alerts.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const meta = getClientMeta(req);
      const updated = await adminSmsManagementService.acknowledgeAlert({
        id: String(req.params.id),
        adminId: meta.adminId,
        note: req.body?.note,
        confirmChange: req.body?.confirmChange,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      ResponseUtil.success(res, updated, 'Alert acknowledged');
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/sms/alerts/:id/resolve
router.post(
  '/alerts/:id/resolve',
  requirePermission('sms.alerts.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const meta = getClientMeta(req);
      const updated = await adminSmsManagementService.resolveAlert({
        id: String(req.params.id),
        adminId: meta.adminId,
        note: req.body?.note,
        confirmChange: req.body?.confirmChange,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      ResponseUtil.success(res, updated, 'Alert resolved');
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/v1/notifications/admin/sms/audit-logs
router.get(
  '/audit-logs',
  requirePermission('sms.audit.view'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await adminSmsManagementService.getAuditLogs({
        page: req.query.page ? Number(req.query.page) : 1,
        limit: req.query.limit ? Number(req.query.limit) : 25,
        action: req.query.action ? String(req.query.action) : undefined,
      });
      ResponseUtil.success(res, data);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/v1/notifications/admin/sms/reconcile/:idempotencyKey — Reconcile unknown/pending status safely
router.post(
  '/reconcile/:idempotencyKey',
  requirePermission('sms.providers.manage'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.body?.confirmChange !== true) {
        throw new AppError('Confirmation (confirmChange=true) is required to reconcile pending SMS state.', 400, 'CONFIRMATION_REQUIRED');
      }
      const idempotencyKey = String(req.params.idempotencyKey);
      const existing = await smsTrackingService.getIdempotencyRecord(idempotencyKey);
      if (!existing) {
        return ResponseUtil.notFound(res, 'SMS delivery idempotency record not found');
      }

      if (existing.state !== 'UNKNOWN' && existing.state !== 'PENDING') {
        return ResponseUtil.success(res, existing, 'Delivery already finalized');
      }

      const result = await smsFailoverService.reconcileAndFailoverIfConfirmedFailure({
        idempotencyKey,
        phone: String(req.body?.phone || ''),
        otpCode: String(req.body?.otpCode || ''),
        challengeId: existing.challengeId,
      });
      ResponseUtil.success(res, result, 'SMS reconciliation executed');
    } catch (error) {
      next(error);
    }
  }
);

export const adminSmsRoutes = router;
